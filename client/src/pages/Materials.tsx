import ExcelImportModal from '../components/ExcelImportModal';
import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { apiFetch, apiService } from '../services/api';
import { Branch } from '../types';
import CleanSelect from '../components/CleanSelect';
import {
  Panel,
  Workspace,
  Modal,
  btn,
  light,
  field,
  row,
  card,
  grid,
  money,
  post,
  excel,
} from '../components/Workspace';

type Item = {
  id: number;
  code: string;
  name: string;
  unit: string;
  price: number;
  minimum: number;
  quantity: number;
  available: number | boolean;
  archived: number;
};
type Order = {
  id: number;
  status: string;
  client_name: string;
  created: string;
  updated: string;
  handled_by: string;
  lines: Item[];
};
type Movement = {
  id: number;
  created: string;
  code: string;
  name: string;
  delta: number;
  balance: number;
  actor: string;
  reason: string;
};
type Stock = { items: Item[]; orders: Order[]; movements: Movement[] };
const empty: Stock = { items: [], orders: [], movements: [] };
const columns = ['code', 'name', 'unit', 'price', 'minimum', 'quantity'];
const labels = ['Item code', 'Item name', 'Unit', 'Unit price (₹)', 'Minimum stock', 'Opening stock'];
export default function Materials() {
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branch, setBranch] = useState(user!.branchId);
  const [data, setData] = useState(empty),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [tab, setTab] = useState(admin ? 'Inventory' : 'Materials'),
    [query, setQuery] = useState('');
  const [cart, setCart] = useState<Record<number, number>>({});
  const [edit, setEdit] = useState<Partial<Item>>(),
    [move, setMove] = useState<Item>();
  const [action, setAction] = useState<{ title: string; path: string; body: unknown; message: string }>();
  const [revision, refresh] = useState(0);
  const suffix = '?branch=' + branch;
  useEffect(() => {
    if (admin)
      apiService
        .getBranches()
        .then(setBranches)
        .catch((e) => setError(e.message));
  }, [admin]);
  useEffect(() => {
    let alive = true;
    apiFetch('/materials' + suffix)
      .then((result) => {
        if (alive) {
          setData(result);
          setError('');
        }
      })
      .catch((e) => {
        if (alive) {
          setError(e.message);
          setData(empty);
        }
      });
    return () => {
      alive = false;
    };
  }, [suffix, revision]);
  const [day, setDay] = useState('');
  const [mode, setMode] = useState('In');
  const source = branches.find((b) => b.id === branch)?.stock_source || branch;
  const sharing = branches.filter((b) => (b.stock_source || b.id) === source);
  const { items, orders } = data;
  const movements = data.movements.filter(
    (m) => !day || m.created.slice(0, 10).split('/').reverse().join('-') === day,
  );
  const lines = items.filter((i) => cart[i.id] > 0 && i.available).map((i) => ({ ...i, quantity: cart[i.id] }));
  const total = (list: Item[]) => list.reduce((n, i) => n + i.price * i.quantity, 0) / 100;
  const match = (v: string) => v.toLowerCase().includes(query.trim().toLowerCase());
  async function save(path: string, body: unknown) {
    if (busy) return;
    setBusy(true);
    try {
      await post('/materials/' + path + suffix, body);
      setEdit(undefined);
      setMove(undefined);
      setAction(undefined);
      setCart({});
      if (path === 'orders') {
        setTab('Orders');
        setQuery('');
      }
      refresh((r) => r + 1);
    } catch (e: any) {
      alert(e.message);
      refresh((r) => r + 1);
    } finally {
      setBusy(false);
    }
  }
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('All');
  const sheet = {
    code: 'Item code',
    name: 'Item name',
    unit: 'Unit',
    price: 'Unit price (₹)',
    minimum: 'Minimum stock',
    quantity: 'On hand',
  };
  const active = items.filter((i) => !i.archived);
  const status = (i: Item) =>
    !i.available ? 'Out of stock' : Number(i.available) <= i.minimum ? 'Low stock' : 'In stock';
  const visible = items.filter(
    (i) =>
      !!i.archived === (tab === 'Archived') &&
      match(i.code + ' ' + i.name) &&
      (tab !== 'Inventory' || filter === 'All' || status(i) === filter),
  );
  const pending = orders.filter((o) => o.status === 'Pending').length;
  const catalog = admin && (tab === 'Inventory' || tab === 'Price sheet');
  const inventory = tab === 'Inventory';
  const iconButton =
    'w-8 h-8 inline-flex items-center justify-center rounded-lg border transition-colors shadow-sm';
  const price = (i: Item) => ({ ...i, price: i.price / 100 });
  return (
    <Workspace title={admin ? 'Stock Management' : 'Order Materials'}>
      {admin && (
        <ExcelImportModal
          isOpen={importing}
          onClose={() => setImporting(false)}
          title="Import stock"
          targetName={sharing.map((b) => b.name).join(' / ')}
          formatType="STOCK"
          columns={sheet}
          onImport={async (rows) => {
            const result = await post('/materials/import' + suffix, { rows, source });
            setNotice('Added ' + result.created + ' · Updated ' + result.updated);
            setFilter('All');
            setQuery('');
            refresh((v) => v + 1);
          }}
        />
      )}
      {admin && (
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0 lg:w-1/3">
            <div className="text-[10px] uppercase text-gray-500 font-bold tracking-wider mb-1">Branch</div>
            <CleanSelect
              value={branch}
              options={branches.map((b) => ({ label: b.name, value: b.id }))}
              onChange={(v) => {
                if (Number(v) === branch) return;
                setData(empty);
                setBranch(Number(v));
                setQuery('');
                setNotice('');
                setFilter('All');
              }}
            />
            {sharing.length > 1 && (
              <p className="text-xs text-slate-500 mt-2">
                <i className="fa-solid fa-link text-indigo-500 mr-1" /> Shared with{' '}
                {sharing
                  .filter((b) => b.id !== branch)
                  .map((b) => b.name)
                  .join(', ')}
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
            {catalog && (
              <>
                <button className={light} onClick={() => excel('Stock template', [Object.values(sheet)])}>
                  <i className="fa-solid fa-file-arrow-down" />
                  Template
                </button>
                <button
                  className="inline-flex items-center justify-center gap-2 px-2 sm:px-4 py-2.5 text-sm font-bold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm"
                  onClick={() => setImporting(true)}
                >
                  <i className="fa-solid fa-file-excel" />
                  Import Excel
                </button>
              </>
            )}
            <button
              className={light}
              onClick={() =>
                excel(
                  tab + ' ' + branch,
                  tab === 'Movements'
                    ? [
                        ['Date', 'Code', 'Name', 'Change', 'Balance', 'Reason', 'User'],
                        ...movements.map((m) => [
                          m.created,
                          m.code,
                          m.name,
                          m.delta,
                          m.balance,
                          m.reason,
                          m.actor,
                        ]),
                      ]
                    : tab === 'Orders'
                      ? [
                          ['Order', 'Client', 'Status', 'Date', 'Code', 'Name', 'Quantity', 'Unit', 'Price'],
                          ...orders.flatMap((o) =>
                            o.lines.map((l) => [
                              o.id,
                              o.client_name,
                              o.status,
                              o.created,
                              l.code,
                              l.name,
                              l.quantity,
                              l.unit,
                              l.price / 100,
                            ]),
                          ),
                        ]
                      : [
                          Object.values(sheet),
                          ...items
                            .filter((i) => !!i.archived === (tab === 'Archived'))
                            .map((i) => [i.code, i.name, i.unit, i.price / 100, i.minimum, i.quantity]),
                        ],
                )
              }
            >
              <i className="fa-solid fa-download" />
              Export
            </button>
            {catalog && (
              <button className={btn} onClick={() => setEdit({ unit: 'PCS', price: 0, quantity: 0, minimum: 0 })}>
                <i className="fa-solid fa-plus" />
                Add item
              </button>
            )}
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {(admin ? ['Inventory', 'Price sheet', 'Orders', 'Movements', 'Archived'] : ['Materials', 'Orders']).map(
          (t) => (
            <button
              key={t}
              className={
                'flex-auto sm:flex-none px-2 sm:px-3 py-2 sm:py-3 whitespace-nowrap text-xs sm:text-sm font-bold border-b-2 ' +
                (tab === t
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-500 hover:bg-slate-50')
              }
              onClick={() => {
                setTab(t);
                setQuery('');
                setNotice('');
              }}
            >
              {t}
              {t === 'Orders' && pending > 0 && (
                <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                  {pending}
                </span>
              )}
            </button>
          ),
        )}
      </div>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-emerald-700 font-semibold">
          {notice}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl p-3">
        {inventory &&
          ['All', 'In stock', 'Low stock', 'Out of stock'].map((f) => (
            <button
              key={f}
              className={
                'w-[calc(50%-4px)] sm:w-auto text-xs font-bold py-2 px-2 sm:px-3 rounded-lg border ' +
                (filter === f
                  ? 'bg-slate-800 border-slate-800 text-white'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100')
              }
              onClick={() => setFilter(f)}
            >
              {f}{' '}
              <span className="ml-1 opacity-75">
                {f === 'All' ? active.length : active.filter((i) => status(i) === f).length}
              </span>
            </button>
          ))}
        {tab === 'Movements' && (
          <input
            type="date"
            aria-label="Movement date"
            className={field + ' sm:max-w-48'}
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
        )}
        <div className="relative ml-auto flex-1 min-w-[150px] sm:max-w-xs">
          <i className="fa-solid fa-magnifying-glass absolute top-3 left-3 text-slate-400" />
          <input
            className={field + ' pl-9 bg-white'}
            placeholder={tab === 'Orders' ? 'Search orders or clients…' : 'Search item or code…'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button aria-label="Refresh" title="Refresh" className={light + " w-10 h-10"} onClick={() => refresh((r) => r + 1)}>
          <i className="fa-solid fa-arrows-rotate" />
        </button>
      </div>
      <Panel
        title={
          tab +
          ' (' +
          (tab === 'Orders' ? orders.length : tab === 'Movements' ? movements.length : visible.length) +
          ')'
        }
        icon={
          tab === 'Orders' ? 'fa-truck' : tab === 'Movements' ? 'fa-arrow-right-arrow-left' : 'fa-boxes-stacked'
        }
      >
        {tab === 'Orders' ? (
          <div className={grid}>
            {orders.length === 0 && <p>No orders yet.</p>}
            {orders
              .filter((o) =>
                match([o.id, o.client_name, o.status, ...o.lines.map((l) => l.name + ' ' + l.code)].join(' ')),
              )
              .map((o) => (
                <article key={o.id} className={card}>
                  <div className={row}>
                    <strong>
                      #{o.id} · {o.client_name}
                    </strong>
                    <span className="text-indigo-700 font-bold">{o.status}</span>
                  </div>
                  <p>{o.created}</p>
                  {o.lines.map((l) => (
                    <div key={l.code}>
                      {l.code} · {l.name} × {l.quantity} {l.unit}{' '}
                      {l.price > 0 && money((l.quantity * l.price) / 100)}
                    </div>
                  ))}
                  {total(o.lines) > 0 && <strong>{money(total(o.lines))}</strong>}
                  {admin && o.handled_by && (
                    <p>
                      {o.handled_by} · {o.updated}
                    </p>
                  )}
                  {admin && (
                    <div className={row}>
                      {(o.status === 'Pending'
                        ? ['Handed over', 'Dispatched', 'Rejected']
                        : o.status === 'Dispatched'
                          ? ['Delivered']
                          : []
                      ).map((status) => (
                        <button
                          className={light}
                          key={status}
                          onClick={() =>
                            setAction({
                              title: 'Order #' + o.id,
                              path: 'orders/' + o.id,
                              body: { status },
                              message: 'Mark the entire order as ' + status + '?',
                            })
                          }
                        >
                          {status === 'Handed over'
                            ? 'Approve & hand over'
                            : status === 'Dispatched'
                              ? 'Dispatch'
                              : status === 'Rejected'
                                ? 'Reject'
                                : 'Mark delivered'}
                        </button>
                      ))}
                    </div>
                  )}
                </article>
              ))}
          </div>
        ) : tab === 'Movements' ? (
          <div>
            {movements
              .filter((m) => match(m.code + ' ' + m.name + ' ' + m.actor))
              .map((m) => (
                <div className="border-b py-3" key={m.id}>
                  <strong>
                    {m.code} · {m.name} · {m.delta > 0 ? '+' : ''}
                    {m.delta} → {m.balance}
                  </strong>
                  <p>
                    {m.reason} · {m.actor} · {m.created}
                  </p>
                </div>
              ))}
          </div>
        ) : (
          <>
            {!admin && lines.length > 0 && (
              <div className={card}>
                <p>{lines.map((l) => l.name + ' × ' + l.quantity).join(', ')}</p>
                <button
                  className={btn}
                  onClick={() =>
                    setAction({
                      title: 'Submit material order',
                      message: lines.map((l) => l.name + ' × ' + l.quantity).join(', '),
                      path: 'orders',
                      body: { lines: lines.map(({ id, quantity, price }) => ({ id, quantity, price })) },
                    })
                  }
                >
                  Review order {total(lines) > 0 && money(total(lines))}
                </button>
              </div>
            )}
            {visible.length === 0 ? (
              <div className="text-center py-10 text-slate-500">
                <i className="fa-solid fa-box-open text-3xl text-slate-300 mb-3" />
                <p className="font-bold text-slate-700">
                  {query || (inventory && filter !== 'All') ? 'No matching materials' : 'No materials listed'}
                </p>
                {catalog && !active.length && (
                  <p className="text-xs mt-2">Add an item or import the completed Excel template.</p>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <table className="block lg:table w-full text-left text-sm">
                  <thead className="hidden lg:table-header-group bg-slate-50 text-slate-500 text-[10px] tracking-widest uppercase [&_th]:px-3 [&_th]:py-3">
                    <tr>
                      <th>Item / Code</th>
                      <th>Unit price</th>
                      {inventory && (
                        <>
                          <th>On hand</th>
                          <th>Reserved</th>
                          <th>Min.</th>
                          <th>Available</th>
                          <th>Status</th>
                        </>
                      )}
                      <th className="text-right">{admin ? 'Actions' : 'Order quantity'}</th>
                    </tr>
                  </thead>
                  <tbody className="block lg:table-row-group divide-y divide-slate-100">
                    {visible.map((i) => (
                      <tr
                        key={i.id}
                        className="grid grid-cols-2 items-center lg:table-row hover:bg-slate-50 [&_td]:px-3 [&_td]:py-2 lg:[&_td]:py-3 tabular-nums"
                      >
                        <td className="break-words">
                          <strong className="block text-gray-800">{i.name}</strong>
                          <span className="font-mono text-xs text-slate-400">{i.code}</span>
                        </td>
                        <td className="text-right lg:text-left">
                          {i.price > 0 && <strong>{money(i.price / 100)} / </strong>}
                          <span className="text-xs text-slate-500">{i.unit}</span>
                        </td>
                        {inventory && (
                          <>
                            <td>
                              <span className="lg:hidden text-slate-500">On hand </span>
                              {i.quantity}
                            </td>
                            <td>
                              <span className="lg:hidden text-slate-500">Reserved </span>
                              {i.quantity - Number(i.available)}
                            </td>
                            <td>
                              <span className="lg:hidden text-slate-500">Minimum </span>
                              {i.minimum}
                            </td>
                            <td className="font-bold">
                              <span className="lg:hidden text-slate-500">Available </span>
                              {i.available}
                            </td>
                            <td>
                              <span
                                className={
                                  'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-bold whitespace-nowrap ' +
                                  (!i.available
                                    ? 'bg-rose-50 text-rose-700'
                                    : Number(i.available) <= i.minimum
                                      ? 'bg-amber-50 text-amber-800'
                                      : 'bg-emerald-50 text-emerald-700')
                                }
                              >
                                <i className="fa-solid fa-circle text-[6px]" />
                                {status(i)}
                              </span>
                            </td>
                          </>
                        )}
                        <td className={inventory ? '' : 'col-span-2'}>
                          <div className="flex justify-end items-center gap-1.5">
                            {admin ? (
                              <>
                                {inventory && (
                                  <button
                                    title="Adjust stock"
                                    aria-label="Adjust stock"
                                    className={
                                      iconButton +
                                      ' bg-blue-50 text-blue-600 border-blue-100 hover:bg-blue-600 hover:text-white'
                                    }
                                    onClick={() => {
                                      setMode('In');
                                      setMove(i);
                                    }}
                                  >
                                    <i className="fa-solid fa-right-left text-xs" />
                                  </button>
                                )}
                                <button
                                  title="Edit item"
                                  aria-label="Edit item"
                                  className={
                                    iconButton +
                                    ' bg-gray-50 text-gray-500 border-gray-100 hover:bg-amber-500 hover:text-white'
                                  }
                                  onClick={() => setEdit(price(i))}
                                >
                                  <i className="fa-solid fa-pen text-xs" />
                                </button>
                                {tab !== 'Price sheet' && (
                                  <button
                                    title={i.archived ? 'Restore' : 'Archive'}
                                    aria-label={i.archived ? 'Restore' : 'Archive'}
                                    className={
                                      iconButton +
                                      (i.archived
                                        ? ' bg-green-50 border-green-100 text-green-700 hover:bg-green-600 hover:text-white'
                                        : ' bg-red-50 text-red-500 border-red-100 hover:bg-red-600 hover:text-white')
                                    }
                                    onClick={() =>
                                      setAction({
                                        title: i.name,
                                        message: i.archived ? 'Restore this material?' : 'Archive this material?',
                                        path: 'items',
                                        body: { ...price(i), archived: !i.archived },
                                      })
                                    }
                                  >
                                    <i
                                      className={
                                        'fa-solid text-xs ' + (i.archived ? 'fa-rotate-left' : 'fa-box-archive')
                                      }
                                    />
                                  </button>
                                )}
                              </>
                            ) : i.available ? (
                              <label className="flex items-center gap-2 text-xs font-bold">
                                <span className="lg:sr-only">Order quantity</span>
                                <input
                                  className={field + ' max-w-24'}
                                  type="number"
                                  min="0"
                                  placeholder="0"
                                  value={cart[i.id] || ''}
                                  onChange={(e) =>
                                    setCart({ ...cart, [i.id]: Math.max(0, Math.floor(Number(e.target.value))) })
                                  }
                                />
                              </label>
                            ) : (
                              <span className="text-rose-600 font-bold">Unavailable</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Panel>
      {edit && (
        <Modal title={edit.id ? 'Edit item' : 'Add item'} close={() => setEdit(undefined)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              save('items', {
                ...edit,
                ...Object.fromEntries(
                  columns.slice(0, edit.id ? 5 : 6).map((k, i) => [k, i < 3 ? form.get(k) : Number(form.get(k))]),
                ),
              });
            }}
          >
            {columns.slice(0, edit.id ? 5 : 6).map((k, i) => (
              <label className="block" key={k}>
                {labels[i]}
                <input
                  name={k}
                  className={field}
                  required
                  type={i < 3 ? 'text' : 'number'}
                  min={0}
                  step={i === 3 ? '0.01' : '1'}
                  defaultValue={edit[k as keyof Item] as string}
                />
              </label>
            ))}
            <button className={btn} disabled={busy}>
              Save item
            </button>
          </form>
        </Modal>
      )}
      {move && (
        <Modal title={move.name + ' · ' + move.quantity + ' on hand'} close={() => setMove(undefined)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              save('move', {
                id: move.id,
                mode,
                quantity: Number(f.get('quantity')),
                reason: f.get('reason'),
              });
            }}
          >
            <CleanSelect
              value={mode}
              onChange={setMode}
              options={[
                { value: 'In', label: 'Stock in' },
                { value: 'Out', label: 'Stock out' },
                { value: 'Count', label: 'Set actual count' },
              ]}
            />
            <input required type="number" min="0" className={field} name="quantity" placeholder="Quantity" />
            <input required className={field} name="reason" placeholder="Reason or recipient" />
            <button disabled={busy} className={btn}>
              Save movement
            </button>
          </form>
        </Modal>
      )}
      {action && (
        <Modal title={action.title} close={() => setAction(undefined)}>
          <p>{action.message}</p>
          <button disabled={busy} className={btn} onClick={() => save(action.path, action.body)}>
            Confirm
          </button>
        </Modal>
      )}
    </Workspace>
  );
}
