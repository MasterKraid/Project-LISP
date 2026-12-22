import ExcelImportModal from '../../components/ExcelImportModal';
import CleanSelect from '../../components/CleanSelect';
import SearchableDropdown from '../../components/SearchableDropdown';
import { useState, useEffect } from 'react';
import { apiFetch, apiService } from '../../services/api';
import {
  Panel,
  Workspace,
  Modal,
  btn,
  light,
  field,
  row,
  grid,
  card,
  excel,
  post,
} from '../../components/Workspace';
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
  const [importOpen, setImportOpen] = useState(false);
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

      await load();
      setNotice(rows.length + ' saved.');
    } catch (e: any) {
      if (importOpen) throw e;
      alert(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Workspace title="Test Info Directory">
      <ExcelImportModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        title="Import test information"
        formatType="TEST_INFO"
        columns={fields}
        onImport={save}
      />
      <div className={row}>
        <button className={btn} onClick={() => setEdit({})}>
          + Add test
        </button>
        <button className={light} onClick={() => excel('Test template', [Object.values(fields)])}>
          <i className="fa-solid fa-file-arrow-down" /> Template
        </button>
        <button className={light} onClick={() => setImportOpen(true)}>
          <i className="fa-solid fa-file-import text-emerald-600" />
          Import Excel
        </button>
        <button
          className={light}
          onClick={() =>
            excel('Test information', [Object.values(fields), ...visible.map((t) => keys.map((k) => t[k]))])
          }
        >
          <i className="fa-solid fa-file-excel text-emerald-600" /> Export Excel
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
          <CleanSelect
            key={k}
            value={filters[k] || ''}
            onChange={(v) => setFilters({ ...filters, [k]: v })}
            options={[
              { value: '', label: fields[k] + ' · All' },
              ...[...new Set(tests.map((t) => t[k]).filter(Boolean))].sort().map((v) => ({ value: v, label: v })),
            ]}
          />
        ))}
      </div>
      <Panel title={'Tests (' + visible.length + ')'} icon="fa-flask">
        {!visible.length && <p className="text-center text-gray-500 py-6">No tests to display.</p>}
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
      </Panel>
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
                {k === 'lab' ? (
                  <SearchableDropdown
                    allowCustom
                    placeholder="Select or enter lab"
                    value={edit.lab || ''}
                    options={labs.map((l) => ({ value: l, label: l }))}
                    onChange={(lab) => setEdit((prev) => ({ ...prev, lab }))}
                  />
                ) : (
                  <input
                    required={['code', 'name', 'lab'].includes(k)}

                    className={field}
                    value={edit[k] || ''}
                    onChange={(e) => setEdit({ ...edit, [k]: e.target.value })}
                  />
                )}
              </label>
            ))}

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
