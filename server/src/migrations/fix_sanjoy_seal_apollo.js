const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dbPath = path.join(__dirname, '../../data/data.db');
const backupPath = path.join(__dirname, `../../data/data.db.bak_sanjoy_seal_${Date.now()}`);

fs.copyFileSync(dbPath, backupPath);
console.log('Created backup at:', backupPath);

const db = new Database(dbPath);
const { resolveItemMotherCost } = require('../../dist/routes/motherCostResolver');

db.transaction(() => {
    // 1. Fix list #72 (SANJOY SEAL) parent_package_list_id -> 92 (APOLLO DIAGNOSTICS Mother Ratelist)
    const list72 = db.prepare('SELECT id, name, parent_package_list_id FROM package_lists WHERE id = 72').get();
    if (list72) {
        db.prepare('UPDATE package_lists SET parent_package_list_id = 92 WHERE id = 72').run();
        console.log(`Updated list #72 (${list72.name}) parent_package_list_id from ${list72.parent_package_list_id} -> 92`);
    }

    // 2. Remove stale deleted-lab package_lists from user_package_list_access (e.g. #79 [DELETED] LUPIN 2 on user 35)
    const delAccess = db.prepare(`
        DELETE FROM user_package_list_access
        WHERE package_list_id IN (
            SELECT lpl.package_list_id
            FROM lab_package_lists lpl
            JOIN labs l ON l.id = lpl.lab_id
            WHERE l.is_deleted = 1
        )
    `).run();
    console.log(`Removed ${delAccess.changes} stale deleted-lab entries from user_package_list_access.`);

    // 3. Re-resolve mother_cost for all receipt_items on list #72 and recompute receipts.mother_b2b_cost
    const affectedReceipts = db.prepare(`
        SELECT DISTINCT r.id, r.b2b_cost, r.total_mrp, r.amount_final
        FROM receipts r
        JOIN receipt_items ri ON r.id = ri.receipt_id
        WHERE ri.package_list_id = 72
    `).all();

    const getItems = db.prepare('SELECT id, package_name, package_list_id, b2b_price, mrp FROM receipt_items WHERE receipt_id = ?');
    const updateItemMother = db.prepare('UPDATE receipt_items SET mother_cost = ? WHERE id = ?');
    const updateReceiptMother = db.prepare('UPDATE receipts SET mother_b2b_cost = ? WHERE id = ?');

    let updatedItems = 0;
    let updatedReceipts = 0;

    for (const r of affectedReceipts) {
        const items = getItems.all(r.id);
        let totalMother = 0;
        for (const item of items) {
            const res = resolveItemMotherCost(item, r, db);
            updateItemMother.run(res.mother_cost, item.id);
            totalMother += res.mother_cost;
            updatedItems++;
        }
        if (totalMother === 0 && r.b2b_cost && r.b2b_cost > 0) {
            totalMother = r.b2b_cost;
        }
        updateReceiptMother.run(totalMother, r.id);
        updatedReceipts++;
    }
    console.log(`Re-resolved mother_cost for ${updatedItems} items across ${updatedReceipts} receipts using list #72.`);
})();

db.close();
console.log('Sanjoy Seal Apollo migration completed successfully.');
