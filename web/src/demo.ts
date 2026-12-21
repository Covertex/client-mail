// In-browser stand-in for the server, used only by the clickable demo build
// (npm run build:demo). Same shapes as the real API, made-up sample data.
import type { Account, AccountInput, Company, AdminAccount, AdminUser, MessageFull, MessageRow, Rule, Scheduled, SearchFilters, SendMail, Signature, Template, UserInput } from "./api";
import { threadKey } from "./Marks";

type DemoUser = { id: number; username: string; display_name: string; is_admin: boolean; accountIds: number[]; signature: Signature | null };
const LOGO = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" rx="6" fill="#0f6cbd"/><text x="60" y="26" font-family="Arial" font-size="16" font-weight="bold" fill="#fff" text-anchor="middle">COVERTEX</text></svg>');
const sig = (name: string, title: string, phone: string): Signature =>
  ({ name, title, company: "", phone, address: "", website: "", logo: "", legal: "" });
const LOGO2 = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" rx="6" fill="#2e7d32"/><text x="60" y="26" font-family="Arial" font-size="14" font-weight="bold" fill="#fff" text-anchor="middle">FOLIE PVC</text></svg>');
const companies: Record<number, Company | null> = {
  1: { company: "Covertex SRL (exemplu)", address: "Strada Exemplu 1, Timișoara", website: "covertex.example", logo: LOGO, legal: "Covertex SRL · J35/000/2020 · CUI RO000000 · https://covertex.example/confidentialitate\nAcest mesaj poate conține informații confidențiale." },
  2: { company: "Folie PVC Transparentă (exemplu)", address: "Strada Exemplu 1, Timișoara", website: "foliepvc.example", logo: LOGO2, legal: "" },
  3: null,
};
let users: DemoUser[] = [
  { id: 1, username: "marius", display_name: "Marius", is_admin: true, accountIds: [1, 2, 3], signature: sig("Marius", "Director", "0700 000 001") },
  { id: 2, username: "ana", display_name: "Ana", is_admin: false, accountIds: [1, 2], signature: sig("Ana", "Vânzări", "0700 000 002") },
  { id: 3, username: "george", display_name: "George", is_admin: false, accountIds: [2, 3], signature: null },
];
let current: string | null = null;
const me = () => users.find((u) => u.username === current);
const allowed = () => new Set(me()?.accountIds ?? []);

let accounts: { id: number; name: string; email: string }[] = [
  { id: 1, name: "Office Covertex", email: "office@covertex.example" },
  { id: 2, name: "Comenzi Gmail", email: "comenzi@gmail.example" },
  { id: 3, name: "Contabilitate", email: "contabilitate@covertex.example" },
];
const specials = ["\\Inbox", "\\Sent", "\\Trash"];
let folders: { id: number; account_id: number; name: string; path: string; special_use: string | null }[] =
  accounts.flatMap((a, i) => specials.map((s, j) => ({ id: i * 3 + j + 1, account_id: a.id, name: s.slice(1), path: s.slice(1), special_use: s as string | null })));
// Own folders like a real mailbox has them, including folders left by an old import.
["Clienți", "Clienți/Ion Popescu", "Clienți/Maria Ionescu", "Furnizori", "vechi@covertex.ro", "vechi@covertex.ro/Inbox", "vechi@covertex.ro/Sent Items"].forEach((p) =>
  folders.push({ id: 100 + folders.length, account_id: 1, name: p.split("/").pop()!, path: p, special_use: null }));
const hiddenFoldersBy = new Map<string, Set<number>>();
const myHiddenFolders = () => { const k = current ?? ""; if (!hiddenFoldersBy.has(k)) hiddenFoldersBy.set(k, new Set()); return hiddenFoldersBy.get(k)!; };

