import { Router, Request, Response } from 'express';
import { db } from '../database';
import { isAuthenticated, isAdmin, getISTDateTimeString } from './shared';
import { User } from '../types';

const router = Router();
export default router;

function actor(req: Request): User {
  return (req.session as any).user;
}
export function required(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw Error('Complete all required fields.');
  return value.trim().replace(/\s+/g, ' ');
}
export function amount(n: unknown) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1e9) throw Error('Invalid amount.');
  return Math.round(n * 100) / 100;
}
function count(n: unknown) {
  if (!Number.isSafeInteger(n) || Number(n) < 0 || Number(n) > 1e9)
    throw Error('Use non-negative whole quantities.');
  return Number(n);
}

export function operation(fn: (req: Request) => unknown) {
  return (req: Request, res: Response) => {
    try {
      res.json(db.transaction(() => fn(req))());
    } catch (e: any) {
      res.status(e.status || 400).json({
        message:
          e.code === 'SQLITE_CONSTRAINT_UNIQUE'
            ? 'This code already exists. Edit the existing record.'
            : e.message,
      });
    }
  };
}

function branchOf(req: Request) {
  const user = db.prepare('SELECT role,branchId,material_access FROM users WHERE id=?').get(actor(req).id) as User;
  if (user?.role !== actor(req).role) throw Object.assign(Error('Refresh your account.'), { status: 403 });
  if (user.role !== 'ADMIN' && !(user.role === 'CLIENT' && user.material_access))
    throw Object.assign(Error('Material access is disabled.'), { status: 403 });
  const branch = user.role === 'ADMIN' ? Number(req.query.branch || user.branchId) : user.branchId;
  const source = db.prepare('SELECT COALESCE(stock_source,id) FROM branches WHERE id=?').pluck().get(branch);
  if (!source) throw Error('Unknown branch.');
  return Number(source);
}

// Pending lines reserve stock. Only handover or dispatch changes on-hand counts.
const inventory = `SELECT m.*, quantity-COALESCE((
    SELECT SUM(l.quantity) FROM material_lines l JOIN material_orders o ON o.id=l.order_id
    WHERE l.item=m.id AND o.status='Pending'),0) AS available FROM materials m WHERE branch=?`;
function itemFor(branch: number, id: number) {
  const item = db.prepare(inventory + ' AND id=?').get(branch, id) as any;
  if (!item) throw Error('Item not found in this branch.');
  return item;
}
function move(item: any, delta: number, reason: string, user: User) {
  if (item.available + delta < 0) throw Error('Insufficient unreserved stock.');
  const balance = count(item.quantity + delta);
  db.prepare('UPDATE materials SET quantity=? WHERE id=?').run(balance, item.id);
  db.prepare('INSERT INTO stock_movements(item,delta,balance,reason,actor,created) VALUES(?,?,?,?,?,?)').run(
    item.id,
    delta,
    balance,
    reason,
    user.username,
    getISTDateTimeString(),
  );
}

router.get(
  '/materials',
  isAuthenticated,
  operation((req) => {
    const user = actor(req),
      branch = branchOf(req),
      admin = user.role === 'ADMIN';
    const items = db.prepare(inventory + ' ORDER BY name').all(branch) as any[];
    const orders = db
      .prepare('SELECT * FROM material_orders WHERE branch=? AND (? OR client=?) ORDER BY id DESC')
      .all(branch, Number(admin), user.id) as any[];
    const lines = db.prepare('SELECT * FROM material_lines WHERE order_id=?');
    return {
      items: admin
        ? items
        : items
            .filter((i) => !i.archived)
            .map(({ id, name, code, unit, price, available }) => ({
              id,
              name,
              code,
              unit,
              price,
              available: available > 0,
            })),
      orders: orders.map((o) => ({ ...o, lines: lines.all(o.id) })),
      movements: admin
        ? db
            .prepare(
              'SELECT s.*,m.code,m.name FROM stock_movements s JOIN materials m ON m.id=s.item WHERE branch=? ORDER BY s.id DESC',
            )
            .all(branch)
        : [],
    };
  }),
);

