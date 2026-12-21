import { get, set } from "idb-keyval";

const BASE = import.meta.env.VITE_API_URL ?? "";

export interface Folder { id: number; account_id: number; path: string; name: string; special_use: string | null; unread: number; delimiter?: string | null; hidden?: boolean;
  // Why the last sync of this folder failed (null = fine).
  last_error?: string | null }
export interface Account { id: number; name: string; email: string; last_error: string | null; folders: Folder[] }
export interface MessageRow { id: number; subject: string; from_addr: string; to_addr: string; date: string; snippet: string | null; has_attachments: number; flagged: number; is_read: number; claimed_by?: string | null; claimed_by_me?: number; folder_id?: number;
  // "⚠ Periculos": the colleague who warned everyone about this mail.
  danger_by?: string | null; message_id?: string | null;
  categories?: string; remind_at?: string | null; reminded?: number; folder_name?: string; account_name?: string;
  // 1 for a reply sent from this mailbox, added to the list when "Conversații" is on.
  sent?: number }
export interface MessageFull { id: number; folder_id: number; subject: string; from_addr: string; to_addr: string; cc_addr?: string | null; date: string; message_id: string | null; body: { html: string | null; text: string | null; attachments?: AttachmentInfo[] } | null; readBy: { display_name: string; read_at: string }[]; claim?: Claim | null; danger?: Claim | null; loading?: boolean }
// "Mă ocup eu": who on the team is handling a message.
export interface Claim { name: string; at: string; mine: boolean }

export interface AdminAccount { id: number; name: string; email: string; imap_host: string; imap_port: number; smtp_host: string; smtp_port: number; username: string; last_sync_at: string | null; last_sync_ms?: number | null; last_error: string | null; signature?: Company | null }
export interface Signature { name: string; title: string; company: string; phone: string; address: string; website: string; logo: string; legal?: string }
// Company part of the signature, set per mail account.
export interface Company { company: string; address: string; website: string; logo: string; legal: string }
export interface AdminUser { id: number; username: string; display_name: string; is_admin: boolean; accountIds: number[]; signature: Signature | null }
export type AccountInput = Omit<AdminAccount, "id" | "last_sync_at" | "last_sync_ms" | "last_error"> & { password?: string };
export type UserInput = Omit<AdminUser, "id"> & { password?: string };

export const session = {
  get token() { return localStorage.getItem("token"); },
  get name() { return localStorage.getItem("name") ?? ""; },
  get isAdmin() { return localStorage.getItem("isAdmin") === "1"; },
  save(token: string, name: string, isAdmin = false) {
    localStorage.setItem("token", token); localStorage.setItem("name", name); localStorage.setItem("isAdmin", isAdmin ? "1" : "0");
  },
  clear() { ["token", "name", "isAdmin"].forEach((k) => localStorage.removeItem(k)); },
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, {
    ...init,
    // The JSON content-type goes only with a body: the server refuses an empty body sent
    // as JSON (that made "Șterge" on mail accounts and users fail silently).
    headers: { ...(init?.body != null ? { "content-type": "application/json" } : {}), ...(session.token ? { authorization: `Bearer ${session.token}` } : {}), ...init?.headers },
  });
  if (res.status === 401) { session.clear(); location.reload(); }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? res.statusText);
  return res.json();
}

// Reads go to the network first and fall back to the copy saved on this device,
// so the app keeps working offline with whatever was loaded before.
async function cached<T>(key: string, path: string): Promise<{ data: T; offline: boolean }> {
  try {
    const data = await call<T>(path);
    await set(key, data);
    return { data, offline: false };
  } catch (e) {
    const data = await get<T>(key);
    if (data !== undefined) return { data, offline: true };
    throw e;
  }
}

