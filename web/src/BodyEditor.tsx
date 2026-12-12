import { forwardRef, useImperativeHandle, useRef } from "react";
import DOMPurify from "dompurify";

// The whole message body (your text, signature, original mail) in one editable
// page, like Outlook. It lives in its own frame so the original mail's styles
// can't change the app, and no script inside it can run.
export interface BodyEditorHandle {
  html(): string;
  text(): string;
  setReply(html: string): void;      // AI draft goes in the reply area at the top
  replyHtml(): string;
  setSignature(html: string | null): void;
  exec(cmd: string): void;
}

const STYLE = `body{margin:8px;font:14px "Segoe UI",Arial,sans-serif;color:#222;overflow-wrap:anywhere}img{max-width:100%;height:auto}blockquote{margin:4px 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex}`;

export const BodyEditor = forwardRef<BodyEditorHandle, { initialHtml: string }>(function BodyEditor({ initialHtml }, ref) {
  const frame = useRef<HTMLIFrameElement>(null);
  const doc = () => frame.current!.contentDocument!;
  const byId = (id: string) => doc().getElementById(id);

  useImperativeHandle(ref, () => ({
    html: () => doc().body.innerHTML,
    text: () => doc().body.innerText,
    replyHtml: () => byId("raspuns")?.innerHTML ?? doc().body.innerHTML,
    setReply(html) {
      let r = byId("raspuns");
      if (!r) { r = doc().createElement("div"); r.id = "raspuns"; doc().body.prepend(r); }
      r.innerHTML = html;
    },
    setSignature(html) {
      byId("semnatura")?.remove();
      if (!html) return;
      const s = doc().createElement("div"); s.id = "semnatura"; s.innerHTML = html;
      const r = byId("raspuns");
      if (r) r.after(s); else doc().body.prepend(s);
    },
    exec(cmd) { frame.current!.contentWindow!.focus(); doc().execCommand(cmd); },
  }));

  // The original mail is cleaned of scripts and forms, so they are not sent on in the reply either.
  const clean = DOMPurify.sanitize(initialHtml, { FORBID_TAGS: ["form", "input", "button", "textarea", "select"] });
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body contenteditable="true">${clean}</body></html>`;
  return (
    <iframe ref={frame} className="editor-frame" title="corpul mesajului" srcDoc={srcDoc} sandbox="allow-same-origin"
      onLoad={() => {
        const d = doc(); const r = d.getElementById("raspuns");
        if (r) { const range = d.createRange(); range.setStart(r, 0); range.collapse(true); d.getSelection()?.removeAllRanges(); d.getSelection()?.addRange(range); }
        frame.current!.contentWindow!.focus();
      }} />
  );
});
