import { useEffect, useState } from "react";

declare const __BUILD_ID__: string;

/** Asks the server which version is installed now (never from a cache). */
async function serverBuild(): Promise<string | null> {
  try {
    const r = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as { build?: string };
    return j.build ?? null;
  } catch {
    return null; // offline: nothing to compare
  }
}

/** Waits until a new service worker has taken over, or gives up after a few seconds. */
function waitForActivation(sw: ServiceWorker, ms = 8000): Promise<void> {
  return new Promise((resolve) => {
    if (sw.state === "activated") return resolve();
    const t = setTimeout(resolve, ms);
    sw.addEventListener("statechange", () => {
      if (sw.state === "activated" || sw.state === "redundant") { clearTimeout(t); resolve(); }
    });
  });
}

/** Loads the newest version: the same thing Ctrl+F5 does, but keeps notifications on. */
export async function applyUpdate() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.update().catch(() => undefined);
      const fresh = reg.installing ?? reg.waiting;
      if (fresh) {
        fresh.postMessage({ type: "SKIP_WAITING" });
        await waitForActivation(fresh);
      } else if ("caches" in window) {
        // No new worker found: drop the old offline copy so the page comes from the server.
        for (const k of await caches.keys()) await caches.delete(k);
      }
    }
  } catch { /* reload anyway */ }
  location.reload();
}

/** "🔄 Actualizează" in the top bar, shown only when the server has a newer version. */
export function UpdateButton() {
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (__BUILD_ID__ === "demo") return;
    let stop = false;
    const check = async () => {
      const b = await serverBuild();
      if (!stop && b && b !== __BUILD_ID__) setAvailable(true);
    };
    void check();
    const t = setInterval(check, 60_000);
    const onVis = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onVis);
    return () => { stop = true; clearInterval(t); document.removeEventListener("visibilitychange", onVis); window.removeEventListener("focus", onVis); };
  }, []);

  if (!available) return null;
  return (
    <button className="update-btn" disabled={busy} title="A apărut o versiune nouă a aplicației. Clic pentru a o încărca (în loc de Ctrl+F5)."
      onClick={() => { setBusy(true); void applyUpdate(); }}>
      {busy ? "🔄 Se actualizează…" : "🔄 Actualizează"}
    </button>
  );
}
