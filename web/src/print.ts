import DOMPurify from "dompurify";
import type { MessageFull } from "./api";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const size = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

// Prints one mail like Outlook: who printed it on top, then the header (De la, Către,
// Cc, Trimis, Subiect, Atașamente) and the text as the sender designed it.
// The page is built in a hidden frame that runs no scripts, then the browser's
// print window opens (where "Salvează ca PDF" is also available).
export function printMessage(m: MessageFull & { cc_addr?: string | null }, printedBy: string) {
  let body = `<pre>${esc(m.body?.text ?? "")}</pre>`;
  if (m.body?.html) {
    // Keep the mail's own styles (from its <head>) with its content.
    const clean = DOMPurify.sanitize(m.body.html, { WHOLE_DOCUMENT: true, FORBID_TAGS: ["form", "input", "button", "textarea", "select"] });
    const d = new DOMParser().parseFromString(clean, "text/html");
    body = [...d.head.querySelectorAll("style")].map((s) => s.outerHTML).join("") + d.body.innerHTML;
  }
  const row = (k: string, v?: string | null) => v ? `<tr><th>${k}</th><td>${esc(v)}</td></tr>` : "";
  const att = (m.body?.attachments ?? []).map((a) => `${a.filename} (${size(a.size)})`).join("; ");
  const doc = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(m.subject || "Mesaj")}</title><style>
    @page { margin: 15mm; }
    body { font-family: "Segoe UI", Arial, sans-serif; font-size: 13px; color: #000; margin: 0; overflow-wrap: anywhere; }
    .who { font-weight: 600; font-size: 15px; border-bottom: 2px solid #000; padding-bottom: 4px; margin-bottom: 10px; }
    table.h { border-collapse: collapse; margin-bottom: 12px; }
    table.h th { text-align: left; vertical-align: top; padding: 1px 14px 1px 0; white-space: nowrap; }
    table.h td { padding: 1px 0; }
    hr { border: 0; border-top: 1px solid #000; margin: 0 0 12px; }
    img { max-width: 100%; height: auto; }
    pre { white-space: pre-wrap; font-family: inherit; }
  </style></head><body>
    <div class="who">${esc(printedBy)}</div>
    <table class="h">
      ${row("De la:", m.from_addr)}${row("Trimis:", new Date(m.date).toLocaleString("ro-RO", { dateStyle: "full", timeStyle: "short" }))}
      ${row("Către:", m.to_addr)}${row("Cc:", m.cc_addr)}${row("Subiect:", m.subject || "(fără subiect)")}${row("Atașamente:", att)}
    </table><hr>
    <div>${body}</div>
  </body></html>`;

  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  frame.srcdoc = doc;
  frame.onload = () => {
    const w = frame.contentWindow;
    if (!w) return;
    // Wait for the pictures (logo, photos) so they are on paper too.
    const imgs = [...w.document.images].filter((i) => !i.complete);
    const go = () => { w.focus(); w.print(); setTimeout(() => frame.remove(), 60_000); };
    if (!imgs.length) return go();
    let left = imgs.length;
    const done = () => { if (--left === 0) go(); };
    imgs.forEach((i) => { i.onload = i.onerror = done; });
    setTimeout(() => { if (left > 0) { left = 0; go(); } }, 4000);
  };
  document.body.appendChild(frame);
}
