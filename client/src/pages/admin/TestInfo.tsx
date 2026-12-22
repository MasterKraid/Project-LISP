import { useState, useEffect } from 'react';
import { apiFetch, apiService } from '../../services/api';
import { Workspace, Modal, btn, light, field, row, grid, card, excel, post } from '../../components/Workspace';
const fields = {
  code: 'Test code',
  name: 'Test name',
  lab: 'Processing lab',
  container: 'Container name',
  method: 'Method',
  tat: 'TAT',
  frequency: 'Frequency',
  sample: 'Sample type',
  volume: 'Sample volume',
  instructions: 'Special instructions',
};
const keys = Object.keys(fields) as (keyof typeof fields)[];
type Test = Record<keyof typeof fields, string> & { id?: number };
const url = '/test-information';
export default function TestInfo() {
  const [tests, setTests] = useState<Test[]>([]),
    [labs, setLabs] = useState<string[]>([]);
  const [query, setQuery] = useState(''),
    [filters, setFilters] = useState<Partial<Test>>({});
  const [edit, setEdit] = useState<Partial<Test>>(),
    [view, setView] = useState<Test>(),
    [remove, setRemove] = useState<Test>();
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  const load = () => apiFetch(url).then(setTests);
  useEffect(() => {
    load().catch((e) => setNotice(e.message));
    apiService
      .getLabs()
      .then((l) => setLabs(l.map((i) => i.name)))
      .catch(console.error);
  }, []);
  const [pendingImport, setPendingImport] = useState<Partial<Test>[]>();
  const visible = tests.filter(
    (t) =>
      [t.code, t.name].join(' ').toLowerCase().includes(query.trim().toLowerCase()) &&
      keys.every((k) => !filters[k] || filters[k] === t[k]),
  );
  async function save(rows: Partial<Test>[]) {
    setBusy(true);
    try {
      await post(url, { rows });
      setEdit(undefined);
      setPendingImport(undefined);
      await load();
      setNotice(rows.length + ' saved.');
    } catch (e: any) {
      alert(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function upload(file: File) {
    try {
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(await file.arrayBuffer());
      const sheet = book.worksheets[0];
      if (keys.some((k, i) => sheet.getCell(1, i + 1).text.trim() !== fields[k]))
        throw Error('Use the template column headings in order.');
      const rows: Partial<Test>[] = [];
      sheet.eachRow((r: any, n: number) => {
        if (n === 1) return;
        const t = Object.fromEntries(keys.map((k, i) => [k, r.getCell(i + 1).text.trim()]));
        if (!t.code || !t.name || !t.lab) throw Error('Missing test code, name or lab in row ' + n);
        rows.push(t);
      });
      if (!rows.length) throw Error('No tests found.');
      setPendingImport(rows);
    } catch (e: any) {
      alert(e.message);
    }
  }
  return (
    <Workspace title="Test Info Directory">
      {pendingImport && (
        <Modal title="Import test information" close={() => setPendingImport(undefined)}>
          <p>Import {pendingImport.length} rows? Matching codes in the same lab will be updated.</p>
          <button className={btn} disabled={busy} onClick={() => save(pendingImport)}>
            Import records
          </button>
        </Modal>
      )}
      <div className={row}>
        <button className={btn} onClick={() => setEdit({})}>
          + Add test
        </button>
        <button className={light} onClick={() => excel('Test template', [Object.values(fields)])}>
          Template
        </button>
        <label className={light + ' cursor-pointer'}>
          Import Excel
          <input
            hidden
            type="file"
            disabled={busy}
            accept=".xlsx"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) upload(f);
              e.target.value = '';
            }}
          />
        </label>
        <button
          className={light}
          onClick={() =>
            excel('Test information', [Object.values(fields), ...visible.map((t) => keys.map((k) => t[k]))])
          }
        >
          Export Excel
        </button>
        {notice}
      </div>
      <div className="grid gap-2 sm:grid-cols-4">
        <input
          className={field}
          placeholder="Search code or test…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {(['lab', 'container', 'frequency'] as const).map((k) => (
          <select
            key={k}
            className={field}
            value={filters[k] || ''}
            onChange={(e) => setFilters({ ...filters, [k]: e.target.value })}
          >
            <option value="">{fields[k]} · All</option>
            {[...new Set(tests.map((t) => t[k]).filter(Boolean))].sort().map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        ))}
      </div>
      <p>{visible.length} tests</p>
      <div className={grid}>
        {visible.map((t) => (
          <article key={t.id} className={card}>
            <p className="font-mono text-indigo-700">
              {t.code} · {t.lab}
            </p>
            <h2 className="font-bold text-lg">{t.name}</h2>
            <p>
              {t.container} · TAT {t.tat || '—'} · {t.frequency}
            </p>
            <div className={row}>
              <button className={btn} onClick={() => setView(t)}>
                Details
              </button>
              <button className={light} onClick={() => setEdit(t)}>
                Edit
              </button>
              <button className="text-red-600 p-2" onClick={() => setRemove(t)}>
                Delete
              </button>
            </div>
          </article>
        ))}
      </div>
      {view && (
        <Modal title={view.name} close={() => setView(undefined)}>
          {keys.map((k) => (
            <p key={k}>
              <b>{fields[k]}</b> · {view[k] || '—'}
            </p>
          ))}
        </Modal>
      )}
      {remove && (
        <Modal title="Delete test information" close={() => setRemove(undefined)}>
          <p>
            {remove.code} · {remove.name} · {remove.lab}
          </p>
          <button
            className={btn}
            onClick={async () => {
              try {
                await apiFetch(url + '/' + remove.id, { method: 'DELETE' });
                setRemove(undefined);
                await load();
              } catch (e: any) {
                alert(e.message);
              }
            }}
          >
            Delete record
          </button>
        </Modal>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit test' : 'Add test'} close={() => setEdit(undefined)}>
          <form
            className="grid sm:grid-cols-2 gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              save([edit]);
            }}
          >
            {keys.map((k) => (
              <label key={k}>
                {fields[k]}
                {['code', 'name', 'lab'].includes(k) ? ' *' : ''}
                <input
                  required={['code', 'name', 'lab'].includes(k)}
                  list={k === 'lab' ? 'labs' : undefined}
                  className={field}
                  value={edit[k] || ''}
                  onChange={(e) => setEdit({ ...edit, [k]: e.target.value })}
                />
              </label>
            ))}
            <datalist id="labs">
              {labs.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </datalist>
            <p>Matching codes within a lab update the existing test.</p>
            <button className={btn} disabled={busy}>
              Save test
            </button>
          </form>
        </Modal>
      )}
    </Workspace>
  );
}
