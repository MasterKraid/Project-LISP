const Database = require('better-sqlite3');
const path = require('path');

const dbPath = path.join(__dirname, '../../data/data.db');
const db = new Database(dbPath);

console.log('Running Apollo Unification Migration on:', dbPath);

db.transaction(() => {
    // 1. Ensure Lab 27 is active and uppercase
    db.prepare("UPDATE labs SET name = 'APOLLO DIAGNOSTICS', is_deleted = 0 WHERE id = 27").run();

    // 2. Re-map Apollo child package lists to Lab ID 27
    const apolloChildLists = [40, 41, 44, 50, 51, 59, 69, 72, 73, 74, 75, 82, 89, 90, 92, 95, 96, 97, 98, 99, 100, 103];
    const insertMapping = db.prepare('INSERT OR IGNORE INTO lab_package_lists (lab_id, package_list_id) VALUES (?, ?)');
    
    for (const listId of apolloChildLists) {
        // Ensure list exists before mapping
        const listExists = db.prepare('SELECT id FROM package_lists WHERE id = ?').get(listId);
        if (listExists) {
            insertMapping.run(27, listId);
        }
    }
    console.log('Mapped Apollo child package lists to Lab 27.');

    // 3. Populate code_name in master_packages from List 92 and packages table
    const p92Pkgs = db.prepare("SELECT name, code_name FROM packages WHERE package_list_id = 92 AND code_name IS NOT NULL AND code_name != ''").all();
    const updateMasterCode = db.prepare("UPDATE master_packages SET code_name = ? WHERE UPPER(TRIM(name)) = UPPER(TRIM(?)) AND (code_name IS NULL OR code_name = '')");
    let masterCodeUpdated = 0;
    for (const p of p92Pkgs) {
        const res = updateMasterCode.run(p.code_name.trim().toUpperCase(), p.name.trim());
        if (res.changes > 0) masterCodeUpdated += res.changes;
    }
    console.log(`Updated code_name for ${masterCodeUpdated} master_packages from List 92.`);

    // 4. Populate master_package_aliases from List 63 and 77 cross-matches
    const p92ByCode = new Map();
    const masterByName = new Map();
    const allMasters = db.prepare("SELECT id, name, code_name FROM master_packages").all();
    for (const m of allMasters) {
        masterByName.set(m.name.trim().toUpperCase(), m);
        if (m.code_name) p92ByCode.set(m.code_name.trim().toUpperCase(), m);
    }

    const legacyPkgs = db.prepare("SELECT name, code_name FROM packages WHERE package_list_id IN (63, 77) AND code_name IS NOT NULL AND code_name != ''").all();
    const insertAlias = db.prepare('INSERT OR IGNORE INTO master_package_aliases (master_package_id, alias_name) VALUES (?, ?)');
    let aliasCount = 0;

    for (const p of legacyPkgs) {
        const code = p.code_name.trim().toUpperCase();
        const master = p92ByCode.get(code);
        if (master) {
            const aliasName = p.name.trim();
            if (aliasName.toUpperCase() !== master.name.trim().toUpperCase()) {
                const res = insertAlias.run(master.id, aliasName);
                if (res.changes > 0) aliasCount++;
            }
        }
    }
    console.log(`Inserted ${aliasCount} aliases into master_package_aliases.`);

    // 5. Ensure all active labs have uppercase names
    const activeLabs = db.prepare('SELECT id, name FROM labs WHERE is_deleted = 0').all();
    const updateLabName = db.prepare('UPDATE labs SET name = ? WHERE id = ?');
    for (const l of activeLabs) {
        const upper = l.name.trim().toUpperCase();
        if (upper !== l.name) {
            updateLabName.run(upper, l.id);
            console.log(`Normalized active lab ${l.id} to '${upper}'`);
        }
    }

})();

console.log('Apollo Unification Migration finished successfully.');
