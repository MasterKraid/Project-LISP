import { db as defaultDb } from '../database';

export interface ItemToResolve {
    package_name: string;
    package_list_id?: number | null;
    b2b_price?: number;
    mrp?: number;
}

export interface ReceiptContext {
    id?: number;
    b2b_cost?: number;
    total_mrp?: number;
    amount_final?: number;
}

// Prepared statements for production database singleton
const getReceiptStmt = defaultDb.prepare('SELECT id, b2b_cost, total_mrp, amount_final, mother_b2b_cost FROM receipts WHERE id = ?');
const getItemsStmt = defaultDb.prepare('SELECT id, package_name, package_list_id, b2b_price, mrp, mother_cost FROM receipt_items WHERE receipt_id = ?');
const getParentListStmt = defaultDb.prepare('SELECT parent_package_list_id FROM package_lists WHERE id = ?');

const getAliasStmt = defaultDb.prepare(`
    SELECT mp.name as canonical_name, mp.code_name 
    FROM master_package_aliases mpa 
    JOIN master_packages mp ON mpa.master_package_id = mp.id 
    WHERE UPPER(TRIM(mpa.alias_name)) = ? 
    LIMIT 1
`);

const getMasterByNameStmt = defaultDb.prepare(`
    SELECT name, code_name FROM master_packages WHERE UPPER(TRIM(name)) = ? LIMIT 1
`);

const getCodeFromPkgsStmt = defaultDb.prepare(`
    SELECT code_name FROM packages WHERE UPPER(TRIM(name)) = ? AND code_name IS NOT NULL AND code_name != '' LIMIT 1
`);

const getLabForListStmt = defaultDb.prepare(`
    SELECT lab_id FROM lab_package_lists WHERE package_list_id = ? LIMIT 1
`);

const getMotherListForLabStmt = defaultDb.prepare(`
    SELECT pl.id, pl.name 
    FROM package_lists pl 
    JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id 
    JOIN labs l ON lpl.lab_id = l.id
    WHERE lpl.lab_id = ? 
      AND pl.name NOT LIKE '%from%' 
      AND (pl.name LIKE '% Mother Ratelist%' OR pl.name LIKE '[M]%' OR pl.name LIKE '%[M]')
    ORDER BY 
      l.is_deleted ASC,
      CASE WHEN pl.name LIKE '[DELETED]%' THEN 1 ELSE 0 END ASC,
      CASE WHEN pl.name = (SELECT name || ' Mother Ratelist' FROM labs WHERE id = ?) THEN 0 ELSE 1 END ASC,
      pl.id DESC 
    LIMIT 1
`);

const getDefaultActiveMotherStmt = defaultDb.prepare(`
    SELECT pl.id 
    FROM package_lists pl
    JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id
    JOIN labs l ON lpl.lab_id = l.id
    WHERE l.is_deleted = 0
      AND pl.name NOT LIKE '%from%'
      AND pl.name NOT LIKE '[DELETED]%'
      AND (pl.name LIKE '% Mother Ratelist%' OR pl.name LIKE '[M]%' OR pl.name LIKE '%[M]')
    ORDER BY 
      CASE WHEN UPPER(l.name) LIKE '%APOLLO%' THEN 0 ELSE 1 END ASC,
      pl.id DESC
    LIMIT 1
`);

const getFallbackNonDeletedMotherStmt = defaultDb.prepare(`
    SELECT pl.id FROM package_lists pl
    WHERE pl.name NOT LIKE '%from%'
      AND pl.name NOT LIKE '[DELETED]%'
      AND (pl.name LIKE '% Mother Ratelist%' OR pl.name LIKE '[M]%' OR pl.name LIKE '%[M]')
    ORDER BY 
      CASE WHEN UPPER(pl.name) LIKE '%APOLLO%' THEN 0 ELSE 1 END ASC,
      pl.id DESC
    LIMIT 1
`);

const getPkgExactStmt = defaultDb.prepare(`
    SELECT b2b_price, code_name FROM packages WHERE package_list_id = ? AND UPPER(TRIM(name)) = ? LIMIT 1
`);

const getPkgByCodeStmt = defaultDb.prepare(`
    SELECT b2b_price, code_name FROM packages WHERE package_list_id = ? AND code_name IS NOT NULL AND UPPER(TRIM(code_name)) = ? LIMIT 1
`);

