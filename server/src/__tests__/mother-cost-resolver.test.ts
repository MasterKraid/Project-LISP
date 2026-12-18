import { createTestDb } from './setup';
import { resolveItemMotherCost, getReceiptMotherB2BCost } from '../routes/motherCostResolver';

describe('Mother Cost Resolver & Lab Unification', () => {
    let db: ReturnType<typeof createTestDb>;

    beforeEach(() => {
        db = createTestDb();

        // Seed labs and mother ratelist
        db.prepare("INSERT INTO labs (id, name, is_deleted) VALUES (27, 'APOLLO DIAGNOSTICS', 0)").run();
        db.prepare("INSERT INTO package_lists (id, name) VALUES (92, 'APOLLO DIAGNOSTICS Mother Ratelist')").run();
        db.prepare("INSERT INTO lab_package_lists (lab_id, package_list_id) VALUES (27, 92)").run();

        // Seed packages in Mother Ratelist
        db.prepare("INSERT INTO packages (package_list_id, name, code_name, mrp, b2b_price) VALUES (92, 'CBC (COMPLETE BLOOD COUNT)', 'CBC', 300, 120)").run();
        db.prepare("INSERT INTO packages (package_list_id, name, code_name, mrp, b2b_price) VALUES (92, 'LFT (LIVER FUNCTION TEST)', 'LFT', 800, 350)").run();
        db.prepare("INSERT INTO packages (package_list_id, name, code_name, mrp, b2b_price) VALUES (92, 'FASTING BLOOD SUGAR', 'FBS', 100, 40)").run();

        // Seed master packages & aliases
        db.prepare("INSERT INTO master_packages (id, name, code_name, created_at) VALUES (1, 'LFT (LIVER FUNCTION TEST)', 'LFT', '2026-01-01')").run();
        db.prepare("INSERT INTO master_package_aliases (master_package_id, alias_name) VALUES (1, 'LIVER FUNCTION TEST (LFT)')").run();

        // Seed child package list mapped to Lab 27
        db.prepare("INSERT INTO package_lists (id, name) VALUES (72, 'SANJOY SEAL')").run();
        db.prepare("INSERT INTO lab_package_lists (lab_id, package_list_id) VALUES (27, 72)").run();
        db.prepare("INSERT INTO packages (package_list_id, name, code_name, mrp, b2b_price) VALUES (72, 'LIVER FUNCTION TEST (LFT)', 'LFT', 800, 400)").run();
        db.prepare("INSERT INTO packages (package_list_id, name, code_name, mrp, b2b_price) VALUES (72, 'SPECIAL TEST NO MOTHER', null, 500, 250)").run();

        // Seed a customer, user & branch
        db.prepare("INSERT INTO branches (id, name) VALUES (1, 'Main Branch')").run();
        db.prepare("INSERT INTO users (id, username, password_hash, branchId, role) VALUES (1, 'admin', 'hash', 1, 'ADMIN')").run();
        db.prepare("INSERT INTO customers (id, name, mobile, created_by_user_id, created_at, updated_at) VALUES (1, 'TEST CUSTOMER', '9999999999', 1, '2026-11-15', '2026-11-15')").run();
    });

    afterEach(() => {
        db.close();
    });

    test('resolves exact match in mother list', () => {
        const res = resolveItemMotherCost(
            { package_name: 'CBC (COMPLETE BLOOD COUNT)', package_list_id: 72 },
            undefined,
            db
        );
        expect(res.mother_cost).toBe(120);
        expect(res.code_name).toBe('CBC');
    });

    test('resolves test via master package alias to mother list', () => {
        const res = resolveItemMotherCost(
            { package_name: 'LIVER FUNCTION TEST (LFT)', package_list_id: 72 },
            undefined,
            db
        );
        expect(res.mother_cost).toBe(350);
        expect(res.code_name).toBe('LFT');
    });

    test('falls back to child ratelist b2b price when test is not in mother list', () => {
        const res = resolveItemMotherCost(
            { package_name: 'SPECIAL TEST NO MOTHER', package_list_id: 72 },
            undefined,
            db
        );
        expect(res.mother_cost).toBe(250);
    });

    test('computes total mother b2b cost for receipt with multiple items', () => {
        const recRun = db.prepare("INSERT INTO receipts (customer_id, branch_id, created_at, total_mrp, amount_final, amount_received, amount_due, payment_method, num_tests, created_by_user_id, b2b_cost) VALUES (1, 1, '2026-11-15', 1100, 1000, 1000, 0, 'Cash', 2, 1, 520)").run();
        const receiptId = recRun.lastInsertRowid as number;

        db.prepare("INSERT INTO receipt_items (receipt_id, package_name, package_list_id, mrp, discount_percentage, b2b_price) VALUES (?, 'CBC (COMPLETE BLOOD COUNT)', 72, 300, 0, 150)").run(receiptId);
        db.prepare("INSERT INTO receipt_items (receipt_id, package_name, package_list_id, mrp, discount_percentage, b2b_price) VALUES (?, 'LIVER FUNCTION TEST (LFT)', 72, 800, 0, 400)").run(receiptId);

        const totalCost = getReceiptMotherB2BCost(receiptId, db);
        // CBC mother cost is 120, LFT mother cost is 350 -> total 470
        expect(totalCost).toBe(470);
    });

    test('falls back to receipt b2b_cost when package_list_id is null and items not in mother list', () => {
        const recRun = db.prepare("INSERT INTO receipts (customer_id, branch_id, created_at, total_mrp, amount_final, amount_received, amount_due, payment_method, num_tests, created_by_user_id, b2b_cost) VALUES (1, 1, '2026-11-15', 500, 500, 500, 0, 'Cash', 1, 1, 175)").run();
        const receiptId = recRun.lastInsertRowid as number;

        db.prepare("INSERT INTO receipt_items (receipt_id, package_name, package_list_id, mrp, discount_percentage, b2b_price) VALUES (?, 'UNKNOWN OLD TEST', null, 500, 0, 0)").run(receiptId);

        const totalCost = getReceiptMotherB2BCost(receiptId, db);
        expect(totalCost).toBe(175);
    });

    test('active lab mother list strictly takes precedence over deleted lab mother list with same base name when no parent_id is set', () => {
        // Insert a deleted lab with the same base name and lower list ID
        db.prepare("INSERT INTO labs (id, name, is_deleted) VALUES (16, '[DELETED] APOLLO DIAGNOSTICS_1794673219', 1)").run();
        db.prepare("INSERT INTO package_lists (id, name) VALUES (63, '[DELETED] Apollo Diagnostics Mother Ratelist_1794673219')").run();
        db.prepare("INSERT INTO lab_package_lists (lab_id, package_list_id) VALUES (16, 63)").run();

        // In deleted list 63, CBC price is 99
        db.prepare("INSERT INTO packages (package_list_id, name, code_name, mrp, b2b_price) VALUES (63, 'CBC (COMPLETE BLOOD COUNT)', 'CBC', 300, 99)").run();

        // In active list 92, CBC price is 120
        // When resolving an unmapped item, it MUST resolve to active list 92 (120), NOT deleted list 63 (99)
        const res = resolveItemMotherCost(
            { package_name: 'CBC (COMPLETE BLOOD COUNT)' },
            undefined,
            db
        );
        expect(res.mother_cost).toBe(120);
    });

    test('child list with parent_package_list_id maps to its exact parent ID even if the parent lab is deleted', () => {
        // Deleted mother list 63 (CBC = 99)
        db.prepare("INSERT INTO labs (id, name, is_deleted) VALUES (16, '[DELETED] APOLLO DIAGNOSTICS_1794673219', 1)").run();
        db.prepare("INSERT INTO package_lists (id, name) VALUES (63, '[DELETED] Apollo Diagnostics Mother Ratelist_1794673219')").run();
        db.prepare("INSERT INTO packages (package_list_id, name, code_name, mrp, b2b_price) VALUES (63, 'CBC (COMPLETE BLOOD COUNT)', 'CBC', 300, 99)").run();

        // Active mother list 92 (CBC = 120) already exists

        // Child list 80 has parent_package_list_id = 63 (deleted parent)
        db.prepare("INSERT INTO package_lists (id, name, parent_package_list_id) VALUES (80, 'OLD APOLLO CHILD LIST', 63)").run();

        // Child list 81 has parent_package_list_id = 92 (active parent)
        db.prepare("INSERT INTO package_lists (id, name, parent_package_list_id) VALUES (81, 'NEW APOLLO CHILD LIST', 92)").run();

        const resOld = resolveItemMotherCost(
            { package_name: 'CBC (COMPLETE BLOOD COUNT)', package_list_id: 80 },
            undefined,
            db
        );
        expect(resOld.mother_cost).toBe(99); // Resolves to its true parent (63)!

        const resNew = resolveItemMotherCost(
            { package_name: 'CBC (COMPLETE BLOOD COUNT)', package_list_id: 81 },
            undefined,
            db
        );
        expect(resNew.mother_cost).toBe(120); // Resolves to its true parent (92)!
    });

    test('receipt with precomputed mother_b2b_cost snapshot returns stored snapshot directly', () => {
        const recRun = db.prepare("INSERT INTO receipts (customer_id, branch_id, created_at, total_mrp, amount_final, amount_received, amount_due, payment_method, num_tests, created_by_user_id, b2b_cost, mother_b2b_cost) VALUES (1, 1, '2026-11-15', 500, 500, 500, 0, 'Cash', 1, 1, 175, 142.50)").run();
        const receiptId = recRun.lastInsertRowid as number;

        const totalCost = getReceiptMotherB2BCost(receiptId, db);
        expect(totalCost).toBe(142.50);
    });

    test('cross-lab parent_package_list_id guard ignores mismatched lab parent and preserves Apollo code_name & cost', () => {
        db.prepare("INSERT INTO labs (id, name, is_deleted) VALUES (30, 'LUPIN DIAGNOSTICS', 0)").run();
        db.prepare("INSERT INTO package_lists (id, name, parent_package_list_id) VALUES (108, 'LUPIN DIAGNOSTICS Mother Ratelist', NULL)").run();
        db.prepare("INSERT INTO lab_package_lists (lab_id, package_list_id) VALUES (30, 108)").run();

        // Simulate Sanjoy Seal bug: List 72 (assigned to Apollo 27) has poisoned parent_package_list_id = Lupin Mother (108)
        db.prepare("UPDATE package_lists SET parent_package_list_id = 108 WHERE id = 72").run();

        db.prepare("INSERT INTO packages (name, mrp, b2b_price, package_list_id, code_name) VALUES ('PSA', 1000, 354, 92, 'IM0011')").run();
        db.prepare("INSERT INTO packages (name, mrp, b2b_price, package_list_id, code_name) VALUES ('PSA', 800, 200, 108, 'LDIMM1097')").run();
        db.prepare("INSERT INTO packages (name, mrp, b2b_price, package_list_id, code_name) VALUES ('PSA', 1000, 370, 72, 'IM0011')").run();

        const res = resolveItemMotherCost({ package_name: 'PSA', package_list_id: 72, b2b_price: 370, mrp: 1000 }, undefined, db);
        expect(res.mother_cost).toBe(354);
        expect(res.code_name).toBe('IM0011');
    });
});
