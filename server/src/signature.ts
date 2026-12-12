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
});
export type Signature = z.infer<typeof signatureSchema>;

export function parseSignature(json: string | null): Signature | null {
  if (!json) return null;
  try {
    const sig = signatureSchema.parse(JSON.parse(json));
    return Object.values(sig).some((v) => v.trim()) ? sig : null; // all empty = no signature
  } catch { return null; }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function signatureText(sig: Signature) {
  return [sig.name, [sig.title, sig.company].filter(Boolean).join(", "), sig.phone && `Tel: ${sig.phone}`, sig.address, sig.website]
    .filter(Boolean).join("\n");
}

export function signatureHtml(sig: Signature, logoCid?: string) {
  const site = sig.website ? `<a href="${esc(/^https?:\/\//.test(sig.website) ? sig.website : `https://${sig.website}`)}" style="color:#0f6cbd">${esc(sig.website)}</a>` : "";
  const lines = [
    sig.name && `<b style="font-size:14px">${esc(sig.name)}</b>`,
    [sig.title, sig.company].filter(Boolean).map(esc).join(", "),
    sig.phone && `Tel: ${esc(sig.phone)}`,
    sig.address && esc(sig.address),
    site,
  ].filter(Boolean).join("<br>");
  const logo = logoCid ? `<td style="padding-right:12px;vertical-align:top"><img src="cid:${logoCid}" alt="" style="max-height:60px;max-width:160px"></td>` : "";
  return `<table cellpadding="0" cellspacing="0" style="font-family:Segoe UI,Arial,sans-serif;font-size:13px;color:#333;margin-top:16px"><tr>${logo}<td style="vertical-align:top;border-left:2px solid #0f6cbd;padding-left:10px">${lines}</td></tr></table>`;
}

export function logoAttachment(sig: Signature) {
  const m = sig.logo.match(/^data:(image\/(png|jpeg|gif));base64,(.+)$/);
  if (!m) return null;
  return { filename: `logo.${m[2] === "jpeg" ? "jpg" : m[2]}`, content: Buffer.from(m[3], "base64"), contentType: m[1], cid: "semnatura-logo" };
}

// Turns the plain-text body from the compose box into the final email (text + HTML),
// adding the sender's signature right after the colleague's text and before any quoted mail.
export function buildBody(body: string, sig: Signature | null, quoteMarker = "\n\n--- ") {
  const idx = body.indexOf(quoteMarker);
  const main = idx >= 0 ? body.slice(0, idx) : body;
  const quote = idx >= 0 ? body.slice(idx) : "";
  const logo = sig ? logoAttachment(sig) : null;
  const toHtml = (t: string) => esc(t).replace(/\n/g, "<br>");
  const text = sig ? `${main.trimEnd()}\n\n-- \n${signatureText(sig)}${quote}` : body;
  const html =
    `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px">${toHtml(main.trimEnd())}` +
    (sig ? signatureHtml(sig, logo?.cid) : "") +
    (quote ? `<div style="color:#555;margin-top:16px">${toHtml(quote.trimStart())}</div>` : "") +
    `</div>`;
  return { text, html, attachments: logo ? [logo] : [] };
}