export function resolveItemMotherCost(
    item: ItemToResolve, 
    receiptContext?: ReceiptContext, 
    customDb?: any
): { mother_cost: number; code_name: string } {
    const targetDb = customDb || defaultDb;
    const nameUpper = (item.package_name || '').trim().toUpperCase();
    if (!nameUpper) {
        return { mother_cost: 0, code_name: '' };
    }

    let code_name = '';
    let canonicalName = '';

    // 1. Alias lookup
    const aliasRow = customDb ? 
        targetDb.prepare(`
            SELECT mp.name as canonical_name, mp.code_name 
            FROM master_package_aliases mpa 
            JOIN master_packages mp ON mpa.master_package_id = mp.id 
            WHERE UPPER(TRIM(mpa.alias_name)) = ? 
            LIMIT 1
        `).get(nameUpper) : 
        getAliasStmt.get(nameUpper) as { canonical_name: string; code_name?: string } | undefined;

    if (aliasRow) {
        canonicalName = (aliasRow.canonical_name || '').trim().toUpperCase();
        if (aliasRow.code_name) code_name = aliasRow.code_name.trim().toUpperCase();
    }

    // 2. Master package lookup
    if (!code_name) {
        const masterRow = customDb ?
            targetDb.prepare('SELECT name, code_name FROM master_packages WHERE UPPER(TRIM(name)) = ? LIMIT 1').get(nameUpper) :
            getMasterByNameStmt.get(nameUpper) as { name: string; code_name?: string } | undefined;
        if (masterRow && masterRow.code_name) {
            code_name = masterRow.code_name.trim().toUpperCase();
        }
    }

    // 3. Item-list specific code lookup first (prevents another lab's code from leaking), then global fallback
    if (item.package_list_id) {
        const ownPkgCodeRow = (customDb ?
            targetDb.prepare("SELECT code_name FROM packages WHERE package_list_id = ? AND UPPER(TRIM(name)) = ? AND code_name IS NOT NULL AND code_name != '' LIMIT 1").get(item.package_list_id, nameUpper) :
            targetDb.prepare("SELECT code_name FROM packages WHERE package_list_id = ? AND UPPER(TRIM(name)) = ? AND code_name IS NOT NULL AND code_name != '' LIMIT 1").get(item.package_list_id, nameUpper)) as { code_name?: string } | undefined;
        if (ownPkgCodeRow && ownPkgCodeRow.code_name) {
            code_name = ownPkgCodeRow.code_name.trim().toUpperCase();
        }
    }
    if (!code_name) {
        const pkgCodeRow = customDb ?
            targetDb.prepare("SELECT code_name FROM packages WHERE UPPER(TRIM(name)) = ? AND code_name IS NOT NULL AND code_name != '' LIMIT 1").get(nameUpper) :
            getCodeFromPkgsStmt.get(nameUpper) as { code_name?: string } | undefined;
        if (pkgCodeRow && pkgCodeRow.code_name) {
            code_name = pkgCodeRow.code_name.trim().toUpperCase();
        }
    }

    // 4. Find Mother List for the item
    let targetMotherListId: number | null = null;
    if (item.package_list_id) {
        const labRow = (customDb ?
            targetDb.prepare('SELECT lab_id FROM lab_package_lists WHERE package_list_id = ? LIMIT 1').get(item.package_list_id) :
            getLabForListStmt.get(item.package_list_id)) as { lab_id: number } | undefined;

        // 4a. Highest Priority: Direct parent_package_list_id mapping (only if it belongs to the same lab or item has no lab)
        const parentRow = (customDb ?
            targetDb.prepare('SELECT parent_package_list_id FROM package_lists WHERE id = ?').get(item.package_list_id) :
            getParentListStmt.get(item.package_list_id)) as { parent_package_list_id?: number | null } | undefined;

        if (parentRow && parentRow.parent_package_list_id) {
            const parentLabRow = (customDb ?
                targetDb.prepare('SELECT lab_id FROM lab_package_lists WHERE package_list_id = ? LIMIT 1').get(parentRow.parent_package_list_id) :
                getLabForListStmt.get(parentRow.parent_package_list_id)) as { lab_id: number } | undefined;
            if (!labRow || !parentLabRow || labRow.lab_id === parentLabRow.lab_id) {
                targetMotherListId = parentRow.parent_package_list_id;
            }
        }

        // 4b. Secondary Priority: Mother list associated through lab assignment
        if (!targetMotherListId && labRow && labRow.lab_id) {
            const motherListRow = customDb ?
                targetDb.prepare(`
                    SELECT pl.id, pl.name 
                    FROM package_lists pl 
                    JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id 
                    JOIN labs l ON lpl.lab_id = l.id
                    WHERE lpl.lab_id = ? 
                      AND pl.name NOT LIKE '%from%' 
                      AND (pl.name LIKE '% Mother Ratelist%' OR pl.name LIKE '[M]%' OR pl.name LIKE '%[M]')
                    ORDER BY 
                      l.is_deleted ASC,
                      CASE WHEN pl.name LIKE '[DELETED]%' THEN 1 ELSE 0 END ASC,
                      CASE WHEN pl.name = (SELECT name || ' Mother Ratelist' FROM labs WHERE id = ?) THEN 0 ELSE 1 END ASC,
                      pl.id DESC 
                    LIMIT 1
                `).get(labRow.lab_id, labRow.lab_id) :
                getMotherListForLabStmt.get(labRow.lab_id, labRow.lab_id) as { id: number; name: string } | undefined;
            if (motherListRow) targetMotherListId = motherListRow.id;
        }
    }

    // Default to active lab mother ratelist if not found (prioritizing active APOLLO DIAGNOSTICS)
    if (!targetMotherListId) {
        const defaultMother = (customDb ? targetDb.prepare(`
            SELECT pl.id 
            FROM package_lists pl
            JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id
            JOIN labs l ON lpl.lab_id = l.id
            WHERE l.is_deleted = 0
              AND pl.name NOT LIKE '%from%'
              AND pl.name NOT LIKE '[DELETED]%'
              AND (pl.name LIKE '% Mother Ratelist%' OR pl.name LIKE '[M]%' OR pl.name LIKE '%[M]')
            ORDER BY 
              CASE WHEN UPPER(l.name) LIKE '%APOLLO%' THEN 0 ELSE 1 END ASC,
              pl.id DESC
            LIMIT 1
        `) : getDefaultActiveMotherStmt).get() as { id: number } | undefined;

        if (defaultMother) {
            targetMotherListId = defaultMother.id;
        } else {
            const fallbackMother = (customDb ? targetDb.prepare(`
                SELECT pl.id FROM package_lists pl
                WHERE pl.name NOT LIKE '%from%'
                  AND pl.name NOT LIKE '[DELETED]%'
                  AND (pl.name LIKE '% Mother Ratelist%' OR pl.name LIKE '[M]%' OR pl.name LIKE '%[M]')
                ORDER BY 
                  CASE WHEN UPPER(pl.name) LIKE '%APOLLO%' THEN 0 ELSE 1 END ASC,
                  pl.id DESC
                LIMIT 1
            `) : getFallbackNonDeletedMotherStmt).get() as { id: number } | undefined;
            if (fallbackMother) {
                targetMotherListId = fallbackMother.id;
            }
        }
    }

    // Helper to query package price by exact name
    const queryExact = (listId: number, name: string) => {
        return customDb ?
            targetDb.prepare('SELECT b2b_price, code_name FROM packages WHERE package_list_id = ? AND UPPER(TRIM(name)) = ? LIMIT 1').get(listId, name) :
            getPkgExactStmt.get(listId, name);
    };

    // Helper to query package price by code
    const queryCode = (listId: number, code: string) => {
        return customDb ?
            targetDb.prepare('SELECT b2b_price, code_name FROM packages WHERE package_list_id = ? AND code_name IS NOT NULL AND UPPER(TRIM(code_name)) = ? LIMIT 1').get(listId, code) :
            getPkgByCodeStmt.get(listId, code);
    };

    // 5. Look in target mother list
    let motherPrice: number | null = null;
    let resolvedCode = code_name;

    if (targetMotherListId) {
        // 5a. Exact name
        let match = queryExact(targetMotherListId, nameUpper) as { b2b_price: number; code_name?: string } | undefined;
        if (match) {
            motherPrice = match.b2b_price;
            if (match.code_name && !resolvedCode) resolvedCode = match.code_name;
        }

        // 5b. Canonical name from alias
        if (motherPrice === null && canonicalName) {
            match = queryExact(targetMotherListId, canonicalName) as { b2b_price: number; code_name?: string } | undefined;
            if (match) {
                motherPrice = match.b2b_price;
                if (match.code_name && !resolvedCode) resolvedCode = match.code_name;
            }
        }

        // 5c. By code_name
        if (motherPrice === null && resolvedCode) {
            match = queryCode(targetMotherListId, resolvedCode) as { b2b_price: number } | undefined;
            if (match) {
                motherPrice = match.b2b_price;
            }
        }
    }

    // 6. If not found in target list, search other mother ratelists in DB (strictly prioritizing active non-deleted lists first)
    if (motherPrice === null) {
        const otherMotherLists = targetDb.prepare(`
            SELECT pl.id 
            FROM package_lists pl
            LEFT JOIN lab_package_lists lpl ON pl.id = lpl.package_list_id
            LEFT JOIN labs l ON lpl.lab_id = l.id
            WHERE pl.name NOT LIKE '%from%'
              AND (pl.name LIKE '% Mother Ratelist%' OR pl.name LIKE '[M]%' OR pl.name LIKE '%[M]')
              AND pl.id != ?
            ORDER BY 
              COALESCE(l.is_deleted, 1) ASC,
              CASE WHEN pl.name LIKE '[DELETED]%' THEN 1 ELSE 0 END ASC,
              pl.id DESC
        `).all(targetMotherListId || 0) as { id: number }[];

        for (const ml of otherMotherLists) {
            let match = queryExact(ml.id, nameUpper) as { b2b_price: number; code_name?: string } | undefined;
            if (match) {
                motherPrice = match.b2b_price;
                if (match.code_name && !resolvedCode) resolvedCode = match.code_name;
                break;
            }
            if (canonicalName) {
                match = queryExact(ml.id, canonicalName) as { b2b_price: number; code_name?: string } | undefined;
                if (match) {
                    motherPrice = match.b2b_price;
                    if (match.code_name && !resolvedCode) resolvedCode = match.code_name;
                    break;
                }
            }
            if (resolvedCode) {
                match = queryCode(ml.id, resolvedCode) as { b2b_price: number } | undefined;
                if (match) {
                    motherPrice = match.b2b_price;
                    break;
                }
            }
        }
    }

    // 7. Child ratelist price fallback
    if (motherPrice === null) {
        if (typeof item.b2b_price === 'number' && item.b2b_price > 0) {
            motherPrice = item.b2b_price;
        } else if (item.package_list_id) {
            const childPkg = queryExact(item.package_list_id, nameUpper) as { b2b_price: number; code_name?: string } | undefined;
            if (childPkg && childPkg.b2b_price > 0) {
                motherPrice = childPkg.b2b_price;
                if (childPkg.code_name && !resolvedCode) resolvedCode = childPkg.code_name;
            }
        }
    }

    // 8. Proportional fallback from receipt b2b_cost
    if ((motherPrice === null || motherPrice === 0) && receiptContext) {
        if (receiptContext.b2b_cost && receiptContext.b2b_cost > 0 && receiptContext.total_mrp && receiptContext.total_mrp > 0 && item.mrp && item.mrp > 0) {
            motherPrice = Math.round(((item.mrp / receiptContext.total_mrp) * receiptContext.b2b_cost) * 100) / 100;
        }
    }

    return {
        mother_cost: motherPrice || 0,
        code_name: resolvedCode || ''
    };
}

