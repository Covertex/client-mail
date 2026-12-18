import { useEffect, useState } from "react";
import { api } from "./backend";

// AI translation of the open mail, shown above the original for the reader only.
export const LANGS: [string, string][] = [
  ["ro", "Română"], ["en", "Engleză"], ["de", "Germană"], ["fr", "Franceză"], ["it", "Italiană"],
  ["es", "Spaniolă"], ["hu", "Maghiară"], ["bg", "Bulgară"], ["pl", "Poloneză"],
];

export function TranslatePanel({ messageId, onClose }: { messageId: number; onClose: () => void }) {
  const [lang, setLang] = useState(() => localStorage.getItem("translateLang") ?? "ro");
  const [state, setState] = useState<{ text?: string; error?: string; loading?: boolean }>({ loading: true });

  useEffect(() => {
    let live = true;
    setState({ loading: true });
    api.translate(messageId, lang)
      .then((r) => live && setState({ text: r.text }))
      .catch((e) => live && setState({ error: (e as Error).message }));
    return () => { live = false; };
  }, [messageId, lang]);

  return (
    <div className="translate-box">
      <div className="translate-head">
        <b>🌐 Traducere</b>
        <select value={lang} onChange={(e) => { setLang(e.target.value); localStorage.setItem("translateLang", e.target.value); }} aria-label="Limba traducerii">
          {LANGS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
        </select>
        <span className="muted">Tradus automat de asistentul AI, doar pentru dumneavoastră.</span>
        <button className="ghost" onClick={onClose} title="Închide traducerea">✕</button>
      </div>
      {state.loading && <p className="muted">Se traduce…</p>}
      {state.error && <p className="error">⚠ {state.error}</p>}
      {state.text && <pre className="translate-text">{state.text}</pre>}
    </div>
  );
}
