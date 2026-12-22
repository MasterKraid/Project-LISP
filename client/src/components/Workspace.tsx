import { ReactNode, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import PageHeader from './PageHeader';
import { apiFetch } from '../services/api';

export const btn =
  'inline-flex justify-center items-center gap-2 bg-slate-800 text-white hover:bg-indigo-700 disabled:opacity-40 rounded-xl font-bold px-4 py-2.5 text-sm';
export const light =
  'inline-flex items-center justify-center gap-2 bg-slate-100 hover:bg-indigo-100 text-slate-700 font-bold rounded-xl px-3 py-2 text-sm disabled:opacity-40';
export const field =
  'block w-full min-w-0 rounded-xl border border-slate-200 px-3 py-2.5 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-indigo-200';
export const row = 'flex flex-wrap gap-2 items-center';
export const grid = 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3';
export const card = 'rounded-2xl border border-slate-200 p-4 bg-white space-y-3 shadow-sm min-w-0';
export const money = (n: number) => '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
export const post = (path: string, data: unknown) =>
  apiFetch(path, { method: 'POST', body: JSON.stringify(data) });
export function Workspace({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl p-3 sm:p-8 text-sm text-slate-700">
      <section className="rounded-2xl bg-white shadow-xl p-3 sm:p-6 space-y-5">
        <PageHeader title={title} showActingAs={false} />
        {children}
      </section>
    </main>
  );
}
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      onCancel={close}
      aria-label={title}
      className="w-[94vw] max-w-xl max-h-[90dvh] rounded-2xl shadow-xl backdrop:bg-black/50 text-slate-800"
    >
      <div className="sticky top-0 bg-slate-900 text-white p-4 flex items-center justify-between z-10">
        <h2 className="font-bold">{title}</h2>
        <button type="button" aria-label="Close" className="px-3 text-xl" onClick={close}>
          ×
        </button>
      </div>
      <div className="space-y-4 p-4 text-sm">{children}</div>
    </dialog>,
    document.body,
  );
}
export async function excel(name: string, rows: unknown[][]) {
  try {
    const book = new ExcelJS.Workbook(),
      sheet = book.addWorksheet(name);
    sheet.addRows(rows);
    sheet.getRow(1).font = { bold: true };
    sheet.columns.forEach((c: any) => (c.width = 24));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()]));
    link.download = name + '.xlsx';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch {
    alert('Unable to create workbook. Check your connection and retry.');
  }
}