export function getReceiptMotherB2BCost(receiptId: number, customDb?: any): number {
    try {
        const targetDb = customDb || defaultDb;
        const receipt = (customDb ?
            targetDb.prepare('SELECT id, b2b_cost, total_mrp, amount_final, mother_b2b_cost FROM receipts WHERE id = ?').get(receiptId) :
            getReceiptStmt.get(receiptId)) as (ReceiptContext & { mother_b2b_cost?: number }) | undefined;

        if (receipt && typeof receipt.mother_b2b_cost === 'number' && receipt.mother_b2b_cost > 0) {
            return receipt.mother_b2b_cost;
        }

        const items = (customDb ?
            targetDb.prepare('SELECT id, package_name, package_list_id, b2b_price, mrp, mother_cost FROM receipt_items WHERE receipt_id = ?').all(receiptId) :
            getItemsStmt.all(receiptId)) as (ItemToResolve & { mother_cost?: number })[];

        let total = 0;
        for (const it of items) {
            if (typeof it.mother_cost === 'number' && it.mother_cost > 0) {
                total += it.mother_cost;
            } else {
                const res = resolveItemMotherCost(it, receipt, targetDb);
                total += res.mother_cost;
            }
        }
        if (total === 0 && receipt && receipt.b2b_cost && receipt.b2b_cost > 0) {
            total = receipt.b2b_cost;
        }
        return total;
    } catch (e) {
        console.error('Error resolving mother cost for receipt', receiptId, e);
        return 0;
    }
}
