import express from 'express';
import { Server } from 'http';
import { AddressInfo } from 'net';

// Exercise the actual routes, migrations and transactions against an ephemeral SQLite database.
jest.mock('better-sqlite3', () => {
  const SQLite = jest.requireActual('better-sqlite3');
  return function () {
    return new SQLite(':memory:');
  };
});
import { db, initDb } from '../database';
let server: Server;
let base: string;
beforeAll(async () => {
  initDb();
  initDb();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).session = { user: db.prepare('SELECT * FROM users WHERE id=?').get(Number(req.headers.actor)) };
    next();
  });
  app.use(require('../routes').default);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}, 30000);
afterAll(() => {
  server?.close();
  db.close();
});
async function call(
  path: string,
  body?: any,
  user = 1,
  deny = false,
  method = body ? 'POST' : 'GET',
  proxy = false,
) {
  const res = await fetch(base + path, {
    method,
    headers: {
      actor: String(user),
      'content-type': 'application/json',
      ...(proxy ? { 'x-acting-as-client-id': '3' } : {}),
    },
    body: JSON.stringify(body),
  });
  const result: any = res.status === 204 ? null : await res.json();
  if (res.ok === deny) throw Error(path + ' ' + res.status + ' ' + JSON.stringify(result));
  return result;
}
test('stock permissions, branch isolation, reservations, full handover, rejection and history', async () => {
  db.exec("INSERT INTO branches(name,address,phone) VALUES('Other','Other','123')");
  await call('/materials', undefined, 3, true);
  const client = await call('/users/3');
  await call('/users/3', { ...client, material_access: true }, 1, false, 'PUT');
  const item = { code: 'M1', name: 'Vial', price: 2.55, quantity: 5, minimum: 2, unit: 'pcs' };
  await call('/materials/items', item);
  await call('/materials/items?branch=2', { ...item, quantity: 40 });
  await call('/materials/items', { ...item, code: 'M2', price: 0, quantity: 0 });
  const catalog = await call('/materials?branch=2', undefined, 3);
  expect(catalog.items).toHaveLength(2);
  expect(catalog.items[0]).not.toHaveProperty('quantity');
  expect(catalog.items[0].available).toBe(true);
  expect(catalog.items[1].available).toBe(false);
  const orders = '/materials/orders';
  const order = (quantity: number, id = 1) => ({ lines: [{ id, quantity, price: 255 }] });
  await call(orders, order(1, 2), 3, true);
  await call(orders, order(6), 3, true);
  await call(orders, order(5), 3);
  await call(orders, order(1), 3, true);
  await call('/materials/move', { id: 1, mode: 'Out', quantity: 1, reason: 'test' }, 1, true);
  await call(orders + '/1', { status: 'Rejected' });
  await call(orders, order(3), 3);
  await call(orders + '/2', { status: 'Handed over' });
  await call(orders + '/2', { status: 'Handed over' }, 1, true);
  await call(orders, order(1), 3);
  await call(orders + '/3', { status: 'Dispatched' });
  await call(orders + '/3', { status: 'Delivered' });
  await call('/materials/move', { id: 1, mode: 'In', quantity: 2, reason: 'restock' });
  await call('/materials/move', { id: 1, mode: 'Count', quantity: 2, reason: 'count' });
  await call('/materials/move', { id: 1, mode: 'Out', quantity: 1, reason: 'manual' });
  expect((await call('/materials')).items[0].quantity).toBe(1);
  expect((await call('/materials?branch=2')).items[0].quantity).toBe(40);
  expect((await call('/materials')).movements).toHaveLength(6);
  await call('/users/3', { ...client, material_access: false }, 1, false, 'PUT');
  await call(orders, order(1), 3, true);
  expect(db.prepare('SELECT * FROM transactions').all()).toHaveLength(0);
});
test('technical directory upsert, lab separation, deletion and permissions', async () => {
  const path = '/test-information',
    test = { code: 'T1', name: 'Test', lab: 'A', tat: '2 days' };
  await call(path, { rows: [test, { ...test, lab: 'B' }] });
  await call(path, { rows: [{ ...test, tat: '1 day' }] });
  expect(await call(path)).toHaveLength(2);
  expect((await call(path))[0].tat).toBe('1 day');
  await call(path + '/1', undefined, 1, false, 'DELETE');
  expect(await call(path)).toHaveLength(1);
  for (const user of [2, 3])
    for (const target of [path, '/custom-tests', '/admin/estimates', '/estimates/1'])
      await call(target, undefined, user, true);
});
const custom = { code: 'TC', name: 'Basic Health Check', mrp: 350, b2b_price: 140, mother_cost: 70 };
const payload = {
  footer_kind: 'final',
  customer_data: { name: 'Demo', gender: 'Male', age_years: 26 },
  lab_id: 1,
  package_list_id: 1,
  total_mrp: 350,
  amount_received: 350,
  amount_due: 0,
  amount_final: 350,
  payment_method: 'Cash',
  items: [{ ...custom, custom_code: 'TC', discount: 0 }],
};
const context = { branch: { id: 1 } };
test('custom tests preserve prices and lab even with a same-name package and a shared list', async () => {
  await call('/custom-tests', custom, 1, true, 'POST', true);
  await call('/custom-tests', custom);
  await call('/custom-tests', { ...custom, name: ' basic health check ', mrp: 555 });
  expect((await call('/custom-tests')).map((t: any) => t.mrp)).toEqual([555]);
  for (const u of [2, 3]) await call('/receipts', { payload, context }, u, true);
  await call('/receipts', { payload, context }, 1, true, 'POST', true);
  for (const lab of [1, 2]) {
    const { newReceipt: r } = await call('/receipts', { payload: { ...payload, lab_id: lab }, context });
    expect(r.mother_b2b_cost).toBe(70);
    const detail = await call('/receipts/' + r.id);
    expect(detail.receipt.lab_id).toBe(lab);
    expect(detail.items[0]).toMatchObject({ mrp: 350, code_name: 'TC', b2b_price: 140, mother_cost: 70 });
    const entry = (await call('/data-entry/receipts'))[0];
    expect(entry.lab_id).toBe(lab);
    expect(JSON.stringify(entry)).toContain('TC');
    expect((await call('/receipts'))[0].lab_name).toBe(detail.receipt.lab_name);
    expect((await call('/admin/directory')).entries.find((e: any) => e.receipt_id === r.id).lab_name).toBe(
      detail.receipt.lab_name,
    );
    await call(
      '/receipts/' + r.id,
      { payload: { ...payload, lab_id: lab, items: [{ ...payload.items[0], mother_cost: 0 }] } },
      1,
      false,
      'PUT',
    );
    expect((await call('/receipts/' + r.id)).items[0].mother_cost).toBe(0);
  }
  expect((await call('/admin/bi-metrics')).mostUsedLabs.map((l: any) => l.count)).toEqual([1, 1]);
});
test('estimate drafts, partial comparisons, expiry, cancellation, conversion once, wallet isolation', async () => {
  const q = {
    valid_until: '2099-01-01',
    patient: {},
    status: 'Draft',
    rows: [{ name: 'Basic Health Check', discount: 10 }],
    options: [
      { labId: 1, listId: 1 },
      { labId: 2, listId: 2 },
    ],
  };
  await call('/estimates', q, 2, true);
  await call('/estimates', q, 3, true);
  const { id } = await call('/estimates', q);
  const convert = () => ({ payload: { ...payload, estimate_id: id }, context });
  await call('/receipts', convert(), 1, true);
  await call('/estimates', { ...q, id, status: 'Generated' });
  const saved = await call('/estimates/' + id);
  expect(saved.estimate.snapshot.options.map((o: any) => o.total)).toEqual([1080, null]);
  expect(saved.customer.name).toBe('Anonymous');
  expect((await call('/admin/estimates'))[0].labs).toBe(2);
  db.exec("UPDATE estimates SET valid_until='2000-01-01'");
  await call('/receipts', convert(), 1, true);
  await call('/estimates', { ...q, id, status: 'Generated' });
  const count = () => db.prepare('SELECT * FROM receipts').all().length;
  const before = count();
  await call('/receipts', convert());
  await call('/receipts', convert(), 1, true);
  expect(count()).toBe(before + 1);
  expect((await call('/estimates/' + id)).estimate.status).toBe('Converted');
  const other = await call('/estimates', q);
  await call('/estimates/' + other.id + '/cancel', {});
  expect((await call('/estimates/' + other.id)).estimate.status).toBe('Cancelled');
  expect(db.prepare('SELECT * FROM transactions').all()).toHaveLength(0);
});

