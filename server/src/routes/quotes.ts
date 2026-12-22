import { Router } from 'express';
import { db } from '../database';
import { User } from '../types';
import { isAdmin, getISTDateTimeString } from './shared';
import { operation, required, amount } from './operations';
import { resolveItemMotherCost } from './motherCostResolver';

const router = Router();
export default router;
export const today = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
function quote(body: any) {
  const { rows, options } = body;
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(options) || !options.length || options.length > 4)
    throw Error('Select tests and up to four laboratories.');
  if (new Set(options.map((o) => Number(o.labId))).size !== options.length)
    throw Error('Choose different laboratories.');
  const priced = options.map((o) => {
    const lab = db
      .prepare(
        'SELECT name FROM labs JOIN lab_package_lists ON labs.id=lab_id WHERE lab_id=? AND package_list_id=? AND is_deleted=0',
      )
      .get(o.labId, o.listId) as any;
    if (!lab) throw Error('Select a valid lab and rate list.');
    const items = rows.map((row) => {
      const name = required(row.name),
        discount = amount(row.discount);
      if (discount > 100) throw Error('Discount cannot exceed 100%.');
      const pkg =
        row.custom ||
        db
          .prepare(
            'SELECT * FROM packages WHERE package_list_id=? AND upper(trim(name))=upper(?) ORDER BY id LIMIT 1',
          )
          .get(o.listId, name);
      if (!pkg) return null;
      const mrp = amount(pkg.mrp),
        b2b_price = amount(pkg.b2b_price || 0);
      const mother_cost = row.custom
        ? amount(pkg.mother_cost)
        : resolveItemMotherCost({ package_name: name, package_list_id: o.listId, mrp, b2b_price }).mother_cost;
      return {
        name: pkg.name,
        mrp,
        b2b_price,
        mother_cost,
        discount,
        package_list_id: o.listId,
        custom_code: row.custom ? required(pkg.custom_code) : undefined,
      };
    });
    const total = items.includes(null)
      ? null
      : Math.round(items.reduce((n, i) => n + i!.mrp * (1 - i!.discount / 100), 0));
    return { labId: o.labId, listId: o.listId, lab: lab.name, items, total };
  });
  return { ...body, options: priced };
}
router.get(
  '/quotes/lists',
  isAdmin,
  operation(() => db.prepare('SELECT id,name FROM package_lists ORDER BY name').all()),
);
router.post(
  '/quotes/preview',
  isAdmin,
  operation((req) => {
    if (req.headers['x-acting-as-client-id']) throw Error('Switch to your admin account.');
    return quote(req.body);
  }),
);
router.post(
  '/estimates',
  isAdmin,
  operation((req) => {
    const user = (req.session as any).user as User;
    if (req.headers['x-acting-as-client-id']) throw Error('Switch to your admin account.');
    const data = quote(req.body),
      { patient, valid_until, status, notes, referred_by } = data;
    if (req.body.reviewed && JSON.stringify(req.body.reviewed) !== JSON.stringify(data.options))
      throw Error('Prices changed. Review the updated quote before saving.');
    const primary = data.options.find((o: any) => o.total !== null);
    if (!primary) throw Error('At least one lab must offer every selected test.');
    if (
      !['Generated', 'Draft'].includes(status) ||
      !Number.isFinite(Date.parse(valid_until)) ||
      new Date(valid_until).toISOString().slice(0, 10) !== valid_until ||
      !/^\d{4}-\d{2}-\d{2}$/.test(valid_until) ||
      valid_until < today()
    )
      throw Error('Check estimate status and validity date.');
    if (
      !patient ||
      (patient.age_years != null &&
        (!Number.isInteger(patient.age_years) || patient.age_years < 0 || patient.age_years > 120))
    )
      throw Error('Check patient age.');
    const now = getISTDateTimeString();
    let customer = patient.id;
    if (!customer) {
      // The original schema requires a customer. Keep unregistered quote patients out of the directory.
      const prior = data.id && (db.prepare('SELECT customer_id FROM estimates WHERE id=?').get(data.id) as any);
      if (prior && db.prepare('SELECT id FROM customers WHERE id=? AND is_deleted=1').get(prior.customer_id))
        customer = prior.customer_id;
      else
        customer = db
          .prepare(
            'INSERT INTO customers(name,created_at,updated_at,created_by_user_id,is_deleted) VALUES(?,?,?,?,1)',
          )
          .run(patient.name || 'Anonymous', now, now, user.id).lastInsertRowid;
    }
    delete data.reviewed;
    const fields = [
      customer,
      primary.total,
      referred_by || '',
      notes || '',
      JSON.stringify(data),
      status,
      valid_until,
    ];
    let id = data.id;
    if (id) {
      if (
        !db
          .prepare(
            "UPDATE estimates SET customer_id=?,amount_after_discount=?,referred_by=?,notes=?,snapshot=?,status=?,valid_until=? WHERE id=? AND status IN ('Draft','Generated')",
          )
          .run(...fields, id).changes
      )
        throw Error('Estimate is no longer editable.');
      db.prepare('DELETE FROM estimate_items WHERE estimate_id=?').run(id);
    } else {
      id = db
        .prepare(
          'INSERT INTO estimates(customer_id,amount_after_discount,referred_by,notes,snapshot,status,valid_until,branch_id,created_at,created_by_user_id) VALUES(?,?,?,?,?,?,?,?,?,?)',
        )
        .run(...fields, user.branchId, now, user.id).lastInsertRowid;
    }
    const insert = db.prepare(
      'INSERT INTO estimate_items(estimate_id,package_name,mrp,discount_percentage) VALUES(?,?,?,?)',
    );
    for (const item of primary.items) insert.run(id, item.name, item.mrp, item.discount);
    return { id };
  }),
);
router.post(
  '/estimates/:id/cancel',
  isAdmin,
  operation((req) => {
    if (
      !db
        .prepare("UPDATE estimates SET status='Cancelled' WHERE id=? AND status IN ('Draft','Generated')")
        .run(req.params.id).changes
    )
      throw Error('Cannot cancel this estimate.');
    return { ok: true };
  }),
);
router.get(
  '/admin/estimates',
  isAdmin,
  operation(() =>
    db
      .prepare(
        `SELECT e.id,e.created_at,e.valid_until,e.converted_receipt_id,
    CASE WHEN e.status='Generated' AND e.valid_until<? THEN 'Expired' ELSE e.status END status,
    CASE WHEN e.snapshot IS NULL THEN c.name ELSE COALESCE(NULLIF(json_extract(e.snapshot,'$.patient.name'),''),'Anonymous') END customer_name,
    e.amount_after_discount, json_array_length(e.snapshot,'$.options') AS labs
    FROM estimates e JOIN customers c ON e.customer_id=c.id ORDER BY e.id DESC`,
      )
      .all(today()),
  ),
);
router.get(
  '/estimates/:id',
  isAdmin,
  operation((req) => {
    const estimate = db.prepare('SELECT * FROM estimates WHERE id=?').get(req.params.id) as any;
    if (!estimate) throw Error('Estimate not found.');
    if (estimate.status === 'Generated' && estimate.valid_until && estimate.valid_until < today())
      estimate.status = 'Expired';
    estimate.snapshot = JSON.parse(estimate.snapshot || 'null');
    const customer =
      estimate.snapshot?.patient || db.prepare('SELECT * FROM customers WHERE id=?').get(estimate.customer_id);
    return {
      estimate,
      customer: { ...customer, name: customer.name || 'Anonymous' },
      items: db.prepare('SELECT * FROM estimate_items WHERE estimate_id=?').all(estimate.id),
      branch: db.prepare('SELECT * FROM branches WHERE id=?').get(estimate.branch_id),
    };
  }),
);
