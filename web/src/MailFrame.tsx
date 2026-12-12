import { useRef } from "react";
import DOMPurify from "dompurify";

// Shows an email's HTML as the sender designed it, safely: scripts and forms are
// stripped, the frame runs no scripts, links open in a new tab, and the frame
// grows to the content's height.
export function MailFrame({ html, className = "body" }: { html: string; className?: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const clean = DOMPurify.sanitize(html, { WHOLE_DOCUMENT: true, FORBID_TAGS: ["form", "input", "button", "textarea", "select"] });
  const doc = clean.replace(/<head>/i, '<head><base target="_blank"><meta charset="utf-8"><style>body{margin:0;font-family:Segoe UI,Arial,sans-serif;font-size:14px;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style>');
  const fit = () => {
    const f = ref.current;
    const b = f?.contentDocument?.documentElement;
    if (f && b) f.style.height = `${Math.max(120, b.scrollHeight + 16)}px`;
  };
  return (
    <iframe ref={ref} className={className} title="mesaj" srcDoc={doc} onLoad={() => { fit(); setTimeout(fit, 500); setTimeout(fit, 2000); }}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" />
  );
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export const textToHtml = (t: string) => esc(t).replace(/\n/g, "<br>");