test('material order is atomic across multiple items, zero prices are allowed, unavailable and archived stock cannot be ordered', async () => {
  db.exec("INSERT INTO branches(name,address,phone) VALUES('Order branch','Other','123')");
  const branch = db.prepare('SELECT max(id) FROM branches').pluck().get();
  db.prepare('UPDATE users SET material_access=1,branchId=? WHERE id=3').run(branch);
  const path = (part = '') => '/materials' + part + '?branch=' + branch;
  const item = { name: 'Vial', unit: 'pcs', minimum: 0, price: 0, quantity: 0 };
  await call(path('/items'), { ...item, code: 'PAID', quantity: 1, price: 2.55 });
  await call(path('/items'), { ...item, code: 'FREE' });
  const items = (await call('/materials', undefined, 3)).items;
  const free = items.find((i: any) => i.code === 'FREE');
  expect(free.price).toBe(0);
  const first = { id: items.find((i: any) => i.code === 'PAID').id, quantity: 1, price: 255 };
  const second = { id: free.id, quantity: 1, price: 0 };
  await call('/materials/orders', { lines: [first, second] }, 3, true);
  expect((await call(path())).items.find((i: any) => i.code === 'PAID').available).toBe(1);
  await call(path('/move'), { id: free.id, mode: 'In', quantity: 1, reason: 'Restock' });
  const order = await call('/materials/orders', { lines: [first, second] }, 3);
  const archive = { id: free.id, code: 'FREE', name: 'Vial', unit: 'pcs', minimum: 0, price: 0, archived: true };
  await call(path('/items'), archive, 1, true);
  await call(path('/orders/' + order.id), { status: 'Rejected' });
  await call(path('/items'), archive);
  expect((await call('/materials', undefined, 3)).items).toHaveLength(1);
  await call('/materials/orders', { lines: [second] }, 3, true);
});

