import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { User } from '../types';

export const getISTDateTimeString = (): string => {
    const now = new Date();
    const istDate = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const day = String(istDate.getDate()).padStart(2, '0');
    const month = String(istDate.getMonth() + 1).padStart(2, '0');
    const year = istDate.getFullYear();
    const hours = String(istDate.getHours()).padStart(2, '0');
    const minutes = String(istDate.getMinutes()).padStart(2, '0');
    const seconds = String(istDate.getSeconds()).padStart(2, '0');
    return `${day}/${month}/${year} | ${hours}:${minutes}:${seconds} | UTC+5:30`;
};

export const isUnblockActive = (until?: string | null): boolean => {
    if (!until) return false;
    if (until === 'INFINITE') return true;
    const d = new Date(until);
    return !isNaN(d.getTime()) && d >= new Date();
};

export const isClientCreationAllowed = (client: any): boolean => {
    if (!client) return false;
    // Check explicit hour-based override first
    if (isUnblockActive(client.creation_unblocked_until)) return true;
    // Legacy allow_negative_balance support (only if not explicitly creation_blocked)
    if (!client.creation_blocked && client.allow_negative_balance) {
        if (!client.negative_balance_allowed_until) return true;
        return isUnblockActive(client.negative_balance_allowed_until);
    }
    return false;
};

export const isClientReportBlocked = (client: any): boolean => {
    if (!client) return false;
    if (isUnblockActive(client.report_unblocked_until)) {
        return false;
    }
    if (client.report_blocked) {
        return true;
    }
    if (typeof client.wallet_balance !== 'number' || client.wallet_balance >= 0) {
        return false;
    }
    // Fallback to legacy allow_negative_balance check when report_blocked wasn't explicitly cleared
    if (client.allow_negative_balance) {
        if (!client.negative_balance_allowed_until) return false;
        if (isUnblockActive(client.negative_balance_allowed_until)) return false;
    }
    return true;
};

export const canClientProceedWithCreation = (client: any, _requiredCost: number): boolean => {
    if (!client) return false;
    // Explicit admin Creation Block blocks receipt creation unless overridden by an active hour timer
    if (client.creation_blocked && !isUnblockActive(client.creation_unblocked_until)) {
        return false;
    }
    return client.wallet_balance >= 0 || isClientCreationAllowed(client);
};

export const syncUserCodeLocks = (dbConn: any, userId: number, _previousBalance?: number): void => {
    const u = dbConn.prepare("SELECT * FROM users WHERE id = ? AND role = 'CLIENT'").get(userId);
    if (!u) return;
    const due = u.wallet_balance < 0;
    const legacy = !u.creation_unblocked_until && u.allow_negative_balance &&
        (!u.negative_balance_allowed_until || isUnblockActive(u.negative_balance_allowed_until));
    const creation = Number(u.manual_creation_block || (due && !legacy && !isUnblockActive(u.creation_unblocked_until)));
    const report = Number(u.manual_report_block || (due && !isUnblockActive(u.report_unblocked_until)));
    if (creation !== u.creation_blocked || report !== u.report_blocked) {
        dbConn.prepare('UPDATE users SET creation_blocked=?, report_blocked=? WHERE id=?')
            .run(creation, report, userId);
    }
};

export const isAuthenticated = (req: Request, res: Response, next: NextFunction) => {
    if ((req.session as any).user) {
        next();
    } else {
        res.status(401).json({ message: "Unauthorized: Please log in." });
    }
};

export const isAdmin = (req: Request, res: Response, next: NextFunction) => {
    const user = (req.session as any).user as User;
    if (user && user.role === 'ADMIN') {
        next();
    } else {
        res.status(403).json({ message: "Forbidden: Administrator access required." });
    }
};

export const isStaffOrAdmin = (req: Request, res: Response, next: NextFunction) => {
    const user = (req.session as any).user as User;
    if (user && (user.role === 'ADMIN' || user.role === 'DATA_ENTRY' || user.role === 'GENERAL_EMPLOYEE')) {
        next();
    } else {
        res.status(403).json({ message: "Forbidden: Staff or Administrator access required." });
    }
};

const uploadDir = path.join(__dirname, '..', '..', 'public', 'lab_reports');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, `report-${uniqueSuffix}${path.extname(file.originalname)}`);
    }
});

export const upload = multer({
    storage,
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (file.mimetype === 'application/pdf' || ext === '.pdf') cb(null, true);
        else cb(new Error('Only PDF files are allowed'));
    },
    limits: { fileSize: 10 * 1024 * 1024 }
});

export const excelUpload = multer({
    storage,
    fileFilter: (req, file, cb) => {
        if (file.originalname.match(/\.(xlsx|xls)$/)) cb(null, true);
        else cb(new Error('Only Excel files are allowed'));
    },
    limits: { fileSize: 50 * 1024 * 1024 }
});