const now = Date.now();
const H = 3_600_000;
type Msg = MessageRow & { folder_id: number; body: string; html?: string; message_id: string; att?: { index: number; filename: string; contentType: string; size: number }[] };
let outboxSeq = 0;
const outbox: (Scheduled & { owner: string; deliver: () => void; mail: SendMail })[] = [];
setInterval(() => { const now = new Date().toISOString(); for (const o of [...outbox]) if (o.send_at <= now) { outbox.splice(outbox.indexOf(o), 1); o.deliver(); } }, 1000);
const sample: [number, string, string, string, number][] = [
  [1, "Ion Popescu <ion@client.example>", "Ofertă folie PVC 500 mp", "Bună ziua,\n\nAș dori o ofertă pentru 500 mp de folie PVC transparentă, 0,5 mm, livrare în Cluj.\n\nMulțumesc,\nIon Popescu", 0.3],
  [1, "Ion Popescu <ion@client.example>", "Re: Ofertă folie PVC 500 mp", "Bună ziua,\n\nRevin cu o întrebare: puteți livra și în Oradea?\n\nIon", 0.1],
  [1, "Maria Ionescu <maria@firma.example>", "Programare montaj terasă", "Bună ziua,\n\nPutem programa montajul pentru joi dimineață?\n\nO zi bună,\nMaria", 2],
  [1, "Curier Rapid <notificari@curier.example>", "Coletul AWB 8812340 a fost livrat", "Coletul dumneavoastră a fost livrat destinatarului.", 5],
  [1, "Andrei Dobre <andrei@client.example>", "Retur produs comanda 48213", "Bună ziua,\n\nRuloul primit are o zgârietură. Cum procedăm pentru retur?\n\nAndrei", 26],
  [1, "Elena Marin <elena@arhitect.example>", "Cerere mostre", "Bună,\n\nPuteți trimite câteva mostre de folie mată și lucioasă?\n\nElena", 50],
  [4, "eMAG Marketplace <noreply@emag.example>", "Comandă nouă #91822734", "Ai primit o comandă nouă: 2 x Folie PVC transparentă 1,4 m.", 0.1],
  [4, "eMAG Marketplace <noreply@emag.example>", "Comandă nouă #91822101", "Ai primit o comandă nouă: 1 x Prelată terasă 3x4 m.", 3],
  [4, "Client Shop <vasile@client.example>", "Întrebare livrare", "Bună ziua, în cât timp ajunge comanda în Iași?", 20],
  [7, "Furnizor Folie SRL <facturi@furnizor.example>", "Factura FF-2026-1182", "Atașat găsiți factura FF-2026-1182, scadentă la 30 de zile.", 4],
  [7, "ANAF <notificari@anaf.example>", "Notificare SPV", "Aveți un mesaj nou în Spațiul Privat Virtual.", 30],
  [2, "office@covertex.example", "Re: Ofertă folie 300 mp", "Bună ziua, atașat oferta solicitată.", 28],
  [2, "office@covertex.example", "Re: Ofertă folie PVC 500 mp", "Bună ziua,\n\nVă trimitem oferta pentru 500 mp, livrare în Cluj în 3 zile lucrătoare.\n\nO zi bună,\nCovertex", 0.2],
];
// Who the sample replies went to (the Sent folder shows the recipient).
const sentTo: Record<string, string> = { "Re: Ofertă folie PVC 500 mp": "Ion Popescu <ion@client.example>" };
const msgs: Msg[] = sample.map(([folder_id, from, subject, body, hoursAgo], i) => ({
  id: i + 1, folder_id, from_addr: from, to_addr: sentTo[subject] ?? accounts[Math.floor((folder_id - 1) / 3)].email, subject, body,
  date: new Date(now - hoursAgo * H).toISOString(), snippet: body.replace(/\s+/g, " ").slice(0, 120),
  has_attachments: subject.startsWith("Factura") ? 1 : 0, flagged: 0, is_read: 0, message_id: `<demo${i}@covertex>`,
}));
for (const m of msgs) if (m.has_attachments) m.att = [{ index: 0, filename: `${m.subject}.pdf`, contentType: "application/pdf", size: 184_000 }];
// One formatted newsletter-style mail, to show that HTML keeps its look in replies too.
msgs[0].html = `<div style="font-family:Arial,sans-serif"><p>Bună ziua,</p><p>Aș dori o ofertă pentru <b style="color:#c0392b">500 mp</b> de folie PVC transparentă:</p>
<table style="border-collapse:collapse"><tr style="background:#1f6fb2;color:#fff"><th style="padding:4px 10px">Produs</th><th style="padding:4px 10px">Cantitate</th></tr>
<tr><td style="border:1px solid #ccc;padding:4px 10px">Folie PVC 0,5 mm</td><td style="border:1px solid #ccc;padding:4px 10px">500 mp</td></tr></table>
<p>Livrare în <i>Cluj</i>.</p><p>Mulțumesc,<br><span style="color:#1f6fb2;font-weight:bold">Ion Popescu</span><br><small>Client SRL</small></p></div>`;
// Who has read what: the whole point of the app. Ana already read two mails.
const reads = new Map<string, Map<number, string>>(users.map((u) => [u.username, new Map()]));
reads.get("ana")!.set(4, new Date(now - 4 * H).toISOString()).set(6, new Date(now - 40 * H).toISOString());
reads.get("george")!.set(10, new Date(now - 2 * H).toISOString());

