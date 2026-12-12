import { z } from "zod";

// Each colleague's signature. Logo is a small image stored as a data: URL and
// sent as an inline attachment (cid:), which Gmail and Outlook display.
export const signatureSchema = z.object({
  name: z.string().max(100).default(""),
  title: z.string().max(100).default(""),
  company: z.string().max(100).default(""),
  phone: z.string().max(50).default(""),
  address: z.string().max(200).default(""),
  website: z.string().max(100).default(""),
  logo: z.string().max(400_000).regex(/^data:image\/(png|jpeg|gif);base64,[A-Za-z0-9+/=]+$/).or(z.literal("")).default(""),
  legal: z.string().max(500).default(""),
});
export type Signature = z.infer<typeof signatureSchema>;

// Company part of the signature, set once per mail account (logo, firm, address, site,
// optional short legal line). The colleague's own part is just name and phone.
export const companySchema = signatureSchema.pick({ company: true, address: true, website: true, logo: true, legal: true });
export type Company = z.infer<typeof companySchema>;
const COMPANY_KEYS = ["company", "address", "website", "logo", "legal"] as const;

export function parseCompany(json: string | null): Company | null {
  if (!json) return null;
  try { const c = companySchema.parse(JSON.parse(json)); return COMPANY_KEYS.some((k) => c[k].trim()) ? c : null; } catch { return null; }
}

// Final signature = the colleague's name/phone + the company block of the account the mail
// goes out from. Older signatures kept company details per user: used only until the
// account has its own block.
export function combineSignature(user: Signature | null, company: Company | null): Signature | null {
  if (!company) return user;
  const base = user ?? signatureSchema.parse({});
  return { ...base, ...company };
}