export const api = {
  login: (username: string, password: string) =>
    call<{ token: string; name: string; isAdmin: boolean }>("/api/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  accounts: () => cached<Account[]>("accounts", "/api/accounts"),
  // Newest 200; "unread" filters on the server so older unread mails are found too.
  messages: (folderId: number, unread = false, withSent = false) =>
    cached<MessageRow[]>(`folder:${folderId}${unread ? ":u" : ""}${withSent ? ":s" : ""}`, `/api/folders/${folderId}/messages?limit=200${unread ? "&unread=1" : ""}${withSent ? "&sent=1" : ""}`),
  // "Trimite/Primește": send what is due and check every mailbox now.
  syncNow: () => call<{ sent: number; finished: boolean; errors: { name: string; last_error: string }[] }>("/api/sync", { method: "POST", body: "{}" }),
  // How far that check has got (percent, mailbox being checked), asked every second meanwhile.
  syncProgress: () => call<{ running: boolean; percent: number; account: string | null }>("/api/sync/progress"),
  moreMessages: (folderId: number, before: string, unread = false) =>
    call<MessageRow[]>(`/api/folders/${folderId}/messages?limit=200&before=${encodeURIComponent(before)}${unread ? "&unread=1" : ""}`),
  readAll: (folderId: number) => call<{ marked: number }>(`/api/folders/${folderId}/read-all`, { method: "POST", body: "{}" }),
  message: (id: number) => cached<MessageFull>(`msg:${id}`, `/api/messages/${id}`),
  // The copy saved on this device the last time the mail was opened, if any.
  messageSaved: (id: number) => get<MessageFull>(`msg:${id}`).catch(() => undefined),
  setRead: (ids: number[], read: boolean) => queued("/api/messages/read", { ids, read }),
  // "Delete for me": hidden only for this colleague, never deleted on the mail server.
  hide: (ids: number[], hidden: boolean) => queued("/api/messages/hide", { ids, hidden }),
  claim: (id: number, takeOver = false) => call<{ claim: Claim | null }>(`/api/messages/${id}/claim`, { method: "POST", body: JSON.stringify({ takeOver }) }),
  release: (id: number) => call<{ claim: Claim | null }>(`/api/messages/${id}/claim`, { method: "DELETE", body: "{}" }),
  // "⚠ Periculos": warns every colleague (phishing, virus); same name/at/mine shape as a claim.
  markDanger: (id: number) => call<{ danger: Claim | null }>(`/api/messages/${id}/danger`, { method: "POST", body: "{}" }),
  clearDanger: (id: number) => call<{ danger: Claim | null }>(`/api/messages/${id}/danger`, { method: "DELETE", body: "{}" }),
  // Signature and original mail (as HTML) for the one editable body of a reply.
  composeStart: (quote?: { messageId: number; kind: "reply" | "forward" }, accountId?: number) =>
    call<{ signatureHtml: string | null; quoteHtml: string | null }>("/api/compose/start", { method: "POST", body: JSON.stringify({ quote, accountId }) }),
  setAccountOrder: (ids: number[]) => call("/api/me/account-order", { method: "PUT", body: JSON.stringify({ ids }) }),
  me: () => call<{ name: string; isAdmin: boolean; aiEnabled: boolean; signature: Signature | null }>("/api/me"),
  // Returns a draft for the compose window. Never sends.
  draft: (d: { accountId: number; messageId?: number; notes: string }) =>
    call<{ text: string; note?: string | null }>("/api/draft", { method: "POST", body: JSON.stringify(d) }),
  // AI translation of a received mail, for the reader only. Never sends.
  translate: (messageId: number, lang: string) =>
    call<{ text: string }>("/api/translate", { method: "POST", body: JSON.stringify({ messageId, lang }) }),
  admin: {
    brand: () => call<{ accountId: number | null; accounts: { id: number; name: string }[] }>("/api/admin/brand"),
    setBrand: (accountId: number | null) => call("/api/admin/brand", { method: "PUT", body: JSON.stringify({ accountId }) }),
    ai: () => call<{ configured: boolean; keyHint: string | null; model: string }>("/api/admin/ai"),
    setAiKey: (apiKey: string | null) => call("/api/admin/ai", { method: "PUT", body: JSON.stringify({ apiKey }) }),
    overview: () => call<{ accounts: AdminAccount[]; users: AdminUser[] }>("/api/admin/overview"),
    disk: () => call<DiskInfo>("/api/admin/disk"),
    saveAccount: (a: AccountInput, id?: number) =>
      call(id ? `/api/admin/accounts/${id}` : "/api/admin/accounts", { method: id ? "PUT" : "POST", body: JSON.stringify(a) }),
    deleteAccount: (id: number) => call(`/api/admin/accounts/${id}`, { method: "DELETE" }),
    saveUser: (u: UserInput, id?: number) =>
      call(id ? `/api/admin/users/${id}` : "/api/admin/users", { method: id ? "PUT" : "POST", body: JSON.stringify(u) }),
    deleteUser: (id: number) => call(`/api/admin/users/${id}`, { method: "DELETE" }),
    rules: () => call<Rule[]>("/api/admin/rules"),
    addRule: (r: Omit<Rule, "id" | "enabled">) => call<{ id: number }>("/api/admin/rules", { method: "POST", body: JSON.stringify(r) }),
    deleteRule: (id: number) => call(`/api/admin/rules/${id}`, { method: "DELETE", body: "{}" }),
    runRule: (id: number) => call<{ moved: number }>(`/api/admin/rules/${id}/run`, { method: "POST", body: "{}" }),
    readCutoffs: () => call<{ account_id: number; before: string }[]>("/api/admin/read-before"),
    readBefore: (before: string, accountIds: number[]) =>
      call<{ marked: number }>("/api/admin/read-before", { method: "POST", body: JSON.stringify({ before, accountIds }) }),
  },
  // The server holds a mail a few seconds (or until sendAt) so it can be cancelled.
  async send(mail: SendMail): Promise<{ queued: boolean; scheduledId?: number; sendAt?: string; undoable?: boolean }> {
    try { return { queued: false, ...(await call<{ scheduledId?: number; sendAt?: string; undoable?: boolean }>("/api/send", { method: "POST", body: JSON.stringify(mail) })) }; }
    catch (e) { if (navigator.onLine) throw e; return queued("/api/send", mail); }
  },
  scheduled: () => call<Scheduled[]>("/api/scheduled"),
  cancelScheduled: (id: number) => call(`/api/scheduled/${id}`, { method: "DELETE", body: "{}" }),
  sendScheduledNow: (id: number) => call(`/api/scheduled/${id}/now`, { method: "POST", body: "{}" }),
  editScheduled: (id: number) => call<SendMail>(`/api/scheduled/${id}/edit`, { method: "POST", body: "{}" }),
  marks: (ids: number[], m: { flagged?: boolean; categories?: string[]; remindAt?: string | null }) =>
    call("/api/messages/marks", { method: "POST", body: JSON.stringify({ ids, ...m }) }),
  categories: () => call<{ name: string; color: string }[]>("/api/me/categories"),
  saveCategories: (list: { name: string; color: string }[]) => call("/api/me/categories", { method: "PUT", body: JSON.stringify(list) }),
  hideFolder: (folderId: number, hidden: boolean) => call("/api/me/hidden-folders", { method: "PUT", body: JSON.stringify({ folderId, hidden }) }),
  move: (ids: number[], folderId: number) => call<{ moved: number }>("/api/messages/move", { method: "POST", body: JSON.stringify({ ids, folderId }) }),
  notInterested: (id: number) => call<{ sender: string }>(`/api/messages/${id}/not-interested`, { method: "POST", body: "{}" }),
  ignoredSenders: () => call<string[]>("/api/me/ignored-senders"),
  unignoreSender: (sender: string) => call<{ ok: boolean }>("/api/me/ignored-senders/remove", { method: "POST", body: JSON.stringify({ sender }) }),
  createFolder: (accountId: number, name: string) => call<{ id: number; path: string; name: string }>(`/api/accounts/${accountId}/folders`, { method: "POST", body: JSON.stringify({ name }) }),
  templates: () => call<Template[]>("/api/templates"),
  saveTemplate: (name: string, html: string) => call<{ id: number }>("/api/templates", { method: "POST", body: JSON.stringify({ name, html }) }),
  deleteTemplate: (id: number) => call(`/api/templates/${id}`, { method: "DELETE", body: "{}" }),
  pushKey: () => call<{ publicKey: string }>("/api/push/key"),
  pushSubscribe: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) => call("/api/push/subscribe", { method: "POST", body: JSON.stringify(sub) }),
  pushUnsubscribe: (endpoint: string) => call("/api/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint }) }),
  contacts: (q: string) => call<{ name: string; email: string }[]>(`/api/contacts?q=${encodeURIComponent(q)}`),
  search: (f: SearchFilters) => call<MessageRow[]>(
    `/api/search?${new URLSearchParams(Object.entries(f).filter(([, v]) => v !== "" && v !== undefined && v !== false).map(([k, v]) => [k, v === true ? "1" : String(v)]))}`),
  async attachment(messageId: number, index: number) {
    const res = await fetch(`${BASE}/api/messages/${messageId}/attachments/${index}`, { headers: { authorization: `Bearer ${session.token}` } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? res.statusText);
    return res.blob();
  },
};

export interface SendMail {
  accountId: number; to: string; cc?: string; subject: string; text: string; html?: string; inReplyTo?: string; withSignature?: boolean;
  quote?: { messageId: number; kind: "reply" | "forward" };
  attachments?: { filename: string; contentType: string; data: string }[];
  forwardFrom?: { messageId: number; indexes: number[] };
  sendAt?: string;
}
export interface Scheduled { id: number; account_id: number; to_addr: string; subject: string; send_at: string; status: string; error: string | null }
export interface SearchFilters { q?: string; from?: string; to?: string; attName?: string; after?: string; before?: string; attachments?: boolean; unread?: boolean; accountId?: number; deep?: boolean; flagged?: boolean; snoozed?: boolean; ignored?: boolean; deleted?: boolean; category?: string }
export interface Template { id: number; name: string; html: string; author: string | null }
export interface Rule { id: number; account_id: number; field: "from" | "subject" | "to"; contains: string; folder_path: string; enabled: number }
export interface AttachmentInfo { index: number; filename: string; contentType: string; size: number }

// Writes made offline wait in an outbox on the device and go out when the connection returns.
type Pending = { path: string; body: unknown };
async function queued(path: string, body: unknown) {
  try {
    await call(path, { method: "POST", body: JSON.stringify(body) });
    return { queued: false };
  } catch (e) {
    if (navigator.onLine) throw e;
    const box = (await get<Pending[]>("outbox")) ?? [];
    box.push({ path, body });
    await set("outbox", box);
    return { queued: true };
  }
}

export async function flushOutbox() {
  const box = (await get<Pending[]>("outbox")) ?? [];
  const left: Pending[] = [];
  for (const p of box) {
    try { await call(p.path, { method: "POST", body: JSON.stringify(p.body) }); } catch { left.push(p); }
  }
  await set("outbox", left);
  return box.length - left.length;
}
if (typeof window !== "undefined") window.addEventListener("online", () => void flushOutbox());

// Server disk space (bytes), shown in Administrare.
export type DiskInfo = {
  total: number; used: number; free: number;
  app: { database: number; attachments: number; other: number; total: number; attachmentsLimit: number };
};
