import { today } from './quotes';
import { amount, required } from './operations';
import { Router } from 'express';
import { db } from '../database';
import { User, Receipt, Estimate, Customer, Branch, PackageList, Package, Transaction, Lab } from '../types';
import { isAuthenticated, isAdmin, getISTDateTimeString, isClientCreationAllowed, isUnblockActive, canClientProceedWithCreation, syncUserCodeLocks } from './shared';
import { resolveItemMotherCost } from './motherCostResolver';

const router = Router();

const handleCustomerData = (customer_data: any, user_id: number): number => {
    // SCENARIO 1: An existing customer was selected from the search.
    // We have an ID and should ONLY update this customer with new fields (do not overwrite with empty values).
    if (customer_data.id) {
        const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(customer_data.id) as any;
        if (existing) {
            const merged = {
                prefix: customer_data.prefix !== undefined && customer_data.prefix !== '' ? customer_data.prefix : existing.prefix,
                name: customer_data.name !== undefined && customer_data.name !== '' ? customer_data.name.trim().toUpperCase() : existing.name,
                mobile: customer_data.mobile !== undefined && customer_data.mobile !== '' ? customer_data.mobile : existing.mobile,
                email: customer_data.email !== undefined && customer_data.email !== '' ? customer_data.email : existing.email,
                dob: customer_data.dob !== undefined && customer_data.dob !== '' ? customer_data.dob : existing.dob,
                age: customer_data.age !== undefined && customer_data.age !== '' ? customer_data.age : existing.age,
                age_years: customer_data.age_years !== undefined && customer_data.age_years !== '' ? customer_data.age_years : existing.age_years,
                age_months: customer_data.age_months !== undefined && customer_data.age_months !== '' ? customer_data.age_months : existing.age_months,
                age_days: customer_data.age_days !== undefined && customer_data.age_days !== '' ? customer_data.age_days : existing.age_days,
                gender: customer_data.gender !== undefined && customer_data.gender !== '' ? customer_data.gender : existing.gender,
            };
            db.prepare(`UPDATE customers SET prefix = ?, name = ?, mobile = ?, email = ?, dob = ?, age = ?, age_years = ?, age_months = ?, age_days = ?, gender = ?, updated_at = ? WHERE id = ?`)
                .run(
                    merged.prefix, 
                    merged.name, 
                    merged.mobile, 
                    merged.email, 
                    merged.dob, 
                    merged.age ? parseInt(merged.age, 10) : null, 
                    merged.age_years !== '' && merged.age_years !== null && merged.age_years !== undefined ? parseInt(merged.age_years, 10) : null,
                    merged.age_months !== '' && merged.age_months !== null && merged.age_months !== undefined ? parseInt(merged.age_months, 10) : null,
                    merged.age_days !== '' && merged.age_days !== null && merged.age_days !== undefined ? parseInt(merged.age_days, 10) : null,
                    merged.gender, 
                    getISTDateTimeString(), 
                    customer_data.id
                );
        }
        return customer_data.id;
    }

    // SCENARIO 3: The mobile number is unique, so we can safely create a new customer.
    const now = getISTDateTimeString();
    const result = db.prepare(`INSERT INTO customers (prefix, name, mobile, email, dob, age, age_years, age_months, age_days, gender, created_at, updated_at, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
            customer_data.prefix, 
            customer_data.name ? customer_data.name.trim().toUpperCase() : '', 
            customer_data.mobile, 
            customer_data.email, 
            customer_data.dob, 
            customer_data.age ? parseInt(customer_data.age, 10) : null, 
            customer_data.age_years !== '' && customer_data.age_years !== undefined ? parseInt(customer_data.age_years, 10) : null,
            customer_data.age_months !== '' && customer_data.age_months !== undefined ? parseInt(customer_data.age_months, 10) : null,
            customer_data.age_days !== '' && customer_data.age_days !== undefined ? parseInt(customer_data.age_days, 10) : null,
            customer_data.gender, 
            now, 
            now, 
            user_id
        );
    return result.lastInsertRowid as number;
};

function checkCustom(payload:any,user:User,proxy:unknown) {
    const custom = payload.items.filter((i:any)=>i.custom_code != null);
    if (!custom.length && !payload.estimate_id) {
        const list = payload.items[0]?.package_list_id || payload.package_list_id;
        if (!payload.lab_id || !list) return null;
        return db.prepare('SELECT l.id,l.logo_path FROM labs l JOIN lab_package_lists m ON m.lab_id=l.id WHERE l.id=? AND m.package_list_id=?')
            .get(payload.lab_id, list) as Lab | undefined;
    }
    if (user.role !== 'ADMIN' || proxy || payload.acting_as_client_id) throw Error('Custom tests and estimate conversions require an administrator acting as self.');
    const lab = db.prepare('SELECT l.id,l.logo_path FROM labs l JOIN lab_package_lists m ON m.lab_id=l.id WHERE l.id=? AND m.package_list_id=? AND l.is_deleted=0')
        .get(payload.lab_id,payload.package_list_id) as Lab | undefined;
    if (!lab) throw Error('Select a valid laboratory and rate list.');
    for (const item of custom) {
        item.custom_code=required(item.custom_code);
        item.name=required(item.name);
        item.package_list_id=Number(payload.package_list_id);
        item.mother_cost=amount(item.mother_cost);
        item.mrp=amount(item.mrp);
        item.b2b_price=amount(item.b2b_price);
    }
    return lab;
}

router.post('/receipts', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    const { payload, context } = req.body;
    const footerKind = user.role === 'CLIENT' ? 'b2b' : payload?.footer_kind;
    if (!payload || (user.role !== 'CLIENT' && !['final', 'payment'].includes(footerKind))) {
        return res.status(400).json({ message: 'Confirm the receipt footer before saving.' });
    }
    const { branch, acting_as_client_id } = context || {};

    try {
        const transaction = db.transaction(() => {
            let targetClientId = -1;
            if (user.role === 'CLIENT') {
                targetClientId = user.id;
            } else if (acting_as_client_id && (user.role === 'ADMIN' || user.role === 'DATA_ENTRY' || user.master_data_entry)) {
                targetClientId = acting_as_client_id;
            }

            const selectedLab = checkCustom(payload,user,acting_as_client_id || req.headers['x-acting-as-client-id']);
            let totalB2BCost = 0;
            const itemsWithB2B = payload.items.map((item: any) => {
                let actualB2B = item.custom_code ? item.b2b_price : 0;
                if (targetClientId !== -1) {
                    const clientAccess = db.prepare('SELECT package_list_id FROM user_package_list_access WHERE user_id = ?').all(targetClientId) as { package_list_id: number }[];
                    const listIds = clientAccess.map(row => row.package_list_id);
                    const itemPkgListId = Number(item.package_list_id || payload.package_list_id);
                    if (!itemPkgListId || !listIds.includes(itemPkgListId)) {
                        throw new Error(`Unauthorized or missing rate category for item: ${item.name}`);
                    }
                    const pkg = db.prepare(`SELECT b2b_price FROM packages WHERE package_list_id = ? AND name = ?`).get(itemPkgListId, item.name) as Package | undefined;
                    if (pkg) {
                        actualB2B = pkg.b2b_price;
                    } else {
                        throw new Error(`Test '${item.name}' is not available in the selected laboratory/rate database.`);
                    }
                    totalB2BCost += actualB2B;
                }
                return {
                    ...item,
                    b2b_price: actualB2B
                };
            });

            const customerId = handleCustomerData(payload.customer_data, acting_as_client_id || user.id);

            // Calculate Mother B2B Costs for items
            let totalMotherCost = 0;
            const itemsWithMotherCost = itemsWithB2B.map((item: any) => {
                if (item.custom_code) {
                    totalMotherCost += item.mother_cost;
                    return item;
                }
                const resolved = resolveItemMotherCost({
                    package_name: item.name,
                    package_list_id: item.package_list_id,
                    b2b_price: item.b2b_price,
                    mrp: item.mrp
                }, {
                    b2b_cost: totalB2BCost,
                    total_mrp: payload.total_mrp,
                    amount_final: payload.amount_final
                });
                totalMotherCost += resolved.mother_cost;
                return {
                    ...item,
                    mother_cost: resolved.mother_cost
                };
            });
            if (totalMotherCost === 0 && totalB2BCost > 0) {
                totalMotherCost = totalB2BCost;
            }

            const lab = selectedLab || ((payload.items && payload.items.length > 0 && payload.items[0].package_list_id)
                ? db.prepare('SELECT logo_path FROM labs JOIN lab_package_lists lpl ON labs.id = lpl.lab_id WHERE lpl.package_list_id = ? ORDER BY labs.is_deleted ASC, labs.id DESC LIMIT 1').get(payload.items[0].package_list_id) as Lab | undefined
                : undefined);

            const receiptResult = db.prepare(`INSERT INTO receipts (customer_id, branch_id, created_at, total_mrp, amount_final, amount_received, amount_due, payment_method, referred_by, notes, patient_notes, num_tests, logo_path, created_by_user_id, acting_as_client_id, b2b_cost, mother_b2b_cost, footer_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(customerId, branch.id, getISTDateTimeString(), payload.total_mrp, payload.amount_final, payload.amount_received, payload.amount_due, payload.payment_method, payload.referred_by, payload.notes, payload.patient_notes || null, payload.num_tests || payload.items.length, lab?.logo_path, user.id, acting_as_client_id || null, totalB2BCost, totalMotherCost, footerKind);

            const receiptId = receiptResult.lastInsertRowid;
            if (payload.estimate_id) {
                if(user.role!=='ADMIN'||targetClientId!==-1||req.headers['x-acting-as-client-id']||
                    !db.prepare("UPDATE estimates SET status='Converted',converted_receipt_id=? WHERE id=? AND status='Generated' AND valid_until>=? AND converted_receipt_id IS NULL")
                    .run(receiptId,payload.estimate_id,today()).changes) throw Error('Estimate expired, cancelled or already converted.');
            }

            // Auto-register doctor in doctors table if provided and not 'Self' / 'DR. SELF'
            const isSelf = ['SELF', 'DR. SELF', 'DR.SELF', 'DR SELF'].includes(payload.referred_by?.trim().toUpperCase() || '');
            if (payload.referred_by && payload.referred_by.trim() && !isSelf) {
                const docName = payload.referred_by.trim();
                try {
                    db.prepare('INSERT OR IGNORE INTO doctors (name, created_at) VALUES (?, ?)').run(docName, getISTDateTimeString());
                } catch (err) {
                    // Ignore duplicate or constraint error
                }
            }

            const insertItem = db.prepare('INSERT INTO receipt_items (receipt_id, package_name, mrp, discount_percentage, package_list_id, b2b_price, mother_cost,custom_code,selected_lab_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
            itemsWithMotherCost.forEach((item: any) => insertItem.run(receiptId, item.name, item.mrp, item.discount, item.package_list_id || null, item.b2b_price || 0, item.mother_cost || 0,item.custom_code || null,selectedLab?.id || null));

            let updatedUser: User | null = null;
            if (targetClientId !== -1) {
                const client = db.prepare(`
                    SELECT wallet_balance, allow_negative_balance, negative_balance_allowed_until,
                           creation_blocked, creation_unblocked_until
                    FROM users WHERE id = ?
                `).get(targetClientId) as any;
                if (!client) throw new Error("Target B2B Client not found");

                if (!canClientProceedWithCreation(client, totalB2BCost)) {
                    throw new Error(`Insufficient wallet balance / Creation Block active (Required: ₹${totalB2BCost.toFixed(2)}, Available: ₹${client.wallet_balance.toFixed(2)})`);
                }

                const prevBalance = client.wallet_balance;
                db.prepare('UPDATE users SET wallet_balance = wallet_balance - ? WHERE id = ?').run(totalB2BCost, targetClientId);
                syncUserCodeLocks(db, targetClientId, prevBalance);

                const newClientState = db.prepare(`
                    SELECT wallet_balance, allow_negative_balance, negative_balance_allowed_until,
                           creation_blocked, creation_unblocked_until, report_blocked, report_unblocked_until
                    FROM users WHERE id = ?
                `).get(targetClientId) as any;

                db.prepare('INSERT INTO transactions (user_id, date, type, amount_deducted, balance_snapshot, receipt_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
                    .run(targetClientId, getISTDateTimeString(), 'RECEIPT_DEDUCTION', totalB2BCost, newClientState.wallet_balance, receiptId, `Receipt deduction for RCPT-${String(receiptId).padStart(6, '0')}`);

                if (targetClientId === user.id) {
                    updatedUser = { ...user, ...newClientState };
                    (req.session as any).user = updatedUser;
                }
            }

            const newReceipt = db.prepare('SELECT * FROM receipts WHERE id = ?').get(receiptId) as Receipt;
            return { newReceipt, updatedUser };
        });

        res.status(201).json(transaction());
    } catch (e: any) {
        res.status(500).json({ message: `Receipt creation failed: ${e.message}` });
    }
});