let syncStart = 0;
const delay = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 120));
const orders = new Map<string, number[]>();
const hiddenBy = new Map<string, Set<number>>();
// "Mă ocup eu" in the demo: Ana has already taken the samples request.
const claims = new Map<number, { user: string; at: string }>([[6, { user: "ana", at: new Date(now - 40 * 60_000).toISOString().slice(0, 19).replace("T", " ") }]]);
const claimOf = (id: number) => { const c = claims.get(id); if (!c) return null; return { name: users.find((u) => u.username === c.user)!.display_name, at: c.at, mine: c.user === current }; };
const dangers = new Map<number, { user: string; at: string }>();
const dangerOf = (id: number) => { const c = dangers.get(id); if (!c) return null; return { name: users.find((u) => u.username === c.user)!.display_name, at: c.at, mine: c.user === current }; };
// Personal marks in the demo: flag, categories, snooze.
type Mk = { flagged: number; categories: string; remind_at: string | null; reminded: number };
const marksBy = new Map<string, Map<number, Mk>>();
const myMarks = () => { const k = current ?? ""; if (!marksBy.has(k)) marksBy.set(k, new Map()); return marksBy.get(k)!; };
const mk = (id: number): Mk => myMarks().get(id) ?? { flagged: 0, categories: "", remind_at: null, reminded: 0 };
const snoozed = (id: number) => { const m = myMarks().get(id); if (m?.remind_at && m.remind_at <= new Date().toISOString()) { m.remind_at = null; m.reminded = 1; mine().delete(id); } return !!myMarks().get(id)?.remind_at; };
const catsBy = new Map<string, { name: string; color: string }[]>();
const myHidden = () => { const k = current ?? ""; if (!hiddenBy.has(k)) hiddenBy.set(k, new Set()); return hiddenBy.get(k)!; };
const ignoredBy = new Map<string, Set<string>>();
const myIgnored = () => { const k = current ?? ""; if (!ignoredBy.has(k)) ignoredBy.set(k, new Set()); return ignoredBy.get(k)!; };
const addrOf = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
const ignored = (m: { from_addr: string }) => myIgnored().has(addrOf(m.from_addr));
const mine = () => { const k = current ?? ""; if (!reads.has(k)) reads.set(k, new Map()); return reads.get(k)!; };
const ok = <T>(data: T) => delay({ data, offline: false });

export const session = {
  get token() { return current; },
  get name() { return me()?.display_name ?? ""; },
  get isAdmin() { return !!me()?.is_admin; },
  save(token: string) { current = token; },
  clear() { current = null; },
};

