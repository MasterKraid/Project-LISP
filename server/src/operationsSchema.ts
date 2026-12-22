import Database from 'better-sqlite3';

export function migrateOperations(db: Database.Database) {
  db.transaction(() => {
    function add(table: string, column: string, type: string) {
      const columns = db.pragma(`table_info(${table})`) as { name: string }[];
      if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
    add('branches', 'stock_source', 'INTEGER REFERENCES branches(id)');
    add('users', 'material_access', 'INTEGER NOT NULL DEFAULT 0');
    add('receipt_items', 'custom_code', 'TEXT');
    add('receipt_items', 'selected_lab_id', 'INTEGER');
    add('estimates', 'snapshot', 'TEXT');
    add('estimates', 'status', "TEXT DEFAULT 'Generated'");
    add('estimates', 'valid_until', 'TEXT');
    add('estimates', 'converted_receipt_id', 'INTEGER');
    db.exec(`
          CREATE TABLE IF NOT EXISTS custom_tests (
            id INTEGER PRIMARY KEY, code TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL COLLATE NOCASE,
            mrp REAL NOT NULL, b2b_price REAL NOT NULL, mother_cost REAL NOT NULL, UNIQUE(code,name)
          );
          CREATE TABLE IF NOT EXISTS test_information (
            id INTEGER PRIMARY KEY, code TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL,
            lab TEXT NOT NULL COLLATE NOCASE, details TEXT NOT NULL, UNIQUE(code,lab)
          );
          CREATE TABLE IF NOT EXISTS materials (
            id INTEGER PRIMARY KEY, branch INTEGER NOT NULL REFERENCES branches(id), code TEXT NOT NULL COLLATE NOCASE,
            name TEXT NOT NULL, unit TEXT NOT NULL, price INTEGER NOT NULL, minimum INTEGER NOT NULL,
            quantity INTEGER NOT NULL DEFAULT 0 CHECK(quantity>=0), archived INTEGER DEFAULT 0, UNIQUE(branch,code)
          );
          CREATE TABLE IF NOT EXISTS material_orders (
            id INTEGER PRIMARY KEY, branch INTEGER NOT NULL REFERENCES branches(id), client INTEGER NOT NULL,
            client_name TEXT NOT NULL, status TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, handled_by TEXT
          );
          CREATE TABLE IF NOT EXISTS material_lines (
            order_id INTEGER REFERENCES material_orders(id), item INTEGER REFERENCES materials(id),
            quantity INTEGER NOT NULL CHECK(quantity>0), price INTEGER NOT NULL, code TEXT, name TEXT, unit TEXT,
            PRIMARY KEY(order_id,item)
          );
          CREATE INDEX IF NOT EXISTS material_reservations ON material_lines(item,order_id);
          CREATE TABLE IF NOT EXISTS stock_movements (
            id INTEGER PRIMARY KEY, item INTEGER NOT NULL REFERENCES materials(id), delta INTEGER NOT NULL,
            balance INTEGER NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL, created TEXT NOT NULL
          );
        `);
  })();
}