router.post(
  '/materials/import',
  isAdmin,
  operation((req) => {
    const branch = branchOf(req);
    const { rows, source } = req.body;
    if (source !== branch) throw Error('Stock location changed. Refresh and retry.');
    if (!Array.isArray(rows) || !rows.length) throw Error('No items found.');
    const seen = new Set<string>();
    let created = 0;
    const lookup = db.prepare('SELECT id FROM materials WHERE branch=? AND code=?');
    const insert = db.prepare('INSERT INTO materials(branch,code,name,unit,price,minimum) VALUES(?,?,?,?,?,?)');
    const update = db.prepare('UPDATE materials SET name=?,unit=?,price=?,minimum=? WHERE id=?');
    for (const r of rows) {
      try {
        const code = required(r.code).toUpperCase();
        if (seen.has(code)) throw Error('Duplicate item code ' + code);
        seen.add(code);
        const existing = lookup.get(branch, code) as { id: number } | undefined;
        const old = existing && itemFor(branch, existing.id);
        if (old?.archived) throw Error(code + ' is archived. Restore it first.');
        const unit = required(r.unit);
        if (old?.quantity && old.unit !== unit) throw Error('Cannot change the unit of stocked items.');
        function number(value: string, fallback: number) {
          if (value === '') return fallback;
          if (typeof value !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(value))
            throw Error('Invalid quantity or price.');
          return Number(value);
        }
        const price = Math.round(amount(number(r.price, (old?.price ?? 0) / 100)) * 100);
        const minimum = count(number(r.minimum, old?.minimum ?? 0));
        const quantity = count(number(r.quantity, old?.quantity ?? 0));
        const name = required(r.name);
        let id = existing?.id;
        if (id) update.run(name, unit, price, minimum, id);
        else {
          id = Number(insert.run(branch, code, name, unit, price, minimum).lastInsertRowid);
          created++;
        }
        const delta = quantity - (old?.quantity ?? 0);
        if (delta) move(old || itemFor(branch, id), delta, 'Excel stock count', actor(req));
      } catch (e: any) {
        throw Error('Row ' + r.rowNumber + ' · ' + e.message);
      }
    }
    return { created, updated: rows.length - created };
  }),
);

router.post(
  '/materials/items',
  isAdmin,
  operation((req) => {
    const branch = branchOf(req),
      b = req.body;
    const fields = [
      required(b.code).toUpperCase(),
      required(b.name),
      required(b.unit),
      Math.round(amount(b.price) * 100),
      count(b.minimum),
    ];
    if (b.id) {
      const old = itemFor(branch, b.id);
      if (old.unit !== fields[2] && old.quantity > 0) throw Error('Empty stock before changing units.');
      if (b.archived && old.quantity !== old.available) throw Error('Resolve pending orders before archiving.');
      db.prepare('UPDATE materials SET code=?,name=?,unit=?,price=?,minimum=?,archived=? WHERE id=?').run(
        ...fields,
        Number(!!b.archived),
        old.id,
      );
    } else {
      const id = db
        .prepare('INSERT INTO materials(code,name,unit,price,minimum,branch) VALUES(?,?,?,?,?,?)')
        .run(...fields, branch).lastInsertRowid;
      if (b.quantity) move(itemFor(branch, Number(id)), count(b.quantity), 'Opening stock', actor(req));
    }
    return { ok: true };
  }),
);
router.post(
  '/materials/move',
  isAdmin,
  operation((req) => {
    const item = itemFor(branchOf(req), req.body.id);
    const qty = count(req.body.quantity);
    const delta = req.body.mode === 'Count' ? qty - item.quantity : req.body.mode === 'Out' ? -qty : qty;
    if (!delta || !['In', 'Out', 'Count'].includes(req.body.mode) || item.archived)
      throw Error('Select an active item and a stock change.');
    move(item, delta, req.body.mode + ' · ' + required(req.body.reason), actor(req));
    return { ok: true };
  }),
);

router.post(
  '/materials/orders',
  isAuthenticated,
  operation((req) => {
    const user = actor(req),
      branch = branchOf(req),
      lines = req.body.lines;
    if (user.role !== 'CLIENT' || !Array.isArray(lines) || !lines.length)
      throw Error('Select materials to order.');
    const date = getISTDateTimeString();
    const id = db
      .prepare(
        "INSERT INTO material_orders(branch,client,client_name,status,created,updated) VALUES(?,?,?,'Pending',?,?)",
      )
      .run(branch, user.id, user.alias || user.username, date, date).lastInsertRowid;
    for (const line of lines) {
      const item = itemFor(branch, line.id);
      if (item.archived || !count(line.quantity) || line.quantity > item.available)
        throw Error('Requested quantity unavailable for ' + item.name + '. Reduce the quantity.');
      if (line.price !== item.price) throw Error('Prices changed. Refresh and review your order.');
      db.prepare(
        'INSERT INTO material_lines(order_id,item,quantity,price,code,name,unit) VALUES(?,?,?,?,?,?,?)',
      ).run(id, item.id, line.quantity, item.price, item.code, item.name, item.unit);
    }
    return { id };
  }),
);

