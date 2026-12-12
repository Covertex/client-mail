import { get, set } from "idb-keyval";

const BASE = import.meta.env.VITE_API_URL ?? "";

export interface Folder { id: number; account_id: number; name: string; special_use: string | null; unread: number }
export interface Account { id: number; name: string; email: string; last_error: string | null; folders: Folder[] }
export interface MessageRow { id: number; subject: string; from_addr: string; to_addr: string; date: string; snippet: string | null; has_attachments: number; flagged: number; is_read: number; claimed_by?: string | null; claimed_by_me?: number }
export interface MessageFull { id: number; folder_id: number; subject: string; from_addr: string; to_addr: string; date: string; message_id: string | null; body: { html: string | null; text: string | null } | null; readBy: { display_name: string; read_at: string }[]; claim?: Claim | null }
// "Mă ocup eu": who on the team is handling a message.
export interface Claim { name: string; at: string; mine: boolean }

export interface AdminAccount { id: number; name: string; email: string; imap_host: string; imap_port: number; smtp_host: string; smtp_port: number; username: string; last_sync_at: string | null; last_error: string | null }
export interface Signature { name: string; title: string; company: string; phone: string; address: string; website: string; logo: string }
export interface AdminUser { id: number; username: string; display_name: string; is_admin: boolean; accountIds: number[]; signature: Signature | null }
export type AccountInput = Omit<AdminAccount, "id" | "last_sync_at" | "last_error"> & { password?: string };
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
    headers: { "content-type": "application/json", ...(session.token ? { authorization: `Bearer ${session.token}` } : {}), ...init?.headers },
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
  messages: (folderId: number, unread = false) =>
    cached<MessageRow[]>(`folder:${folderId}${unread ? ":u" : ""}`, `/api/folders/${folderId}/messages?limit=200${unread ? "&unread=1" : ""}`),
  moreMessages: (folderId: number, before: string, unread = false) =>
    call<MessageRow[]>(`/api/folders/${folderId}/messages?limit=200&before=${encodeURIComponent(before)}${unread ? "&unread=1" : ""}`),
  readAll: (folderId: number) => call<{ marked: number }>(`/api/folders/${folderId}/read-all`, { method: "POST", body: "{}" }),
  message: (id: number) => cached<MessageFull>(`msg:${id}`, `/api/messages/${id}`),
  setRead: (ids: number[], read: boolean) => queued("/api/messages/read", { ids, read }),
  // "Delete for me": hidden only for this colleague, never deleted on the mail server.
  hide: (ids: number[], hidden: boolean) => queued("/api/messages/hide", { ids, hidden }),
  claim: (id: number, takeOver = false) => call<{ claim: Claim | null }>(`/api/messages/${id}/claim`, { method: "POST", body: JSON.stringify({ takeOver }) }),
  release: (id: number) => call<{ claim: Claim | null }>(`/api/messages/${id}/claim`, { method: "DELETE", body: "{}" }),
  // Signature and original mail (as HTML) for the one editable body of a reply.
  composeStart: (quote?: { messageId: number; kind: "reply" | "forward" }) =>
    call<{ signatureHtml: string | null; quoteHtml: string | null }>("/api/compose/start", { method: "POST", body: JSON.stringify({ quote }) }),
  setAccountOrder: (ids: number[]) => call("/api/me/account-order", { method: "PUT", body: JSON.stringify({ ids }) }),
  me: () => call<{ name: string; isAdmin: boolean; aiEnabled: boolean; signature: Signature | null }>("/api/me"),
  // Returns a draft for the compose window. Never sends.
  draft: (d: { accountId: number; messageId?: number; notes: string }) =>
    call<{ text: string; note?: string | null }>("/api/draft", { method: "POST", body: JSON.stringify(d) }),
  admin: {
    ai: () => call<{ configured: boolean; keyHint: string | null; model: string }>("/api/admin/ai"),
    setAiKey: (apiKey: string | null) => call("/api/admin/ai", { method: "PUT", body: JSON.stringify({ apiKey }) }),
    overview: () => call<{ accounts: AdminAccount[]; users: AdminUser[] }>("/api/admin/overview"),
    saveAccount: (a: AccountInput, id?: number) =>
      call(id ? `/api/admin/accounts/${id}` : "/api/admin/accounts", { method: id ? "PUT" : "POST", body: JSON.stringify(a) }),
    deleteAccount: (id: number) => call(`/api/admin/accounts/${id}`, { method: "DELETE" }),
    saveUser: (u: UserInput, id?: number) =>
      call(id ? `/api/admin/users/${id}` : "/api/admin/users", { method: id ? "PUT" : "POST", body: JSON.stringify(u) }),
    deleteUser: (id: number) => call(`/api/admin/users/${id}`, { method: "DELETE" }),
    readCutoffs: () => call<{ account_id: number; before: string }[]>("/api/admin/read-before"),
    readBefore: (before: string, accountIds: number[]) =>
      call<{ marked: number }>("/api/admin/read-before", { method: "POST", body: JSON.stringify({ before, accountIds }) }),
  },
  send: (mail: { accountId: number; to: string; cc?: string; subject: string; text: string; html?: string; inReplyTo?: string; withSignature?: boolean; quote?: { messageId: number; kind: "reply" | "forward" } }) => queued("/api/send", mail),
};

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