export const api = {
  async login(username: string, _password: string) {
    const u = users.find((x) => x.username === username.trim().toLowerCase());
    if (!u) throw new Error(`Utilizatori în demo: ${users.map((x) => x.username).join(", ")} (orice parolă).`);
    return delay({ token: u.username, name: u.display_name, isAdmin: u.is_admin });
  },
  accounts: () => ok<Account[]>(accounts.filter((a) => allowed().has(a.id)).sort((a, b) => {
    const o = orders.get(current ?? "") ?? [];
    const ia = o.indexOf(a.id), ib = o.indexOf(b.id);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.name.localeCompare(b.name);
  }).map((a) => ({
    ...a, last_error: me()?.is_admin && a.id === 3 ? demoErr : null,
    folders: folders.filter((f) => f.account_id === a.id).map((f) => ({
      ...f, delimiter: "/", hidden: myHiddenFolders().has(f.id), unread: msgs.filter((m) => m.folder_id === f.id && !snoozed(m.id) && !ignored(m) && !mine().has(m.id) && !myHidden().has(m.id)).length,
    })),
  }))),
  moreMessages: async () => delay([] as MessageRow[]),
  async readAll(folderId: number) {
    const ids = msgs.filter((m) => m.folder_id === folderId && !myHidden().has(m.id) && !mine().has(m.id)).map((m) => m.id);
    ids.forEach((id) => mine().set(id, new Date().toISOString()));
    return delay({ marked: ids.length });
  },
  messages: (folderId: number, unread = false, withSent = false) => {
    const row = ({ body: _b, html: _h, att: _a, ...m }: (typeof msgs)[number]) => ({ ...m, is_read: mine().has(m.id) ? 1 : 0, claimed_by: claimOf(m.id)?.name ?? null, claimed_by_me: claimOf(m.id)?.mine ? 1 : 0, danger_by: dangerOf(m.id)?.name ?? null, ...mk(m.id) });
    const list = msgs.filter((m) => m.folder_id === folderId && !myHidden().has(m.id) && !snoozed(m.id) && !ignored(m) && (!unread || !mine().has(m.id))).sort((a, b) => b.date.localeCompare(a.date));
    // Like the server: with "Conversații", the replies sent from this mailbox join their threads.
    const f = folders.find((x) => x.id === folderId);
    const sentF = f && f.special_use !== "\\Sent" ? folders.find((x) => x.account_id === f.account_id && x.special_use === "\\Sent") : undefined;
    const keys = new Set(list.map((m) => threadKey(m.subject)));
    const sent = withSent && sentF ? msgs.filter((m) => m.folder_id === sentF.id && !myHidden().has(m.id) && keys.has(threadKey(m.subject))) : [];
    return ok<MessageRow[]>([...list.map(row), ...sent.map((m) => ({ ...row(m), is_read: 1, sent: 1 }))]);
  },
  syncNow: () => {
    syncStart = Date.now();
    return new Promise<{ sent: number; finished: boolean; errors: { name: string; last_error: string }[] }>((r) => setTimeout(() => r({ sent: 0, finished: true, errors: [] }), 4000));
  },
  syncProgress: () => {
    const f = Math.min(1, (Date.now() - syncStart) / 4000);
    const names = accounts.map((a) => a.name);
    return delay({ running: f < 1, percent: Math.min(99, Math.floor(f * 100)), account: names[Math.min(names.length - 1, Math.floor(f * names.length))] ?? null });
  },
  message(id: number) {
    const m = msgs.find((x) => x.id === id)!;
    if (!mine().has(id)) mine().set(id, new Date().toISOString());
    const readBy = users.filter((u) => reads.get(u.username)?.has(id))
      .map((u) => ({ display_name: u.display_name, read_at: reads.get(u.username)!.get(id)! }))
      .sort((a, b) => a.read_at.localeCompare(b.read_at));
    return ok<MessageFull>({ ...m, body: { html: m.html ?? null, text: m.body, attachments: m.att ?? [] }, readBy, claim: claimOf(id), danger: dangerOf(id) });
  },
  async claim(id: number, takeOver = false) {
    const c = claims.get(id);
    if (c && c.user !== current && !takeOver) throw new Error(`Se ocupă deja ${claimOf(id)!.name}`);
    claims.set(id, { user: current!, at: new Date().toISOString().slice(0, 19).replace("T", " ") });
    return delay({ claim: claimOf(id) });
  },
  async release(id: number) { claims.delete(id); return delay({ claim: null }); },
  async markDanger(id: number) {
    if (!dangers.has(id)) dangers.set(id, { user: current!, at: new Date().toISOString().slice(0, 19).replace("T", " ") });
    return delay({ danger: dangerOf(id) });
  },
  async clearDanger(id: number) { dangers.delete(id); return delay({ danger: null }); },
  async hide(ids: number[], hidden: boolean) {
    ids.forEach((id) => (hidden ? myHidden().add(id) : myHidden().delete(id)));
    return delay({ queued: false });
  },
  async setAccountOrder(ids: number[]) { orders.set(current ?? "", ids); return delay({ ok: true }); },
  async setRead(ids: number[], read: boolean) {
    ids.forEach((id) => (read ? mine().set(id, new Date().toISOString()) : mine().delete(id)));
    return delay({ queued: false });
  },
  async composeStart(quote?: { messageId: number; kind: "reply" | "forward" }, accountId?: number) {
    const e = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const u = me()?.signature; const c = accountId ? companies[accountId] : null;
    const sg = c ? { ...(u ?? sig(me()?.display_name ?? "", "", "")), ...c } : u;
    const site = sg?.website ? `<a href="https://${e(sg.website)}" style="color:#0f6cbd">${e(sg.website)}</a>` : "";
    const lines = sg ? [sg.name && `<b>${e(sg.name)}</b>`, [sg.title, sg.company].filter(Boolean).map(e).join(", "), sg.phone && `Tel: ${e(sg.phone)}`, sg.address && e(sg.address), site].filter(Boolean).join("<br>") : "";
    const legal = sg?.legal ? `<div style="max-width:520px;margin-top:8px;font-size:11px;color:#888">${sg.legal.split("\n").map(e).join("<br>")}</div>` : "";
    const sigHtml = sg ? `<table cellpadding="0" cellspacing="0" style="font-size:13px;color:#333;margin-top:16px"><tr>${sg.logo ? `<td style="padding-right:12px;vertical-align:top"><img src="${sg.logo}" style="max-height:60px;max-width:160px"></td>` : ""}<td style="border-left:2px solid #0f6cbd;padding-left:10px;white-space:nowrap">${lines}</td></tr></table>${legal}` : null;
    const o = quote && msgs.find((x) => x.id === quote.messageId);
    const orig = o ? (o.html ?? e(o.body).replace(/\n/g, "<br>")) : "";
    const quoteHtml = !o ? null : quote!.kind === "forward"
      ? `<div>---------- Mesaj redirecționat ----------<br>De la: ${e(o.from_addr)}<br>Subiect: ${e(o.subject)}<br><br>${orig}</div>`
      : `<div>Pe ${new Date(o.date).toLocaleString("ro-RO")}, ${e(o.from_addr)} a scris:<blockquote style="margin:4px 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">${orig}</blockquote></div>`;
    return delay({ signatureHtml: sigHtml, quoteHtml });
  },
  async send(mail: SendMail) {
    const deliver = () => {
      const f = folders.find((x) => x.account_id === mail.accountId && x.special_use === "\\Sent")!;
      const body = mail.text;
      const att = [...(mail.attachments ?? []).map((a, i) => ({ index: i, filename: a.filename, contentType: a.contentType, size: Math.floor(a.data.length * 0.75) }))];
      msgs.push({ html: mail.html, id: msgs.length + 1, folder_id: f.id, from_addr: accounts.find((a) => a.id === mail.accountId)!.email, to_addr: mail.to,
        subject: mail.subject, body, date: new Date().toISOString(), snippet: body.slice(0, 120), has_attachments: att.length || mail.forwardFrom?.indexes.length ? 1 : 0, flagged: 0, is_read: 0, message_id: "", att });
      mine().set(msgs.length, new Date().toISOString());
    };
    // Like the real server: wait 10 s (or until the scheduled time) so it can be cancelled.
    const id = ++outboxSeq;
    const sendAt = mail.sendAt ?? new Date(Date.now() + 10_000).toISOString();
    outbox.push({ id, account_id: mail.accountId, to_addr: mail.to, subject: mail.subject, send_at: sendAt, status: "waiting", error: null, owner: current ?? "", deliver, mail });
    return delay({ queued: false, scheduledId: id, sendAt, undoable: !mail.sendAt });
  },
  scheduled: () => delay(outbox.filter((o) => o.owner === current).map(({ deliver: _d, owner: _o, mail: _m, ...o }) => o)),
  async cancelScheduled(id: number) {
    const i = outbox.findIndex((o) => o.id === id);
    if (i < 0) throw new Error("Mesajul a plecat deja");
    outbox.splice(i, 1); return delay({ ok: true });
  },
  async sendScheduledNow(id: number) {
    const o = outbox.find((x) => x.id === id);
    if (!o) throw new Error("Mesajul a plecat deja");
    o.send_at = new Date().toISOString(); return delay({ ok: true });
  },
  async editScheduled(id: number) {
    const i = outbox.findIndex((o) => o.id === id);
    if (i < 0) throw new Error("Mesajul a plecat deja");
    const [o] = outbox.splice(i, 1); return delay(o.mail);
  },
  async marks(ids: number[], m: { flagged?: boolean; categories?: string[]; remindAt?: string | null }) {
    for (const id of ids) {
      const cur = { ...mk(id) };
      if (m.flagged !== undefined) cur.flagged = m.flagged ? 1 : 0;
      if (m.categories) cur.categories = m.categories.join(",");
      if (m.remindAt !== undefined) { cur.remind_at = m.remindAt; cur.reminded = 0; }
      myMarks().set(id, cur);
    }
    return delay({ ok: true });
  },
  categories: () => delay(catsBy.get(current ?? "") ?? [
    { name: "Ofertă", color: "#2e9e4f" }, { name: "Comandă", color: "#1f6fb2" }, { name: "Urgent", color: "#c0392b" },
    { name: "Factură", color: "#e67e22" }, { name: "De discutat", color: "#8e44ad" }]),
  async saveCategories(list: { name: string; color: string }[]) { catsBy.set(current ?? "", list); return delay({ ok: true }); },
  async hideFolder(folderId: number, hidden: boolean) { if (hidden) myHiddenFolders().add(folderId); else myHiddenFolders().delete(folderId); return delay({ ok: true }); },
  async move(ids: number[], folderId: number) {
    const t = folders.find((f) => f.id === folderId)!;
    let n = 0;
    for (const m of msgs) if (ids.includes(m.id) && folders.find((f) => f.id === m.folder_id)!.account_id === t.account_id) { m.folder_id = folderId; n++; }
    return delay({ moved: n });
  },
  async notInterested(id: number) {
    const sender = addrOf(msgs.find((x) => x.id === id)!.from_addr);
    mine().set(id, new Date().toISOString()); myIgnored().add(sender);
    return delay({ sender });
  },
  ignoredSenders: async () => delay([...myIgnored()]),
  async unignoreSender(sender: string) { myIgnored().delete(sender); return delay({ ok: true }); },
  async createFolder(accountId: number, name: string) {
    const f = { id: Math.max(...folders.map((x) => x.id)) + 1, account_id: accountId, name, path: name, special_use: null as string | null };
    folders.push(f); return delay(f);
  },
  templates: () => delay(templates.map((t) => ({ ...t }))),
  async saveTemplate(name: string, html: string) { const id = templates.length + 1; templates.push({ id, name, html, author: me()?.display_name ?? null }); return delay({ id }); },
  async deleteTemplate(id: number) { const i = templates.findIndex((t) => t.id === id); if (i >= 0) templates.splice(i, 1); return delay({ ok: true }); },
  pushKey: async () => { throw new Error("Notificările nu funcționează în demo; în aplicația reală apăsați 🔔."); },
  async contacts(q: string) {
    const seen = new Map<string, { name: string; email: string }>();
    for (const m of msgs) for (const p of [m.from_addr, ...m.to_addr.split(",")]) {
      const mm = p.trim().match(/^(.*?)\s*<([^>]+)>$/) ?? p.trim().match(/^()(\S+@\S+)$/);
      if (mm && (mm[1] + mm[2]).toLowerCase().includes(q.toLowerCase()) && !accounts.some((a) => a.email === mm[2])) seen.set(mm[2], { name: mm[1], email: mm[2] });
    }
    return delay([...seen.values()].slice(0, 10));
  },
  async search(f: SearchFilters) {
    const norm = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/(\d)[\s.\-/]+(?=\d)/g, "$1");
    const words = norm(f.q ?? "").split(/\s+/).filter(Boolean);
    const res = msgs.filter((m) => {
      const fo = folders.find((x) => x.id === m.folder_id)!;
      if (!allowed().has(fo.account_id) || (f.deleted ? !myHidden().has(m.id) : myHidden().has(m.id))) return false;
      if (f.deleted) return true;
      if (f.snoozed ? !snoozed(m.id) : snoozed(m.id)) return false;
      if (!f.snoozed && (f.ignored ? !ignored(m) : ignored(m))) return false;
      if (f.flagged && !mk(m.id).flagged) return false;
      if (f.category && !mk(m.id).categories.split(",").includes(f.category)) return false;
      if (f.accountId && fo.account_id !== f.accountId) return false;
      const hay = norm(`${m.subject} ${m.from_addr} ${m.to_addr} ${m.body} ${(m.att ?? []).map((a) => a.filename).join(" ")}`);
      if (!words.every((w) => hay.includes(w))) return false;
      if (f.from && !m.from_addr.toLowerCase().includes(f.from.toLowerCase())) return false;
      if (f.to && !m.to_addr.toLowerCase().includes(f.to.toLowerCase())) return false;
      if (f.attName && !(m.att ?? []).some((a) => a.filename.toLowerCase().includes(f.attName!.toLowerCase()))) return false;
      if (f.after && m.date < new Date(f.after).toISOString()) return false;
      if (f.before && m.date >= new Date(new Date(f.before).getTime() + 86400000).toISOString()) return false;
      if (f.attachments && !m.has_attachments) return false;
      if (f.unread && mine().has(m.id)) return false;
      return true;
    }).sort((a, b) => b.date.localeCompare(a.date)).map(({ body: _b, html: _h, att: _a, ...m }) => {
      const fo = folders.find((x) => x.id === m.folder_id)!;
      return { ...m, ...mk(m.id), is_read: mine().has(m.id) ? 1 : 0, folder_name: fo.name, account_name: accounts.find((a) => a.id === fo.account_id)!.name };
    });
    return delay(res);
  },
  async attachment(messageId: number, index: number) {
    const a = msgs.find((m) => m.id === messageId)?.att?.[index];
    if (a?.contentType === "application/pdf") return new Blob([demoPdf(a.filename)], { type: "application/pdf" });
    return new Blob([`Fișier demonstrativ: ${a?.filename ?? "atasament"}`], { type: "text/plain" });
  },
};
let demoAiKey: string | null = "demo";
(api as any).me = () => delay({ name: me()?.display_name ?? "", isAdmin: !!me()?.is_admin, aiEnabled: !!demoAiKey, signature: me()?.signature ?? null });
// Simulated translation for the demo: the real app asks Claude on the server.
(api as any).translate = async (messageId: number, lang: string) => {
  const m = msgs.find((x) => x.id === messageId);
  await new Promise((r) => setTimeout(r, 800));
  return { text: `Subiect: ${m?.subject ?? ""}\n\n[Demonstrație: aici apare traducerea mailului în limba aleasă (${lang}). În aplicația reală traduce asistentul AI.]` };
};
// Simulated assistant for the demo: the real app asks Claude on the server.
(api as any).draft = async (d: { accountId: number; messageId?: number; notes: string }) => {
  const m = msgs.find((x) => x.id === d.messageId);
  const acc = accounts.find((a) => a.id === d.accountId);
  const first = m ? m.from_addr.replace(/<.*>/, "").trim().split(" ")[0] : "";
  const points = d.notes.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
  const text = [
    `Bună ziua${first && !/[@.]/.test(first) ? `, ${first}` : ""},`,
    "",
    m ? `Vă mulțumim pentru mesajul privind „${m.subject}”.` : "Vă scriem în legătură cu solicitarea dumneavoastră.",
    "",
    points.length > 1 ? `Vă transmitem detaliile:\n${points.map((x) => `- ${x[0].toUpperCase()}${x.slice(1)}`).join("\n")}` : `${points[0][0].toUpperCase()}${points[0].slice(1)}.`,
    "",
    "Rămânem la dispoziție pentru orice informații suplimentare.",
    "",
    "Cu stimă,",
    ...(me()?.signature ? [] : [me()?.display_name ?? "", acc?.name ?? ""]),
  ].join("\n");
  await new Promise((r) => setTimeout(r, 900));
  return { text };
};
(api as any).admin = {
  ai: () => delay({ configured: !!demoAiKey, keyHint: demoAiKey ? "…demo" : null, model: "claude-opus-5-5" }),
  setAiKey: async (k: string | null) => { demoAiKey = k; return delay({}); },
  brand: () => delay({ accountId: null, accounts: [] }),
  setBrand: () => delay({}),
  disk: () => delay({
    total: 40 * 2 ** 30, used: 9.3 * 2 ** 30, free: 30.7 * 2 ** 30,
    app: { database: 0.6 * 2 ** 30, attachments: 2.1 * 2 ** 30, other: 0.01 * 2 ** 30, total: 2.71 * 2 ** 30, attachmentsLimit: 10 * 2 ** 30 },
  }),
  overview: () => delay({
    accounts: accounts.map((a): AdminAccount => ({ ...a, imap_host: "imap.exemplu", imap_port: 993, smtp_host: "smtp.exemplu", smtp_port: 465, username: a.email, last_sync_at: new Date().toISOString(), last_sync_ms: 1500 + a.id * 700, last_error: null, signature: companies[a.id] ? { ...companies[a.id]! } : null })),
    users: users.map((u): AdminUser => ({ ...u, accountIds: [...u.accountIds], signature: u.signature ? { ...u.signature } : null })),
  }),
  async saveAccount(a: AccountInput, id?: number) {
    if (id) { accounts = accounts.map((x) => (x.id === id ? { ...x, name: a.name, email: a.email } : x)); if (a.signature !== undefined) companies[id] = a.signature; return delay({}); }
    const nid = Math.max(0, ...accounts.map((x) => x.id)) + 1;
    companies[nid] = a.signature ?? null;
    accounts.push({ id: nid, name: a.name, email: a.email });
    users.filter((u) => u.is_admin).forEach((u) => u.accountIds.push(nid));
    const base = Math.max(0, ...folders.map((f) => f.id));
    specials.forEach((sp, j) => folders.push({ id: base + j + 1, account_id: nid, name: sp.slice(1), path: sp.slice(1), special_use: sp }));
    return delay({ id: nid });
  },
  async deleteAccount(id: number) {
    accounts = accounts.filter((a) => a.id !== id);
    folders = folders.filter((f) => f.account_id !== id);
    users.forEach((u) => (u.accountIds = u.accountIds.filter((x) => x !== id)));
    return delay({});
  },
  async saveUser(u: UserInput, id?: number) {
    const username = u.username.trim().toLowerCase();
    if (users.some((x) => x.username === username && x.id !== id)) throw new Error("Utilizatorul există deja");
    if (id === me()?.id && !u.is_admin) throw new Error("Nu vă puteți scoate singur drepturile de administrator");
    if (id) users = users.map((x) => (x.id === id ? { ...x, ...u, username } : x));
    else users.push({ id: Math.max(...users.map((x) => x.id)) + 1, username, display_name: u.display_name, is_admin: u.is_admin, accountIds: u.accountIds, signature: u.signature ?? null });
    return delay({});
  },
  async deleteUser(id: number) {
    if (id === me()?.id) throw new Error("Nu vă puteți șterge propriul cont");
    users = users.filter((x) => x.id !== id);
    return delay({});
  },
  rules: async () => delay([...rules]),
  async addRule(r: Omit<Rule, "id" | "enabled">) { const id = rules.length + 1; rules.push({ ...r, id, enabled: 1 }); return delay({ id }); },
  async deleteRule(id: number) { const i = rules.findIndex((r) => r.id === id); if (i >= 0) rules.splice(i, 1); return delay({ ok: true }); },
  async runRule(id: number) {
    const r = rules.find((x) => x.id === id)!;
    const inbox = folders.find((f) => f.account_id === r.account_id && f.special_use === "\\Inbox")!;
    const target = folders.find((f) => f.account_id === r.account_id && f.path === r.folder_path)!;
    let n = 0;
    for (const m of msgs) if (m.folder_id === inbox.id && ({ from: m.from_addr, to: m.to_addr, subject: m.subject }[r.field]).toLowerCase().includes(r.contains.toLowerCase())) { m.folder_id = target.id; n++; }
    return delay({ moved: n });
  },
  readCutoffs: async () => delay([...demoCutoffs]),
  async readBefore(before: string, accountIds: number[]) {
    let n = 0;
    for (const acc of accountIds) {
      demoCutoffs = demoCutoffs.filter((c) => c.account_id !== acc).concat({ account_id: acc, before });
      for (const m of msgs) if (folders.find((f) => f.id === m.folder_id)?.account_id === acc && m.date < before)
        for (const u of users) { if (!reads.has(u.username)) reads.set(u.username, new Map()); if (!reads.get(u.username)!.has(m.id)) { reads.get(u.username)!.set(m.id, new Date().toISOString()); n++; } }
    }
    return delay({ marked: n });
  },
};
const rules: Rule[] = [];
const templates: Template[] = [{ id: 1, name: "Ofertă folie PVC", author: "Marius", html: "Bună ziua,<br><br>Vă mulțumim pentru interes. Prețul pentru folia PVC transparentă 0,5 mm este <b>[preț] lei/mp + TVA</b>, cu livrare în [termen] zile lucrătoare.<br><br>Cu stimă," }];
let demoErr: string | null = "Exemplu de eroare: parola contului a fost schimbată (Invalid credentials)";
void ((v: string | null) => (demoErr = v));
let demoCutoffs: { account_id: number; before: string }[] = [];
export async function flushOutbox() { return 0; }

// A one-page PDF so the demo can show the attachment preview.
function demoPdf(title: string) {
  const safe = title.normalize("NFD").replace(/[^\x20-\x7e]/g, "").replace(/[()\\]/g, "");
  const text = `BT /F1 22 Tf 60 760 Td (${safe}) Tj 0 -40 Td /F1 13 Tf (Fisier demonstrativ - in aplicatia reala apare factura primita.) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return out + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
}
