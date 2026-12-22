import { useEffect, useState } from 'react';

const buildSelector = 'meta[name="app-build"]';

async function readBuild(url: string, signal: AbortSignal) {
  const response = await fetch(url, { cache: 'no-store', signal });
  if (!response.ok) return null;
  const html = new DOMParser().parseFromString(await response.text(), 'text/html');
  return html.querySelector(buildSelector)?.getAttribute('content');
}

export default function ReloadPrompt() {
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const current = document.querySelector(buildSelector)?.getAttribute('content');
    if (!import.meta.env.PROD || !current) return;

    const workers = navigator.serviceWorker;
    let edited = false;
    let checking = false;
    let ready = false;
    let request: AbortController | undefined;

    const markEdited = () => { edited = true; };
    const applyUpdate = () => {
      if (!ready || document.hidden) return;
      if (edited) setPending(true);
      else window.location.reload();
    };
    const onNavigate = () => {
      edited = false;
      applyUpdate();
    };

    const check = async () => {
      if (ready) return applyUpdate();
      if (checking || document.hidden || !navigator.onLine) return;
      checking = true;
      request = new AbortController();
      const { signal } = request;
      const timeout = window.setTimeout(() => request?.abort(), 15000);
      try {
        // A unique query bypasses the precached app shell, even after Android resumes.
        const latest = await readBuild('/index.html?build=' + Date.now(), signal);
        if (!latest || signal.aborted) return;
        if (workers) {
          const registration = await workers.getRegistration('/');
          if (signal.aborted) return;
          if (latest === current) {
            if (!registration) await workers.register('/sw.js', { updateViaCache: 'none' });
            return;
          }
          // Only reload once the controlling worker serves the newly deployed shell.
          if (workers.controller && await readBuild('/index.html', signal) !== latest) {
            if (signal.aborted || registration?.installing) return;
            const url = new URL('/sw.js', location.origin);
            url.searchParams.set('build', latest);
            if (registration?.active?.scriptURL === url.href) await registration.update();
            else await workers.register(url.href, { updateViaCache: 'none' });
            return;
          }
        }
        if (!signal.aborted && latest !== current) {
          ready = true;
          applyUpdate();
        }
      } catch {
        // Keep the current offline app usable and retry on reconnect or the next check.
      } finally {
        window.clearTimeout(timeout);
        checking = false;
      }
    };

    const interval = window.setInterval(check, 30000);
    document.addEventListener('input', markEdited, true);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('hashchange', onNavigate);
    window.addEventListener('pageshow', check);
    window.addEventListener('online', check);
    workers?.addEventListener('controllerchange', check);
    void check();
    return () => {
      request?.abort();
      window.clearInterval(interval);
      document.removeEventListener('input', markEdited, true);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('hashchange', onNavigate);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('online', check);
      workers?.removeEventListener('controllerchange', check);
    };
  }, []);

  if (!pending) return null;
  return (
    <div role="status" className="fixed bottom-3 inset-x-3 z-[120] mx-auto max-w-md rounded-xl bg-slate-900 text-white shadow-xl p-3 flex items-center gap-3 text-sm">
      <span>Update ready. Save your work before reloading.</span>
      <button type="button" className="rounded-lg bg-white text-slate-900 font-bold px-4 py-3" onClick={() => window.location.reload()}>
        Reload
      </button>
    </div>
  );
}