export function parseSignature(json: string | null): Signature | null {
  if (!json) return null;
  try {
    const sig = signatureSchema.parse(JSON.parse(json));
    return Object.values(sig).some((v) => v.trim()) ? sig : null; // all empty = no signature
  } catch { return null; }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function signatureText(sig: Signature) {
  return [sig.name, [sig.title, sig.company].filter(Boolean).join(", "), sig.phone && `Tel: ${sig.phone}`, sig.address, sig.website, sig.legal]
    .filter(Boolean).join("\n");
}

export function signatureHtml(sig: Signature, logoSrc?: string) {
  const site = sig.website ? `<a href="${esc(/^https?:\/\//.test(sig.website) ? sig.website : `https://${sig.website}`)}" style="color:#0f6cbd">${esc(sig.website)}</a>` : "";
  const lines = [
    sig.name && `<b style="font-size:14px">${esc(sig.name)}</b>`,
    [sig.title, sig.company].filter(Boolean).map(esc).join(", "),
    sig.phone && `Tel: ${esc(sig.phone)}`,
    sig.address && esc(sig.address),
    site,
  ].filter(Boolean).join("<br>");
  const logo = logoSrc ? `<td width="172" style="width:172px;padding-right:12px;vertical-align:top"><img src="${esc(logoSrc)}" alt="" style="display:block;max-height:60px;max-width:160px"></td>` : "";
  // The legal line sits under the table, in its own narrow block: inside the table it
  // stretched the table across the whole mail (logo far left, text far right).
  const legalText = (sig.legal ?? "").trim();
  const legal = legalText
    ? `<div style="max-width:520px;margin-top:8px;font-family:Segoe UI,Arial,sans-serif;font-size:11px;line-height:1.4;color:#888">${legalText.split(/\r?\n/).map((l) => esc(l.trim()).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#888">${u}</a>`)).join("<br>")}</div>`
    : "";
  return `<table cellpadding="0" cellspacing="0" border="0" style="width:auto;border-collapse:collapse;font-family:Segoe UI,Arial,sans-serif;font-size:13px;color:#333;margin-top:16px"><tr>${logo}<td style="vertical-align:top;border-left:2px solid #0f6cbd;padding-left:10px;white-space:nowrap">${lines}</td></tr></table>${legal}`;
}

export function logoAttachment(sig: Signature) {
  const m = sig.logo.match(/^data:(image\/(png|jpeg|gif));base64,(.+)$/);
  if (!m) return null;
  return { filename: `logo.${m[2] === "jpeg" ? "jpg" : m[2]}`, content: Buffer.from(m[3], "base64"), contentType: m[1], cid: "semnatura-logo" };
}

export interface Quote {
  kind: "reply" | "forward";
  from: string;
  to: string;
  date: string;
  subject: string;
  html: string | null;
  text: string | null;
}

// Keeps only what is inside <body> so the original mail can be nested in ours.
function innerBody(html: string) {
  const m = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  return (m ? m[1] : html).replace(/<\/?(html|head|body)[^>]*>/gi, "");
}

export function quoteParts(q: Quote) {
  const when = new Date(q.date).toLocaleString("ro-RO", { timeZone: "Europe/Bucharest" });
  const origHtml = q.html ? innerBody(q.html) : esc(q.text ?? "").replace(/\n/g, "<br>");
  const origText = q.text ?? "";
  if (q.kind === "forward") {
    const head = [`---------- Mesaj redirecționat ----------`, `De la: ${q.from}`, `Data: ${when}`, `Subiect: ${q.subject}`, `Către: ${q.to}`];
    return {
      text: `\n\n${head.join("\n")}\n\n${origText}`,
      html: `<div style="margin-top:16px">${head.map(esc).join("<br>")}<br><br>${origHtml}</div>`,
    };
  }
  const head = `Pe ${when}, ${q.from} a scris:`;
  return {
    text: `\n\n${head}\n${origText.split("\n").map((l) => `> ${l}`).join("\n")}`,
    html: `<div style="margin-top:16px">${esc(head)}<blockquote style="margin:4px 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">${origHtml}</blockquote></div>`,
  };
}

// Builds the final email (text + HTML): the colleague's message, their signature,
// then the original mail with its own formatting (for replies and forwards).
export function buildBody(main: { text: string; html?: string }, sig: Signature | null, quote?: Quote | null) {
  const logo = sig ? logoAttachment(sig) : null;
  const mainHtml = main.html ?? esc(main.text.trimEnd()).replace(/\n/g, "<br>");
  const q = quote ? quoteParts(quote) : null;
  const text = main.text.trimEnd() + (sig ? `\n\n-- \n${signatureText(sig)}` : "") + (q?.text ?? "");
  const html =
    `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px">${mainHtml}` +
    (sig ? signatureHtml(sig, logo ? `cid:${logo.cid}` : undefined) : "") +
    `</div>` +
    (q?.html ?? "");
  return { text, html, attachments: logo ? [logo] : [] };
}

// The compose window sends one editable body in which images are data: URLs
// (the signature logo, pictures of the original mail). Mail programs block those,
// so each becomes an inline attachment referenced by cid:, like Outlook does.
export function inlineImages(html: string) {
  const attachments: { filename: string; content: Buffer; contentType: string; cid: string }[] = [];
  const seen = new Map<string, string>();
  const out = html.replace(/(<img\b[^>]*?\bsrc\s*=\s*)(["'])data:(image\/(png|jpe?g|gif|webp|bmp));base64,([A-Za-z0-9+/=\s]+)\2/gi,
    (_m, pre: string, q: string, type: string, ext: string, b64: string) => {
      const data = b64.replace(/\s+/g, "");
      let cid = seen.get(data);
      if (!cid) {
        cid = `img${attachments.length + 1}@covertex`;
        seen.set(data, cid);
        attachments.push({ filename: `imagine${attachments.length + 1}.${ext.toLowerCase().replace("jpeg", "jpg")}`, content: Buffer.from(data, "base64"), contentType: type.toLowerCase(), cid });
      }
      return `${pre}${q}cid:${cid}${q}`;
    });
  return { html: out, attachments };
}
