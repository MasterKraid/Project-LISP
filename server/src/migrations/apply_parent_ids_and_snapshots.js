const Database = require('better-sqlite3');
const path = require('path');

const dbPath = path.join(__dirname, '../../data/data.db');
const db = new Database(dbPath);

console.log('Running Parent IDs & Immutable Snapshots Migration on:', dbPath);

db.transaction(() => {
    // 1. Add parent_package_list_id to package_lists if missing
    const plCols = db.prepare('PRAGMA table_info(package_lists)').all().map(c => c.name);
    if (!plCols.includes('parent_package_list_id')) {
        console.log('Adding parent_package_list_id column to package_lists...');
        db.prepare('ALTER TABLE package_lists ADD COLUMN parent_package_list_id INTEGER REFERENCES package_lists(id) ON DELETE SET NULL').run();
    }

    // 2. Add mother_b2b_cost to receipts if missing
    const rCols = db.prepare('PRAGMA table_info(receipts)').all().map(c => c.name);
    if (!rCols.includes('mother_b2b_cost')) {
        console.log('Adding mother_b2b_cost column to receipts...');
        db.prepare('ALTER TABLE receipts ADD COLUMN mother_b2b_cost REAL DEFAULT 0').run();
    }

    // 3. Add mother_cost to receipt_items if missing
    const riCols = db.prepare('PRAGMA table_info(receipt_items)').all().map(c => c.name);
    if (!riCols.includes('mother_cost')) {
        console.log('Adding mother_cost column to receipt_items...');
        db.prepare('ALTER TABLE receipt_items ADD COLUMN mother_cost REAL DEFAULT 0').run();
    }

    // 4. Backfill parent_package_list_id for all package lists
    const allLists = db.prepare('SELECT id, name FROM package_lists').all();
    const rootMotherLists = allLists.filter(l => !l.name.includes('from') && (l.name.includes('Mother Ratelist') || l.name.includes('[M]')));

    function findParentId(l) {
        if (!l.name.includes('from') && (l.name.includes('Mother Ratelist') || l.name.endsWith('[M]'))) {
            return null; // A root mother list has no parent
        }
        const match = l.name.match(/from\s+([^)]+)/i);
        if (match) {
            const sourceName = match[1].trim();
            for (const rm of rootMotherLists) {
                const cleanRm = rm.name.replace(/^\[DELETED\]\s*/i, '').replace(/_\d+$/, '').trim();
                if (cleanRm.toUpperCase() === sourceName.toUpperCase() || cleanRm.toUpperCase().includes(sourceName.toUpperCase())) {
                    return rm.id;
                }
            }
            if (sourceName.toUpperCase() === 'METRO') return 92;
            if (sourceName.toUpperCase() === '1%') return 77;
        }
        // Check current lab assignment in lab_package_lists
        const lpl = db.prepare('SELECT lab_id FROM lab_package_lists WHERE package_list_id = ?').get(l.id);
        if (lpl) {
            const ml = db.prepare("SELECT pl.id FROM package_lists pl JOIN lab_package_lists lpl2 ON pl.id = lpl2.package_list_id WHERE lpl2.lab_id = ? AND pl.name NOT LIKE '%from%' AND pl.name LIKE '%Mother Ratelist%'").get(lpl.lab_id);
            if (ml) return ml.id;
        }
        if (/lupin/i.test(l.name)) return 78;
        return 77; // default historical Apollo [M] mother list
    }

    const updateParentStmt = db.prepare('UPDATE package_lists SET parent_package_list_id = ? WHERE id = ?');
    for (const l of allLists) {
        const parentId = findParentId(l);
        updateParentStmt.run(parentId, l.id);
    }
    console.log('Backfilled parent_package_list_id across all package lists.');

    // 5. Backfill receipts.mother_b2b_cost and receipt_items.mother_cost
    const { getReceiptMotherB2BCost, resolveItemMotherCost } = require('../../dist/routes/motherCostResolver');
    const allReceipts = db.prepare('SELECT id, b2b_cost, total_mrp, amount_final FROM receipts').all();
    const updateReceiptMother = db.prepare('UPDATE receipts SET mother_b2b_cost = ? WHERE id = ?');
    const updateItemMother = db.prepare('UPDATE receipt_items SET mother_cost = ? WHERE id = ?');
    const getItems = db.prepare('SELECT id, package_name, package_list_id, b2b_price, mrp FROM receipt_items WHERE receipt_id = ?');

    let updatedReceipts = 0;
    for (const r of allReceipts) {
        const cost = getReceiptMotherB2BCost(r.id);
        updateReceiptMother.run(cost, r.id);
        updatedReceipts++;

        const items = getItems.all(r.id);
        for (const item of items) {
            const res = resolveItemMotherCost(item, r);
            updateItemMother.run(res.mother_cost, item.id);
        }
    }
    console.log(`Backfilled mother_b2b_cost for ${updatedReceipts} receipts and all associated receipt_items.`);
})();

console.log('Migration finished successfully.');