test('receipt payment edits, footer, wallet controls and one sale per receipt', async () => {
  const put = (path: string, data: any) => call(path, data, 1, false, 'PUT');
  const wallet = () => db.prepare('SELECT * FROM users WHERE id=3').get() as any;
  await put('/wallets/update', { clientId: 3, action: 'settle' });
  const item = { name: 'Corporate Wellness Package', package_list_id: 2, mrp: 1000, discount: 0 };
  const data = { ...payload, lab_id: 2, package_list_id: 2, items: [item], total_mrp: 1000,
    amount_final: 1000, amount_received: 1000, footer_kind: 'payment' };
  const withoutFooter = { ...data, footer_kind: undefined };
  for (const staff of [1, 2]) {
    await call('/receipts', { context, payload: withoutFooter }, staff, true);
    await call('/receipts', { context, payload: { ...data, footer_kind: 'b2b' } }, staff, true);
  }
  const { newReceipt } = await call('/receipts', { context, payload: withoutFooter }, 3);
  expect(newReceipt.footer_kind).toBe('b2b');
  expect(wallet().wallet_balance).toBe(-750);
  await call('/receipts', { context, payload: data }, 3, true);
  const path = '/receipts/' + newReceipt.id;
  const updated = { ...data, items: [item, item], total_mrp: 2000, amount_final: 2000 };
  for (const amount of [500, 1400.25, 0, 2000]) {
    await put(path, { payload: { ...updated, amount_received: amount } });
    expect((await call(path)).receipt).toMatchObject({ amount_due: 2000 - amount,
      amount_received: amount, footer_kind: 'b2b', lab_id: 2, generated_by: 'client@b2b.com' });
    expect(wallet().wallet_balance).toBe(-1500);
  }
  expect((await call('/client/analysis', undefined, 3)).stats).toMatchObject({
    total_spend: 1500, total_patients: 1, current_month_mrp: 2000, current_month_b2b: 1500,
  });
  await put('/wallets/code-block', { clientId: 3, target: 'creation', blocked: false, hours: 'INFINITE' });
  await put('/wallets/code-block', { clientId: 3, target: 'report', blocked: true });
  for (const action of ['settle', 'add', 'deduct']) {
    await put('/wallets/update', { clientId: 3, action, amount: 100 });
    expect(wallet()).toMatchObject({ creation_unblocked_until: 'INFINITE', creation_blocked: 0, report_blocked: 1 });
  }
});
