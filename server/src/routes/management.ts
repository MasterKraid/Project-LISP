import { Router } from 'express';
import bcrypt from 'bcryptjs';
import path from 'path';
import fs from 'fs';
import ExcelJS from 'exceljs';
import { db } from '../database';
import { User, Lab, Receipt, Estimate, Customer, Branch, PackageList, FormattedCustomer, Document, Transaction, Package, LabReport } from '../types';
import { isAdmin, isAuthenticated, getISTDateTimeString, upload, excelUpload, isStaffOrAdmin, isClientReportBlocked, isUnblockActive, syncUserCodeLocks } from './shared';
import { getReceiptMotherB2BCost } from './motherCostResolver';

const router = Router();

// --- ADMIN-ONLY ROUTES ---

router.get('/users', isAdmin, (req, res) => {
    try {
        const users = db.prepare('SELECT id, username, alias, branchId, role, material_access, master_data_entry FROM users').all() as any[];
        const accesses = db.prepare('SELECT user_id, package_list_id FROM user_package_list_access').all() as any[];
        const accessMap: { [key: number]: number[] } = {};
        accesses.forEach((a: any) => {
            if (!accessMap[a.user_id]) accessMap[a.user_id] = [];
            accessMap[a.user_id].push(a.package_list_id);
        });
        users.forEach((u: any) => {
            u.assigned_list_ids = accessMap[u.id] || [];
        });
        res.json(users);
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});
router.get('/branches', isAdmin, (req, res) => res.json(db.prepare('SELECT * FROM branches').all()));
router.get('/labs', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    let labs: Lab[];
    const actingAsId = req.headers['x-acting-as-client-id'];
    const effectiveUserId = (actingAsId && (user.role === 'ADMIN' || user.master_data_entry)) ? parseInt(actingAsId as string) : user.id;
    const isActuallyActingAs = !!(actingAsId && (user.role === 'ADMIN' || user.master_data_entry));

    try {
        if (user.role === 'ADMIN' && !isActuallyActingAs) {
            labs = db.prepare('SELECT * FROM labs WHERE is_deleted = 0').all() as Lab[];
        } else {
            labs = db.prepare(`
                SELECT DISTINCT l.* 
                FROM labs l 
                JOIN lab_package_lists lpl ON l.id = lpl.lab_id 
                JOIN user_package_list_access upla ON lpl.package_list_id = upla.package_list_id 
                WHERE upla.user_id = ? AND l.is_deleted = 0
            `).all(effectiveUserId) as Lab[];
        }

        labs.forEach(lab => {
            lab.assigned_list_ids = db.prepare('SELECT package_list_id from lab_package_lists WHERE lab_id = ?').all(lab.id).map((r: any) => r.package_list_id);
        });
        res.json(labs);
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});
export function isMotherRatelistName(name: string): boolean {
    if (!name) return false;
    // Cloned/derived lists have provenance tags like "(+13% Markup from ...)" or "(-5% Discount from ...)"
    if (/\(.*?\bfrom\b.*?\)/i.test(name)) return false;
    if (/\([+-]?\d+(?:\.\d+)?%\s*(?:Markup|Discount|PROFIT)/i.test(name)) return false;
    const clean = name.replace(/\s*\([^)]*\)\s*$/g, '').trim();
    return clean.endsWith('Mother Ratelist') || 
           clean.endsWith('Mother Rate List') || 
           /^\[M\]/i.test(clean) || 
           /\[M\]$/i.test(clean);
}

router.get('/package-lists', isAdmin, (req, res) => {
    try {
        const lists = db.prepare(`
            SELECT p.*, 
                (SELECT COUNT(*) FROM packages WHERE package_list_id = p.id) as package_count,
                (SELECT COUNT(*) FROM packages WHERE package_list_id = p.id AND (mrp <= 0 OR b2b_price <= 0 OR b2b_price > mrp)) as unconfigured_pricing_count,
                (SELECT COUNT(*) FROM packages WHERE package_list_id = p.id AND (mrp <= 0 OR b2b_price > mrp)) as critical_pricing_count,
                (SELECT COUNT(*) FROM packages WHERE package_list_id = p.id AND b2b_price <= 0 AND mrp > 0) as missing_b2b_count
            FROM package_lists p
        `).all() as any[];

        // Fetch all master packages
        const masterPackages = db.prepare('SELECT id, name FROM master_packages').all() as any[];

        // Fetch lab-to-list mappings to associate child ratelists with their lab's mother ratelist
        const labAssignments = db.prepare(`
            SELECT lpl.lab_id, lpl.package_list_id, l.name as lab_name 
            FROM lab_package_lists lpl 
            JOIN labs l ON lpl.lab_id = l.id
        `).all() as { lab_id: number; package_list_id: number; lab_name: string }[];

        const labToLists = new Map<number, number[]>();
        const listToLabs = new Map<number, { lab_id: number; lab_name: string }[]>();
        for (const la of labAssignments) {
            if (!labToLists.has(la.lab_id)) labToLists.set(la.lab_id, []);
            labToLists.get(la.lab_id)!.push(la.package_list_id);

            if (!listToLabs.has(la.package_list_id)) listToLabs.set(la.package_list_id, []);
            listToLabs.get(la.package_list_id)!.push({ lab_id: la.lab_id, lab_name: la.lab_name });
        }

        const packagesCache = new Map<number, { name: string; code_name?: string }[]>();
        const getListPackages = (listId: number) => {
            if (!packagesCache.has(listId)) {
                const pkgs = db.prepare('SELECT name, code_name FROM packages WHERE package_list_id = ?').all(listId) as any[];
                packagesCache.set(listId, pkgs);
            }
            return packagesCache.get(listId)!;
        };

        const normalizeTestName = (str: string) => {
            return str
                .toLowerCase()
                .replace(/[^a-z0-9]/g, '')
                .trim();
        };

        const enriched = lists.map(list => {
            const isMother = isMotherRatelistName(list.name);
            let missingMasterPackages: string[] = [];
            let spacingMismatches: { child_test: string; mother_test?: string; reason: string }[] = [];
            let extraTests: { child_test: string }[] = [];
            let motherListName: string | null = null;

            if (isMother && masterPackages.length > 0) {
                // Get all package names and code_names in this list
                const listPackages = getListPackages(list.id);
                const listNamesSet = new Set(listPackages.map(p => p.name.trim().toUpperCase()));
                const listCodesSet = new Set(listPackages.filter(p => p.code_name).map(p => (p.code_name as string).trim().toUpperCase()));

                // For each master package, check if in list
                masterPackages.forEach(mp => {
                    const mpName = mp.name.trim().toUpperCase();
                    if (listNamesSet.has(mpName)) return;

                    // Check aliases
                    const aliases = db.prepare('SELECT alias_name FROM master_package_aliases WHERE master_package_id = ?').all(mp.id) as any[];
                    const hasAlias = aliases.some(a => listNamesSet.has(a.alias_name.trim().toUpperCase()) || listCodesSet.has(a.alias_name.trim().toUpperCase()));
                    if (!hasAlias) {
                        missingMasterPackages.push(mp.name);
                    }
                });
            } else if (!isMother) {
                let motherList: any = null;
                const assignedLabs = listToLabs.get(list.id) || [];
                const assignedLabIds = new Set(assignedLabs.map(al => al.lab_id));

                if (list.parent_package_list_id) {
                    const candidateParent = lists.find(l => l.id === list.parent_package_list_id);
                    if (candidateParent) {
                        const parentLabs = listToLabs.get(candidateParent.id) || [];
                        // Only accept parent_package_list_id if it belongs to the same lab (or neither has a lab assignment)
                        const sameLab = assignedLabIds.size === 0 || parentLabs.length === 0 || parentLabs.some(pl => assignedLabIds.has(pl.lab_id));
                        if (sameLab) {
                            motherList = candidateParent;
                        }
                    }
                }
                if (!motherList) {
                    for (const alab of assignedLabs) {
                        const siblingListIds = labToLists.get(alab.lab_id) || [];
                        motherList = lists.find(l => siblingListIds.includes(l.id) && isMotherRatelistName(l.name));
                        if (motherList && motherList.id !== list.id) break;
                    }
                }
                if (motherList && motherList.id !== list.id) {
                    motherListName = motherList.name;
                    const childPkgs = getListPackages(list.id);
                    const motherPkgs = getListPackages(motherList.id);

                    const motherExactNames = new Set(motherPkgs.map(p => p.name.trim().toUpperCase()));
                    const motherNormMap = new Map<string, string>();
                    for (const mp of motherPkgs) {
                        motherNormMap.set(normalizeTestName(mp.name), mp.name);
                    }

                    for (const cp of childPkgs) {
                        const exactName = cp.name.trim().toUpperCase();
                        if (!motherExactNames.has(exactName)) {
                            const normName = normalizeTestName(cp.name);
                            const similarMotherName = motherNormMap.get(normName);
                            if (similarMotherName) {
                                spacingMismatches.push({
                                    child_test: cp.name,
                                    mother_test: similarMotherName,
                                    reason: `Spacing mismatch with "${similarMotherName}" in Mother Rate`
                                });
                            } else {
                                extraTests.push({
                                    child_test: cp.name
                                });
                            }
                        }
                    }
                }
            }

            const hasCriticalPricing = (list.critical_pricing_count || 0) > 0;
            const hasMissingB2b = (list.missing_b2b_count || 0) > 0;
            const hasMissingMaster = isMother && missingMasterPackages.length > 0;

            return {
                ...list,
                is_mother_ratelist: isMother,
                missing_master_count: missingMasterPackages.length,
                missing_master_packages: missingMasterPackages,
                critical_pricing_count: list.critical_pricing_count || 0,
                missing_b2b_count: list.missing_b2b_count || 0,
                has_red_outline: hasMissingMaster || hasCriticalPricing,
                has_yellow_outline: hasMissingB2b || ((list.unconfigured_pricing_count || 0) > 0 && !hasCriticalPricing),
                spacing_mismatch_count: spacingMismatches.length,
                spacing_mismatches: spacingMismatches,
                has_spacing_mismatch: spacingMismatches.length > 0,
                extra_tests_count: extraTests.length,
                extra_tests: extraTests,
                has_extra_tests: extraTests.length > 0,
                mother_mismatch_count: spacingMismatches.length,
                mother_mismatches: spacingMismatches,
                mother_list_name: motherListName,
                has_mother_mismatch: spacingMismatches.length > 0
            };
        });

        res.json(enriched);
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

// --- MASTER PACKAGES & ALIASES ENDPOINTS ---

router.get('/master-packages', isAuthenticated, (req, res) => {
    try {
        const packages = db.prepare(`
            SELECT mp.id, mp.name, mp.created_at,
                (SELECT COUNT(*) FROM master_package_aliases WHERE master_package_id = mp.id) as alias_count,
                (SELECT GROUP_CONCAT(alias_name, ', ') FROM master_package_aliases WHERE master_package_id = mp.id) as aliases
            FROM master_packages mp
            ORDER BY mp.name ASC
        `).all();
        res.json(packages);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/master-packages', isAdmin, (req, res) => {
    try {
        const { name } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ message: "Package name is required" });
        const cleanName = name.trim().toUpperCase();
        const now = new Date().toISOString();
        const stmt = db.prepare('INSERT INTO master_packages (name, created_at) VALUES (?, ?)');
        const result = stmt.run(cleanName, now);
        res.status(201).json({ id: result.lastInsertRowid, name: cleanName });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/master-packages/bulk-upload', isAdmin, (req, res) => {
    try {
        const { items, mode } = req.body;
        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: "No items provided for upload" });
        }

        const now = new Date().toISOString();
        const uploadMode = mode === 'APPEND' ? 'APPEND' : 'OVERWRITE';

        const runTx = db.transaction(() => {
            if (uploadMode === 'OVERWRITE') {
                db.prepare('DELETE FROM master_package_aliases').run();
                db.prepare('DELETE FROM master_packages').run();
            }

            const insertMaster = db.prepare('INSERT OR IGNORE INTO master_packages (name, created_at) VALUES (?, ?)');
            const selectMaster = db.prepare('SELECT id FROM master_packages WHERE UPPER(name) = UPPER(?)');
            const insertAlias = db.prepare('INSERT OR IGNORE INTO master_package_aliases (master_package_id, alias_name) VALUES (?, ?)');

            let testsAdded = 0;
            let aliasesAdded = 0;

            for (const item of items) {
                const testName = (item.test_name || item.name || '').toString().trim().toUpperCase();
                if (!testName) continue;

                insertMaster.run(testName, now);
                const masterRow = selectMaster.get(testName) as { id: number } | undefined;
                if (!masterRow) continue;
                testsAdded++;

                const aliases = Array.isArray(item.aliases) ? item.aliases : [];
                for (const alias of aliases) {
                    const cleanAlias = (alias || '').toString().trim().toUpperCase();
                    if (cleanAlias && cleanAlias !== testName) {
                        const r = insertAlias.run(masterRow.id, cleanAlias);
                        if (r.changes > 0) aliasesAdded++;
                    }
                }
            }

            return { testsAdded, aliasesAdded };
        });

        const summary = runTx();
        res.json({
            message: `Successfully processed Master Ratelist (${uploadMode}). Added ${summary.testsAdded} tests and ${summary.aliasesAdded} aliases.`,
            ...summary
        });
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.delete('/master-packages/:id', isAdmin, (req, res) => {
    try {
        db.prepare('DELETE FROM master_packages WHERE id = ?').run(req.params.id);
        res.status(204).end();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/master-packages/:id/aliases', isAdmin, (req, res) => {
    try {
        const { alias_name } = req.body;
        if (!alias_name || !alias_name.trim()) return res.status(400).json({ message: "Alias name is required" });
        const cleanAlias = alias_name.trim().toUpperCase();
        const stmt = db.prepare('INSERT OR IGNORE INTO master_package_aliases (master_package_id, alias_name) VALUES (?, ?)');
        stmt.run(req.params.id, cleanAlias);
        res.status(201).json({ message: "Alias linked successfully", alias: cleanAlias });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/package-lists/:id/accept-master-packages', isAdmin, (req, res) => {
    const listId = parseInt(req.params.id, 10);
    const { package_names } = req.body;
    if (!package_names || (Array.isArray(package_names) && package_names.length === 0)) {
        return res.status(400).json({ message: "No package names specified" });
    }
    const names = Array.isArray(package_names) ? package_names : [package_names];
    try {
        const tx = db.transaction(() => {
            const insert = db.prepare('INSERT INTO packages (name, mrp, b2b_price, code_name, package_list_id) VALUES (?, 0, 0, NULL, ?)');
            const selectExisting = db.prepare('SELECT id FROM packages WHERE package_list_id = ? AND UPPER(TRIM(name)) = UPPER(TRIM(?))');
            let inserted = 0;
            names.forEach((rawName: string) => {
                const name = rawName.trim().toUpperCase();
                if (!name) return;
                const existing = selectExisting.get(listId, name);
                if (!existing) {
                    insert.run(name, listId);
                    inserted++;
                }
            });
            return inserted;
        });
        const count = tx();
        res.json({ message: `Successfully inserted ${count} packages into rate list`, count });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

// --- DOCTOR DIRECTORY & MANAGEMENT ---

export function normalizeDoctorKey(name: string): string {
    return name
        .toLowerCase()
        .replace(/^(?:dr|doctor)\.?\s*/i, '')
        .replace(/[^a-z0-9]/gi, '');
}

export function pickCanonicalDoctorName(group: { id: number; name: string; usage_count?: number }[]): string {
    let best = group[0];
    let bestScore = -1;
    for (const d of group) {
        let score = (d.usage_count || 0) * 10;
        const isStandardPrefix = /^DR\.\s+[A-Z0-9]/i.test(d.name);
        const hasDoubleSpace = /\s{2,}/.test(d.name);
        const hasSpaceBeforeDot = /DR\s+\./i.test(d.name);
        const hasNoSpaceAfterDot = /^DR\.[A-Z0-9]/i.test(d.name);

        if (isStandardPrefix && !hasDoubleSpace) score += 50;
        else if (isStandardPrefix) score += 30;
        else if (/^DR\s+[A-Z0-9]/i.test(d.name)) score += 20;

        if (hasDoubleSpace) score -= 25;
        if (hasSpaceBeforeDot) score -= 30;
        if (hasNoSpaceAfterDot) score -= 15;

        if (score > bestScore) {
            bestScore = score;
            best = d;
        }
    }
    const raw = best.name.replace(/^(?:dr|doctor)\.?\s*/i, '').replace(/\s+/g, ' ').trim().toUpperCase();
    return `DR. ${raw}`;
}

router.get('/doctors', isAuthenticated, (req, res) => {
    try {
        const doctors = db.prepare(`
            SELECT 
                d.id, 
                d.name, 
                d.created_at,
                (SELECT COUNT(*) FROM receipts r WHERE UPPER(TRIM(r.referred_by)) = UPPER(TRIM(d.name))) as usage_count
            FROM doctors d
            ORDER BY usage_count DESC, d.name ASC
        `).all();
        res.json(doctors);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/doctors/duplicates', isAuthenticated, (req, res) => {
    try {
        const doctors = db.prepare(`
            SELECT 
                d.id, 
                d.name, 
                d.created_at,
                (SELECT COUNT(*) FROM receipts r WHERE UPPER(TRIM(r.referred_by)) = UPPER(TRIM(d.name))) as usage_count
            FROM doctors d
            ORDER BY d.name ASC
        `).all() as any[];

        const map = new Map<string, any[]>();
        for (const d of doctors) {
            const k = normalizeDoctorKey(d.name);
            if (!map.has(k)) map.set(k, []);
            map.get(k)!.push(d);
        }

        const groups: any[] = [];
        for (const [k, grp] of map.entries()) {
            if (grp.length > 1) {
                const canonicalName = pickCanonicalDoctorName(grp);
                const totalUsage = grp.reduce((acc, doc) => acc + (doc.usage_count || 0), 0);
                groups.push({
                    key: k,
                    canonical_name: canonicalName,
                    total_usage_count: totalUsage,
                    doctors: grp
                });
            }
        }

        groups.sort((a, b) => b.total_usage_count - a.total_usage_count);

        res.json({
            count: groups.length,
            groups
        });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/doctors/merge', isAuthenticated, (req, res) => {
    try {
        const { target_name, doctor_ids } = req.body;
        if (!doctor_ids || !Array.isArray(doctor_ids) || doctor_ids.length < 2) {
            return res.status(400).json({ message: 'At least two doctor IDs are required to merge.' });
        }
        if (!target_name || typeof target_name !== 'string' || !target_name.trim()) {
            return res.status(400).json({ message: 'Target doctor name is required.' });
        }

        const canonicalName = target_name.trim();
        const placeholders = doctor_ids.map(() => '?').join(',');
        const existingDocs = db.prepare(`SELECT * FROM doctors WHERE id IN (${placeholders})`).all(...doctor_ids) as any[];
        if (existingDocs.length < 2) {
            return res.status(400).json({ message: 'Could not find sufficient doctor records for the provided IDs.' });
        }

        const mergeTx = db.transaction(() => {
            let keepDoc = existingDocs.find(d => d.name.toUpperCase() === canonicalName.toUpperCase());
            if (!keepDoc) {
                keepDoc = existingDocs[0];
            }

            const deleteIds = existingDocs.filter(d => d.id !== keepDoc.id).map(d => d.id);
            if (deleteIds.length > 0) {
                const delPlaceholders = deleteIds.map(() => '?').join(',');
                db.prepare(`DELETE FROM doctors WHERE id IN (${delPlaceholders})`).run(...deleteIds);
            }

            if (keepDoc.name !== canonicalName) {
                db.prepare('UPDATE doctors SET name = ? WHERE id = ?').run(canonicalName, keepDoc.id);
            }

            let affectedReceipts = 0;
            for (const doc of existingDocs) {
                const rRes = db.prepare('UPDATE receipts SET referred_by = ? WHERE UPPER(TRIM(referred_by)) = UPPER(TRIM(?))').run(canonicalName, doc.name);
                db.prepare('UPDATE estimates SET referred_by = ? WHERE UPPER(TRIM(referred_by)) = UPPER(TRIM(?))').run(canonicalName, doc.name);
                affectedReceipts += rRes.changes;
            }

            return {
                keep_id: keepDoc.id,
                canonical_name: canonicalName,
                deleted_ids: deleteIds,
                affected_receipts: affectedReceipts
            };
        });

        const result = mergeTx();
        res.json({ message: 'Doctors merged successfully', ...result });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/doctors/merge-duplicates', isAuthenticated, (req, res) => {
    try {
        const doctors = db.prepare(`
            SELECT 
                d.id, 
                d.name, 
                d.created_at,
                (SELECT COUNT(*) FROM receipts r WHERE UPPER(TRIM(r.referred_by)) = UPPER(TRIM(d.name))) as usage_count
            FROM doctors d
            ORDER BY d.name ASC
        `).all() as any[];

        const map = new Map<string, any[]>();
        for (const d of doctors) {
            const k = normalizeDoctorKey(d.name);
            if (!map.has(k)) map.set(k, []);
            map.get(k)!.push(d);
        }

        let mergedGroups = 0;
        let deletedDoctorsCount = 0;
        let updatedReceiptsCount = 0;

        const mergeAllTx = db.transaction(() => {
            for (const [k, grp] of map.entries()) {
                if (grp.length > 1) {
                    const canonicalName = pickCanonicalDoctorName(grp);

                    let keepDoc = grp.find(d => d.name.toUpperCase() === canonicalName.toUpperCase());
                    if (!keepDoc) {
                        keepDoc = grp[0];
                    }

                    const deleteIds = grp.filter(d => d.id !== keepDoc.id).map(d => d.id);
                    if (deleteIds.length > 0) {
                        const delPlaceholders = deleteIds.map(() => '?').join(',');
                        db.prepare(`DELETE FROM doctors WHERE id IN (${delPlaceholders})`).run(...deleteIds);
                        deletedDoctorsCount += deleteIds.length;
                    }

                    if (keepDoc.name !== canonicalName) {
                        db.prepare('UPDATE doctors SET name = ? WHERE id = ?').run(canonicalName, keepDoc.id);
                    }

                    for (const doc of grp) {
                        const rRes = db.prepare('UPDATE receipts SET referred_by = ? WHERE UPPER(TRIM(referred_by)) = UPPER(TRIM(?))').run(canonicalName, doc.name);
                        db.prepare('UPDATE estimates SET referred_by = ? WHERE UPPER(TRIM(referred_by)) = UPPER(TRIM(?))').run(canonicalName, doc.name);
                        updatedReceiptsCount += rRes.changes;
                    }

                    mergedGroups++;
                }
            }
        });

        mergeAllTx();

        res.json({
            message: `Successfully merged ${mergedGroups} duplicate groups. ${deletedDoctorsCount} redundant doctor records removed, and ${updatedReceiptsCount} receipts updated.`,
            merged_groups_count: mergedGroups,
            deleted_doctors_count: deletedDoctorsCount,
            updated_receipts_count: updatedReceiptsCount
        });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/doctors', isAuthenticated, (req, res) => {
    try {
        let { name } = req.body;
        if (!name || typeof name !== 'string' || !name.trim()) {
            return res.status(400).json({ message: 'Doctor name is required.' });
        }
        name = name.trim();
        const existing = db.prepare('SELECT id FROM doctors WHERE UPPER(name) = UPPER(?)').get(name) as any;
        if (existing) {
            return res.status(400).json({ message: 'A doctor with this name already exists.' });
        }
        const result = db.prepare('INSERT INTO doctors (name, created_at) VALUES (?, ?)').run(name, getISTDateTimeString());
        res.status(201).json({ id: result.lastInsertRowid, name, usage_count: 0 });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.put('/doctors/:id', isAuthenticated, (req, res) => {
    try {
        const id = req.params.id;
        let { name, update_receipts } = req.body;
        if (!name || typeof name !== 'string' || !name.trim()) {
            return res.status(400).json({ message: 'Doctor name is required.' });
        }
        name = name.trim();
        const oldDoc = db.prepare('SELECT * FROM doctors WHERE id = ?').get(id) as any;
        if (!oldDoc) {
            return res.status(404).json({ message: 'Doctor not found.' });
        }
        db.prepare('UPDATE doctors SET name = ? WHERE id = ?').run(name, id);
        if (update_receipts) {
            db.prepare('UPDATE receipts SET referred_by = ? WHERE UPPER(TRIM(referred_by)) = UPPER(TRIM(?))').run(name, oldDoc.name);
            db.prepare('UPDATE estimates SET referred_by = ? WHERE UPPER(TRIM(referred_by)) = UPPER(TRIM(?))').run(name, oldDoc.name);
        }
        const updated = db.prepare(`
            SELECT 
                d.id, 
                d.name, 
                d.created_at,
                (SELECT COUNT(*) FROM receipts r WHERE UPPER(TRIM(r.referred_by)) = UPPER(TRIM(d.name))) as usage_count
            FROM doctors d
            WHERE d.id = ?
        `).get(id);
        res.json({ message: 'Doctor updated successfully', doctor: updated });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/doctors/:id', isAdmin, (req, res) => {
    try {
        const id = req.params.id;
        db.prepare('DELETE FROM doctors WHERE id = ?').run(id);
        res.json({ message: 'Doctor removed from database.' });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/admin/settings', isAuthenticated, (req, res) => {
    try {
        let settings = db.prepare('SELECT * FROM admin_settings WHERE id = 1').get() as any;
        if (!settings) {
            db.prepare("INSERT INTO admin_settings (id, upi_id, organization_name, lab_name) VALUES (1, '', 'N/A', 'N/A')").run();
            settings = db.prepare('SELECT * FROM admin_settings WHERE id = 1').get() as any;
        }
        const { upi_password, ...safeSettings } = settings;
        res.json({
            ...safeSettings,
            has_upi_password: !!upi_password,
            org_name: settings.organization_name
        });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/admin/upi-settings/verify-password', isAdmin, (req, res) => {
    try {
        const { password } = req.body;
        if (!password) {
            return res.status(400).json({ success: false, message: 'Password is required' });
        }

        const settings = db.prepare('SELECT upi_password FROM admin_settings WHERE id = 1').get() as any;
        if (!settings || !settings.upi_password) {
            return res.status(400).json({ success: false, message: 'UPI settings password is not set in the database.' });
        }

        const storedPassword = String(settings.upi_password).trim();
        const inputPassword = String(password).trim();

        let isValid = false;
        if (storedPassword.startsWith('$2a$') || storedPassword.startsWith('$2b$') || storedPassword.startsWith('$2y$')) {
            try {
                isValid = bcrypt.compareSync(inputPassword, storedPassword);
            } catch {
                isValid = false;
            }
        }
        if (!isValid) {
            isValid = (inputPassword === storedPassword);
        }

        if (isValid) {
            res.json({ success: true, message: 'Password verified successfully' });
        } else {
            res.status(401).json({ success: false, message: 'Incorrect UPI settings password' });
        }
    } catch (e: any) {
        res.status(500).json({ success: false, message: e.message });
    }
});

router.put('/admin/settings', isAdmin, (req, res) => {
    try {
        let current = db.prepare('SELECT * FROM admin_settings WHERE id = 1').get() as any;
        if (!current) {
            db.prepare("INSERT INTO admin_settings (id, upi_id, organization_name, lab_name) VALUES (1, '', 'N/A', 'N/A')").run();
            current = db.prepare('SELECT * FROM admin_settings WHERE id = 1').get() as any;
        }

        const orgNameInput = req.body.organization_name !== undefined ? req.body.organization_name : req.body.org_name;
        const newOrgName = orgNameInput !== undefined ? orgNameInput : (current?.organization_name || 'N/A');
        const newUpiId = req.body.upi_id !== undefined ? req.body.upi_id : (current?.upi_id || '');
        const newLabName = req.body.lab_name !== undefined ? req.body.lab_name : (current?.lab_name || 'N/A');

        db.prepare('UPDATE admin_settings SET upi_id = ?, organization_name = ?, lab_name = ? WHERE id = 1')
            .run(newUpiId, newOrgName, newLabName);

        const updated = db.prepare('SELECT * FROM admin_settings WHERE id = 1').get() as any;
        const { upi_password, ...safeUpdated } = updated;
        res.json({
            message: "Settings updated successfully",
            settings: {
                ...safeUpdated,
                has_upi_password: !!upi_password,
                org_name: updated.organization_name
            }
        });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/client-wallets', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'ADMIN' && !user.master_data_entry) {
        return res.status(403).json({ message: "Forbidden: Master Data Entry access required." });
    }
    // Sync expired hour-based unlocks for negative clients before returning
    try {
        const negClients = db.prepare("SELECT id FROM users WHERE role = 'CLIENT' AND wallet_balance < 0").all() as { id: number }[];
        for (const c of negClients) {
            syncUserCodeLocks(db, c.id);
        }
    } catch {}
    const cols = "id, username, alias, branchId, role, wallet_balance, allow_negative_balance, negative_balance_allowed_until, creation_blocked, creation_unblocked_until, report_blocked, report_unblocked_until, master_data_entry";
    const query = req.query.q as string;
    let clients;
    if (query) {
        const searchTerm = `%${query}%`;
        const idQuery = parseInt(query, 10);
        if (!isNaN(idQuery)) {
            clients = db.prepare(`SELECT ${cols} FROM users WHERE role = 'CLIENT' AND (username LIKE ? OR alias LIKE ? OR id = ?)`).all(searchTerm, searchTerm, idQuery);
        } else {
            clients = db.prepare(`SELECT ${cols} FROM users WHERE role = 'CLIENT' AND (username LIKE ? OR alias LIKE ?)`).all(searchTerm, searchTerm);
        }
    } else {
        clients = db.prepare(`SELECT ${cols} FROM users WHERE role = 'CLIENT'`).all();
    }
    res.json(clients);
});

// --- ADMIN GET ROUTES (continued) ---

router.get('/customers', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    try {
        const selectFields = `
            c.*,
            u.alias as creator_alias,
            u.username as creator_username,
            u.role as creator_role,
            (SELECT COALESCE(cl.alias, cl.username) 
             FROM receipts r 
             JOIN users cl ON r.acting_as_client_id = cl.id 
             WHERE r.customer_id = c.id 
             ORDER BY r.id DESC LIMIT 1) as receipt_client_name,
            (SELECT r.acting_as_client_id 
             FROM receipts r 
             WHERE r.customer_id = c.id AND r.acting_as_client_id IS NOT NULL 
             ORDER BY r.id DESC LIMIT 1) as receipt_client_id
        `;

        const query = (user.role === 'ADMIN' || user.role === 'GENERAL_EMPLOYEE' || user.role === 'DATA_ENTRY')
            ? `SELECT ${selectFields} FROM customers c LEFT JOIN users u ON c.created_by_user_id = u.id WHERE c.is_deleted = 0 ORDER BY c.id DESC`
            : `SELECT ${selectFields} FROM customers c LEFT JOIN users u ON c.created_by_user_id = u.id WHERE c.is_deleted = 0 AND (c.created_by_user_id = ? OR c.id IN (SELECT customer_id FROM receipts WHERE created_by_user_id = ? OR acting_as_client_id = ?) OR c.id IN (SELECT customer_id FROM estimates WHERE created_by_user_id = ?)) ORDER BY c.id DESC`;
        const params = (user.role === 'ADMIN' || user.role === 'GENERAL_EMPLOYEE' || user.role === 'DATA_ENTRY')
            ? []
            : [user.id, user.id, user.id, user.id];
        const customers = db.prepare(query).all(...params) as any[];
        const formattedCustomers = customers.map((c: any) => {
            const creatorName = c.creator_alias || c.creator_username || 'Unknown';
            let originName = creatorName;
            let originUid = c.created_by_user_id;
            let originType = c.creator_role === 'CLIENT' ? 'Client' : (c.creator_role === 'ADMIN' ? 'Admin' : 'Staff');

            if (c.receipt_client_name) {
                originName = c.receipt_client_name;
                originUid = c.receipt_client_id;
                originType = 'Client (Master Entry)';
            }

            return {
                ...c,
                display_id: `CUST-${String(c.id).padStart(10, '0')}`,
                dob_formatted: c.dob ? new Date(c.dob).toLocaleDateString('en-GB') : 'N/A',
                display_age: c.age_years !== null ? `${c.age_years}Y ${c.age_months || '0'}M ${c.age_days || '0'}D` : (c.age ? `${c.age} yrs` : 'N/A'),
                display_created_at: c.created_at.split(' | ')[0],
                origin_name: originName,
                origin_uid: originUid,
                origin_type: originType,
                creator_name: creatorName
            };
        });
        res.json(formattedCustomers);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/receipts', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    try {
        let receipts;
        if (user.role === 'CLIENT') {
            receipts = db.prepare(`
                SELECT r.id, r.created_at, c.name as customer_name, c.id as customer_id, c.prefix, r.amount_final, r.total_mrp, r.payment_method, r.referred_by, r.num_tests,
                       u.alias as user_alias, u.username as username, u.role as user_role, r.acting_as_client_id, r.created_by_user_id,
                       cl.alias as client_alias, cl.username as client_username,
                       COALESCE(r.b2b_cost, (SELECT amount_deducted FROM transactions WHERE receipt_id = r.id AND type = 'RECEIPT_DEDUCTION'), 0) AS b2b_cost,
                       COALESCE(r.mother_b2b_cost, 0) AS mother_b2b_cost
                FROM receipts r 
                JOIN customers c ON r.customer_id = c.id 
                JOIN users u ON r.created_by_user_id = u.id 
                LEFT JOIN users cl ON r.acting_as_client_id = cl.id
                WHERE r.created_by_user_id = ? OR r.acting_as_client_id = ?
                ORDER BY r.id DESC
            `).all(user.id, user.id) as any[];
        } else {
            receipts = db.prepare(`
                SELECT r.id, r.created_at, c.name as customer_name, c.id as customer_id, c.prefix, r.amount_final, r.total_mrp, r.payment_method, r.referred_by, r.num_tests,
                       u.alias as user_alias, u.username as username, u.role as user_role, r.acting_as_client_id, r.created_by_user_id,
                       cl.alias as client_alias, cl.username as client_username,
                       COALESCE(r.b2b_cost, (SELECT amount_deducted FROM transactions WHERE receipt_id = r.id AND type = 'RECEIPT_DEDUCTION'), 0) AS b2b_cost,
                       COALESCE(r.mother_b2b_cost, 0) AS mother_b2b_cost
                FROM receipts r 
                JOIN customers c ON r.customer_id = c.id 
                JOIN users u ON r.created_by_user_id = u.id 
                LEFT JOIN users cl ON r.acting_as_client_id = cl.id
                ORDER BY r.id DESC
            `).all() as any[];
        }
        const formatted = receipts.map(r => {
            let creator = r.user_alias || r.username;
            if (r.acting_as_client_id) {
                const clientName = r.client_alias || r.client_username;
                creator = `${clientName} [M.ENTRY BY - ${creator}]`;
            }
            const isClient = Boolean(r.acting_as_client_id != null || r.user_role === 'CLIENT' || (r.b2b_cost != null && r.b2b_cost > 0));

            // Resolve Associated Lab Info dynamically using 3-step prioritized query (prioritizing active labs)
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
                    ORDER BY l.is_deleted ASC, l.id DESC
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
                    ORDER BY l.is_deleted ASC, l.id DESC
                    LIMIT 1
                `).get(r.id) as { lab_id: number; lab_name: string } | undefined;
            }

            const receiptItems = db.prepare('SELECT ri.id, ri.package_name, ri.mrp, ri.discount_percentage, ri.package_list_id, ri.b2b_price, ri.custom_code AS code_name, ri.mother_cost FROM receipt_items ri WHERE ri.receipt_id = ?').all(r.id) as any[];
            const testNames = receiptItems.map(i => i.package_name).join(', ');

            return {
                id: r.id,
                display_doc_id: `RCPT-${String(r.id).padStart(6, '0')}`,
                display_date: `${r.created_at.split(' | ')[0]} ${r.created_at.split(' | ')[1]}`,
                customer_name: `${r.prefix || ''} ${r.customer_name}`,
                display_customer_id: `CUST-${String(r.customer_id).padStart(10, '0')}`,
                customer_id: r.customer_id,
                display_amount: `₹${r.amount_final.toFixed(2)}`,
                amount_final: r.amount_final,
                total_mrp: r.total_mrp,
                b2b_cost: r.b2b_cost || 0,
                mother_b2b_cost: (typeof r.mother_b2b_cost === 'number' && r.mother_b2b_cost > 0) ? r.mother_b2b_cost : getReceiptMotherB2BCost(r.id),
                payment_method: r.payment_method,
                created_by_user: creator,
                acting_as_client_id: r.acting_as_client_id || undefined,
                created_by_user_id: r.created_by_user_id,
                is_b2b: isClient,
                referred_by: r.referred_by || 'Self',
                num_tests: r.num_tests || 0,
                lab_name: labInfo?.lab_name || 'N/A',
                client_name: r.client_alias || r.client_username || r.user_alias || r.username,
                test_names: testNames,
                items: receiptItems
            };
        });
        res.json(formatted);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

// --- ADMIN C-UD (CREATE, UPDATE, DELETE) ROUTES ---

// Users Management
router.get('/users/:id', isAdmin, (req, res) => {
    try {
        const user = db.prepare('SELECT id, username, alias, branchId, role, material_access, master_data_entry, wallet_balance, allow_negative_balance, negative_balance_allowed_until, creation_blocked, creation_unblocked_until, report_blocked, report_unblocked_until FROM users WHERE id = ?').get(req.params.id) as User;
        if (user) {
            user.assigned_list_ids = db.prepare('SELECT package_list_id FROM user_package_list_access WHERE user_id = ?').all(req.params.id).map((r: any) => r.package_list_id);
        }
        res.json(user);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/users', isAdmin, (req, res) => {
    const { username, alias, password, password_hash, branchId, role, assigned_list_ids, master_data_entry, material_access } = req.body;
    const plainPassword = password || password_hash;
    const passwordHashed = bcrypt.hashSync(plainPassword, 10);
    const transaction = db.transaction(() => {
        const result = db.prepare('INSERT INTO users (username, alias, password_hash, branchId, role, material_access, master_data_entry) VALUES (?, ?, ?, ?, ?, ?, ?)').run(username, alias, passwordHashed, branchId, role, role === "CLIENT" && material_access ? 1 : 0, master_data_entry ? 1 : 0);
        const userId = result.lastInsertRowid;
        const insertAccess = db.prepare('INSERT INTO user_package_list_access (user_id, package_list_id) VALUES (?, ?)');
        (assigned_list_ids || []).forEach((listId: number) => insertAccess.run(userId, listId));
    });
    try {
        transaction();
        res.status(201).json({ message: 'User created successfully' });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.put('/users/:id', isAdmin, (req, res) => {
    const { username, alias, password, password_hash, branchId, role, assigned_list_ids, master_data_entry, material_access } = req.body;
    const plainPassword = password || password_hash;
    const transaction = db.transaction(() => {
        if (plainPassword) {
            const passwordHashed = bcrypt.hashSync(plainPassword, 10);
            db.prepare('UPDATE users SET username=?, alias=?, password_hash=?, branchId=?, role=?, material_access=?, master_data_entry=? WHERE id=?').run(username, alias, passwordHashed, branchId, role, role === "CLIENT" && material_access ? 1 : 0, master_data_entry ? 1 : 0, req.params.id);
        } else {
            db.prepare('UPDATE users SET username=?, alias=?, branchId=?, role=?, material_access=?, master_data_entry=? WHERE id=?').run(username, alias, branchId, role, role === "CLIENT" && material_access ? 1 : 0, master_data_entry ? 1 : 0, req.params.id);
        }
        db.prepare('DELETE FROM user_package_list_access WHERE user_id = ?').run(req.params.id);
        const insertAccess = db.prepare('INSERT INTO user_package_list_access (user_id, package_list_id) VALUES (?, ?)');
        (assigned_list_ids || []).forEach((listId: number) => insertAccess.run(req.params.id, listId));
    });
    try {
        transaction();
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/users/:id', isAdmin, (req, res) => {
    const targetUserId = req.params.id;
    try {
        // Prevent self-deletion
        if ((req.session as any).user.id == targetUserId) {
            return res.status(400).json({ message: "You cannot delete your own account." });
        }

        const transaction = db.transaction(() => {
            // 1. Ensure dummy "deleted_user" exists to attribute receipts/ledger history to
            let dummyUserId;
            const dummyUser = db.prepare("SELECT id FROM users WHERE username = 'deleted_user'").get() as { id: number } | undefined;
            if (!dummyUser) {
                const firstBranch = db.prepare('SELECT id FROM branches LIMIT 1').get() as { id: number } | undefined;
                const branchId = firstBranch ? firstBranch.id : 1;
                const run = db.prepare("INSERT INTO users (username, password_hash, branchId, role, wallet_balance) VALUES (?, ?, ?, ?, ?)").run('deleted_user', 'DISABLED', branchId, 'GENERAL_EMPLOYEE', 0);
                dummyUserId = run.lastInsertRowid;
            } else {
                dummyUserId = dummyUser.id;
            }

            // Prevent deleting the dummy deleted_user
            if (Number(targetUserId) === Number(dummyUserId)) {
                throw new Error("Cannot delete the system archive account.");
            }

            // 2. Re-attribute associated data to dummy user or NULL to satisfy foreign key constraints
            db.prepare('UPDATE receipts SET created_by_user_id = ? WHERE created_by_user_id = ?').run(dummyUserId, targetUserId);
            db.prepare('UPDATE receipts SET acting_as_client_id = NULL WHERE acting_as_client_id = ?').run(targetUserId);
            db.prepare('UPDATE customers SET created_by_user_id = ? WHERE created_by_user_id = ?').run(dummyUserId, targetUserId);
            db.prepare('UPDATE estimates SET created_by_user_id = ? WHERE created_by_user_id = ?').run(dummyUserId, targetUserId);
            db.prepare('UPDATE transactions SET user_id = ? WHERE user_id = ?').run(dummyUserId, targetUserId);

            // 3. Delete the actual user
            db.prepare('DELETE FROM users WHERE id = ?').run(targetUserId);
        });

        transaction();
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

// Branch Management
function stockSource(value: unknown, id?: number) {
    const source = value ? Number(value) : null;
    if (!source) return null;
    if (source === id || !db.prepare('SELECT id FROM branches WHERE id=? AND stock_source IS NULL').get(source))
        throw Error('Select a branch with its own stock.');
    if (id && db.prepare('SELECT id FROM branches WHERE stock_source=?').get(id))
        throw Error('Reassign branches using this stock location first.');
    if (id && db.prepare('SELECT id FROM materials WHERE branch=?').get(id))
        throw Error('This branch already has an inventory. Move its stock before linking it.');
    return source;
}

router.post('/branches', isAdmin, (req, res) => {
    const { name, address, phone, stock_source } = req.body;
    try {
        db.prepare('INSERT INTO branches (name,address,phone,stock_source) VALUES (?,?,?,?)')
          .run(name,address,phone,stockSource(stock_source));
        res.status(201).json({ message: 'Branch created' });
    } catch (e: any) { res.status(400).json({ message: e.message }); }
});

router.put('/branches/:id', isAdmin, (req, res) => {
    const { name, address, phone, stock_source } = req.body;
    const id=Number(req.params.id);
    try {
        const previous=db.prepare('SELECT stock_source FROM branches WHERE id=?').pluck().get(id);
        const source=stock_source===undefined?previous:stockSource(stock_source,id);
        if (previous !== source && db.prepare(`SELECT o.id FROM material_orders o JOIN users u ON u.id=o.client
            WHERE u.branchId=? AND o.status IN ('Pending','Dispatched')`).get(id))
            throw Error('Complete outstanding orders before changing stock location.');
        db.prepare('UPDATE branches SET name=?, address=?, phone=?, stock_source=? WHERE id=?').run(name,address,phone,source,id);
        res.status(204).send();
    } catch (e: any) { res.status(400).json({ message: e.message }); }
});

router.post('/labs', isAdmin, (req, res) => {
    const { name } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ message: 'Lab name is required' });
    }
    const normalizedLabName = name.trim().toUpperCase();

    try {
        const existingLab = db.prepare('SELECT id, name, is_deleted FROM labs WHERE UPPER(TRIM(name)) = ?').get(normalizedLabName) as { id: number; name: string; is_deleted: number } | undefined;
        
        if (existingLab) {
            if (!existingLab.is_deleted) {
                return res.status(400).json({ message: `A laboratory named '${normalizedLabName}' already exists.` });
            }
            // Reactivate previously soft-deleted lab with clean uppercase name
            db.prepare('UPDATE labs SET name = ?, is_deleted = 0 WHERE id = ?').run(normalizedLabName, existingLab.id);
            return res.status(200).json({ message: 'Lab reactivated', labId: existingLab.id });
        }

        const result = db.transaction(() => {
            const labRun = db.prepare('INSERT INTO labs (name) VALUES (?)').run(normalizedLabName);
            const labId = labRun.lastInsertRowid;
            
            // Auto create Mother Ratelist
            const listName = `${normalizedLabName} Mother Ratelist`;
            const listRun = db.prepare('INSERT INTO package_lists (name) VALUES (?)').run(listName);
            const listId = listRun.lastInsertRowid;
            
            // Map the list to the lab
            db.prepare('INSERT INTO lab_package_lists (lab_id, package_list_id) VALUES (?, ?)').run(labId, listId);
            
            return { labId, listId };
        })();
        res.status(201).json({ message: 'Lab created and Mother Ratelist mapped', ...result });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/labs/:id', isAdmin, (req, res) => {
    const labId = parseInt(req.params.id, 10);
    if (isNaN(labId)) {
        return res.status(400).json({ message: "Invalid Lab ID" });
    }
    try {
        const transaction = db.transaction(() => {
            const lab = db.prepare('SELECT name FROM labs WHERE id = ?').get(labId) as { name: string } | undefined;
            if (!lab) throw new Error("Lab not found");
            
            const timestamp = Math.floor(Date.now() / 1000);
            const cleanName = lab.name.replace(/^\[DELETED\]\s*/i, '').replace(/_\d+$/, '').trim().toUpperCase();
            const deletedLabName = `[DELETED] ${cleanName}_${timestamp}`;
            
            // 1. Rename and soft-delete the lab
            db.prepare('UPDATE labs SET name = ?, is_deleted = 1 WHERE id = ?').run(deletedLabName, labId);
            
            // 2. Rename associated package lists preserving Mother Ratelist suffix for audit & margin history,
            //    and revoke deleted lists from user_package_list_access so clients never retain stale deleted lists.
            const lists = db.prepare('SELECT pl.id, pl.name FROM package_lists pl JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id WHERE lpl.lab_id = ?').all(labId) as any[];
            const renameListStmt = db.prepare('UPDATE package_lists SET name = ? WHERE id = ?');
            const revokeAccessStmt = db.prepare('DELETE FROM user_package_list_access WHERE package_list_id = ?');
            
            lists.forEach(list => {
                const cleanListName = list.name.replace(/^\[DELETED\]\s*/i, '').replace(/_\d+$/, '').trim();
                const deletedListName = `[DELETED] ${cleanListName}_${timestamp}`;
                renameListStmt.run(deletedListName, list.id);
                revokeAccessStmt.run(list.id);
            });
        });
        transaction();
        res.status(204).send();
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.put('/labs/:id/lists', isAdmin, (req, res) => {
    const labId = parseInt(req.params.id, 10);
    const listIds = req.body.listIds as number[];
    if (isNaN(labId)) {
        return res.status(400).json({ message: "Invalid Lab ID" });
    }

    try {
        const lab = db.prepare('SELECT id, name FROM labs WHERE id = ?').get(labId) as { id: number; name: string } | undefined;
        if (!lab) {
            return res.status(404).json({ message: "Lab not found" });
        }

        // Identify this lab's own mother ratelist if one was already mapped
        const existingLists = db.prepare(`
            SELECT pl.id, pl.name FROM package_lists pl
            JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id
            WHERE lpl.lab_id = ?
        `).all(labId) as any[];
        const ownMotherList = existingLists.find(pl => isMotherRatelistName(pl.name));

        const finalSet = new Set<number>();
        if (ownMotherList) {
            finalSet.add(ownMotherList.id);
        }

        for (const lid of (listIds || [])) {
            const listObj = db.prepare('SELECT id, name FROM package_lists WHERE id = ?').get(lid) as { id: number; name: string } | undefined;
            if (!listObj) continue;
            const isMother = isMotherRatelistName(listObj.name);
            if (isMother) {
                // Only allow this lab's own mother ratelist. Other labs' mother ratelists cannot be linked.
                if (ownMotherList && listObj.id === ownMotherList.id) {
                    finalSet.add(listObj.id);
                } else if (!ownMotherList && (listObj.name === `${lab.name} Mother Ratelist` || (listObj.name.endsWith(' Mother Ratelist') && listObj.name.startsWith(lab.name)))) {
                    finalSet.add(listObj.id);
                }
            } else {
                finalSet.add(listObj.id);
            }
        }

        const effectiveMotherList = ownMotherList || Array.from(finalSet).map(lid => {
            const row = db.prepare('SELECT id, name FROM package_lists WHERE id = ?').get(lid) as { id: number; name: string } | undefined;
            return row;
        }).find(r => r && isMotherRatelistName(r.name));

        // Enforce 1-list-1-lab invariant for non-mother lists: reject assigning a list already owned by another active lab
        for (const lid of finalSet) {
            if (effectiveMotherList && lid === effectiveMotherList.id) continue;
            const otherActiveLab = db.prepare(`
                SELECT l.id, l.name, pl.name as list_name
                FROM lab_package_lists lpl
                JOIN labs l ON l.id = lpl.lab_id
                JOIN package_lists pl ON pl.id = lpl.package_list_id
                WHERE lpl.package_list_id = ? AND lpl.lab_id != ? AND l.is_deleted = 0
                LIMIT 1
            `).get(lid, labId) as { id: number; name: string; list_name: string } | undefined;
            if (otherActiveLab) {
                return res.status(400).json({
                    message: `Rate list "${otherActiveLab.list_name}" is already assigned to "${otherActiveLab.name}". Please unassign it from "${otherActiveLab.name}" first.`
                });
            }
        }

        const transaction = db.transaction(() => {
            db.prepare('DELETE FROM lab_package_lists WHERE lab_id = ?').run(labId);
            const insert = db.prepare('INSERT INTO lab_package_lists (lab_id, package_list_id) VALUES (?, ?)');
            const updateParentStmt = db.prepare('UPDATE package_lists SET parent_package_list_id = ? WHERE id = ?');
            for (const lid of finalSet) {
                insert.run(labId, lid);
                if (effectiveMotherList && lid !== effectiveMotherList.id) {
                    updateParentStmt.run(effectiveMotherList.id, lid);
                }
            }
        });
        transaction();
        res.status(204).send();
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.put('/labs/:id/logo', isAdmin, (req, res) => {
    const parsedLabId = parseInt(req.params.id, 10);
    if (isNaN(parsedLabId)) {
        return res.status(400).json({ message: "Invalid Lab ID" });
    }
    const { logoBase64 } = req.body;

    if (!logoBase64) return res.status(400).json({ message: "Logo data is required" });

    try {
        // Extract base64 content
        const matches = logoBase64.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
        if (!matches || matches.length !== 3) {
            return res.status(400).json({ message: "Invalid base64 string" });
        }

        const mimeType = matches[1];
        const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
        if (!allowedMimeTypes.includes(mimeType)) {
            return res.status(400).json({ message: "Disallowed file type. Only JPEG, PNG, GIF, and WEBP are allowed." });
        }

        const extension = mimeType.split('/')[1] === 'jpeg' ? 'jpg' : mimeType.split('/')[1];
        const buffer = Buffer.from(matches[2], 'base64');
        const fileName = `lab_${parsedLabId}_${Date.now()}.${extension}`;
        const relativePath = `/lab_logos/${fileName}`;
        const absolutePath = path.join(__dirname, '..', '..', 'public', 'lab_logos', fileName);

        // Ensure directory exists
        const dir = path.dirname(absolutePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        fs.writeFileSync(absolutePath, buffer);

        // Update database
        db.prepare('UPDATE labs SET logo_path = ? WHERE id = ?').run(relativePath, parsedLabId);

        res.json({ logoPath: relativePath });
    } catch (error: any) {
        console.error("Upload failed:", error);
        res.status(500).json({ message: "Failed to upload logo: " + error.message });
    }
});

// Package List & Package Management
router.post('/package-lists', isAdmin, (req, res) => {
    try {
        const { name, parent_package_list_id } = req.body;
        const result = db.prepare('INSERT INTO package_lists (name, parent_package_list_id) VALUES (?, ?)').run(name, parent_package_list_id || null);
        res.status(201).json({ id: result.lastInsertRowid, message: 'List created' });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/package-lists/:id', isAdmin, (req, res) => {
    const listId = req.params.id;
    try {
        // Prevent deletion if the rate list is currently assigned to one or more B2B clients
        const userRef = db.prepare('SELECT COUNT(*) as count FROM user_package_list_access WHERE package_list_id = ?').get(listId) as { count: number };
        if (userRef && userRef.count > 0) {
            return res.status(400).json({ message: "Cannot delete rate list because it is currently assigned to one or more B2B clients. Please unassign it first." });
        }

        // Prevent deletion if the rate list is referenced in existing billing/receipt history
        const refCount = db.prepare('SELECT COUNT(*) as count FROM receipt_items WHERE package_list_id = ?').get(listId) as { count: number };
        if (refCount && refCount.count > 0) {
            return res.status(400).json({ message: "Cannot delete rate list because it is referenced in existing patient receipts/billing history." });
        }

        db.prepare('DELETE FROM package_lists WHERE id = ?').run(listId);
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/package-lists/:id/upload', isAdmin, (req, res) => {
    const listId = req.params.id;
    const packages = req.body.packages as any[];
    const mode = req.body.mode || 'OVERWRITE'; // Default to OVERWRITE per Tathagata's request
    const transaction = db.transaction(() => {
        let inserted = 0, updated = 0;
        if (mode === 'OVERWRITE') {
            db.prepare('DELETE FROM packages WHERE package_list_id = ?').run(listId);
            const insertPkg = db.prepare('INSERT INTO packages (name, mrp, b2b_price, code_name, package_list_id) VALUES (?, ?, ?, ?, ?)');
            packages.forEach(pkg => {
                insertPkg.run(pkg.name, pkg.mrp, pkg.b2b_price, pkg.code_name || null, listId);
                inserted++;
            });
        } else {
            const selectPkg = db.prepare('SELECT id FROM packages WHERE package_list_id = ? AND name = ?');
            const updatePkg = db.prepare('UPDATE packages SET mrp = ?, b2b_price = ?, code_name = ? WHERE id = ?');
            const insertPkg = db.prepare('INSERT INTO packages (name, mrp, b2b_price, code_name, package_list_id) VALUES (?, ?, ?, ?, ?)');
            packages.forEach(pkg => {
                const existing = selectPkg.get(listId, pkg.name) as Package;
                const code = pkg.code_name || null;
                if (existing) {
                    updatePkg.run(pkg.mrp, pkg.b2b_price, code, existing.id);
                    updated++;
                } else {
                    insertPkg.run(pkg.name, pkg.mrp, pkg.b2b_price, code, listId);
                    inserted++;
                }
            });
        }
        return { inserted, updated };
    });
    try {
        res.json(transaction());
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/package-lists/:id/clone', isAdmin, (req, res) => {
    const targetListId = parseInt(req.params.id, 10);
    const { sourceListId, discountPercent, markupPercent } = req.body;
    
    if (isNaN(targetListId)) {
        return res.status(400).json({ message: "Invalid target list ID." });
    }
    
    try {
        const transaction = db.transaction(() => {
            // Verify target exists
            const target = db.prepare('SELECT id FROM package_lists WHERE id = ?').get(targetListId);
            if (!target) throw new Error("Target package list not found.");
            
            // Verify source exists
            const source = db.prepare('SELECT id, name, parent_package_list_id FROM package_lists WHERE id = ?').get(sourceListId) as { id: number; name: string; parent_package_list_id?: number | null } | undefined;
            if (!source) throw new Error("Source package list not found.");

            // Update parent_package_list_id on target
            const effectiveParentId = source.parent_package_list_id || (isMotherRatelistName(source.name) ? source.id : null);
            if (effectiveParentId) {
                db.prepare('UPDATE package_lists SET parent_package_list_id = ? WHERE id = ?').run(effectiveParentId, targetListId);
            }
            
            // Clear existing target packages
            db.prepare('DELETE FROM packages WHERE package_list_id = ?').run(targetListId);
            
            // Fetch packages
            const pkgs = db.prepare('SELECT name, mrp, b2b_price, code_name FROM packages WHERE package_list_id = ?').all(sourceListId) as Package[];
            
            // Apply multipliers
            const disc = parseFloat(discountPercent) || 0;
            const mark = parseFloat(markupPercent) || 0;
            const multiplier = 1 - (disc / 100) + (mark / 100);
            
            const insertStmt = db.prepare('INSERT INTO packages (name, mrp, b2b_price, code_name, package_list_id) VALUES (?, ?, ?, ?, ?)');
            
            pkgs.forEach(p => {
                const finalB2B = Math.ceil(Math.max(0, p.b2b_price * multiplier));
                insertStmt.run(p.name, p.mrp, finalB2B, p.code_name || null, targetListId);
            });
            
            return pkgs.length;
        });
        
        const copied = transaction();
        res.json({ message: `Success: Copied and synced ${copied} packages successfully.` });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/packages', isAdmin, (req, res) => {
    const { name, mrp, b2b_price, code_name, package_list_id } = req.body;
    try {
        const result = db.prepare('INSERT INTO packages (name, mrp, b2b_price, code_name, package_list_id) VALUES (?, ?, ?, ?, ?)').run(name, mrp, b2b_price, code_name || null, package_list_id);
        res.status(201).json({ id: result.lastInsertRowid, ...req.body });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.put('/packages/:id', isAdmin, (req, res) => {
    const { name, mrp, b2b_price, code_name } = req.body;
    try {
        db.prepare('UPDATE packages SET name = ?, mrp = ?, b2b_price = ?, code_name = ? WHERE id = ?').run(name, mrp, b2b_price, code_name || null, req.params.id);
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/packages/:id', isAdmin, (req, res) => {
    try {
        db.prepare('DELETE FROM packages WHERE id = ?').run(req.params.id);
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.post('/package-lists/auto-create-client-list', isAdmin, (req, res) => {
    const { username, labId } = req.body;
    try {
        const transaction = db.transaction(() => {
            const labMother = db.prepare(`
                SELECT pl.id FROM package_lists pl
                JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id
                WHERE lpl.lab_id = ? AND pl.name NOT LIKE '%from%' AND (pl.name LIKE '% Mother Ratelist%' OR pl.name LIKE '[M]%' OR pl.name LIKE '%[M]')
                LIMIT 1
            `).get(labId) as { id: number } | undefined;
            const parentId = labMother ? labMother.id : null;

            const listRun = db.prepare('INSERT INTO package_lists (name, parent_package_list_id) VALUES (?, ?)').run(username, parentId);
            const listId = listRun.lastInsertRowid;
            db.prepare('INSERT INTO lab_package_lists (lab_id, package_list_id) VALUES (?, ?)').run(labId, listId);
            return listId;
        });
        const newListId = transaction();
        res.status(201).json({ id: newListId, name: username });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.put('/package-lists/:id', isAdmin, (req, res) => {
    const { name, parent_package_list_id } = req.body;
    try {
        if (parent_package_list_id !== undefined) {
            db.prepare('UPDATE package_lists SET name = ?, parent_package_list_id = ? WHERE id = ?').run(name, parent_package_list_id, req.params.id);
        } else {
            db.prepare('UPDATE package_lists SET name = ? WHERE id = ?').run(name, req.params.id);
        }
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

// Wallet Management
router.put('/wallets/update', isAdmin, (req, res) => {
    const { clientId, action, amount, notes } = req.body;
    const transaction = db.transaction(() => {
        const client = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(clientId) as User;
        if (!client) throw new Error("Client not found");
        const prevBalance = client.wallet_balance;
        let amountChange = 0;
        let type: Transaction['type'] = 'ADMIN_CREDIT';
        if (action === 'add') {
            amountChange = Number(amount);
            type = 'ADMIN_CREDIT';
        } else if (action === 'deduct') {
            amountChange = -Number(amount);
            type = 'ADMIN_DEBIT';
        } else if (action === 'settle') {
            amountChange = -client.wallet_balance;
            type = 'SETTLEMENT';
        }
        db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(amountChange, clientId);
        syncUserCodeLocks(db, Number(clientId), prevBalance);

        const newBalanceObj = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(clientId) as { wallet_balance: number };

        db.prepare('INSERT INTO transactions (user_id, date, type, amount_deducted, balance_snapshot, notes) VALUES (?, ?, ?, ?, ?, ?)')
            .run(clientId, getISTDateTimeString(), type, -amountChange, newBalanceObj.wallet_balance, notes);
    });
    try {
        transaction();
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.put('/wallets/permissions', isAdmin, (req, res) => {
    const { clientId, allow, until } = req.body;
    try {
        const client = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(clientId) as { wallet_balance: number } | undefined;
        const effectiveUntil = allow ? (until || 'INFINITE') : null;
        const creationBlocked = allow ? 0 : (client && client.wallet_balance < 0 ? 1 : 0);
        db.prepare(`
            UPDATE users
            SET allow_negative_balance = ?,
                negative_balance_allowed_until = ?,
                manual_creation_block = 0, creation_blocked = ?,
                creation_unblocked_until = ?
            WHERE id = ?
        `).run(allow ? 1 : 0, allow ? until : null, creationBlocked, effectiveUntil, clientId);
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.put('/wallets/code-block', isAdmin, (req, res) => {
    const { clientId, target = 'code', blocked, hours } = req.body;
    if (!clientId || !['code', 'creation', 'report'].includes(target)) {
        return res.status(400).json({ message: 'Invalid clientId or code block target.' });
    }

    try {
        const client = db.prepare(`
            SELECT id, role, wallet_balance, creation_blocked, creation_unblocked_until, report_blocked, report_unblocked_until
            FROM users WHERE id = ?
        `).get(clientId) as any;
        if (!client) {
            return res.status(404).json({ message: 'Client not found.' });
        }

        let untilValue: string | null = null;
        if (!blocked) {
            if (hours === 'INFINITE' || hours === 'infinite' || hours === null || hours === undefined || hours === '') {
                untilValue = 'INFINITE';
            } else {
                const parsedHours = typeof hours === 'number' ? hours : Number(String(hours).trim());
                if (!Number.isFinite(parsedHours) || parsedHours <= 0) {
                    return res.status(400).json({ message: 'Unlock duration must be a positive number of hours or INFINITE (dates are not allowed).' });
                }
                untilValue = new Date(Date.now() + parsedHours * 3600 * 1000).toISOString();
            }
        }

        const updateCreation = target === 'code' || target === 'creation';
        const updateReport = target === 'code' || target === 'report';

        db.transaction(() => {
            if (updateCreation) {
                if (blocked) {
                    db.prepare(`
                        UPDATE users
                        SET manual_creation_block = 1, creation_blocked = 1,
                            creation_unblocked_until = NULL,
                            allow_negative_balance = 0,
                            negative_balance_allowed_until = NULL
                        WHERE id = ?
                    `).run(clientId);
                } else {
                    db.prepare(`
                        UPDATE users
                        SET manual_creation_block = 0, creation_blocked = 0,
                            creation_unblocked_until = ?,
                            allow_negative_balance = 1,
                            negative_balance_allowed_until = ?
                        WHERE id = ?
                    `).run(untilValue, untilValue === 'INFINITE' ? null : untilValue, clientId);
                }
            }

            if (updateReport) {
                if (blocked) {
                    db.prepare(`
                        UPDATE users
                        SET manual_report_block = 1, report_blocked = 1,
                            report_unblocked_until = NULL
                        WHERE id = ?
                    `).run(clientId);
                } else {
                    db.prepare(`
                        UPDATE users
                        SET manual_report_block = 0, report_blocked = 0,
                            report_unblocked_until = ?
                        WHERE id = ?
                    `).run(untilValue, clientId);
                }
            }
        })();

        const updated = db.prepare(`
            SELECT id, username, alias, branchId, role, wallet_balance,
                   allow_negative_balance, negative_balance_allowed_until,
                   creation_blocked, creation_unblocked_until, report_blocked, report_unblocked_until
            FROM users WHERE id = ?
        `).get(clientId);
        res.json({ message: 'Code block permissions updated.', client: updated });
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

// Customer Management
router.get('/customers/:id', isAdmin, (req, res) => {
    try {
        res.json(db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id));
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.put('/customers/:id', isAdmin, (req, res) => {
    const { prefix, name, mobile, email, dob, age, age_years, age_months, age_days, gender } = req.body;
    try {
        db.prepare('UPDATE customers SET prefix=?, name=?, mobile=?, email=?, dob=?, age=?, age_years=?, age_months=?, age_days=?, gender=?, updated_at=? WHERE id=?')
            .run(prefix, name ? name.trim().toUpperCase() : '', mobile, email, dob, age, age_years, age_months, age_days, gender, getISTDateTimeString(), req.params.id);
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

// --- TRANSACTION & DOCUMENT MANAGEMENT (ADMIN ONLY) ---

router.delete('/admin/transactions/:id/revert', isAdmin, (req, res) => {
    try {
        const transactionResult = db.transaction(() => {
            const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id) as Transaction;
            if (!tx) throw new Error("Transaction not found");

            const prevBalRow = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(tx.user_id) as { wallet_balance: number } | undefined;
            const prevBalance = prevBalRow?.wallet_balance;

            // 1. If it's a receipt deduction, delete the receipt and its items
            if (tx.type === 'RECEIPT_DEDUCTION' && tx.receipt_id) {
                db.prepare('DELETE FROM receipts WHERE id = ?').run(tx.receipt_id);
            }

            // 2. Revert wallet balance
            if (tx.type === 'SETTLEMENT') {
                db.prepare('UPDATE users SET wallet_balance = ? WHERE id = ?').run((tx.balance_snapshot || 0) + tx.amount_deducted, tx.user_id);
            } else {
                db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(tx.amount_deducted, tx.user_id);
            }

            // 3. Delete the transaction record
            db.prepare('DELETE FROM transactions WHERE id = ?').run(req.params.id);
            syncUserCodeLocks(db, tx.user_id, prevBalance);
        });
        transactionResult();
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/admin/transactions/:id/delete', isAdmin, (req, res) => {
    try {
        const transactionResult = db.transaction(() => {
            const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id) as Transaction;
            if (!tx) throw new Error("Transaction not found");

            const prevBalRow = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(tx.user_id) as { wallet_balance: number } | undefined;
            const prevBalance = prevBalRow?.wallet_balance;

            // 1. Revert wallet balance
            db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(tx.amount_deducted, tx.user_id);

            // 2. Delete transaction record (Keep the receipt!)
            db.prepare('DELETE FROM transactions WHERE id = ?').run(req.params.id);
            syncUserCodeLocks(db, tx.user_id, prevBalance);
        });
        transactionResult();
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/admin/receipts/:id', isAdmin, (req, res) => {
    try {
        const transactionResult = db.transaction(() => {
            const txs = db.prepare('SELECT * FROM transactions WHERE receipt_id = ?').all(req.params.id) as Transaction[];
            const touchedUsers = new Map<number, number>();
            for (const tx of txs) {
                if (!touchedUsers.has(tx.user_id)) {
                    const prevRow = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(tx.user_id) as { wallet_balance: number } | undefined;
                    if (prevRow) touchedUsers.set(tx.user_id, prevRow.wallet_balance);
                }
                db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(tx.amount_deducted, tx.user_id);
                db.prepare('DELETE FROM transactions WHERE id = ?').run(tx.id);
            }
            for (const [uid, prevBal] of touchedUsers.entries()) {
                syncUserCodeLocks(db, uid, prevBal);
            }
            db.prepare('DELETE FROM receipts WHERE id = ?').run(req.params.id);
        });
        transactionResult();
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/admin/receipts/:id/revert', isAdmin, (req, res) => {
    try {
        const transactionResult = db.transaction(() => {
            const txs = db.prepare('SELECT * FROM transactions WHERE receipt_id = ?').all(req.params.id) as Transaction[];
            const touchedUsers = new Map<number, number>();
            for (const tx of txs) {
                if (!touchedUsers.has(tx.user_id)) {
                    const prevRow = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(tx.user_id) as { wallet_balance: number } | undefined;
                    if (prevRow) touchedUsers.set(tx.user_id, prevRow.wallet_balance);
                }
                db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(tx.amount_deducted, tx.user_id);
                db.prepare('DELETE FROM transactions WHERE id = ?').run(tx.id);
            }
            for (const [uid, prevBal] of touchedUsers.entries()) {
                syncUserCodeLocks(db, uid, prevBal);
            }
            db.prepare('DELETE FROM receipts WHERE id = ?').run(req.params.id);
        });
        transactionResult();
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/admin/customers/:id', isAdmin, (req, res) => {
    try {
        db.prepare('UPDATE customers SET is_deleted = 1 WHERE id = ?').run(req.params.id);
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/admin/transactions/user/:userId', isAdmin, (req, res) => {
    try {
        const query = `
            SELECT t.*, c.name as customer_name, c.prefix as customer_prefix 
            FROM transactions t 
            LEFT JOIN receipts r ON r.id = t.receipt_id 
            LEFT JOIN customers c ON c.id = r.customer_id 
            WHERE t.user_id = ? 
            ORDER BY t.id DESC
        `;
        const txs = db.prepare(query).all(req.params.userId) as (Transaction & { customer_name?: string; customer_prefix?: string })[];
        res.json(txs);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

// --- LAB REPORTS ENDPOINTS ---

router.post('/reports/upload', isStaffOrAdmin, (req, res, next) => {
    upload.single('report')(req, res, (err) => {
        if (err) {
            return res.status(400).json({ message: err.message });
        }
        next();
    });
}, (req, res) => {
    if (!req.file) {
        return res.status(400).json({ message: 'No PDF file uploaded.' });
    }
    const { client_id, customer_id, category } = req.body;
    if (!client_id || !customer_id || !category) {
        fs.unlinkSync(req.file.path);
        return res.status(400).json({ message: 'Missing client_id, customer_id, or category.' });
    }

    try {
        const customer = db.prepare('SELECT name FROM customers WHERE id = ?').get(customer_id) as any;
        if (!customer) {
            fs.unlinkSync(req.file.path);
            return res.status(400).json({ message: 'Customer not found.' });
        }

        const relativePath = `/lab_reports/${req.file.filename}`;
        const result = db.prepare(`
            INSERT INTO lab_reports (client_id, customer_id, customer_name, category, file_path, uploaded_at) 
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(client_id, customer_id, customer.name, category, relativePath, getISTDateTimeString());

        res.status(201).json({
            message: 'Report uploaded successfully',
            reportId: result.lastInsertRowid
        });
    } catch (e: any) {
        fs.unlinkSync(req.file.path);
        res.status(500).json({ message: e.message });
    }
});

router.get('/reports', isStaffOrAdmin, (req, res) => {
    try {
        const reports = db.prepare(`
            SELECT lr.*, u.alias, u.username 
            FROM lab_reports lr 
            JOIN users u ON lr.client_id = u.id 
            ORDER BY lr.id DESC
        `).all() as any[];

        res.json(reports);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/reports/client', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'CLIENT') {
        return res.status(403).json({ message: 'Forbidden' });
    }
    try {
        const reports = db.prepare('SELECT * FROM lab_reports WHERE client_id = ? ORDER BY id DESC').all(user.id) as any[];
        res.json(reports);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.get('/reports/:id/download', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    const reportId = req.params.id;

    try {
        const report = db.prepare('SELECT * FROM lab_reports WHERE id = ?').get(reportId) as any;
        if (!report) {
            return res.status(404).json({ message: 'Report not found' });
        }

        // B2B franchise clients are only authorized to download their own files
        if (user.role === 'CLIENT' && report.client_id !== user.id) {
            return res.status(403).json({ message: 'Forbidden: Unauthorized report download.' });
        }

        // Enforce Report Block / negative balance viewing lock for B2B clients
        if (user.role === 'CLIENT') {
            const client = db.prepare(`
                SELECT wallet_balance, allow_negative_balance, negative_balance_allowed_until,
                       report_blocked, report_unblocked_until
                FROM users WHERE id = ?
            `).get(user.id) as any;
            if (isClientReportBlocked(client)) {
                return res.status(403).json({ message: "Report access is locked. Settle any dues or contact your administrator." });
            }
        }

        const absolutePath = path.join(__dirname, '..', '..', 'public', report.file_path);
        if (!fs.existsSync(absolutePath)) {
            return res.status(404).json({ message: 'Report file not found on server.' });
        }

        // Dynamic renaming: CustomerName_category.pdf
        const sanitizedCustomerName = report.customer_name.replace(/[^a-zA-Z0-9]/g, '_');
        const sanitizedCategory = (report.category || 'report').toLowerCase().replace(/\s+/g, '_');
        const filename = `${sanitizedCustomerName}_${sanitizedCategory}.pdf`;

        const inline = req.query.inline === 'true';
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
            'Content-Disposition',
            `${inline ? 'inline' : 'attachment'}; filename="${filename}"`
        );

        // Mark report as read if client is retrieving it
        if (user.role === 'CLIENT' && !report.is_read) {
            db.prepare('UPDATE lab_reports SET is_read = 1 WHERE id = ?').run(reportId);
        }

        const fileStream = fs.createReadStream(absolutePath);
        fileStream.pipe(res);
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.put('/reports/:id/read', isAuthenticated, (req, res) => {
    try {
        db.prepare('UPDATE lab_reports SET is_read = 1 WHERE id = ?').run(req.params.id);
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

router.delete('/reports/:id', isAdmin, (req, res) => {
    try {
        const report = db.prepare('SELECT file_path FROM lab_reports WHERE id = ?').get(req.params.id) as any;
        if (report) {
            const absolutePath = path.join(__dirname, '..', '..', 'public', report.file_path);
            if (fs.existsSync(absolutePath)) {
                fs.unlinkSync(absolutePath);
            }
            db.prepare('DELETE FROM lab_reports WHERE id = ?').run(req.params.id);
        }
        res.status(204).send();
    } catch (e: any) { res.status(500).json({ message: e.message }); }
});

// --- ESTIMATE COMPARISON ENDPOINTS ---

router.post('/comparison/upload', isAdmin, (req, res, next) => {
    excelUpload.single('sheet')(req, res, (err) => {
        if (err) {
            return res.status(400).json({ message: err.message });
        }
        next();
    });
}, async (req, res) => {
    if (!req.file) return res.status(400).json({ message: 'No Excel file uploaded.' });

    try {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.readFile(req.file.path);
        const worksheet = workbook.worksheets[0];

        if (!worksheet) throw new Error("Excel file is empty");

        const headers: { [key: number]: string } = {};
        let isFirstRow = true;

        const transaction = db.transaction(() => {
            db.prepare('DELETE FROM comparison_prices').run();
            db.prepare('DELETE FROM comparison_tests').run();
            db.prepare('DELETE FROM comparison_labs').run();

            const insertTest = db.prepare('INSERT INTO comparison_tests (name) VALUES (?)');
            const insertLab = db.prepare('INSERT INTO comparison_labs (name) VALUES (?)');
            const insertPrice = db.prepare('INSERT INTO comparison_prices (test_id, lab_id, price) VALUES (?, ?, ?)');

            const labNameToId: { [key: string]: number } = {};

            worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
                if (isFirstRow) {
                    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
                        if (colNumber > 1) {
                            const labName = cell.value?.toString().trim() || `Lab ${colNumber}`;
                            headers[colNumber] = labName;

                            const result = insertLab.run(labName);
                            labNameToId[labName] = result.lastInsertRowid as number;
                        }
                    });
                    isFirstRow = false;
                } else {
                    const testName = row.getCell(1).value?.toString().trim();
                    if (!testName) return;

                    const testResult = insertTest.run(testName);
                    const testId = testResult.lastInsertRowid as number;

                    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
                        if (colNumber > 1 && headers[colNumber]) {
                            const priceStr = cell.value?.toString().replace(/[^0-9.]/g, '');
                            const price = parseFloat(priceStr || '0');
                            const labId = labNameToId[headers[colNumber]];

                            if (labId && !isNaN(price)) {
                                insertPrice.run(testId, labId, price);
                            }
                        }
                    });
                }
            });
        });

        transaction();
        fs.unlinkSync(req.file.path);
        res.status(201).json({ message: 'Comparison data uploaded successfully' });
    } catch (e: any) {
        if (req.file) fs.unlinkSync(req.file.path);
        res.status(500).json({ message: `Upload failed: ${e.message}` });
    }
});

router.get('/comparison/data', isAuthenticated, (req, res) => {
    try {
        const masterPackages = db.prepare('SELECT id, name FROM master_packages ORDER BY name ASC').all() as any[];
        const labs = db.prepare('SELECT id, name FROM labs WHERE is_deleted = 0 ORDER BY id ASC').all() as any[];

        // Preload mother lists for all labs
        const labMotherLists: { [labId: number]: number } = {};
        labs.forEach(lab => {
            const mother = db.prepare(`
                SELECT pl.id FROM package_lists pl
                JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id
                WHERE lpl.lab_id = ? 
                  AND pl.name NOT LIKE '%from%' 
                  AND pl.name NOT LIKE '[DELETED]%'
                  AND (pl.name LIKE '% Mother Ratelist%' OR pl.name LIKE '% Mother Rate List%' OR pl.name LIKE '[M]%' OR pl.name LIKE '%[M]')
                ORDER BY CASE WHEN pl.name = (SELECT name || ' Mother Ratelist' FROM labs WHERE id = ?) THEN 0 ELSE 1 END ASC,
                         pl.id DESC 
                LIMIT 1
            `).get(lab.id, lab.id) as { id: number } | undefined;
            if (mother) labMotherLists[lab.id] = mother.id;
        });

        // Preload all master package aliases
        const allAliases = db.prepare('SELECT master_package_id, alias_name FROM master_package_aliases').all() as any[];
        const aliasMap: { [mpId: number]: string[] } = {};
        allAliases.forEach(a => {
            if (!aliasMap[a.master_package_id]) aliasMap[a.master_package_id] = [];
            aliasMap[a.master_package_id].push(a.alias_name.trim().toUpperCase());
        });

        // Preload packages for all mother lists
        const motherPackagesByList: { [listId: number]: any[] } = {};
        Object.values(labMotherLists).forEach(listId => {
            motherPackagesByList[listId] = db.prepare('SELECT id, name, mrp, b2b_price, code_name FROM packages WHERE package_list_id = ?').all(listId) as any[];
        });

        const prices: any[] = [];

        labs.forEach(lab => {
            const motherListId = labMotherLists[lab.id];
            if (!motherListId) return;

            const listPkgs = motherPackagesByList[motherListId] || [];
            const pkgByName: { [name: string]: any } = {};
            const pkgByCode: { [code: string]: any } = {};

            listPkgs.forEach(p => {
                pkgByName[p.name.trim().toUpperCase()] = p;
                if (p.code_name) pkgByCode[p.code_name.trim().toUpperCase()] = p;
            });

            masterPackages.forEach(mp => {
                const mpName = mp.name.trim().toUpperCase();
                let matchedPkg = pkgByName[mpName];

                if (!matchedPkg && mp.code_name) {
                    matchedPkg = pkgByCode[mp.code_name.trim().toUpperCase()];
                }

                if (!matchedPkg) {
                    const aliases = aliasMap[mp.id] || [];
                    for (const alias of aliases) {
                        if (pkgByName[alias]) {
                            matchedPkg = pkgByName[alias];
                            break;
                        }
                    }
                }

                if (matchedPkg && matchedPkg.b2b_price > 0) {
                    prices.push({
                        test_id: mp.id,
                        lab_id: lab.id,
                        price: matchedPkg.b2b_price,
                        mrp: matchedPkg.mrp
                    });
                }
            });
        });

        res.json({
            tests: masterPackages,
            labs,
            prices
        });
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.post('/comparison/tests', isAdmin, (req, res) => {
    const { name, prices } = req.body;
    if (!name || typeof name !== 'string') return res.status(400).json({ message: "Test name is required" });

    try {
        const transaction = db.transaction(() => {
            const insertTest = db.prepare('INSERT INTO comparison_tests (name) VALUES (?)');
            const testResult = insertTest.run(name);
            const newTestId = testResult.lastInsertRowid;

            if (prices && Array.isArray(prices)) {
                const insertPrice = db.prepare('INSERT INTO comparison_prices (test_id, lab_id, price) VALUES (?, ?, ?)');
                for (const p of prices) {
                    if (p.lab_id && typeof p.price === 'number') {
                        insertPrice.run(newTestId, p.lab_id, p.price);
                    }
                }
            }
            return newTestId;
        });

        const newId = transaction();
        res.status(201).json({ id: newId, message: 'Test created successfully' });
    } catch (e: any) {
        res.status(e.message.includes("UNIQUE constraint failed") ? 409 : 500).json({ message: e.message.includes("UNIQUE") ? "Test already exists" : e.message });
    }
});

router.put('/comparison/tests/:id', isAdmin, (req, res) => {
    const testId = req.params.id;
    const { name, prices } = req.body;
    
    if (!name || typeof name !== 'string') return res.status(400).json({ message: "Test name is required" });

    try {
        const transaction = db.transaction(() => {
            db.prepare('UPDATE comparison_tests SET name = ? WHERE id = ?').run(name, testId);

            if (prices && Array.isArray(prices)) {
                db.prepare('DELETE FROM comparison_prices WHERE test_id = ?').run(testId);
                const insertPrice = db.prepare('INSERT INTO comparison_prices (test_id, lab_id, price) VALUES (?, ?, ?)');
                for (const p of prices) {
                    if (p.lab_id && typeof p.price === 'number') {
                        insertPrice.run(testId, p.lab_id, p.price);
                    }
                }
            }
        });
        transaction();
        res.json({ message: 'Test updated successfully' });
    } catch (e: any) {
        res.status(e.message.includes("UNIQUE constraint failed") ? 409 : 500).json({ message: e.message.includes("UNIQUE") ? "Test name already exists" : e.message });
    }
});

router.delete('/comparison/tests/:id', isAdmin, (req, res) => {
    try {
        db.prepare('DELETE FROM comparison_tests WHERE id = ?').run(req.params.id);
        res.status(204).end();
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.post('/comparison/labs', isAdmin, (req, res) => {
    const { name } = req.body;
    if (!name || typeof name !== 'string') return res.status(400).json({ message: "Lab name is required" });

    try {
        const result = db.prepare('INSERT INTO comparison_labs (name) VALUES (?)').run(name.trim());
        res.status(201).json({ id: result.lastInsertRowid, message: 'Lab created successfully' });
    } catch (e: any) {
        res.status(e.message.includes("UNIQUE constraint failed") ? 409 : 500).json({ message: e.message.includes("UNIQUE") ? "Lab already exists" : e.message });
    }
});

router.delete('/comparison/labs/:id', isAdmin, (req, res) => {
    try {
        db.prepare('DELETE FROM comparison_labs WHERE id = ?').run(req.params.id);
        res.status(204).end();
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.get('/admin/bi-metrics', isAdmin, (req, res) => {
    try {
        // 1. Most used tests
        const mostUsedTests = db.prepare(`
            SELECT package_name as name, COUNT(*) as count 
            FROM receipt_items 
            WHERE package_name IS NOT NULL AND package_name != ''
            GROUP BY package_name 
            ORDER BY count DESC 
            LIMIT 10
        `).all();

        // 2. Most used labs - Normalized and aggregated so uppercase/deleted variants coalesce cleanly
        const rawReceiptLabs = db.prepare(`
            SELECT DISTINCT r.id as receipt_id, pl.name as list_name, l.name as lab_name
            FROM receipts r
            JOIN receipt_items ri ON r.id = ri.receipt_id
            LEFT JOIN package_lists pl ON ri.package_list_id = pl.id
            LEFT JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id
            LEFT JOIN labs l ON COALESCE(ri.selected_lab_id,lpl.lab_id) = l.id
        `).all() as { receipt_id: number; list_name?: string; lab_name?: string }[];

        const countedReceiptsPerLab = new Map<string, Set<number>>();
        for (const row of rawReceiptLabs) {
            let lab = "APOLLO DIAGNOSTICS";
            if (row.lab_name) {
                lab = row.lab_name
                    .replace(/^\[DELETED\]\s*/i, "")
                    .replace(/_\d+$/, "")
                    .replace(/\s*\[M\]/i, "")
                    .trim()
                    .toUpperCase();
            } else if (row.list_name) {
                if (/lupin/i.test(row.list_name)) lab = "LUPIN DIAGNOSTICS";
                else if (/lal/i.test(row.list_name)) lab = "DR LAL";
                else if (/thyrocare/i.test(row.list_name)) lab = "THYROCARE";
                else if (/manipal/i.test(row.list_name)) lab = "MANIPAL TRUTEST";
                else lab = "APOLLO DIAGNOSTICS";
            }

            if (!countedReceiptsPerLab.has(lab)) countedReceiptsPerLab.set(lab, new Set<number>());
            countedReceiptsPerLab.get(lab)!.add(row.receipt_id);
        }

        const mostUsedLabs = Array.from(countedReceiptsPerLab.entries())
            .map(([name, set]) => ({ name, count: set.size }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 10);

        res.json({ mostUsedTests, mostUsedLabs });
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.get('/admin/system-status', isAdmin, (req, res) => {
    try {
        const os = require('os');
        const { execSync } = require('child_process');

        // RAM Metrics
        const totalMem = os.totalmem();
        const freeMem = os.freemem();
        const usedMem = totalMem - freeMem;
        const memPercentage = ((usedMem / totalMem) * 100).toFixed(1);

        // Uptime Metrics
        const uptime = os.uptime(); // in seconds

        // CPU Load
        const load = os.loadavg();

        // Disk Metrics for root partition
        let totalDisk = 0;
        let usedDisk = 0;
        let freeDisk = 0;
        let diskPercentage = '0';
        try {
            const dfOutput = execSync('df -k .').toString().split('\n');
            if (dfOutput.length > 1) {
                const dataLine = dfOutput[1];
                const parts = dataLine.trim().split(/\s+/);
                if (parts.length >= 5) {
                    totalDisk = parseInt(parts[1], 10) * 1024;
                    usedDisk = parseInt(parts[2], 10) * 1024;
                    freeDisk = parseInt(parts[3], 10) * 1024;
                    diskPercentage = parts[4].replace('%', '');
                }
            }
        } catch (diskErr) {
            console.error("Failed to read disk usage", diskErr);
        }

        // Database Metrics
        let dbSize = 0;
        try {
            const dbFilePath = db.name || path.join(__dirname, '..', 'data', 'data.db');
            if (fs.existsSync(dbFilePath)) {
                dbSize = fs.statSync(dbFilePath).size;
            }
        } catch (dbErr) {
            console.error("Failed to read database size", dbErr);
        }

        res.json({
            memory: {
                total: totalMem,
                free: freeMem,
                used: usedMem,
                percentage: parseFloat(memPercentage)
            },
            disk: {
                total: totalDisk,
                used: usedDisk,
                free: freeDisk,
                percentage: parseFloat(diskPercentage)
            },
            db: {
                size: dbSize
            },
            uptime: uptime,
            load: load
        });
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.get('/admin/user-requests', isAdmin, (_req, res) => {
    try {
        const rows = db.prepare(`
            SELECT id, name, email, requested_labs, min_monthly_volume, status, created_at
            FROM new_user_requests
            ORDER BY CASE WHEN status = 'PENDING' THEN 0 ELSE 1 END ASC, id DESC
        `).all() as any[];
        const labs = db.prepare('SELECT id, name FROM labs WHERE is_deleted = 0').all() as { id: number; name: string }[];
        const labMap = new Map(labs.map(l => [l.id, l.name]));

        const enriched = rows.map(r => {
            let labIds: number[] = [];
            try { labIds = JSON.parse(r.requested_labs || '[]'); } catch { labIds = []; }
            return {
                ...r,
                lab_names: labIds.map(id => labMap.get(Number(id)) || `Lab #${id}`)
            };
        });
        res.json(enriched);
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.post('/admin/user-requests/:id/approve', isAdmin, (req, res) => {
    const requestId = parseInt(req.params.id, 10);
    const { branchId, assigned_list_ids = [], alias, wallet_balance = 0 } = req.body;
    if (!branchId) {
        return res.status(400).json({ message: 'Please select a branch before approving.' });
    }
    try {
        const reqRow = db.prepare('SELECT * FROM new_user_requests WHERE id = ?').get(requestId) as any;
        if (!reqRow) {
            return res.status(404).json({ message: 'Request not found.' });
        }
        if (reqRow.status !== 'PENDING') {
            return res.status(400).json({ message: `Request is already ${reqRow.status}.` });
        }

        const existingUser = db.prepare('SELECT id FROM users WHERE LOWER(TRIM(username)) = ?').get(reqRow.email.toLowerCase());
        if (existingUser) {
            return res.status(409).json({ message: 'A user with this email already exists.' });
        }

        const initialBal = Number(wallet_balance) || 0;
        const result = db.transaction(() => {
            const insertRes = db.prepare(`
                INSERT INTO users (username, alias, password_hash, branchId, role, wallet_balance, allow_negative_balance, creation_blocked, report_blocked)
                VALUES (?, ?, ?, ?, 'CLIENT', ?, 0, ?, ?)
            `).run(
                reqRow.email,
                (alias && String(alias).trim()) || reqRow.name,
                reqRow.password_hash,
                Number(branchId),
                initialBal,
                initialBal <= -1 ? 1 : 0,
                initialBal <= -1 ? 1 : 0
            );

            const newUserId = Number(insertRes.lastInsertRowid);
            const insertAccess = db.prepare('INSERT OR IGNORE INTO user_package_list_access (user_id, package_list_id) VALUES (?, ?)');
            for (const listId of (Array.isArray(assigned_list_ids) ? assigned_list_ids : [])) {
                insertAccess.run(newUserId, Number(listId));
            }

            db.prepare("UPDATE new_user_requests SET status = 'APPROVED' WHERE id = ?").run(requestId);
            return newUserId;
        })();

        res.json({ id: result, message: 'User approved and B2B account created.' });
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.post('/admin/user-requests/:id/reject', isAdmin, (req, res) => {
    const requestId = parseInt(req.params.id, 10);
    try {
        const info = db.prepare("UPDATE new_user_requests SET status = 'REJECTED' WHERE id = ? AND status = 'PENDING'").run(requestId);
        if (info.changes === 0) {
            return res.status(404).json({ message: 'Pending request not found.' });
        }
        res.json({ message: 'Request rejected.' });
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

router.get('/admin/directory', isAuthenticated, (req, res) => {
    const user = (req.session as any).user as User;
    if (user.role !== 'ADMIN' && user.role !== 'GENERAL_EMPLOYEE' && user.role !== 'DATA_ENTRY') {
        return res.status(403).json({ message: 'Forbidden: Staff or Admin access required.' });
    }
    try {
        const fromDate = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '';
        const toDate = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '';
        const searchQ = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

        const receiptWhere: string[] = ['c.is_deleted = 0'];
        const receiptParams: any[] = [];
        const receiptIsoDateExpr = "(substr(r.created_at, 7, 4) || '-' || substr(r.created_at, 4, 2) || '-' || substr(r.created_at, 1, 2))";

        if (fromDate) {
            receiptWhere.push(`${receiptIsoDateExpr} >= ?`);
            receiptParams.push(fromDate);
        }
        if (toDate) {
            receiptWhere.push(`${receiptIsoDateExpr} <= ?`);
            receiptParams.push(toDate);
        }

        const receiptRows = db.prepare(`
            SELECT
                r.id as receipt_id,
                r.created_at as receipt_created_at,
                r.total_mrp,
                r.amount_final,
                r.num_tests,
                r.referred_by,
                r.acting_as_client_id,
                r.created_by_user_id as receipt_created_by,
                COALESCE(r.b2b_cost, (SELECT amount_deducted FROM transactions WHERE receipt_id = r.id AND type = 'RECEIPT_DEDUCTION' LIMIT 1), 0) as b2b_cost,
                u.alias as r_user_alias, u.username as r_username, u.role as r_user_role,
                cl.alias as r_client_alias, cl.username as r_client_username,
                c.id as customer_id, c.prefix, c.name as customer_name, c.mobile, c.email, c.dob,
                c.age, c.age_years, c.age_months, c.age_days, c.gender, c.created_at as cust_created_at,
                c.created_by_user_id as cust_created_by,
                cu.alias as cust_creator_alias, cu.username as cust_creator_username, cu.role as cust_creator_role
            FROM receipts r
            JOIN customers c ON r.customer_id = c.id
            JOIN users u ON r.created_by_user_id = u.id
            LEFT JOIN users cl ON r.acting_as_client_id = cl.id
            LEFT JOIN users cu ON c.created_by_user_id = cu.id
            WHERE ${receiptWhere.join(' AND ')}
            ORDER BY r.id DESC
        `).all(...receiptParams) as any[];

        // Also include customers without receipts created in the selected range (or all when unfiltered)
        const custWhere: string[] = [
            'c.is_deleted = 0',
            'NOT EXISTS (SELECT 1 FROM receipts r WHERE r.customer_id = c.id)'
        ];
        const custParams: any[] = [];
        const custIsoDateExpr = "(substr(c.created_at, 7, 4) || '-' || substr(c.created_at, 4, 2) || '-' || substr(c.created_at, 1, 2))";
        if (fromDate) {
            custWhere.push(`${custIsoDateExpr} >= ?`);
            custParams.push(fromDate);
        }
        if (toDate) {
            custWhere.push(`${custIsoDateExpr} <= ?`);
            custParams.push(toDate);
        }

        const custOnlyRows = db.prepare(`
            SELECT
                NULL as receipt_id,
                c.created_at as receipt_created_at,
                NULL as total_mrp,
                NULL as amount_final,
                0 as num_tests,
                NULL as referred_by,
                NULL as acting_as_client_id,
                c.created_by_user_id as receipt_created_by,
                NULL as b2b_cost,
                cu.alias as r_user_alias, cu.username as r_username, cu.role as r_user_role,
                NULL as r_client_alias, NULL as r_client_username,
                c.id as customer_id, c.prefix, c.name as customer_name, c.mobile, c.email, c.dob,
                c.age, c.age_years, c.age_months, c.age_days, c.gender, c.created_at as cust_created_at,
                c.created_by_user_id as cust_created_by,
                cu.alias as cust_creator_alias, cu.username as cust_creator_username, cu.role as cust_creator_role
            FROM customers c
            LEFT JOIN users cu ON c.created_by_user_id = cu.id
            WHERE ${custWhere.join(' AND ')}
            ORDER BY c.id DESC
        `).all(...custParams) as any[];

        const combined = [...receiptRows, ...custOnlyRows];

        // Batch fetch lab names for receipts and reports for all customers in this slice
        const receiptIds = combined.map(x => x.receipt_id).filter((id): id is number => id !== null);
        const customerIds = Array.from(new Set(combined.map(x => x.customer_id)));

        const labByReceiptId = new Map<number, string>();
        if (receiptIds.length > 0) {
            const labRows = db.prepare(`
                SELECT ri.receipt_id, l.name as lab_name
                FROM receipt_items ri
                LEFT JOIN lab_package_lists lpl ON ri.selected_lab_id IS NULL AND lpl.package_list_id = ri.package_list_id
                JOIN labs l ON l.id = COALESCE(ri.selected_lab_id,lpl.lab_id)
                WHERE ri.receipt_id IN (${receiptIds.map(() => '?').join(',')})
                  AND ri.package_list_id IS NOT NULL
                ORDER BY l.is_deleted ASC, l.id DESC
            `).all(...receiptIds) as { receipt_id: number; lab_name: string }[];
            for (const lr of labRows) {
                if (!labByReceiptId.has(lr.receipt_id)) {
                    labByReceiptId.set(lr.receipt_id, lr.lab_name);
                }
            }
        }

        const reportsByCustId = new Map<number, LabReport[]>();
        if (customerIds.length > 0) {
            const reports = db.prepare(`
                SELECT * FROM lab_reports
                WHERE customer_id IN (${customerIds.map(() => '?').join(',')})
                ORDER BY id DESC
            `).all(...customerIds) as LabReport[];
            for (const rep of reports) {
                if (typeof rep.customer_id === 'number') {
                    if (!reportsByCustId.has(rep.customer_id)) reportsByCustId.set(rep.customer_id, []);
                    reportsByCustId.get(rep.customer_id)!.push(rep);
                }
            }
        }

        let entries = combined.map(row => {
            const hasReceipt = row.receipt_id !== null;
            const displayDocId = hasReceipt ? `RCPT-${String(row.receipt_id).padStart(6, '0')}` : null;
            const displayCustomerId = `CUST-${String(row.customer_id).padStart(10, '0')}`;
            const fullCustomerName = row.prefix ? `${row.prefix} ${row.customer_name}` : row.customer_name;
            const dateParts = (row.receipt_created_at || '').split(' | ');
            const displayDate = dateParts.length >= 2 ? `${dateParts[0]} ${dateParts[1]}` : (row.receipt_created_at || '');

            const creator = row.r_user_alias || row.r_username || 'Unknown';
            const createdByUser = row.acting_as_client_id
                ? `${row.r_client_alias || row.r_client_username} [M.ENTRY BY - ${creator}]`
                : creator;

            const custCreator = row.cust_creator_alias || row.cust_creator_username || creator;
            const originName = row.acting_as_client_id
                ? (row.r_client_alias || row.r_client_username || custCreator)
                : custCreator;
            const originUid = row.acting_as_client_id || row.cust_created_by;
            const originType = row.acting_as_client_id
                ? 'Client (Master Entry)'
                : (row.r_user_role === 'CLIENT' ? 'Client' : (row.r_user_role === 'ADMIN' ? 'Admin' : 'Staff'));

            const custReports = reportsByCustId.get(row.customer_id) || [];
            const unreadCount = custReports.filter(r => !r.is_read).length;

            return {
                row_key: hasReceipt ? `rcpt-${row.receipt_id}` : `cust-${row.customer_id}`,
                receipt_id: row.receipt_id,
                display_doc_id: displayDocId,
                display_date: displayDate,
                receipt_amount_final: row.amount_final,
                display_amount: hasReceipt && typeof row.amount_final === 'number' ? `₹${row.amount_final.toFixed(2)}` : null,
                total_mrp: row.total_mrp,
                b2b_cost: row.b2b_cost || 0,
                num_tests: row.num_tests || 0,
                referred_by: row.referred_by || 'Self',
                lab_name: hasReceipt ? (labByReceiptId.get(row.receipt_id) || 'N/A') : 'N/A',
                created_by_user: createdByUser,
                customer_id: row.customer_id,
                display_customer_id: displayCustomerId,
                customer_name: fullCustomerName,
                mobile: row.mobile,
                email: row.email,
                dob_formatted: row.dob ? new Date(row.dob).toLocaleDateString('en-GB') : 'N/A',
                display_age: row.age_years !== null ? `${row.age_years}Y ${row.age_months || '0'}M ${row.age_days || '0'}D` : (row.age ? `${row.age} yrs` : 'N/A'),
                gender: row.gender,
                display_created_at: (row.cust_created_at || '').split(' | ')[0],
                origin_name: originName,
                origin_uid: originUid,
                origin_type: originType,
                creator_name: custCreator,
                reports: custReports,
                report_count: custReports.length,
                unread_report_count: unreadCount
            };
        });

        if (searchQ) {
            entries = entries.filter(e =>
                (e.display_doc_id || '').toLowerCase().includes(searchQ) ||
                e.customer_name.toLowerCase().includes(searchQ) ||
                e.display_customer_id.toLowerCase().includes(searchQ) ||
                (e.mobile || '').toLowerCase().includes(searchQ) ||
                (e.created_by_user || '').toLowerCase().includes(searchQ)
            );
        }

        res.json({ entries, from: fromDate || null, to: toDate || null });
    } catch (e: any) {
        res.status(500).json({ message: e.message });
    }
});

export default router;

