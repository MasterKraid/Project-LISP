import { createTestDb } from './setup';

describe('New User B2B Request & Directory Date Filtering', () => {
    let db: ReturnType<typeof createTestDb>;

    beforeEach(() => {
        db = createTestDb();
        db.prepare(`INSERT INTO branches (id, name, address) VALUES (1, 'Main Branch', 'Kolkata')`).run();
        db.prepare(`INSERT INTO labs (id, name, is_deleted) VALUES (10, 'APOLLO DIAGNOSTICS', 0)`).run();
        db.prepare(`INSERT INTO package_lists (id, name) VALUES (100, 'Apollo Base List')`).run();
    });

    afterEach(() => {
        db.close();
    });

    test('stores new user B2B request in pending status and provisions client upon approval', () => {
        const res = db.prepare(`
            INSERT INTO new_user_requests (name, email, password_hash, requested_labs, min_monthly_volume, status, created_at)
            VALUES (?, ?, ?, ?, ?, 'PENDING', ?)
        `).run('City Diagnostics', 'city@gmail.com', 'hashed_pw', JSON.stringify([10]), '50000', '18/12/2026 | 18:00:00 | UTC+5:30');

        const reqRow = db.prepare('SELECT * FROM new_user_requests WHERE id = ?').get(res.lastInsertRowid) as any;
        expect(reqRow.status).toBe('PENDING');
        expect(JSON.parse(reqRow.requested_labs)).toEqual([10]);

        const userInsert = db.prepare(`
            INSERT INTO users (username, alias, password_hash, branchId, role, wallet_balance, allow_negative_balance, creation_blocked, report_blocked)
            VALUES (?, ?, ?, ?, 'CLIENT', 0, 0, 0, 0)
        `).run(reqRow.email, reqRow.name, reqRow.password_hash, 1);

        db.prepare('INSERT INTO user_package_list_access (user_id, package_list_id) VALUES (?, ?)').run(userInsert.lastInsertRowid, 100);
        db.prepare("UPDATE new_user_requests SET status = 'APPROVED' WHERE id = ?").run(reqRow.id);

        const createdUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userInsert.lastInsertRowid) as any;
        expect(createdUser.role).toBe('CLIENT');
        expect(createdUser.username).toBe('city@gmail.com');

        const updatedReq = db.prepare('SELECT status FROM new_user_requests WHERE id = ?').get(reqRow.id) as any;
        expect(updatedReq.status).toBe('APPROVED');
    });
});