router.put('/receipts/:id', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'ADMIN' && user.role !== 'DATA_ENTRY' && !user.master_data_entry) {
        return res.status(403).json({ message: "Forbidden: Admin or Data Entry access required." });
    }

    const { payload } = req.body;
    const receiptId = parseInt(req.params.id, 10);

    if (isNaN(receiptId)) {
        return res.status(400).json({ message: "Invalid receipt ID." });
    }

    try {
        const result = db.transaction(() => {
            const existingReceipt = db.prepare('SELECT * FROM receipts WHERE id = ?').get(receiptId) as Receipt;
            if (!existingReceipt) throw new Error("Receipt not found.");

            if ((user.role !== 'ADMIN' || req.headers['x-acting-as-client-id']) &&
                db.prepare('SELECT 1 FROM receipt_items WHERE receipt_id=? AND custom_code IS NOT NULL').get(receiptId)) {
                throw Error('An administrator acting as self must edit receipts with custom tests.');
            }
            if (existingReceipt.data_entry_done === 1 && user.role !== 'ADMIN') {
                throw new Error("Cannot edit a receipt that has already been marked as completed by data entry.");
            }

            // Auto-register doctor in doctors table if provided and not 'Self' / 'DR. SELF'
            const isSelfEdit = ['SELF', 'DR. SELF', 'DR.SELF', 'DR SELF'].includes(payload.referred_by?.trim().toUpperCase() || '');
            if (payload.referred_by && payload.referred_by.trim() && !isSelfEdit) {
                const docName = payload.referred_by.trim();
                try {
                    db.prepare('INSERT OR IGNORE INTO doctors (name, created_at) VALUES (?, ?)').run(docName, getISTDateTimeString());
                } catch (err) {
                    // Ignore duplicate or constraint error
                }
            }

            // 1. Determine old B2B client and old B2B cost from existing transaction or receipt
            const creatorRole = db.prepare('SELECT role FROM users WHERE id=?').pluck().get(existingReceipt.created_by_user_id);
            const oldClientId = existingReceipt.acting_as_client_id ??
                (creatorRole === 'CLIENT' ? existingReceipt.created_by_user_id : -1);
            const oldB2BCost = existingReceipt.b2b_cost ?? Number(db.prepare(`
                SELECT SUM(amount_deducted) FROM transactions WHERE receipt_id=? AND user_id=?
                AND type IN ('RECEIPT_DEDUCTION','ADMIN_CREDIT')`).pluck().get(receiptId, oldClientId) || 0);

            // 2. Determine new B2B target client
            let newTargetClientId = -1;
            if (payload.acting_as_client_id !== undefined && payload.acting_as_client_id !== null && payload.acting_as_client_id !== '') {
                newTargetClientId = Number(payload.acting_as_client_id);
            } else if (existingReceipt.acting_as_client_id) {
                newTargetClientId = existingReceipt.acting_as_client_id;
            } else {
                const creator = db.prepare('SELECT role FROM users WHERE id = ?').get(existingReceipt.created_by_user_id) as { role: string } | undefined;
                if (creator && creator.role === 'CLIENT') {
                    newTargetClientId = existingReceipt.created_by_user_id;
                }
            }

            // 3. Update customer data
            const customerId = handleCustomerData(payload.customer_data, newTargetClientId !== -1 ? newTargetClientId : user.id);

            // 4. Calculate new B2B cost from the submitted items with database verification
            const selectedLab = checkCustom(payload,user,newTargetClientId !== -1 || oldClientId !== -1 || req.headers['x-acting-as-client-id']);
            let newB2BCost = 0;
            const clientListIds = newTargetClientId !== -1
                ? (db.prepare('SELECT package_list_id FROM user_package_list_access WHERE user_id = ?').all(newTargetClientId) as { package_list_id: number }[]).map(row => row.package_list_id)
                : [];

            // A payment-only edit must not reprice previously billed tests at today's rates.
            const billed = oldClientId === newTargetClientId && oldClientId !== -1
                ? db.prepare('SELECT package_name,package_list_id,b2b_price FROM receipt_items WHERE receipt_id=?').all(receiptId) as any[]
                : [];
            const originalCount = billed.length;
            const hasBreakdown = Math.abs(billed.reduce((sum, i) => sum + (i.b2b_price || 0), 0) - oldB2BCost) < 0.005;
            const itemsWithB2B = (payload.items || []).map((item: any) => {
                let actualB2B = item.custom_code ? item.b2b_price : 0;
                let resolvedListId = Number(item.package_list_id || payload.package_list_id) || null;
                if (newTargetClientId !== -1) {
                    const index = billed.findIndex(i => i.package_name === item.name && (i.package_list_id == null || i.package_list_id === resolvedListId));
                    if (index >= 0) {
                        const [saved] = billed.splice(index, 1);
                        if (hasBreakdown && saved.b2b_price != null) {
                            newB2BCost += saved.b2b_price;
                            return { ...item, package_list_id: resolvedListId, b2b_price: saved.b2b_price };
                        }
                    }
                    if (clientListIds.length === 0) {
                        throw new Error(`No rate lists assigned to client for item: ${item.name}`);
                    }
                    let pkg: { package_list_id: number; b2b_price: number } | undefined;
                    if (resolvedListId && clientListIds.includes(resolvedListId)) {
                        pkg = db.prepare(`SELECT package_list_id, b2b_price FROM packages WHERE package_list_id = ? AND UPPER(TRIM(name)) = UPPER(TRIM(?)) LIMIT 1`).get(resolvedListId, item.name) as any;
                    }
                    if (!pkg) {
                        const placeholders = clientListIds.map(() => '?').join(',');
                        pkg = db.prepare(`SELECT package_list_id, b2b_price FROM packages WHERE package_list_id IN (${placeholders}) AND UPPER(TRIM(name)) = UPPER(TRIM(?)) LIMIT 1`).get(...clientListIds, item.name) as any;
                    }
                    if (pkg) {
                        actualB2B = pkg.b2b_price;
                        resolvedListId = pkg.package_list_id;
                    } else {
                        throw new Error(`Test '${item.name}' is not available in the client's authorized rate database.`);
                    }
                    newB2BCost += actualB2B;
                }
                return { ...item, package_list_id: resolvedListId, b2b_price: actualB2B };
            });

            // Some legacy item rows lack a complete price breakdown. The saved receipt total
            // remains authoritative when the test list is unchanged.
            if (originalCount && originalCount === itemsWithB2B.length && !billed.length) {
                newB2BCost = oldB2BCost;
            }

            // 5. Handle wallet adjustments cleanly without mutating past transaction ledger
            if (oldClientId !== -1 && newTargetClientId !== -1 && oldClientId === newTargetClientId) {
                // Same client: apply delta
                const prevRow = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(newTargetClientId) as { wallet_balance: number } | undefined;
                const prevBalance = prevRow?.wallet_balance ?? 0;
                const balanceDiff = oldB2BCost - newB2BCost;
                db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(balanceDiff, newTargetClientId);
                syncUserCodeLocks(db, newTargetClientId, prevBalance);

                const newBalanceObj = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(newTargetClientId) as { wallet_balance: number };

                if (balanceDiff !== 0) {
                    if (balanceDiff < 0) {
                        // Additional cost: deduct delta
                        const addedCost = -balanceDiff;
                        db.prepare('INSERT INTO transactions (user_id, date, type, amount_deducted, balance_snapshot, receipt_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
                            .run(newTargetClientId, getISTDateTimeString(), 'RECEIPT_DEDUCTION', addedCost, newBalanceObj.wallet_balance, receiptId, `Adjustment for edited receipt RCPT-${String(receiptId).padStart(6, '0')}`);
                    } else {
                        // Reduced cost: refund difference
                        const refundAmount = balanceDiff;
                        db.prepare('INSERT INTO transactions (user_id, date, type, amount_deducted, balance_snapshot, receipt_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
                            .run(newTargetClientId, getISTDateTimeString(), 'ADMIN_CREDIT', -refundAmount, newBalanceObj.wallet_balance, receiptId, `Refund adjustment for edited receipt RCPT-${String(receiptId).padStart(6, '0')}`);
                    }
                }
            } else {
                // Client changed or one side was walk-in
                if (oldClientId !== -1 && oldB2BCost > 0) {
                    // Refund old client
                    const oldPrev = (db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(oldClientId) as any)?.wallet_balance ?? 0;
                    db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(oldB2BCost, oldClientId);
                    syncUserCodeLocks(db, oldClientId, oldPrev);
                    const oldBalanceObj = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(oldClientId) as { wallet_balance: number };
                    db.prepare('INSERT INTO transactions (user_id, date, type, amount_deducted, balance_snapshot, receipt_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
                        .run(oldClientId, getISTDateTimeString(), 'ADMIN_CREDIT', -oldB2BCost, oldBalanceObj.wallet_balance, receiptId, `Refund for reassigned receipt RCPT-${String(receiptId).padStart(6, '0')}`);
                }

                if (newTargetClientId !== -1 && newB2BCost > 0) {
                    // Deduct new client
                    const client = db.prepare(`
                        SELECT wallet_balance, allow_negative_balance, negative_balance_allowed_until,
                               creation_blocked, creation_unblocked_until
                        FROM users WHERE id = ?
                    `).get(newTargetClientId) as any;
                    if (!client) throw new Error("Target B2B Client not found.");

                    if (!canClientProceedWithCreation(client, newB2BCost)) {
                        throw new Error(`Insufficient wallet balance / Creation Block active (Required: ₹${newB2BCost.toFixed(2)}, Available: ₹${client.wallet_balance.toFixed(2)})`);
                    }

                    const newPrev = client.wallet_balance;
                    db.prepare('UPDATE users SET wallet_balance = wallet_balance - ? WHERE id = ?').run(newB2BCost, newTargetClientId);
                    syncUserCodeLocks(db, newTargetClientId, newPrev);
                    const newBalanceObj = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(newTargetClientId) as { wallet_balance: number };

                    db.prepare('INSERT INTO transactions (user_id, date, type, amount_deducted, balance_snapshot, receipt_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
                        .run(newTargetClientId, getISTDateTimeString(), 'RECEIPT_DEDUCTION', newB2BCost, newBalanceObj.wallet_balance, receiptId, `Receipt deduction for RCPT-${String(receiptId).padStart(6, '0')}`);
                }
            }

            // 6. Calculate Mother B2B Costs for items
            let totalMotherCost = 0;
            const itemsWithMotherCost = itemsWithB2B.map((item: any) => {
                if (item.custom_code) {
                    totalMotherCost += item.mother_cost;
                    return item;
                }
                const resolved = resolveItemMotherCost({
                    package_name: item.name,
                    package_list_id: item.package_list_id || payload.package_list_id,
                    b2b_price: item.b2b_price,
                    mrp: item.mrp
                }, {
                    b2b_cost: newB2BCost,
                    total_mrp: payload.total_mrp,
                    amount_final: payload.amount_final
                });
                totalMotherCost += resolved.mother_cost;
                return {
                    ...item,
                    mother_cost: resolved.mother_cost
                };
            });
            if (totalMotherCost === 0 && newB2BCost > 0) {
                totalMotherCost = newB2BCost;
            }

            // 7. Replace receipt items
            db.prepare('DELETE FROM receipt_items WHERE receipt_id = ?').run(receiptId);
            const insertItem = db.prepare('INSERT INTO receipt_items (receipt_id, package_name, mrp, discount_percentage, package_list_id, b2b_price, mother_cost,custom_code,selected_lab_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
            itemsWithMotherCost.forEach((item: any) => insertItem.run(receiptId, item.name, item.mrp, isNaN(item.discount) ? 0 : item.discount, item.package_list_id || payload.package_list_id || null, item.b2b_price || 0, item.mother_cost || 0,item.custom_code || null,selectedLab?.id || null));

            // 8. Resolve lab logo
            const lab = selectedLab || ((payload.items && payload.items.length > 0 && payload.items[0].package_list_id)
                ? db.prepare('SELECT logo_path FROM labs JOIN lab_package_lists lpl ON labs.id = lpl.lab_id WHERE lpl.package_list_id = ? ORDER BY labs.is_deleted ASC, labs.id DESC LIMIT 1').get(payload.items[0].package_list_id) as Lab | undefined
                : undefined);

            // 9. Update receipt metadata
            const received = Number(payload.amount_received);
            if (!Number.isFinite(received) || received < 0 || received > payload.amount_final) {
                throw Error('Received amount must be between zero and net payable.');
            }
            payload.amount_due = Math.round((payload.amount_final - received) * 100) / 100;
            const nextPatientNotes = payload.patient_notes !== undefined ? (payload.patient_notes || null) : (existingReceipt.patient_notes || null);
            db.prepare(`UPDATE receipts SET customer_id = ?, total_mrp = ?, amount_final = ?, amount_received = ?, amount_due = ?, payment_method = ?, referred_by = ?, notes = ?, patient_notes = ?, num_tests = ?, logo_path = ?, acting_as_client_id = ?, b2b_cost = ?, mother_b2b_cost = ? WHERE id = ?`)
                .run(customerId, payload.total_mrp, payload.amount_final, payload.amount_received, payload.amount_due, payload.payment_method, payload.referred_by, payload.notes, nextPatientNotes, payload.num_tests || (payload.items || []).length, lab?.logo_path || existingReceipt.logo_path, newTargetClientId !== -1 ? newTargetClientId : null, newB2BCost, totalMotherCost, receiptId);

            return db.prepare('SELECT * FROM receipts WHERE id = ?').get(receiptId) as Receipt;
        })();

        res.json(result);
    } catch (e: any) {
        res.status(500).json({ message: `Receipt update failed: ${e.message}` });
    }
});

router.get('/receipts/:id', isAuthenticated, (req, res) => {
    try {
        const receipt = db.prepare('SELECT * FROM receipts WHERE id = ?').get(req.params.id) as Receipt;
        if (!receipt) return res.status(404).json({ message: "Receipt not found" });

        const user = (req.session as any).user as User;
        if (user.role === 'CLIENT') {
            if (receipt.created_by_user_id !== user.id && receipt.acting_as_client_id !== user.id) {
                return res.status(403).json({ message: "Forbidden: You do not have permission to view this receipt." });
            }
        } else if (user.role === 'GENERAL_EMPLOYEE') {
            if (receipt.branch_id !== user.branchId) {
                return res.status(403).json({ message: "Forbidden: You do not have permission to view receipts from other branches." });
            }
        }

        const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(receipt.customer_id) as Customer;
        const items = db.prepare('SELECT * FROM receipt_items WHERE receipt_id = ?').all(req.params.id) as any[];
        
        let targetClientId = -1;
        if (receipt.acting_as_client_id) {
            targetClientId = receipt.acting_as_client_id;
        } else {
            const creator = db.prepare('SELECT role FROM users WHERE id = ?').get(receipt.created_by_user_id) as { role: string } | undefined;
            if (creator && creator.role === 'CLIENT') {
                targetClientId = receipt.created_by_user_id;
            }
        }

        let enrichedItems = items;
        if (targetClientId !== -1) {
            const clientAccess = db.prepare('SELECT package_list_id FROM user_package_list_access WHERE user_id = ?').all(targetClientId) as { package_list_id: number }[];
            const listIds = clientAccess.map(row => row.package_list_id);
            enrichedItems = items.map(item => {
                let b2b_price = item.b2b_price;
                if ((b2b_price === undefined || b2b_price === null || b2b_price === 0) && listIds.length > 0) {
                    const itemPkgListId = item.package_list_id;
                    if (itemPkgListId && listIds.includes(itemPkgListId)) {
                        const pkg = db.prepare(`SELECT b2b_price FROM packages WHERE package_list_id = ? AND name = ?`).get(itemPkgListId, item.package_name) as Package | undefined;
                        if (pkg) b2b_price = pkg.b2b_price;
                    } else if (!itemPkgListId) {
                        const pkg = db.prepare(`SELECT b2b_price FROM packages WHERE package_list_id IN (${listIds.join(',')}) AND name = ?`).get(item.package_name) as Package | undefined;
                        if (pkg) b2b_price = pkg.b2b_price;
                    }
                }
                return {
                    ...item,
                    b2b_price: b2b_price || 0
                };
            });
        }

        // Resolve lab information and package_list_id from items
        let labInfo: { lab_id: number; lab_name: string } | undefined = undefined;
        const firstItemWithList = items.find(i => i.package_list_id);
        if (firstItemWithList?.selected_lab_id) {
            labInfo = db.prepare('SELECT id as lab_id,name as lab_name FROM labs WHERE id=?').get(firstItemWithList.selected_lab_id) as any;
        } else if (firstItemWithList) {
            labInfo = db.prepare(`
                SELECT l.id as lab_id, l.name as lab_name
                FROM labs l
                JOIN lab_package_lists lpl ON l.id = lpl.lab_id
                WHERE lpl.package_list_id = ?
                LIMIT 1
            `).get(firstItemWithList.package_list_id) as { lab_id: number; lab_name: string } | undefined;
        }

        // Calculate per-item mother cost and margin using unified resolver
        enrichedItems = enrichedItems.map(item => {
            if (item.custom_code) return {...item,code_name:item.custom_code,margin:item.mrp*(1-item.discount_percentage/100)-item.mother_cost};
            const res = resolveItemMotherCost(item, receipt);
            const effectiveMotherCost = (typeof item.mother_cost === 'number' && item.mother_cost > 0)
                ? item.mother_cost
                : res.mother_cost;

            let codeName = res.code_name;
            if (item.package_list_id) {
                const ownCodeRow = db.prepare(
                    "SELECT code_name FROM packages WHERE package_list_id = ? AND UPPER(TRIM(name)) = UPPER(TRIM(?)) AND code_name IS NOT NULL AND code_name != '' LIMIT 1"
                ).get(item.package_list_id, item.package_name) as { code_name?: string } | undefined;
                if (ownCodeRow?.code_name) {
                    codeName = ownCodeRow.code_name.trim().toUpperCase();
                }
            }

            const effectiveRevenue = (item.b2b_price !== undefined && item.b2b_price > 0) ? item.b2b_price : (item.mrp || 0);
            const margin = effectiveRevenue - effectiveMotherCost;

            return {
                ...item,
                code_name: codeName,
                mother_cost: effectiveMotherCost,
                margin
            };
        });

        let actingAsClientUser: any = null;
        if (receipt.acting_as_client_id) {
            actingAsClientUser = db.prepare('SELECT id, username, alias, role FROM users WHERE id = ?').get(receipt.acting_as_client_id);
        } else {
            const creator = db.prepare('SELECT id, username, alias, role FROM users WHERE id = ?').get(receipt.created_by_user_id) as any;
            if (creator && creator.role === 'CLIENT') {
                actingAsClientUser = creator;
            }
        }

        let packageListId = firstItemWithList?.package_list_id || null;
        if (!labInfo && targetClientId !== -1) {
            const clientAccess = db.prepare(`
                SELECT pl.id as package_list_id, l.id as lab_id, l.name as lab_name
                FROM user_package_list_access ula
                JOIN package_lists pl ON pl.id = ula.package_list_id
                JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id
                JOIN labs l ON l.id = lpl.lab_id
                WHERE ula.user_id = ?
                LIMIT 1
            `).get(targetClientId) as any;
            if (clientAccess) {
                labInfo = { lab_id: clientAccess.lab_id, lab_name: clientAccess.lab_name };
                packageListId = clientAccess.package_list_id;
            }
        }

        let client_name = '';
        if (actingAsClientUser) {
            client_name = actingAsClientUser.alias || actingAsClientUser.username;
        } else {
            const creator = db.prepare('SELECT alias, username FROM users WHERE id = ?').get(receipt.created_by_user_id) as any;
            if (creator) client_name = creator.alias || creator.username;
        }

        const enrichedReceipt = {
            ...receipt,
            generated_by: db.prepare('SELECT username FROM users WHERE id=?').pluck().get(receipt.created_by_user_id),
            display_doc_id: `RCPT-${String(receipt.id).padStart(6, '0')}`,
            client_name,
            lab_id: labInfo?.lab_id || null,
            lab_name: labInfo?.lab_name || null,
            package_list_id: packageListId,
            acting_as_client: actingAsClientUser
        };

        const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(receipt.branch_id) as Branch;
        res.json({ receipt: enrichedReceipt, customer, items: enrichedItems, branch });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/customers/search', isAuthenticated, (req, res) => {
    const q = req.query.q as string;
    try {
        const searchTerm = `%${q}%`;
        const idSearch = `CUST-${'0'.repeat(Math.max(0, 10 - q.length))}${q}`;
        res.json(db.prepare(`SELECT * FROM customers WHERE is_deleted = 0 AND (name LIKE ? OR mobile LIKE ? OR 'CUST-' || printf('%010d', id) LIKE ?) LIMIT 10`).all(searchTerm, searchTerm, idSearch));
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/package-lists/for-lab/:labId', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    const actingAsId = req.headers['x-acting-as-client-id'];
    const effectiveUserId = (actingAsId && (user.role === 'ADMIN' || user.master_data_entry)) ? parseInt(actingAsId as string) : user.id;
    const isActuallyActingAs = !!(actingAsId && (user.role === 'ADMIN' || user.master_data_entry));

    try {
        const query = (user.role === 'ADMIN' && !isActuallyActingAs)
            ? `SELECT pl.* FROM package_lists pl JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id WHERE lpl.lab_id = ?`
            : `SELECT pl.* FROM package_lists pl JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id JOIN user_package_list_access ula ON pl.id = ula.package_list_id WHERE lpl.lab_id = ? AND ula.user_id = ?`;
        const params = (user.role === 'ADMIN' && !isActuallyActingAs) ? [req.params.labId] : [req.params.labId, effectiveUserId];
        res.json(db.prepare(query).all(params));
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/packages/for-list/:listId', isAuthenticated, (req, res) => {
    try {
        res.json(db.prepare('SELECT * FROM packages WHERE package_list_id = ? ORDER BY name ASC').all(req.params.listId));
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/transactions', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'CLIENT') return res.status(403).json({ message: "Forbidden" });
    try {
        const txs = db.prepare(`SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC`).all(user.id) as Transaction[];
        const enrichedTxs = txs.map(tx => {
            if (tx.type === 'RECEIPT_DEDUCTION' && tx.receipt_id) {
                const receipt = db.prepare(`SELECT r.customer_id, r.b2b_cost, r.total_mrp, c.name as customer_name FROM receipts r JOIN customers c ON c.id = r.customer_id WHERE r.id = ?`).get(tx.receipt_id) as any;
                const clientAccess = db.prepare('SELECT package_list_id FROM user_package_list_access WHERE user_id = ?').all(user.id) as { package_list_id: number }[];
                const listIds = clientAccess.map(row => row.package_list_id);
                const items = db.prepare(`SELECT package_name, mrp, package_list_id, b2b_price FROM receipt_items WHERE receipt_id = ?`).all(tx.receipt_id) as any[];
                let total_profit = 0;
                const itemsWithB2B = items.map(item => {
                    let b2b_price = item.b2b_price;
                    if ((b2b_price === undefined || b2b_price === null || b2b_price === 0) && listIds.length > 0) {
                        const itemPkgListId = item.package_list_id;
                        if (itemPkgListId && listIds.includes(itemPkgListId)) {
                            const pkg = db.prepare(`SELECT b2b_price FROM packages WHERE package_list_id = ? AND name = ?`).get(itemPkgListId, item.package_name) as Package | undefined;
                            if (pkg) b2b_price = pkg.b2b_price;
                        } else if (!itemPkgListId) {
                            const pkg = db.prepare(`SELECT b2b_price FROM packages WHERE package_list_id IN (${listIds.join(',')}) AND name = ?`).get(item.package_name) as Package | undefined;
                            if (pkg) b2b_price = pkg.b2b_price;
                        }
                    }
                    b2b_price = b2b_price || 0;
                    total_profit += (item.mrp || 0) - b2b_price;
                    return { name: item.package_name, mrp: item.mrp, b2b_price };
                });
                const reports = receipt?.customer_id
                    ? db.prepare(`SELECT id, category, uploaded_at, is_read FROM lab_reports WHERE customer_id = ? ORDER BY id DESC`).all(receipt.customer_id) as any[]
                    : [];
                return { ...tx, items: itemsWithB2B, customer_id: receipt?.customer_id, customer_name: receipt?.customer_name, mrp: receipt?.total_mrp, total_profit, reports };
            }
            return tx;
        });
        res.json(enrichedTxs);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/data-entry/receipts', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'ADMIN' && user.role !== 'DATA_ENTRY') {
        return res.status(403).json({ message: "Forbidden: Data Entry Portal access required." });
    }
    try {
        const dateFilter = req.query.date as string; // Expects "DD/MM/YYYY" or "YYYY-MM-DD"
        
        let query = `
            SELECT r.id, r.customer_id, r.branch_id, r.created_at, r.referred_by, r.notes, r.patient_notes, r.num_tests, r.total_mrp, r.created_by_user_id, r.acting_as_client_id, r.data_entry_done,
                   c.prefix, c.name as customer_name, c.mobile, c.email, c.dob, c.age_years, c.age_months, c.age_days, c.gender,
                   u.alias as user_alias, u.username as username,
                   cl.alias as client_alias, cl.username as client_username
            FROM receipts r
            JOIN customers c ON c.id = r.customer_id
            JOIN users u ON u.id = r.created_by_user_id
            LEFT JOIN users cl ON r.acting_as_client_id = cl.id
        `;
        const params: any[] = [];
        if (dateFilter) {
            query += ` WHERE r.created_at LIKE ?`;
            params.push(`${dateFilter}%`);
        }
        query += ` ORDER BY r.id DESC`;
        
        const receipts = db.prepare(query).all(params) as any[];
        
        // Enrich with items (only names, no pricing) and resolve lab details first so legacy NULL-list codes stay scoped to the resolved lab
        const enriched = receipts.map(r => {
            const display_doc_id = `RCPT-${String(r.id).padStart(6, '0')}`;
            const display_date = r.created_at;
            const display_customer_id = `CUST-${String(r.customer_id).padStart(6, '0')}`;

            // Resolve Associated Lab Info dynamically using 3-step prioritized query (preferring active labs & Apollo over deleted/other labs)
            let labInfo = db.prepare(`
                SELECT DISTINCT l.id as lab_id, l.name as lab_name
                FROM receipt_items ri
                LEFT JOIN lab_package_lists lpl ON ri.selected_lab_id IS NULL AND lpl.package_list_id = ri.package_list_id
                JOIN labs l ON l.id = COALESCE(ri.selected_lab_id,lpl.lab_id)
                WHERE ri.receipt_id = ? AND ri.package_list_id IS NOT NULL
                ORDER BY l.is_deleted ASC, l.id DESC
                LIMIT 1
            `).get(r.id) as { lab_id: number; lab_name: string } | undefined;

            if (!labInfo) {
                labInfo = db.prepare(`
                    SELECT DISTINCT l.id as lab_id, l.name as lab_name
                    FROM labs l
                    JOIN lab_package_lists lpl ON l.id = lpl.lab_id
                    JOIN package_lists pl ON lpl.package_list_id = pl.id
                    JOIN user_package_list_access upla ON pl.id = upla.package_list_id
                    JOIN packages p ON pl.id = p.package_list_id
                    JOIN receipt_items ri ON p.name = ri.package_name
                    WHERE ri.receipt_id = ? AND upla.user_id = COALESCE(?, ?)
                    ORDER BY l.is_deleted ASC, CASE WHEN UPPER(l.name) LIKE '%APOLLO%' THEN 0 ELSE 1 END ASC, l.id DESC
                    LIMIT 1
                `).get(r.id, r.acting_as_client_id, r.created_by_user_id) as { lab_id: number; lab_name: string } | undefined;
            }

            if (!labInfo) {
                labInfo = db.prepare(`
                    SELECT DISTINCT l.id as lab_id, l.name as lab_name
                    FROM labs l
                    JOIN lab_package_lists lpl ON l.id = lpl.lab_id
                    JOIN package_lists pl ON lpl.package_list_id = pl.id
                    JOIN packages p ON pl.id = p.package_list_id
                    JOIN receipt_items ri ON p.name = ri.package_name
                    WHERE ri.receipt_id = ?
                    ORDER BY l.is_deleted ASC, CASE WHEN UPPER(l.name) LIKE '%APOLLO%' THEN 0 ELSE 1 END ASC, l.id DESC
                    LIMIT 1
                `).get(r.id) as { lab_id: number; lab_name: string } | undefined;
            }

            const resolvedLabId = labInfo?.lab_id || null;
            const items = db.prepare(`
                SELECT ri.package_name, COALESCE(ri.custom_code,MAX(p.code_name)) as code_name
                FROM receipt_items ri
                LEFT JOIN packages p ON UPPER(TRIM(ri.package_name)) = UPPER(TRIM(p.name)) AND (
                    ri.package_list_id = p.package_list_id OR 
                    (ri.package_list_id IS NULL AND p.package_list_id IN (
                        SELECT lpl.package_list_id 
                        FROM lab_package_lists lpl
                        LEFT JOIN user_package_list_access upla ON lpl.package_list_id = upla.package_list_id AND upla.user_id = COALESCE(?, ?)
                        WHERE (? IS NULL OR lpl.lab_id = ?)
                          AND (upla.user_id IS NOT NULL OR ? IS NOT NULL)
                    ))
                )
                WHERE ri.receipt_id = ?
                GROUP BY ri.package_name,ri.custom_code
            `).all(r.acting_as_client_id, r.created_by_user_id, resolvedLabId, resolvedLabId, resolvedLabId, r.id) as any[];

            let creator = r.user_alias || r.username;
            let client_name = r.client_alias || r.client_username;
            if (r.acting_as_client_id) {
                const clientName = r.client_alias || r.client_username;
                creator = `${clientName} [M.ENTRY BY - ${creator}]`;
            } else if (!client_name) {
                client_name = r.user_alias || r.username;
            }

            return {
                ...r,
                display_doc_id,
                display_date,
                display_customer_id,
                client_name: client_name || creator,
                items,
                lab_id: labInfo?.lab_id || null,
                lab_name: labInfo?.lab_name || 'N/A',
                created_by_user: creator
            };
        });
        res.json(enriched);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.put('/receipts/:id/data-entry', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'ADMIN' && user.role !== 'DATA_ENTRY') {
        return res.status(403).json({ message: "Forbidden: Data Entry Portal access required." });
    }
    const receiptId = parseInt(req.params.id, 10);
    const { isDone } = req.body;
    
    if (isNaN(receiptId)) {
        return res.status(400).json({ message: "Invalid receipt ID." });
    }
    
    try {
        const receipt = db.prepare('SELECT * FROM receipts WHERE id = ?').get(receiptId) as Receipt;
        if (!receipt) {
            return res.status(404).json({ message: "Receipt not found." });
        }
        
        // Reverting (isDone = false) can only be done by Admin
        if (!isDone && user.role !== 'ADMIN') {
            return res.status(403).json({ message: "Only administrators can mark a completed receipt as incomplete." });
        }
        
        db.prepare('UPDATE receipts SET data_entry_done = ? WHERE id = ?').run(isDone ? 1 : 0, receiptId);
        res.status(204).end();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/client/analysis', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'CLIENT') {
        return res.status(403).json({ message: "Forbidden: B2B Client role required." });
    }
    try {
        const clientId = user.id;

        const userObj = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(clientId) as { wallet_balance: number };

        const now = new Date();
        const istNow = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));

        const formatDateIST = (d: Date) => {
            const day = String(d.getDate()).padStart(2, '0');
            const month = String(d.getMonth() + 1).padStart(2, '0');
            const year = d.getFullYear();
            return `${day}/${month}/${year}`;
        };

        const todayStr = formatDateIST(istNow);

        const yestDate = new Date(istNow);
        yestDate.setDate(yestDate.getDate() - 1);
        const yesterdayStr = formatDateIST(yestDate);

        const dayBeforeDate = new Date(istNow);
        dayBeforeDate.setDate(dayBeforeDate.getDate() - 2);
        const dayBeforeStr = formatDateIST(dayBeforeDate);

        const currentMonthStr = `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, '0')}`;
        const lastMonthDate = new Date(istNow.getFullYear(), istNow.getMonth() - 1, 1);
        const lastMonthStr = `${lastMonthDate.getFullYear()}-${String(lastMonthDate.getMonth() + 1).padStart(2, '0')}`;

        // A receipt can have several deductions after edits. Only legacy receipts need the ledger fallback.
        const receiptSpend = `COALESCE(r.b2b_cost, (SELECT SUM(t.amount_deducted)
            FROM transactions t WHERE t.receipt_id=r.id AND t.user_id=COALESCE(r.acting_as_client_id,r.created_by_user_id)
            AND t.type IN ('RECEIPT_DEDUCTION','ADMIN_CREDIT')), 0)`;
        // 1. Spends, Count, and MRP (Never expose profit to clients)
        const stats = db.prepare(`
            SELECT 
                COUNT(r.id) as total_orders,
                SUM(${receiptSpend}) as total_spend
            FROM receipts r
            WHERE r.acting_as_client_id = ? OR (r.acting_as_client_id IS NULL AND r.created_by_user_id = ?)
        `).get(clientId, clientId) as { total_orders: number; total_spend: number };

        // 1b. Current Month and Last Month stats
        const monthlyStats = db.prepare(`
            SELECT 
                SUM(CASE WHEN (substr(r.created_at, 7, 4) || '-' || substr(r.created_at, 4, 2)) = ? THEN r.total_mrp ELSE 0 END) as current_month_mrp,
                SUM(CASE WHEN (substr(r.created_at, 7, 4) || '-' || substr(r.created_at, 4, 2)) = ? THEN ${receiptSpend} ELSE 0 END) as current_month_b2b,
                SUM(CASE WHEN (substr(r.created_at, 7, 4) || '-' || substr(r.created_at, 4, 2)) = ? THEN 1 ELSE 0 END) as current_month_patients,
                SUM(CASE WHEN (substr(r.created_at, 7, 4) || '-' || substr(r.created_at, 4, 2)) = ? THEN ${receiptSpend} ELSE 0 END) as last_month_b2b
            FROM receipts r
            WHERE r.acting_as_client_id = ? OR (r.acting_as_client_id IS NULL AND r.created_by_user_id = ?)
        `).get(currentMonthStr, currentMonthStr, currentMonthStr, lastMonthStr, clientId, clientId) as {
            current_month_mrp: number;
            current_month_b2b: number;
            current_month_patients: number;
            last_month_b2b: number;
        };

        // Pre-aggregate daily stats map for fast lookups
        const rawDailyRows = db.prepare(`
            SELECT 
                substr(r.created_at, 1, 10) as date_str,
                COUNT(r.id) as count,
                SUM(${receiptSpend}) as spend,
                SUM(COALESCE(r.total_mrp, 0)) as mrp
            FROM receipts r
            WHERE r.acting_as_client_id = ? OR (r.acting_as_client_id IS NULL AND r.created_by_user_id = ?)
            GROUP BY date_str
        `).all(clientId, clientId) as { date_str: string; count: number; spend: number; mrp: number }[];

        const dailyMap = new Map<string, { count: number; spend: number; mrp: number }>();
        rawDailyRows.forEach(row => {
            dailyMap.set(row.date_str, {
                count: row.count || 0,
                spend: row.spend || 0,
                mrp: row.mrp || 0
            });
        });

        const getDailyStats = (dateStr: string) => dailyMap.get(dateStr) || { count: 0, spend: 0, mrp: 0 };

        const todayStats = getDailyStats(todayStr);
        const yesterdayStats = getDailyStats(yesterdayStr);
        const dayBeforeStats = getDailyStats(dayBeforeStr);

        // 2. Continuous monthly volume & Spend Trend (Empty months filled with 0; no profit)
        const rawTrends = db.prepare(`
            SELECT 
                (substr(r.created_at, 7, 4) || '-' || substr(r.created_at, 4, 2)) as month,
                COUNT(r.id) as count,
                SUM(${receiptSpend}) as spend
            FROM receipts r
            WHERE r.acting_as_client_id = ? OR (r.acting_as_client_id IS NULL AND r.created_by_user_id = ?)
            GROUP BY month
        `).all(clientId, clientId) as any[];

        const trendMap: { [month: string]: { count: number; spend: number } } = {};
        rawTrends.forEach(t => {
            trendMap[t.month] = {
                count: t.count || 0,
                spend: t.spend || 0
            };
        });

        const continuousTrend: any[] = [];
        const firstMonth = rawTrends.map(t => t.month).filter(m => /^\d{4}-\d{2}$/.test(m)).sort()[0] || currentMonthStr;
        const historyMonths = (istNow.getFullYear() - Number(firstMonth.slice(0,4))) * 12 +
            istNow.getMonth() + 1 - Number(firstMonth.slice(5));
        for (let i = Math.max(5, historyMonths); i >= 0; i--) {
            const d = new Date(istNow.getFullYear(), istNow.getMonth() - i, 1);
            const mStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            const data = trendMap[mStr] || { count: 0, spend: 0 };
            continuousTrend.push({
                month: mStr,
                count: data.count,
                spend: data.spend
            });
        }

        // 2b. Calendar Month Day 1..31 Volume Trend (This Month vs Last Month)
        const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const curYear = istNow.getFullYear();
        const curMonthIdx = istNow.getMonth();
        const daysInCurMonth = new Date(curYear, curMonthIdx + 1, 0).getDate();

        const lastYear = lastMonthDate.getFullYear();
        const lastMonthIdx = lastMonthDate.getMonth();
        const daysInLastMonth = new Date(lastYear, lastMonthIdx + 1, 0).getDate();

        const dailyTrend: any[] = [];
        const lastMonthDailyTrend: any[] = [];

        for (let day = 1; day <= 31; day++) {
            const curExists = day <= daysInCurMonth;
            const curDateObj = curExists ? new Date(curYear, curMonthIdx, day) : null;
            const curDateStr = curDateObj ? formatDateIST(curDateObj) : '';
            const curStats = curDateStr ? getDailyStats(curDateStr) : { count: 0, spend: 0, mrp: 0 };

            dailyTrend.push({
                day,
                date: curDateStr,
                label: `${day} ${monthNames[curMonthIdx]}`,
                exists: curExists,
                isToday: curExists && day === istNow.getDate(),
                count: curStats.count,
                spend: curStats.spend,
                mrp: curStats.mrp
            });

            const lastExists = day <= daysInLastMonth;
            const lastDateObj = lastExists ? new Date(lastYear, lastMonthIdx, day) : null;
            const lastDateStr = lastDateObj ? formatDateIST(lastDateObj) : '';
            const lastStats = lastDateStr ? getDailyStats(lastDateStr) : { count: 0, spend: 0, mrp: 0 };

            lastMonthDailyTrend.push({
                day,
                date: lastDateStr,
                label: `${day} ${monthNames[lastMonthIdx]}`,
                exists: lastExists,
                count: lastStats.count,
                spend: lastStats.spend,
                mrp: lastStats.mrp
            });
        }

        // 3. Top 5 Ordered Tests
        const topTests = db.prepare(`
            SELECT 
                package_name,
                COUNT(*) as count
            FROM receipt_items
            WHERE receipt_id IN (
                SELECT id FROM receipts 
                WHERE acting_as_client_id = ? OR (acting_as_client_id IS NULL AND created_by_user_id = ?)
            )
            GROUP BY package_name
            ORDER BY count DESC
            LIMIT 5
        `).all(clientId, clientId) as any[];

        res.json({
            stats: {
                total_orders: stats.total_orders || 0,
                total_patients: stats.total_orders || 0,
                total_spend: stats.total_spend || 0,
                wallet_balance: userObj?.wallet_balance || 0,
                current_month_mrp: monthlyStats.current_month_mrp || 0,
                current_month_b2b: monthlyStats.current_month_b2b || 0,
                current_month_patients: monthlyStats.current_month_patients || 0,
                last_month_b2b: monthlyStats.last_month_b2b || 0,
                today: todayStats,
                yesterday: yesterdayStats,
                day_before: dayBeforeStats
            },
            trend: continuousTrend,
            dailyTrend,
            lastMonthDailyTrend,
            currentMonthLabel: `${monthNames[curMonthIdx]} ${curYear}`,
            lastMonthLabel: `${monthNames[lastMonthIdx]} ${lastYear}`,
            topTests
        });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/reports/pending-alarm', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'ADMIN' && user.role !== 'GENERAL_EMPLOYEE' && user.role !== 'DATA_ENTRY') {
        return res.status(403).json({ message: "Forbidden" });
    }
    try {
        // Find all receipts where customer doesn't have an uploaded lab report and alarm is not dismissed
        const pendingReceipts = db.prepare(`
            SELECT r.id, r.created_at, c.name as customer_name, c.id as customer_id
            FROM receipts r
            JOIN customers c ON c.id = r.customer_id
            WHERE r.alarm_done = 0
              AND r.customer_id NOT IN (SELECT customer_id FROM lab_reports WHERE customer_id IS NOT NULL)
        `).all() as any[];

        let warningCount = 0; // Day 2 (24h - 48h)
        let alarmCount = 0;   // Day 3+ (> 48h)
        const criticalList: any[] = [];

        // Parse now
        const now = new Date();

        pendingReceipts.forEach(r => {
            try {
                const datePart = r.created_at.split(' | ')[0]; // "DD/MM/YYYY"
                const [d, m, y] = datePart.split('/').map(Number);
                const createdDate = new Date(y, m - 1, d);
                
                const msDiff = now.getTime() - createdDate.getTime();
                const daysDiff = Math.floor(msDiff / (1000 * 3600 * 24));

                if (daysDiff === 1) {
                    warningCount++;
                } else if (daysDiff >= 2) {
                    alarmCount++;
                    criticalList.push({
                        id: r.id,
                        customer_name: r.customer_name,
                        display_doc_id: `RCPT-${String(r.id).padStart(6, '0')}`,
                        days_pending: daysDiff + 1,
                        created_at: r.created_at
                    });
                }
            } catch (err) {
                // Ignore parse errors for corrupt dates
            }
        });

        res.json({
            warningCount,
            alarmCount,
            criticalList: criticalList.slice(0, 5) // Return top 5 longest pending
        });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/reports/dismiss-alarm/:id', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'ADMIN' && user.role !== 'GENERAL_EMPLOYEE' && user.role !== 'DATA_ENTRY') {
        return res.status(403).json({ message: "Forbidden" });
    }
    const receiptId = parseInt(req.params.id);
    try {
        db.prepare('UPDATE receipts SET alarm_done = 1 WHERE id = ?').run(receiptId);
        res.json({ success: true, message: "Alarm marked as done." });
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

export default router;
