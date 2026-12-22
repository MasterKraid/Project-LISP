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
  const price = (i: Item) => ({ ...i, price: i.price / 100 });
  return (
    <Workspace title={admin ? 'Stock Management' : 'Order Materials'}>
      <div className={row}>
        {admin && (
          <CleanSelect
            className="min-w-48"
            value={branch}
            options={branches.map((b) => ({ label: b.name, value: b.id }))}
            onChange={(v) => {
              if (Number(v) === branch) return;
              setData(empty);
              setBranch(Number(v));
              setQuery('');
            }}
          />
        )}
        {admin && sharing.length > 1 && (
          <span className="text-xs text-indigo-700 bg-indigo-50 font-bold px-3 py-2 rounded-lg">
            <i className="fa-solid fa-link mr-2" />
            Shared stock · {sharing.map((b) => b.name).join(' / ')}
          </span>
        )}
      </div>
      <div className={row}>
        {(admin ? ['Inventory', 'Price sheet', 'Orders', 'Movements', 'Archived'] : ['Materials', 'Orders']).map(
          (t) => (
            <button
              key={t}
              className={tab === t ? btn : light}
              onClick={() => {
                setTab(t);
                setQuery('');
              }}
            >
              {t}
              {t === 'Orders' ? ' (' + orders.filter((o) => o.status === 'Pending').length + ' pending)' : ''}
            </button>
          ),
        )}
        <button className={light} onClick={() => refresh((r) => r + 1)}>
          Refresh
        </button>
      </div>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      <div className={row}>
        <input
          className={field + ' sm:max-w-xs'}
          placeholder="Search by name or code…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {admin && tab === 'Movements' && (
          <label>
            Movement date
            <input className={field} type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
        )}
        {admin && tab === 'Inventory' && (
          <button className={btn} onClick={() => setEdit({ unit: 'PCS', price: 0, quantity: 0, minimum: 0 })}>
            + Add item
          </button>
        )}
        {admin && (
          <button
            className={light}
            onClick={() =>
              excel(
                'Stock ' + branch,
                tab === 'Movements'
                  ? [
                      ['Date', 'Code', 'Name', 'Change', 'Balance', 'Reason', 'User'],
                      ...movements.map((m) => [m.created, m.code, m.name, m.delta, m.balance, m.reason, m.actor]),
                    ]
                  : [
                      labels.slice(0, 5).concat('On hand', 'Available', 'Archived'),
                      ...items.map((i) => [
                        i.code,
                        i.name,
                        i.unit,
                        i.price / 100,
                        i.minimum,
                        i.quantity,
                        i.available,
                        i.archived,
                      ]),
                    ],
              )
            }
          >
            Excel · {tab === 'Movements' ? 'Movements' : 'Stock'}
          </button>
        )}
      </div>
      <Panel title={tab} icon="fa-boxes-stacked">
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
            <div className={grid}>
              {items
                .filter((i) => !!i.archived === (tab === 'Archived') && match(i.code + ' ' + i.name))
                .map((i) => (
                  <article className={card} key={i.id}>
                    <div className="flex justify-between gap-2">
                      <div>
                        <small className="font-mono text-indigo-600">{i.code}</small>
                        <h3 className="font-bold text-base">{i.name}</h3>
                      </div>
                      <span>
                        {i.price > 0 ? money(i.price / 100) + ' / ' : ''}
                        {i.unit}
                      </span>
                    </div>
                    {admin ? (
                      <>
                        {tab !== 'Price sheet' && (
                          <>
                            <p>
                              On hand <b>{i.quantity}</b> · Reserved {i.quantity - Number(i.available)} · Minimum{' '}
                              {i.minimum}
                            </p>
                            <p className={Number(i.available) <= i.minimum ? 'text-red-700' : 'text-green-700'}>
                              {i.available} available ·{' '}
                              {!i.available
                                ? 'Out of stock'
                                : Number(i.available) <= i.minimum
                                  ? 'Low stock'
                                  : 'In stock'}
                            </p>
                          </>
                        )}
                        <div className={row}>
                          <button className={light} onClick={() => setEdit(price(i))}>
                            Edit
                          </button>
                          {!i.archived && tab === 'Inventory' && (
                            <button
                              className={btn}
                              onClick={() => {
                                setMode('In');
                                setMove(i);
                              }}
                            >
                              Adjust stock
                            </button>
                          )}
                          {tab !== 'Price sheet' && (
                            <button
                              className={light}
                              onClick={() =>
                                setAction({
                                  title: i.name,
                                  message: i.archived ? 'Restore this material?' : 'Archive this material?',
                                  path: 'items',
                                  body: { ...price(i), archived: !i.archived },
                                })
                              }
                            >
                              {i.archived ? 'Restore' : 'Archive'}
                            </button>
                          )}
                        </div>
                      </>
                    ) : i.available ? (
                      <label>
                        Order quantity
                        <input
                          className={field}
                          type="number"
                          min="0"
                          value={cart[i.id] || ''}
                          placeholder="0"
                          onChange={(e) =>
                            setCart({ ...cart, [i.id]: Math.max(0, Math.floor(Number(e.target.value))) })
                          }
                        />
                      </label>
                    ) : (
                      <span className="text-red-600">Unavailable</span>
                    )}
                  </article>
                ))}
            </div>
            {!items.length && !error && <p>No materials listed.</p>}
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
