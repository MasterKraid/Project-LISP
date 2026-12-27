import { createTestDb } from './setup';
import { isClientCreationAllowed, isClientReportBlocked, canClientProceedWithCreation, syncUserCodeLocks } from '../routes/shared';

describe('Code Block & Granular Hours Lock (Creation Block + Report Block)', () => {
    let db: ReturnType<typeof createTestDb>;

    beforeEach(() => {
        db = createTestDb();
        db.prepare(`INSERT INTO branches (id, name, address) VALUES (1, 'Main', 'Kolkata')`).run();
        db.prepare(`
            INSERT INTO users (id, username, password_hash, branchId, role, wallet_balance, allow_negative_balance, creation_blocked, report_blocked)
            VALUES (501, 'code_lock_client', 'hash', 1, 'CLIENT', 100.00, 0, 0, 0)
        `).run();
    });

    afterEach(() => {
        db.close();
    });

    test('auto-enables both Creation Block and Report Block when wallet drops to <= -1', () => {
        db.prepare('UPDATE users SET wallet_balance = -1.00 WHERE id = 501').run();
        syncUserCodeLocks(db, 501, 100);

        const client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(client.creation_blocked).toBe(1);
        expect(client.report_blocked).toBe(1);
        expect(isClientCreationAllowed(client)).toBe(false);
        expect(isClientReportBlocked(client)).toBe(true);
    });

    test('locks even for a fractional due', () => {
        db.prepare('UPDATE users SET wallet_balance = -0.50 WHERE id = 501').run();
        syncUserCodeLocks(db, 501, 100);

        const client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(client.creation_blocked).toBe(1);
        expect(client.report_blocked).toBe(1);
        expect(isClientReportBlocked(client)).toBe(true);
    });

    test('manual blocks and infinite unlocks survive settlement and future debits', () => {
        db.exec("UPDATE users SET manual_creation_block=1, report_unblocked_until='INFINITE' WHERE id=501");
        for (const balance of [-1, 0, 100, -50]) {
            db.prepare('UPDATE users SET wallet_balance=? WHERE id=501').run(balance);
            syncUserCodeLocks(db, 501);
            const client = db.prepare('SELECT * FROM users WHERE id=501').get();
            expect(canClientProceedWithCreation(client, 10)).toBe(false);
            expect(isClientReportBlocked(client)).toBe(false);
        }
    });

    test('auto-disables Code Block and keeps timers when balance becomes positive', () => {
        const future = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
        db.prepare(`
            UPDATE users
            SET wallet_balance = -50, creation_blocked = 1, report_blocked = 0, report_unblocked_until = ?
            WHERE id = 501
        `).run(future);

        // Credit client positive
        db.prepare('UPDATE users SET wallet_balance = 250 WHERE id = 501').run();
        syncUserCodeLocks(db, 501, -50);

        const client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(client.creation_blocked).toBe(0);
        expect(client.report_blocked).toBe(0);
        expect(client.creation_unblocked_until).toBeNull();
        expect(client.report_unblocked_until).toBe(future);
        expect(isClientReportBlocked(client)).toBe(false);
    });

    test('supports granular hours-only unlock for Report Block while Creation Block stays active', () => {
        const future12h = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
        db.prepare(`
            UPDATE users
            SET wallet_balance = -200, creation_blocked = 1, report_blocked = 0, report_unblocked_until = ?
            WHERE id = 501
        `).run(future12h);
        syncUserCodeLocks(db, 501, -200);

        const client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(client.creation_blocked).toBe(1);
        expect(client.report_blocked).toBe(0);
        expect(isClientCreationAllowed(client)).toBe(false);
        expect(isClientReportBlocked(client)).toBe(false);
    });

    test('re-locks automatically once hours-based override expires while balance <= -1', () => {
        const expired = new Date(Date.now() - 60 * 1000).toISOString();
        db.prepare(`
            UPDATE users
            SET wallet_balance = -200, creation_blocked = 0, creation_unblocked_until = ?, report_blocked = 0, report_unblocked_until = ?
            WHERE id = 501
        `).run(expired, expired);

        syncUserCodeLocks(db, 501, -200);

        const client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(client.creation_blocked).toBe(1);
        expect(client.report_blocked).toBe(1);
        expect(isClientCreationAllowed(client)).toBe(false);
        expect(isClientReportBlocked(client)).toBe(true);
    });

    test('INFINITE hours override remains unblocked even when balance <= -1', () => {
        db.prepare(`
            UPDATE users
            SET wallet_balance = -500, creation_blocked = 0, creation_unblocked_until = 'INFINITE', report_blocked = 0, report_unblocked_until = 'INFINITE'
            WHERE id = 501
        `).run();
        syncUserCodeLocks(db, 501, -500);

        const client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(client.creation_blocked).toBe(0);
        expect(client.report_blocked).toBe(0);
        expect(isClientCreationAllowed(client)).toBe(true);
        expect(isClientReportBlocked(client)).toBe(false);
    });

    test('enforces manual Creation Block and RPT View Block even when balance is positive or zero', () => {
        db.prepare(`
            UPDATE users
            SET wallet_balance = 500, creation_blocked = 1, report_blocked = 1
            WHERE id = 501
        `).run();
        const client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(canClientProceedWithCreation(client, 100)).toBe(false);
        expect(isClientReportBlocked(client)).toBe(true);
    });

    test('allows low strictly-positive balance (e.g. ₹1) to create a receipt, then enables Code Block afterwards, while allowing ₹0', () => {
        db.prepare(`
            UPDATE users
            SET wallet_balance = 1, creation_blocked = 0, report_blocked = 0, creation_unblocked_until = NULL, report_unblocked_until = NULL
            WHERE id = 501
        `).run();
        let client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(canClientProceedWithCreation(client, 500)).toBe(true);
        expect(isClientReportBlocked(client)).toBe(false);

        // Receipt deduction pushes balance to -499 -> Code Block engages AFTER deduction
        db.prepare('UPDATE users SET wallet_balance = wallet_balance - 500 WHERE id = 501').run();
        syncUserCodeLocks(db, 501, 1);

        client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(client.wallet_balance).toBe(-499);
        expect(client.creation_blocked).toBe(1);
        expect(client.report_blocked).toBe(1);
        expect(canClientProceedWithCreation(client, 100)).toBe(false);
        expect(isClientReportBlocked(client)).toBe(true);

        db.prepare('UPDATE users SET wallet_balance = 0 WHERE id = 501').run();
        syncUserCodeLocks(db, 501);
        client = db.prepare('SELECT * FROM users WHERE id = 501').get() as any;
        expect(canClientProceedWithCreation(client, 100)).toBe(true);
        expect(isClientReportBlocked(client)).toBe(false);
    });
});