router.post(
  '/materials/orders/:id',
  isAdmin,
  operation((req) => {
    const branch = branchOf(req),
      user = actor(req),
      status = req.body.status;
    const order = db
      .prepare('SELECT * FROM material_orders WHERE id=? AND branch=?')
      .get(req.params.id, branch) as any;
    if (
      !order ||
      !(
        order.status === 'Pending'
          ? ['Rejected', 'Dispatched', 'Handed over']
          : order.status === 'Dispatched'
            ? ['Delivered']
            : []
      ).includes(status)
    )
      throw Error('Order no longer available for this action.');
    db.prepare('UPDATE material_orders SET status=?,updated=?,handled_by=? WHERE id=?').run(
      status,
      getISTDateTimeString(),
      user.username,
      order.id,
    );
    if (status === 'Dispatched' || status === 'Handed over') {
      for (const line of db.prepare('SELECT * FROM material_lines WHERE order_id=?').all(order.id) as any[])
        move(
          itemFor(branch, line.item),
          -line.quantity,
          `${status} · Order #${order.id} · ${order.client_name}`,
          user,
        );
    }
    return { ok: true };
  }),
);

function selfOnly(req: Request) {
  if (req.headers['x-acting-as-client-id'])
    throw Object.assign(Error('Switch to your own admin account.'), { status: 403 });
}
router.get(
  '/custom-tests',
  isAdmin,
  operation((req) => {
    selfOnly(req);
    return db.prepare('SELECT * FROM custom_tests ORDER BY name').all();
  }),
);
router.post(
  '/custom-tests',
  isAdmin,
  operation((req) => {
    selfOnly(req);
    const b = req.body;
    const fields = [
      required(b.code).toUpperCase(),
      required(b.name).toUpperCase(),
      amount(b.mrp),
      amount(b.b2b_price),
      amount(b.mother_cost),
    ];
    if (b.id)
      db.prepare('UPDATE custom_tests SET code=?,name=?,mrp=?,b2b_price=?,mother_cost=? WHERE id=?').run(
        ...fields,
        b.id,
      );
    else
      db.prepare(
        `INSERT INTO custom_tests(code,name,mrp,b2b_price,mother_cost) VALUES(?,?,?,?,?)
         ON CONFLICT(code,name) DO UPDATE SET mrp=excluded.mrp,b2b_price=excluded.b2b_price,mother_cost=excluded.mother_cost`,
      ).run(...fields);
    return db.prepare('SELECT * FROM custom_tests WHERE code=? AND name=?').get(fields[0], fields[1]);
  }),
);

router.get(
  '/test-information',
  isAdmin,
  operation(() =>
    (db.prepare('SELECT * FROM test_information ORDER BY name').all() as any[]).map((row) => ({
      ...JSON.parse(row.details),
      id: row.id,
      code: row.code,
      name: row.name,
      lab: row.lab,
    })),
  ),
);
router.post(
  '/test-information',
  isAdmin,
  operation((req) => {
    const rows = req.body.rows;
    if (!Array.isArray(rows) || !rows.length) throw Error('No records supplied.');
    for (const row of rows) {
      const fields = [
        required(row.code).toUpperCase(),
        required(row.name),
        required(row.lab),
        JSON.stringify(row),
      ];
      if (row.id)
        db.prepare('UPDATE test_information SET code=?,name=?,lab=?,details=? WHERE id=?').run(...fields, row.id);
      else
        db.prepare(
          `INSERT INTO test_information(code,name,lab,details) VALUES(?,?,?,?)
            ON CONFLICT(code,lab) DO UPDATE SET name=excluded.name,details=excluded.details`,
        ).run(...fields);
    }
    return { ok: true };
  }),
);
router.delete(
  '/test-information/:id',
  isAdmin,
  operation((req) => {
    db.prepare('DELETE FROM test_information WHERE id=?').run(req.params.id);
    return { ok: true };
  }),
);
