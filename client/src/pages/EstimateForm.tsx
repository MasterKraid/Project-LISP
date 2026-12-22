import { useEffect, useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { apiService, apiFetch } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { Customer, Lab, Package, PackageList } from '../types';
import SearchableDropdown from '../components/SearchableDropdown';
import CleanSelect from '../components/CleanSelect';
import CustomTests, { Custom } from '../components/CustomTests';
import { Workspace, Modal, light, btn, field, row, grid, card, money, post } from '../components/Workspace';

export type PricedItem = {
  name: string;
  mrp: number;
  b2b_price: number;
  mother_cost: number;
  discount: number;
  custom_code?: string;
  package_list_id: number;
};
type Option = { labId: number; listId: number; lab: string; items: (PricedItem | null)[]; total: number | null };
type Line = { name: string; discount: number; custom?: Custom };
export type Quote = {
  id?: number;
  patient: Partial<Customer>;
  options: Option[];
  rows: Line[];
  valid_until: string;
  notes: string;
  referred_by: string;
};
const validDate = () => new Date(Date.now() + 7 * 86400000 + 19800000).toISOString().slice(0, 10);
const blank: Option = { labId: 0, listId: 0, lab: '', items: [], total: null };
const message = (e: Error) => alert(e.message);

export function Comparison({ data }: { data: Quote }) {
  return (
    <div className="overflow-auto">
      <table className="w-full text-xs text-right border-collapse">
        <thead className="bg-slate-100">
          <tr>
            <th className="p-2 text-left">Test</th>
            <th>Disc.</th>
            {data.options.map((o) => (
              <th className="p-2" key={o.labId}>
                {o.lab}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r, i) => (
            <tr key={i} className="border-b">
              <td className="p-2 text-left">{r.name}</td>
              <td>{r.discount}%</td>
              {data.options.map((o) => {
                const t = o.items[i];
                return (
                  <td key={o.labId} className="p-2">
                    {t ? money(t.mrp * (1 - t.discount / 100)) : 'Unavailable'}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-emerald-50 font-bold">
            <td colSpan={2} className="p-3 text-left">
              Estimated payable
            </td>
            {data.options.map((o) => (
              <td className="p-2" key={o.labId}>
                {o.total === null ? 'Incomplete' : money(o.total)}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
export default function EstimateForm() {
  const { actingAsClient, setActingAsClient } = useAuth();
  const navigate = useNavigate();
  const { search } = useLocation();
  const [data, setData] = useState<Quote>({
    patient: {},
    options: [blank],
    rows: [],
    valid_until: validDate(),
    notes: '',
    referred_by: '',
  });
  const { patient, options, rows } = data;
  const [labs, setLabs] = useState<Lab[]>([]),
    [lists, setLists] = useState<PackageList[]>([]),
    [packages, setPackages] = useState<Package[]>([]);
  const [query, setQuery] = useState(''),
    [patients, setPatients] = useState<Customer[]>([]);
  const [preview, setPreview] = useState<Quote>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [discount, setDiscount] = useState('');
  function patch(change: Partial<Quote>) {
    setData((d) => ({ ...d, ...change }));
  }
  useEffect(() => {
    const params = new URLSearchParams(search),
      id = params.get('edit') || params.get('copy');
    if (id)
      apiFetch('/estimates/' + id)
        .then(({ estimate }) => {
          if (estimate.snapshot)
            setData({
              ...estimate.snapshot,
              id: params.has('edit') ? estimate.id : undefined,
              valid_until: params.has('edit') ? estimate.valid_until : validDate(),
            });
        })
        .catch(message);
  }, [search]);
  useEffect(() => {
    if (!actingAsClient)
      Promise.all([apiService.getLabs(), apiFetch('/quotes/lists')])
        .then(([a, b]) => {
          setLabs(a);
          setLists(b);
        })
        .catch(message);
  }, [actingAsClient]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (query.trim())
        apiService
          .searchCustomers(query)
          .then((p) => {
            if (active) setPatients(p);
          })
          .catch(message);
      else setPatients([]);
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query]);
  useEffect(() => {
    let active = true;
    setPackages([]);
    Promise.all(options.filter((o) => o.listId).map((o) => apiService.getPackagesForList(o.listId)))
      .then((groups) => {
        if (active) setPackages([...new Map(groups.flat().map((p) => [p.name.toUpperCase(), p])).values()]);
      })
      .catch(message);
    return () => {
      active = false;
    };
  }, [options]);
  useEffect(() => {
    let active = true;
    setPreview(undefined);
    setError('');
    if (actingAsClient || !rows.length || options.some((o) => !o.listId)) return;
    const timer = setTimeout(
      () =>
        post('/quotes/preview', { rows, options: options.map(({ labId, listId }) => ({ labId, listId })) })
          .then((p) => {
            if (active) setPreview(p);
          })
          .catch((e) => {
            if (active) setError(e.message);
          }),
      200,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [rows, options, actingAsClient]);
  function select(i: number, change: Partial<Option>) {
    patch({ options: options.map((o, j) => (i === j ? { ...o, ...change } : o)) });
  }
  function add(name: string, custom?: Custom) {
    if (!name) return;
    const existing = rows.find((r) => r.name === name && r.custom?.custom_code === custom?.custom_code);
    if (existing) patch({ rows: rows.map((r) => (r === existing ? { ...r, custom } : r)) });
    else patch({ rows: [...rows, { name, discount: Number(discount), custom }] });
  }
  async function save(status: string) {
    setBusy(true);
    try {
      const saved = await apiService.createEstimate({
        ...data,
        status,
        reviewed: preview?.options,
        options: options.map(({ labId, listId }) => ({ labId, listId })),
      });
      navigate('/estimate/' + saved.id);
    } catch (e: any) {
      message(e);
      patch({ rows: [...rows] });
    } finally {
      setBusy(false);
    }
  }
  if (actingAsClient)
    return (
      <Workspace title="Create Estimate">
        <button className={btn} onClick={() => setActingAsClient(null)}>
          Switch to my admin account
        </button>
      </Workspace>
    );
  return (
    <Workspace title={data.id ? 'Edit Estimate' : 'Create Estimate'}>
      <section className={card}>
        <div className={row}>
          <h2 className="text-lg font-bold">Patient details</h2>
          <button
            className={light}
            onClick={() => {
              patch({ patient: {} });
              setQuery('');
            }}
          >
            Clear / anonymous
          </button>
        </div>
        <input
          className={field}
          placeholder="Find patient by name, mobile or ID"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {patients.map((p) => (
          <button
            key={p.id}
            className={light}
            onClick={() => {
              patch({ patient: p });
              setQuery('');
              setPatients([]);
            }}
          >
            {p.name} · {p.mobile}
          </button>
        ))}
        <div className={grid}>
          <label>
            Patient name
            <input
              className={field}
              placeholder="Anonymous"
              disabled={!!patient.id}
              value={patient.name || ''}
              onChange={(e) => patch({ patient: { ...patient, name: e.target.value } })}
            />
          </label>
          <label>
            Mobile
            <input
              type="tel"
              className={field}
              value={patient.mobile || ''}
              onChange={(e) => patch({ patient: { ...patient, mobile: e.target.value } })}
            />
          </label>
          <label>
            Age in years
            <input
              className={field}
              type="number"
              min="0"
              max="120"
              value={patient.age_years ?? patient.age ?? ''}
              onChange={(e) => patch({ patient: { ...patient, age_years: Number(e.target.value) } })}
            />
          </label>
          <label>
            Gender
            <select
              className={field}
              value={patient.gender || ''}
              onChange={(e) => patch({ patient: { ...patient, gender: e.target.value as Customer['gender'] } })}
            >
              <option value="">Select</option>
              <option>Male</option>
              <option>Female</option>
            </select>
          </label>
          <label>
            Referred by
            <input
              className={field}
              value={data.referred_by}
              onChange={(e) => patch({ referred_by: e.target.value })}
            />
          </label>
          <label>
            Valid through
            <input
              type="date"
              className={field}
              value={data.valid_until}
              onChange={(e) => patch({ valid_until: e.target.value })}
            />
          </label>
        </div>
      </section>
      <section className={card}>
        <h2 className="font-bold text-lg">
          {options.length > 1 ? 'Compare laboratories' : 'Laboratory & rate list'}
        </h2>
        {options.map((o, i) => {
          const lab = labs.find((l) => l.id === o.labId);
          return (
            <div key={i} className="grid sm:grid-cols-[1fr_1fr_auto] gap-2">
              <CleanSelect
                value={o.labId}
                placeholder="Laboratory"
                options={labs
                  .filter((l) => l.id === o.labId || !options.some((a) => a.labId === l.id))
                  .map((l) => ({ label: l.name, value: l.id }))}
                onChange={(v) => {
                  const id = Number(v);
                  select(i, { labId: id, listId: labs.find((l) => l.id === id)?.assigned_list_ids?.[0] || 0 });
                }}
              />
              <CleanSelect
                value={o.listId}
                options={lists
                  .filter((l) => lab?.assigned_list_ids?.includes(l.id))
                  .map((l) => ({ label: l.name, value: l.id }))}
                placeholder="Rate list"
                onChange={(v) => select(i, { listId: Number(v) })}
              />
              {options.length > 1 && (
                <button className={light} onClick={() => patch({ options: options.filter((_, j) => i !== j) })}>
                  Remove lab
                </button>
              )}
            </div>
          );
        })}
        {options.length < Math.min(labs.length, 4) && (
          <button className={light} onClick={() => patch({ options: [...options, blank] })}>
            + Compare another lab
          </button>
        )}
      </section>
      <section className={card}>
        <h2 className="text-lg font-bold">Select tests</h2>
        <SearchableDropdown
          key={rows.length}
          value=""
          placeholder="Find a test or package…"
          options={packages.map((p) => ({ label: p.name, value: p.name, code_name: p.code_name }))}
          onChange={(n) => add(n)}
        />
        <div className={row}>
          <CustomTests onAdd={(t) => add(t.name, t)} />
          <input
            type="number"
            min="0"
            max="100"
            className={field + ' max-w-32'}
            placeholder="Discount %"
            value={discount}
            onChange={(e) => setDiscount(e.target.value)}
          />
          <button
            className={light}
            onClick={() => patch({ rows: rows.map((r) => ({ ...r, discount: Number(discount) })) })}
          >
            Apply to all
          </button>
        </div>
        {rows.map((r, i) => (
          <div key={i} className={row}>
            <strong className="flex-1">
              {r.name} {r.custom?.custom_code}
            </strong>
            {r.custom && (
              <CustomTests
                initial={r.custom}
                onAdd={(custom) =>
                  patch({ rows: rows.map((x) => (x === r ? { ...r, name: custom.name, custom } : x)) })
                }
              />
            )}
            <input
              aria-label="Discount"
              type="number"
              min="0"
              max="100"
              className={field + ' max-w-24'}
              value={r.discount}
              onChange={(e) =>
                patch({ rows: rows.map((x, j) => (i === j ? { ...r, discount: Number(e.target.value) } : x)) })
              }
            />
            %
            <button className={light} onClick={() => patch({ rows: rows.filter((_, j) => i !== j) })}>
              Remove
            </button>
          </div>
        ))}
        {error && <p className="text-red-600">{error}</p>}
        {preview && (
          <>
            <Comparison data={preview} />
            <h3 className="text-xs font-bold uppercase text-slate-500">Internal pricing · Admin only</h3>
            {preview.options.map((o) => {
              const sum = (k: 'mrp' | 'b2b_price' | 'mother_cost') =>
                o.items.reduce((n, i) => n + (i?.[k] || 0), 0);
              return (
                <p key={o.labId}>
                  {o.lab} · MRP {money(sum('mrp'))} · B2B {money(sum('b2b_price'))} · Mother{' '}
                  {money(sum('mother_cost'))} · Margin{' '}
                  {o.total === null ? '—' : money(o.total - sum('mother_cost'))}
                </p>
              );
            })}
          </>
        )}
        <textarea
          className={field}
          placeholder="Notes for patient"
          value={data.notes}
          onChange={(e) => patch({ notes: e.target.value })}
        />
        <div className={row}>
          <button className={light} disabled={!preview || busy} onClick={() => save('Draft')}>
            Save draft
          </button>
          <button className={btn} disabled={!preview || busy} onClick={() => save('Generated')}>
            Generate estimate
          </button>
          <Link className={light} to="/admin/estimates">
            View estimates
          </Link>
        </div>
      </section>
    </Workspace>
  );
}

type Summary = {
  id: number;
  created_at: string;
  customer_name: string;
  status: string;
  labs: number;
  amount_after_discount: number;
  converted_receipt_id?: number;
};
export function EstimateLedger() {
  const [list, setList] = useState<Summary[]>([]),
    [query, setQuery] = useState(''),
    [from, setFrom] = useState(''),
    [to, setTo] = useState('');
  const [cancel, setCancel] = useState<number>();
  const load = () => apiFetch('/admin/estimates').then(setList).catch(message);
  useEffect(() => {
    void load();
  }, []);
  return (
    <Workspace title="View Estimates">
      <div className={row}>
        <Link className={btn} to="/estimate-form">
          + Create Estimate
        </Link>
        <input
          className={field + ' sm:max-w-xs'}
          placeholder="Search patient, status or estimate"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label>
          From
          <input type="date" className={field} value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To
          <input type="date" className={field} value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {list.map((e) => {
        const date = e.created_at.split(' ')[0].split('/').reverse().join('-'),
          number = 'EST-' + String(e.id).padStart(6, '0');
        if (
          (from && date < from) ||
          (to && date > to) ||
          !(number + ' ' + e.customer_name + ' ' + e.status).toLowerCase().includes(query.toLowerCase())
        )
          return null;
        return (
          <article className={card} key={e.id}>
            <div className={row}>
              <strong>
                {number} · {e.customer_name}
              </strong>
              <span>{e.created_at}</span>
              <strong className="text-indigo-700">{e.status}</strong>
              {e.labs > 1 ? e.labs + ' labs' : money(e.amount_after_discount)}
            </div>
            <div className={row}>
              <Link className={btn} to={'/estimate/' + e.id}>
                View
              </Link>
              {e.labs > 0 && (
                <Link className={light} to={'/estimate-form?copy=' + e.id}>
                  Duplicate
                </Link>
              )}
              {e.converted_receipt_id && (
                <Link className={light} to={'/receipt/' + e.converted_receipt_id}>
                  Receipt #{e.converted_receipt_id}
                </Link>
              )}
              {e.labs > 0 && ['Draft', 'Generated', 'Expired'].includes(e.status) && (
                <>
                  <Link className={light} to={'/estimate-form?edit=' + e.id}>
                    Edit
                  </Link>
                  <button className={light} onClick={() => setCancel(e.id)}>
                    Cancel estimate
                  </button>
                </>
              )}
            </div>
          </article>
        );
      })}
      {cancel && (
        <Modal title="Cancel estimate?" close={() => setCancel(undefined)}>
          <button
            className={btn}
            onClick={() =>
              post('/estimates/' + cancel + '/cancel', {})
                .then(() => {
                  setCancel(undefined);
                  load();
                })
                .catch(message)
            }
          >
            Cancel estimate #{cancel}
          </button>
        </Modal>
      )}
    </Workspace>
  );
}
