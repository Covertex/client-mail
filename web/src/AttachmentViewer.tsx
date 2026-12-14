import { useEffect, useRef, useState } from "react";
import { api } from "./backend";
import { formatSize } from "./ComposeExtras";

export interface ViewedAttachment { messageId: number; index: number; filename: string; contentType: string; size: number }

type Kind = "pdf" | "image" | "text" | "html" | "xlsx" | "docx" | "other";

const ext = (name: string) => (name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "");

// What the viewer can show, from the type the sender gave and the file name
// (many senders mark every file as application/octet-stream).
export function kindOf(filename: string, contentType: string): Kind {
  const t = contentType.toLowerCase(), e = ext(filename);
  if (t === "application/pdf" || e === "pdf") return "pdf";
  if (/^image\/(png|jpe?g|gif|webp|bmp|svg\+xml|avif)$/.test(t) || /^(png|jpe?g|gif|webp|bmp|svg|avif)$/.test(e)) return "image";
  if (t === "text/html" || e === "html" || e === "htm") return "html";
  if (t.startsWith("text/") || /^(txt|csv|log|json|xml|md|ics|vcf)$/.test(e)) return "text";
  if (e === "xlsx" || t === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return "xlsx";
  if (e === "docx" || t === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  return "other";
}

const mimeOf = (kind: Kind, a: ViewedAttachment, blob: Blob) => {
  if (kind === "pdf") return "application/pdf";
  if (kind === "image") {
    const e = ext(a.filename);
    if (a.contentType.startsWith("image/")) return a.contentType;
    return e === "svg" ? "image/svg+xml" : `image/${e === "jpg" ? "jpeg" : e}`;
  }
  return blob.type || a.contentType;
};

// Saves a file the viewer already fetched, under its own name.
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a"); link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Shows an attachment inside the app (PDF, pictures, text, Excel .xlsx, Word .docx),
// on PC and on phones, with buttons to download it or open it in a new tab.
export function AttachmentViewer({ att, onClose }: { att: ViewedAttachment; onClose: () => void }) {
  const kind = kindOf(att.filename, att.contentType);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let gone = false, made: string | null = null;
    api.attachment(att.messageId, att.index)
      .then((b) => {
        if (gone) return;
        const typed = new Blob([b], { type: mimeOf(kind, att, b) });
        made = URL.createObjectURL(typed);
        setBlob(typed); setUrl(made);
      })
      .catch((e) => !gone && setError((e as Error).message))
      .finally(() => !gone && setBusy(false));
    return () => { gone = true; if (made) URL.revokeObjectURL(made); };
  }, [att.messageId, att.index]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const newTab = kind === "pdf" || kind === "image";
  return (
    <div className="overlay viewer-overlay" onClick={onClose}>
      <div className="viewer" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={att.filename}>
        <div className="viewer-head">
          <span className="viewer-name" title={att.filename}>📎 {att.filename} <span className="muted">{formatSize(att.size)}</span></span>
          {newTab && url && <a className="btn" href={url} target="_blank" rel="noopener">Deschide în filă nouă</a>}
          <button className="primary" disabled={!blob} onClick={() => blob && saveBlob(blob, att.filename)}>⬇ Descarcă</button>
          <button onClick={onClose} title="Închide (Esc)">✕</button>
        </div>
        <div className="viewer-body">
          {busy ? <p className="muted loading">Se încarcă atașamentul…</p>
            : error ? <p className="error">Nu s-a putut încărca: {error}</p>
            : blob && url && <Preview kind={kind} blob={blob} url={url} att={att} />}
        </div>
      </div>
    </div>
  );
}

function Preview({ kind, blob, url, att }: { kind: Kind; blob: Blob; url: string; att: ViewedAttachment }) {
  switch (kind) {
    case "image": return <div className="viewer-image"><img src={url} alt={att.filename} /></div>;
    case "pdf": return <PdfPreview blob={blob} />;
    case "text": return <TextPreview blob={blob} />;
    case "html": return <HtmlPreview blob={blob} />;
    case "xlsx": return <XlsxPreview blob={blob} />;
    case "docx": return <DocxPreview blob={blob} />;
    default: return <NoPreview att={att} />;
  }
}

const NoPreview = ({ att }: { att: ViewedAttachment }) => (
  <div className="viewer-none">
    <p>Fișierele <b>.{ext(att.filename) || "fără extensie"}</b> nu se pot previzualiza în aplicație.</p>
    <p className="muted">Apăsați „Descarcă”, apoi deschideți fișierul descărcat cu programul potrivit (de exemplu Excel, Word sau WinRAR).</p>
  </div>
);

function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ value?: T; error?: string }>({});
  useEffect(() => {
    let gone = false;
    fn().then((value) => !gone && setState({ value }), (e) => !gone && setState({ error: (e as Error).message || String(e) }));
    return () => { gone = true; };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

const Failed = ({ error }: { error: string }) => (
  <div className="viewer-none"><p>Previzualizarea nu a reușit ({error}).</p><p className="muted">Apăsați „Descarcă” pentru a deschide fișierul pe calculator.</p></div>
);

function TextPreview({ blob }: { blob: Blob }) {
  const s = useAsync(() => blob.text(), [blob]);
  if (s.error) return <Failed error={s.error} />;
  return <pre className="viewer-text">{s.value ?? ""}</pre>;
}

// HTML files are shown without running any of their scripts.
function HtmlPreview({ blob }: { blob: Blob }) {
  const s = useAsync(() => blob.text(), [blob]);
  if (s.error) return <Failed error={s.error} />;
  return <iframe className="viewer-frame" sandbox="" srcDoc={s.value ?? ""} title="Previzualizare" />;
}

// The one-file demo build inlines the pdf.js worker as a data: URL, which strict
// pages refuse to start; a blob: URL of the same code is allowed.
let workerBlobUrl: string | null = null;
function workerUrl(src: string) {
  if (!src.startsWith("data:")) return src;
  if (!workerBlobUrl) {
    const [head, body] = src.split(",", 2);
    const code = head.endsWith(";base64") ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0))) : decodeURIComponent(body);
    workerBlobUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  }
  return workerBlobUrl;
}

