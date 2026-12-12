// In-browser stand-in for the server, used only by the clickable demo build
// (npm run build:demo). Same shapes as the real API, made-up sample data.
import type { Account, MessageFull, MessageRow } from "./api";

const USERS: Record<string, string> = { marius: "Marius", ana: "Ana", george: "George" };
let current: string | null = null;

const accounts = [
  { id: 1, name: "Office Covertex", email: "office@covertex.example" },
  { id: 2, name: "Comenzi Gmail", email: "comenzi@gmail.example" },
  { id: 3, name: "Contabilitate", email: "contabilitate@covertex.example" },
];
const specials = ["\\Inbox", "\\Sent", "\\Trash"];
const folders = accounts.flatMap((a, i) => specials.map((s, j) => ({ id: i * 3 + j + 1, account_id: a.id, name: s.slice(1), special_use: s })));

const now = Date.now();
const H = 3_600_000;
type Msg = MessageRow & { folder_id: number; body: string; message_id: string };
const sample: [number, string, string, string, number][] = [
  [1, "Ion Popescu <ion@client.example>", "Ofertă folie PVC 500 mp", "Bună ziua,\n\nAș dori o ofertă pentru 500 mp de folie PVC transparentă, 0,5 mm, livrare în Cluj.\n\nMulțumesc,\nIon Popescu", 0.3],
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
];
const msgs: Msg[] = sample.map(([folder_id, from, subject, body, hoursAgo], i) => ({
  id: i + 1, folder_id, from_addr: from, to_addr: accounts[Math.floor((folder_id - 1) / 3)].email, subject, body,
  date: new Date(now - hoursAgo * H).toISOString(), snippet: body.replace(/\s+/g, " ").slice(0, 120),
  has_attachments: subject.startsWith("Factura") ? 1 : 0, flagged: 0, is_read: 0, message_id: `<demo${i}@covertex>`,
}));
// Who has read what: the whole point of the app. Ana already read two mails.
const reads = new Map<string, Map<number, string>>(Object.keys(USERS).map((u) => [u, new Map()]));
reads.get("ana")!.set(3, new Date(now - 4 * H).toISOString()).set(5, new Date(now - 40 * H).toISOString());
reads.get("george")!.set(9, new Date(now - 2 * H).toISOString());

const delay = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 120));
const mine = () => reads.get(current ?? "")!;
const ok = <T>(data: T) => delay({ data, offline: false });

let name = "";
export const session = {
  get token() { return current; },
  get name() { return name; },
  save(token: string, n: string) { current = token; name = n; },
  clear() { current = null; name = ""; },
};

export const api = {
  async login(username: string, _password: string) {
    const u = username.trim().toLowerCase();
    if (!USERS[u]) throw new Error("În demo intrați ca marius, ana sau george (orice parolă).");
    return delay({ token: u, name: USERS[u] });
  },
  accounts: () => ok<Account[]>(accounts.map((a) => ({
    ...a, last_error: null,
    folders: folders.filter((f) => f.account_id === a.id).map((f) => ({
      ...f, unread: msgs.filter((m) => m.folder_id === f.id && !mine().has(m.id)).length,
    })),
  }))),
  messages: (folderId: number) => ok<MessageRow[]>(
    msgs.filter((m) => m.folder_id === folderId).sort((a, b) => b.date.localeCompare(a.date))
      .map(({ body: _b, ...m }) => ({ ...m, is_read: mine().has(m.id) ? 1 : 0 }))),
  message(id: number) {
    const m = msgs.find((x) => x.id === id)!;
    if (!mine().has(id)) mine().set(id, new Date().toISOString());
    const readBy = Object.entries(USERS).filter(([u]) => reads.get(u)!.has(id))
      .map(([u, n]) => ({ display_name: n, read_at: reads.get(u)!.get(id)! }))
      .sort((a, b) => a.read_at.localeCompare(b.read_at));
    return ok<MessageFull>({ ...m, body: { html: null, text: m.body }, readBy });
  },
  async setRead(ids: number[], read: boolean) {
    ids.forEach((id) => (read ? mine().set(id, new Date().toISOString()) : mine().delete(id)));
    return delay({ queued: false });
  },
  async send(mail: { accountId: number; to: string; subject: string; text: string }) {
    const f = folders.find((x) => x.account_id === mail.accountId && x.special_use === "\\Sent")!;
    const body = mail.text;
    msgs.push({ id: msgs.length + 1, folder_id: f.id, from_addr: accounts.find((a) => a.id === mail.accountId)!.email, to_addr: mail.to,
      subject: mail.subject, body, date: new Date().toISOString(), snippet: body.slice(0, 120), has_attachments: 0, flagged: 0, is_read: 0, message_id: "" });
    mine().set(msgs.length, new Date().toISOString());
    return delay({ queued: false });
  },
};
export async function flushOutbox() { return 0; }
