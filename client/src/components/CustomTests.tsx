import { useEffect, useState } from 'react';
import { apiFetch } from '../services/api';
import { btn, light, field, grid, Modal, post, money } from './Workspace';

export type Custom = { name: string; custom_code: string; mrp: number; b2b_price: number; mother_cost: number };
type Saved = Omit<Custom, 'custom_code'> & { code: string; id: number };
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase();
export default function CustomTests({
  onAdd,
  disabled,
  initial,
}: {
  onAdd: (item: Custom) => void;
  disabled?: boolean;
  initial?: Custom;
}) {
  const [open, setOpen] = useState(false),
    [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [tests, setTests] = useState<Saved[]>([]),
    [query, setQuery] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const fields = {
    code: 'Test code',
    name: 'Test name',
    mrp: 'MRP',
    b2b_price: 'B2B',
    mother_cost: 'Mother cost',
  };
  function fill(t: Saved | Custom) {
    setValues({
      name: t.name,
      code: 'code' in t ? t.code : t.custom_code,
      mrp: String(t.mrp),
      mother_cost: String(t.mother_cost),
      b2b_price: String(t.b2b_price),
    });
  }
  useEffect(() => {
    if (open) {
      setLoaded(false);
      setQuery('');
      setValues({});
      if (initial) fill(initial);
      apiFetch('/custom-tests')
        .then((t) => {
          setTests(t);
          setLoaded(true);
        })
        .catch((e) => {
          alert(e.message);
          setOpen(false);
        });
    }
  }, [open]);
  const find = (v: Record<string, string>) =>
    tests.find(
      (t) => normalize(t.name) === normalize(v.name || '') && normalize(t.code) === normalize(v.code || ''),
    );
  const match = find(values);
  function change(key: string, value: string) {
    const next = { ...values, [key]: value };
    const existing = find(next);
    if (existing && ['code', 'name'].includes(key)) fill(existing);
    else setValues(next);
  }
  async function save() {
    setSaving(true);
    try {
      const t = await post('/custom-tests', {
        name: values.name,
        code: values.code,
        mrp: Number(values.mrp),
        b2b_price: Number(values.b2b_price),
        mother_cost: Number(values.mother_cost),
      });
      onAdd({ name: t.name, custom_code: t.code, mrp: t.mrp, b2b_price: t.b2b_price, mother_cost: t.mother_cost });
      setOpen(false);
    } catch (e: any) {
      alert(e.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className={initial ? light : light + ' mt-3 w-full sm:w-auto'}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <i className="fa-solid fa-magnifying-glass" />
        {initial ? 'Edit custom test' : 'Custom Tests'}
      </button>
      {open && (
        <Modal title="Custom Tests" close={() => setOpen(false)}>
          <input
            className={field}
            autoFocus
            placeholder="Search saved tests by name or code"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="max-h-40 overflow-auto divide-y">
            {tests
              .filter((t) => normalize(t.code + ' ' + t.name).includes(normalize(query)))
              .map((t) => (
                <button
                  type="button"
                  key={t.id}
                  className="w-full text-left py-2 hover:bg-indigo-50"
                  onClick={() => fill(t)}
                >
                  {t.code} · {t.name} · {money(t.mrp)}
                </button>
              ))}
          </div>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              e.stopPropagation();
              save();
            }}
          >
            <fieldset disabled={!loaded} className={grid}>
              {Object.entries(fields).map(([k, label], i) => (
                <label key={k}>
                  {label}
                  <input
                    className={field}
                    type={i < 2 ? 'text' : 'number'}
                    min={0}
                    step="0.01"
                    required
                    value={values[k] ?? ''}
                    onChange={(e) => change(k, e.target.value)}
                  />
                </label>
              ))}
            </fieldset>
            <p>
              {match
                ? 'Saving updates the default prices for this name and code.'
                : 'A new name and code will be saved for future receipts.'}
            </p>
            <button disabled={saving || !loaded} className={btn}>
              Save &amp; {initial ? 'update' : 'add'} test
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