// PDF pages drawn with pdf.js, so they show the same on Windows, Android and iPhone.
function PdfPreview({ blob }: { blob: Blob }) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(0);
  useEffect(() => {
    let gone = false;
    let doc: { destroy: () => Promise<void> } | null = null;
    (async () => {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl((await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default);
      const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
      doc = task;
      const pdf = await task.promise;
      if (gone) return;
      setPages(pdf.numPages);
      const width = Math.min(box.current?.clientWidth ?? 800, 1000) - 16;
      for (let n = 1; n <= pdf.numPages && !gone; n++) {
        const page = await pdf.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const ratio = window.devicePixelRatio || 1;
        const vp = page.getViewport({ scale: (width / base.width) * ratio });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
        canvas.style.width = `${Math.floor(vp.width / ratio)}px`;
        canvas.className = "viewer-page";
        if (gone || !box.current) return;
        box.current.appendChild(canvas);
        await page.render({ canvas, viewport: vp }).promise;
      }
    })().catch((e) => !gone && setError((e as Error).message || String(e)));
    const el = box.current;
    return () => { gone = true; void doc?.destroy(); if (el) el.innerHTML = ""; };
  }, [blob]);
  if (error) return <Failed error={error} />;
  return <div className="viewer-pdf" ref={box}>{!pages && <p className="muted loading">Se pregătește PDF-ul…</p>}</div>;
}

const cellText = (v: unknown) => (v instanceof Date ? v.toLocaleDateString("ro-RO") : v == null ? "" : String(v));

function XlsxPreview({ blob }: { blob: Blob }) {
  const s = useAsync(async () => (await import("read-excel-file/browser")).default(blob), [blob]);
  const [tab, setTab] = useState(0);
  if (s.error) return <Failed error={s.error} />;
  if (!s.value) return <p className="muted loading">Se citește tabelul…</p>;
  const sheet = s.value[Math.min(tab, s.value.length - 1)];
  return (
    <div className="viewer-xlsx">
      {s.value.length > 1 && (
        <div className="viewer-tabs">
          {s.value.map((sh, i) => <button key={i} className={i === tab ? "on" : ""} onClick={() => setTab(i)}>{sh.sheet}</button>)}
        </div>
      )}
      <div className="viewer-table">
        {sheet && sheet.data.length ? (
          <table>
            <tbody>
              {sheet.data.map((row, r) => (
                <tr key={r}><th>{r + 1}</th>{row.map((c, i) => <td key={i} className={typeof c === "number" ? "num" : ""}>{cellText(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted">Foaia e goală.</p>}
      </div>
    </div>
  );
}

function DocxPreview({ blob }: { blob: Blob }) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    (async () => {
      const { renderAsync } = await import("docx-preview");
      if (gone || !box.current) return;
      await renderAsync(blob, box.current, undefined, { inWrapper: true, ignoreLastRenderedPageBreak: true, useBase64URL: true });
      // A Word file comes from outside: keep only plain web and mail links, never scripts.
      box.current?.querySelectorAll("script, iframe, object, embed").forEach((n) => n.remove());
      box.current?.querySelectorAll("*").forEach((el) => {
        for (const at of [...el.attributes]) if (at.name.startsWith("on")) el.removeAttribute(at.name);
        if (el instanceof HTMLAnchorElement) {
          if (/^(https?:|mailto:)/i.test(el.getAttribute("href") ?? "")) { el.target = "_blank"; el.rel = "noopener noreferrer"; }
          else if (!(el.getAttribute("href") ?? "").startsWith("#")) el.removeAttribute("href");
        }
      });
    })().catch((e) => !gone && setError((e as Error).message || String(e)));
    const el = box.current;
    return () => { gone = true; if (el) el.innerHTML = ""; };
  }, [blob]);
  if (error) return <Failed error={error} />;
  return <div className="viewer-docx" ref={box} />;
}
