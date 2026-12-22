import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { DB } from "./db.js";
import { decrypt } from "./crypto.js";
import { applyCutoffsToNewMail, markOwnAndKnownRead } from "./readstate.js";
import { indexPendingInBackground } from "./search.js";
import { readStored, saveAttachments, storeFull, sweepAttachments } from "./attachstore.js";

export interface AccountRow {
  id: number;
  name: string;
  email: string;
  imap_host: string;
  imap_port: number;
  smtp_host: string;
  smtp_port: number;
  username: string;
  password_enc: string;
}

// Folders we keep in sync. Gmail uses "[Gmail]/..." paths, cPanel servers use
// INBOX.Sent etc.; special-use flags let us find them on both.
const WANTED = new Set(["\\Inbox", "\\Sent", "\\Drafts", "\\Junk", "\\Trash"]);
const INITIAL_DAYS = Number(process.env.INITIAL_SYNC_DAYS ?? 90);
// First download of a folder: at most this many of the recent mails (a big Gmail "Sent"
// can hold 100,000+), and the last INITIAL_FALLBACK mails when none is recent.
const INITIAL_MAX = Number(process.env.INITIAL_SYNC_MAX ?? 2000);
const INITIAL_FALLBACK = Number(process.env.INITIAL_SYNC_FALLBACK ?? 200);

// UID SEARCH that never passes a refusal off as "no mail": imapflow answers false when
// the server says NO/BAD, which `|| []` used to turn into an empty folder, silently.
export async function uidSearch(client: ImapFlow, query: Record<string, unknown>): Promise<number[]> {
  const r = await client.search(query, { uid: true });
  if (!Array.isArray(r)) throw new Error(`Serverul a refuzat căutarea în dosar (SEARCH ${JSON.stringify(query)})`);
  return r;
}

// UIDs to download the first time we see a folder (or after a reset): the mail of the
// last INITIAL_DAYS days, capped at INITIAL_MAX; if none, the last INITIAL_FALLBACK mails.
// Never the whole history.
export async function recentUids(client: ImapFlow, exists: number): Promise<number[]> {
  if (!exists) return [];
  const since = await uidSearch(client, { since: new Date(Date.now() - INITIAL_DAYS * 86400_000) });
  if (since.length) return since.sort((a, b) => a - b).slice(-INITIAL_MAX);
  return (await uidSearch(client, { seq: `${Math.max(1, exists - INITIAL_FALLBACK + 1)}:*` })).sort((a, b) => a - b);
}

export function imapClient(acc: AccountRow) {
  return new ImapFlow({
    host: acc.imap_host,
    port: acc.imap_port,
    secure: true,
    auth: { user: acc.username, pass: decrypt(acc.password_enc) },
    // IPv4 only: Node otherwise tries IPv6 and IPv4 one after another, waiting on an
    // address the VPS can't reach (slow) or giving up on a slow server ("AggregateError").
    tls: { family: 4 } as Record<string, unknown>,
    logger: false,
    // Give up on a server that doesn't answer, instead of leaving "Se încarcă…" forever.
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
  });
}

const HINTS: Record<string, string> = {
  ECONNREFUSED: "serverul refuză conexiunea (port greșit sau IP-ul serverului nostru blocat de firewall-ul lor)",
  ETIMEDOUT: "serverul nu răspunde (IP-ul serverului nostru poate fi blocat de firewall-ul lor)",
  ENETUNREACH: "rețea indisponibilă",
  EHOSTUNREACH: "serverul nu poate fi atins",
  ENOTFOUND: "numele serverului IMAP nu există (verifică „Server IMAP”)",
  EAI_AGAIN: "numele serverului nu a putut fi căutat în DNS (încercăm din nou)",
  ECONNRESET: "serverul a închis conexiunea",
  CONNECT_TIMEOUT: "serverul nu răspunde",
  GREETING_TIMEOUT: "serverul nu a trimis salutul IMAP",
};

// A readable reason, in Romanian, instead of "AggregateError" (all addresses failed)
// or a bare "Command failed".
export function describeError(e: unknown): string {
  const ex = e as Error & { code?: string; address?: string; port?: number; errors?: unknown[];
    responseText?: string; executedCommand?: string; authenticationFailed?: boolean };
  // Our own server can't write (not a mail server problem).
  if (ex?.code === "ENOSPC" || ex?.code === "SQLITE_FULL" || ex?.code?.startsWith("SQLITE_IOERR")) {
    return `Aplicația nu poate scrie pe discul serverului, probabil este plin. Anunță administratorul. (${ex.code})`;
  }
  if (ex?.authenticationFailed) return `Autentificare eșuată: utilizator sau parolă greșită${ex.responseText ? ` (${ex.responseText})` : ""}`;
  const parts = Array.isArray(ex?.errors) && ex.errors.length ? ex.errors as typeof ex[] : [ex];
  const lines = parts.map((p) => {
    const where = p?.address ? `${p.address}${p.port ? `:${p.port}` : ""}` : "";
    const hint = p?.code && HINTS[p.code];
    return [p?.code, where, hint].filter(Boolean).join(" ") || (p?.message || String(p));
  });
  const head = parts.length > 1 || ex?.code && HINTS[ex.code] ? "Nu mă pot conecta la serverul de mail: " : "";
  const msg = head + [...new Set(lines)].join("; ");
  return [msg, ex?.responseText && !msg.includes(ex.responseText) ? ex.responseText : "", ex?.executedCommand?.slice(0, 120)]
    .filter(Boolean).join(" · ");
}

function addr(list?: { name?: string; address?: string }[]) {
  return (list ?? []).map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ");
}

export type NewMailHook = (accountId: number, mails: { uid: number; from: string; subject: string; date: string }[]) => void;
let onNewMail: NewMailHook | undefined;
export const setNewMailHook = (h: NewMailHook) => { onNewMail = h; };

// Automatic rules: "mail from X goes to folder Y". They act on the real mailbox,
// so the mail moves for everyone, as in Outlook with a shared mailbox.
async function applyRules(db: DB, client: ImapFlow, accountId: number, folderId: number, mails: { uid: number; from: string; to: string; subject: string }[]) {
  const rules = db.prepare("SELECT field, contains, folder_path FROM rules WHERE account_id = ? AND enabled = 1 ORDER BY id").all(accountId) as { field: "from" | "to" | "subject"; contains: string; folder_path: string }[];
  const moved = new Set<number>();
  if (!rules.length) return moved;
  const byTarget = new Map<string, number[]>();
  for (const m of mails) {
    const r = rules.find((r) => (m[r.field] ?? "").toLowerCase().includes(r.contains.toLowerCase()));
    if (r) byTarget.set(r.folder_path, [...(byTarget.get(r.folder_path) ?? []), m.uid]);
  }
  for (const [path, uids] of byTarget) {
    try {
      await client.messageMove(uids.join(","), path, { uid: true });
      const del = db.prepare("DELETE FROM messages WHERE folder_id = ? AND uid = ?");
      uids.forEach((u) => { del.run(folderId, u); moved.add(u); });
    } catch { /* folder gone: leave the mail in the inbox */ }
  }
  return moved;
}

// inboxOnly: the quick pass that only checks the Inbox for new mail (between full syncs).
// onProgress(done, total) reports folders checked so far, for the "Trimite/Primește" percent.
export async function syncAccount(db: DB, acc: AccountRow, opts: { inboxOnly?: boolean; onProgress?: (done: number, total: number) => void } = {}) {
  const client = imapClient(acc);
  const started = Date.now();
  try {
    await client.connect();
    const boxes = await client.list();
    const failed: string[] = [];
    // Standard folders plus the user's own folders (Gmail labels included);
    // skip Gmail's "All mail"/"Important"/"Starred" and non-selectable parents.
    const wanted = boxes.filter((box) => {
      const isInbox = box.path.toUpperCase() === "INBOX";
      if (opts.inboxOnly && !isInbox) return false;
      const special = isInbox ? "\\Inbox" : box.specialUse;
      const own = !special && !box.flags?.has("\\Noselect") && !box.flags?.has("\\NonExistent");
      return own || (!!special && WANTED.has(special));
    });
    let checked = 0;
    for (const box of wanted) {
      opts.onProgress?.(checked++, wanted.length);
      const isInbox = box.path.toUpperCase() === "INBOX";
      const special = isInbox ? "\\Inbox" : box.specialUse;
      // Gmail can show labels whose names start with a backslash (e.g. "\\rootfs",
      // left by old imports) but refuses to open them: skip them quietly.
      if (box.path.includes("\\")) { db.prepare("DELETE FROM folders WHERE account_id = ? AND path = ?").run(acc.id, box.path); continue; }

      db.prepare(
        `INSERT INTO folders (account_id, path, name, special_use, delimiter) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(account_id, path) DO UPDATE SET name = excluded.name, special_use = excluded.special_use, delimiter = excluded.delimiter`
      ).run(acc.id, box.path, box.name, special ?? null, box.delimiter ?? "/");
      const folder = db
        .prepare("SELECT id, uid_validity, last_uid, (SELECT COUNT(*) FROM messages m WHERE m.folder_id = folders.id) AS local FROM folders WHERE account_id = ? AND path = ?")
        .get(acc.id, box.path) as { id: number; uid_validity: string | null; last_uid: number; local: number };
      const setFolderState = db.prepare("UPDATE folders SET last_error = ?, last_sync_at = datetime('now') WHERE id = ?");

      // One folder failing (e.g. a Gmail label the server refuses) must not stop the others.
      try {
        const lock = await client.getMailboxLock(box.path);
        try {
          const mb = client.mailbox;
          if (!mb) throw new Error("Dosarul nu s-a putut deschide (SELECT)");
          const validity = String(mb.uidValidity);
          const exists = mb.exists ?? 0;
          const state = `EXISTS=${exists} UIDNEXT=${mb.uidNext} UIDVALIDITY=${validity}; în baza de date: last_uid=${folder.last_uid} uid_validity=${folder.uid_validity} mesaje=${folder.local}`;
          if (folder.uid_validity && folder.uid_validity !== validity) {
            // Server renumbered the folder: drop our copy and re-fetch.
            console.warn(`[sync] ${acc.email} ${box.path}: UIDVALIDITY schimbat, reîncarc (${state})`);
            db.prepare("DELETE FROM messages WHERE folder_id = ?").run(folder.id);
            folder.last_uid = 0;
            folder.local = 0;
          }
          // Stuck folder: we believe we have seen everything up to last_uid, yet we hold no
          // mail while the server has some (e.g. an earlier refused search emptied it).
          // Only UIDs above last_uid would ever be fetched, so it would stay empty forever.
          if (folder.last_uid > 0 && folder.local === 0 && exists > 0) {
            console.warn(`[sync] ${acc.email} ${box.path}: dosar gol local, dar plin pe server; reîncarc mesajele recente (${state})`);
            folder.last_uid = 0;
          }

          const initial = folder.last_uid === 0;
          const fresh = initial
            ? await recentUids(client, exists)
            : (await uidSearch(client, { uid: `${folder.last_uid + 1}:*` })).filter((u) => u > folder.last_uid);
          if (initial) console.log(`[sync] ${acc.email} ${box.path}: prima încărcare, aduc ${fresh.length} mesaje recente (${state})`);

          const insert = db.prepare(
            `INSERT OR IGNORE INTO messages
             (folder_id, uid, message_id, subject, from_addr, to_addr, cc_addr, date, snippet, has_attachments, flagged, in_reply_to)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          let maxUid = folder.last_uid;
          const arrived: { uid: number; from: string; to: string; subject: string; date: string }[] = [];
          if (fresh.length) {
            for await (const msg of client.fetch(fresh, { uid: true, envelope: true, flags: true, bodyStructure: true }, { uid: true })) {
              const env = msg.envelope;
              const hasAtt = JSON.stringify(msg.bodyStructure ?? {}).includes('"disposition":"attachment"');
              insert.run(
                folder.id, msg.uid, env?.messageId ?? null, env?.subject ?? "",
                addr(env?.from), addr(env?.to), addr(env?.cc) || null, new Date(env?.date ?? Date.now()).toISOString(),
                null, hasAtt ? 1 : 0, msg.flags?.has("\\Flagged") ? 1 : 0, env?.inReplyTo ?? null
              );
              maxUid = Math.max(maxUid, msg.uid);
              arrived.push({ uid: msg.uid, from: addr(env?.from), to: addr(env?.to), subject: env?.subject ?? "", date: new Date(env?.date ?? Date.now()).toISOString() });
            }
          }
          if (arrived.length) markOwnAndKnownRead(db, folder.id, folder.last_uid);
          // New mail in the inbox (not the first download): rules, then notifications.
          if (isInbox && folder.last_uid > 0 && arrived.length) {
            const moved = await applyRules(db, client, acc.id, folder.id, arrived);
            onNewMail?.(acc.id, arrived.filter((m) => !moved.has(m.uid)));
          }
          // Drop messages deleted on the server (e.g. by someone using webmail). Only the UID
          // range we hold is checked, and a refused search throws instead of reading as
          // "everything was deleted" (which used to empty the folder for good).
          if (!initial && folder.local > 0) {
            const local = db.prepare("SELECT id, uid FROM messages WHERE folder_id = ?").all(folder.id) as { id: number; uid: number }[];
            const minUid = Math.min(...local.map((m) => m.uid));
            const all = new Set(await uidSearch(client, { uid: `${minUid}:*` }));
            const del = db.prepare("DELETE FROM messages WHERE id = ?");
            db.transaction(() => local.filter((m) => !all.has(m.uid)).forEach((m) => del.run(m.id)))();
          }
          db.prepare("UPDATE folders SET uid_validity = ?, last_uid = ? WHERE id = ?").run(validity, maxUid, folder.id);
          setFolderState.run(null, folder.id);
          await prefetchBodies(db, client, folder.id).catch((e) => console.error(`[sync] prefetch ${box.path}:`, e));
        } finally {
          lock.release();
        }
      } catch (e) {
        // Saved on the folder and shown next to it, never swallowed.
        const why = describeError(e);
        setFolderState.run(why.slice(0, 600), folder.id);
        console.error(`[sync] ${acc.email} folder ${box.path}:`, e);
        if (isInbox) throw e;
        failed.push(`${box.path}: ${why}`);
      }
    }
    opts.onProgress?.(wanted.length, wanted.length);
    applyCutoffsToNewMail(db, acc.id);
    if (opts.inboxOnly) return; // keep the full sync's error list
    const ms = Date.now() - started;
    if (ms > 20_000) console.warn(`[sync] ${acc.email}: sincronizare lentă, ${Math.round(ms / 1000)} s`);
    db.prepare("UPDATE accounts SET last_sync_at = datetime('now'), last_sync_ms = ?, last_error = ? WHERE id = ?")
      .run(ms, failed.length ? `Unele dosare nu s-au putut citi: ${failed.join("; ").slice(0, 500)}` : null, acc.id);
  } catch (e) {
    console.error(`[sync] ${acc.email}:`, e);
    db.prepare("UPDATE accounts SET last_error = ? WHERE id = ?").run(describeError(e).slice(0, 600), acc.id);
    throw e;
  } finally {
    await client.logout().catch(() => {});
  }
}

// Body is fetched on demand and cached, so the server stays small.
// Opening it uses BODY.PEEK, so the shared \Seen flag on the server is not changed.
export interface AttachmentInfo { index: number; filename: string; contentType: string; size: number }
export interface Body { html: string | null; text: string | null; attachments?: AttachmentInfo[] }

// Connections kept open per mailbox, so opening a mail doesn't pay for a new
// connection, TLS and login every time (1-5 s on Gmail and cPanel servers).
// "open": mails a colleague clicks; "warm": background downloads of the mails a
// colleague is looking at, on their own connection so a click never waits behind them.
type Purpose = "open" | "warm" | "search";
const POOL_IDLE_MS = Number(process.env.IMAP_POOL_IDLE_MS ?? 5 * 60_000);
const pool = new Map<string, { key: string; client: Promise<ImapFlow>; timer?: NodeJS.Timeout }>();

async function pooledClient(acc: AccountRow, purpose: Purpose): Promise<ImapFlow> {
  const slot = `${acc.id}:${purpose}`;
  // A changed server or password gives a new connection.
  const key = [acc.imap_host, acc.imap_port, acc.username, acc.password_enc].join("|");
  const have = pool.get(slot);
  if (have && have.key === key) {
    const c = await have.client.catch(() => null);
    if (c?.usable) return c;
  }
  if (have) dropPooled(slot, have.client);
  const client = imapClient(acc);
  const ready = client.connect().then(() => client);
  const entry: { key: string; client: Promise<ImapFlow>; timer?: NodeJS.Timeout } = { key, client: ready };
  pool.set(slot, entry);
  const forget = () => { if (pool.get(slot) === entry) { clearTimeout(entry.timer); pool.delete(slot); } };
  client.on("close", forget);
  client.on("error", forget);
  ready.catch(forget);
  return ready;
}

function dropPooled(slot: string, client: Promise<ImapFlow>) {
  const e = pool.get(slot);
  if (e?.client === client) { clearTimeout(e.timer); pool.delete(slot); }
  void client.then((c) => c.logout()).catch(() => {});
}

function touchPooled(acc: AccountRow, purpose: Purpose) {
  const slot = `${acc.id}:${purpose}`;
  const e = pool.get(slot);
  if (!e) return;
  clearTimeout(e.timer);
  e.timer = setTimeout(() => dropPooled(slot, e.client), POOL_IDLE_MS);
  e.timer.unref();
}

// Runs fn on a kept-open connection; if that connection had died meanwhile, once more on a fresh one.
async function withPooled<T>(acc: AccountRow, purpose: Purpose, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = await pooledClient(acc, purpose);
    try {
      return await fn(client);
    } catch (e) {
      const dead = !client.usable;
      if (dead) dropPooled(`${acc.id}:${purpose}`, Promise.resolve(client));
      if (!dead || attempt > 0) throw e;
    } finally {
      touchPooled(acc, purpose);
    }
  }
}

function messageLocation(db: DB, messageId: number) {
  const row = db
    .prepare(`SELECT m.uid, f.path, f.account_id FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?`)
    .get(messageId) as { uid: number; path: string; account_id: number } | undefined;
  if (!row) return null;
  const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(row.account_id) as AccountRow;
  return { ...row, acc };
}

// Downloads and parses the full message from the mail server.
// Two clicks on the same mail at once share one download.
const inflight = new Map<number, Promise<Awaited<ReturnType<typeof simpleParser>> | null>>();
function fetchParsed(db: DB, messageId: number) {
  const running = inflight.get(messageId);
  if (running) return running;
  const p = (async () => {
    const loc = messageLocation(db, messageId);
    if (!loc) return null;
    const source = await withPooled(loc.acc, "open", async (client) => {
      const lock = await client.getMailboxLock(loc.path, { readOnly: true });
      try {
        const msg = await client.fetchOne(String(loc.uid), { source: true }, { uid: true });
        return msg ? msg.source : null;
      } finally {
        lock.release();
      }
    });
    return source ? await simpleParser(source) : null;
  })().finally(() => inflight.delete(messageId));
  inflight.set(messageId, p);
  return p;
}

// Downloads in the background the mails a colleague has on screen (a folder, search
// results) that the server doesn't have yet, so clicking them is instant.
const WARM_MAX = Number(process.env.WARM_BODIES ?? 30);
const warming = new Set<number>();
export function warmBodies(db: DB, ids: number[]) {
  if (!ids.length) return;
  const rows = db.prepare(
    `SELECT m.id, m.uid, f.path, f.account_id FROM messages m JOIN folders f ON f.id = m.folder_id
     WHERE m.id IN (${ids.slice(0, 200).map(Number).join(",")}) AND m.body_html IS NULL AND m.body_text IS NULL`
  ).all() as { id: number; uid: number; path: string; account_id: number }[];
  // Top of the list first: that's what gets clicked.
  const order = new Map(ids.map((id, i) => [id, i]));
  const todo = rows.filter((r) => !warming.has(r.id) && !inflight.has(r.id))
    .sort((a, b) => order.get(a.id)! - order.get(b.id)!).slice(0, WARM_MAX);
  if (!todo.length) return;
  todo.forEach((r) => warming.add(r.id));
  const byAccount = new Map<number, typeof todo>();
  for (const r of todo) byAccount.set(r.account_id, [...(byAccount.get(r.account_id) ?? []), r]);
  for (const [accountId, list] of byAccount) {
    const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(accountId) as AccountRow | undefined;
    if (!acc) { list.forEach((r) => warming.delete(r.id)); continue; }
    void withPooled(acc, "warm", async (client) => {
      const byPath = new Map<string, typeof list>();
      for (const r of list) byPath.set(r.path, [...(byPath.get(r.path) ?? []), r]);
      for (const [path, items] of byPath) {
        const lock = await client.getMailboxLock(path, { readOnly: true });
        try {
          const byUid = new Map(items.map((r) => [r.uid, r.id]));
          for await (const msg of client.fetch(items.map((r) => r.uid).join(","), { uid: true, source: true }, { uid: true })) {
            const id = byUid.get(msg.uid);
            if (!id || !msg.source) continue;
            // Someone may have opened it meanwhile.
            const still = db.prepare("SELECT 1 FROM messages WHERE id = ? AND body_html IS NULL AND body_text IS NULL").get(id);
            if (still) try { storeParsed(db, id, await simpleParser(msg.source)); } catch { /* opened on demand later */ }
          }
        } finally {
          lock.release();
        }
      }
    }).catch((e) => console.error(`[warm] ${acc.email}: ${describeError(e)}`))
      .finally(() => list.forEach((r) => warming.delete(r.id)));
  }
}

// Real attachments only: pictures embedded in the text (cid:) are shown in the body.
const realAttachments = (parsed: Awaited<ReturnType<typeof simpleParser>>) =>
  parsed.attachments.map((a, i) => ({ a, i })).filter(({ a }) => !a.related);
const infoOf = (parsed: Awaited<ReturnType<typeof simpleParser>>): AttachmentInfo[] =>
  realAttachments(parsed).map(({ a, i }) => ({ index: i, filename: a.filename || `atasament-${i + 1}`, contentType: a.contentType, size: a.size }));

export async function loadBody(db: DB, messageId: number): Promise<Body | null> {
  const row = db.prepare("SELECT body_html, body_text, attachments, has_attachments FROM messages WHERE id = ?")
    .get(messageId) as { body_html: string | null; body_text: string | null; attachments: string | null; has_attachments: number } | undefined;
  if (!row) return null;
  const cached = row.body_html !== null || row.body_text !== null;
  if (cached && (row.attachments !== null || !row.has_attachments))
    return { html: row.body_html, text: row.body_text, attachments: row.attachments ? JSON.parse(row.attachments) : [] };
  const parsed = await fetchParsed(db, messageId);
  if (!parsed) return null;
  return storeParsed(db, messageId, parsed);
}

function storeParsed(db: DB, messageId: number, parsed: Awaited<ReturnType<typeof simpleParser>>): Body {
  const html = parsed.html || null;
  const text = parsed.text ?? (html ? "" : null);
  const attachments = infoOf(parsed);
  const snippet = (text ?? "").replace(/\s+/g, " ").slice(0, 200);
  // Attachment files are saved next to the database, so opening them later is instant.
  const saved = attachments.length ? saveAttachments(db, messageId, realAttachments(parsed).map(({ a, i }) => ({ index: i, content: a.content }))) : true;
  const cc = [parsed.cc].flat().filter(Boolean).map((c) => c!.text).join(", ") || null;
  // The search index picks up the downloaded text (trigger in db.ts, search.ts).
  db.prepare("UPDATE messages SET body_html = ?, body_text = ?, snippet = ?, attachments = ?, has_attachments = ?, att_cached = ?, cc_addr = COALESCE(?, cc_addr) WHERE id = ?")
    .run(html, text ?? "", snippet, JSON.stringify(attachments), attachments.length ? 1 : 0, saved && attachments.length ? 1 : 0, cc, messageId);
  return { html, text, attachments };
}

// Downloads the newest mails whole during sync (text and attachments), so opening a
// mail or an attachment is instant instead of waiting for the mail server.
// A few per folder each round; older mails are fetched when first opened.
const PREFETCH = Number(process.env.PREFETCH_PER_FOLDER ?? 40);
const PREFETCH_DAYS = Number(process.env.PREFETCH_DAYS ?? INITIAL_DAYS);
async function prefetchBodies(db: DB, client: ImapFlow, folderId: number) {
  const since = new Date(Date.now() - PREFETCH_DAYS * 86400_000).toISOString();
  const missing = db.prepare(
    `SELECT id, uid FROM messages WHERE folder_id = ? AND date >= ?
       AND ((body_html IS NULL AND body_text IS NULL) OR (? = 0 AND has_attachments = 1 AND att_cached = 0 AND (attachments IS NULL OR attachments != '[]')))
     ORDER BY date DESC LIMIT ?`
  ).all(folderId, since, storeFull(db) ? 1 : 0, PREFETCH) as { id: number; uid: number }[];
  if (!missing.length) return;
  const byUid = new Map(missing.map((m) => [m.uid, m.id]));
  for await (const msg of client.fetch(missing.map((m) => m.uid).join(","), { uid: true, source: true }, { uid: true })) {
    const id = byUid.get(msg.uid);
    if (!id || !msg.source) continue;
    try { storeParsed(db, id, await simpleParser(msg.source)); } catch { /* opened on demand later */ }
  }
}

// Attachment files (open, download, forward): from this server when saved,
// otherwise from the mail server, saving them for next time.
export async function loadAttachments(db: DB, messageId: number, indexes?: number[]) {
  const stored = readStored(db, messageId, indexes);
  if (stored) return stored;
  const parsed = await fetchParsed(db, messageId);
  if (!parsed) return [];
  storeParsed(db, messageId, parsed);
  return realAttachments(parsed)
    .filter(({ i }) => !indexes || indexes.includes(i))
    .map(({ a, i }) => ({ index: i, filename: a.filename || `atasament-${i + 1}`, contentType: a.contentType, content: a.content }));
}

// All syncs run one after another (the timer, "Trimite/Primește", a just-sent mail),
// so two passes never work on the same folder at the same time.
let queue: Promise<unknown> = Promise.resolve();
const SYNC_PARALLEL = Math.max(1, Number(process.env.SYNC_PARALLEL ?? 4));
let pending = 0;
export type SyncProgress = { percent: number; account: string | null };
export function runSync(db: DB, opts: { full: boolean; accountIds?: number[]; onProgress?: (p: SyncProgress) => void }) {
  pending++;
  const run = queue.then(async () => {
    const accounts = (db.prepare("SELECT * FROM accounts").all() as AccountRow[]).filter((a) => !opts.accountIds || opts.accountIds.includes(a.id));
    // Several mailboxes at once, so one slow mail server doesn't hold up the others.
    // Each mailbox counts the same in the percent; inside it, the share of its folders checked.
    const parts = accounts.map(() => 0);
    let current: string | null = accounts[0]?.name ?? null;
    const report = () => opts.onProgress?.({
      percent: accounts.length ? Math.min(99, Math.floor((parts.reduce((a, b) => a + b, 0) / accounts.length) * 100)) : 99,
      account: current,
    });
    let next = 0;
    const worker = async () => {
      while (next < accounts.length) {
        const i = next++;
        const acc = accounts[i]!;
        current = acc.name;
        report();
        await syncAccount(db, acc, { inboxOnly: !opts.full, onProgress: (done, total) => { parts[i] = total ? done / total : 1; report(); } })
          .catch((e) => console.error(`[sync] ${acc.email}: ${describeError(e)}`));
        parts[i] = 1;
      }
    };
    await Promise.all(Array.from({ length: Math.min(SYNC_PARALLEL, accounts.length) }, worker));
    current = null;
    report();
    void indexPendingInBackground(db);
  }).finally(() => { pending--; });
  queue = run.catch(() => {});
  return run;
}

export function startSyncLoop(db: DB, intervalMs = 60_000, inboxMs = 15_000) {
  // Full sync (all folders) every intervalMs; in between, only the Inboxes, so new mail
  // and its unread count show up within seconds.
  let lastFull = 0;
  const tick = () => {
    if (pending) return; // a pass is already running or waiting
    const full = Date.now() - lastFull >= intervalMs;
    if (full) lastFull = Date.now();
    void runSync(db, { full });
  };
  tick();
  const sweep = () => { try { sweepAttachments(db); } catch (e) { console.error("[attachments] sweep:", e); } };
  sweep();
  setInterval(sweep, 60 * 60_000).unref();
  return setInterval(tick, Math.min(inboxMs, intervalMs));
}

// Moves mail to another folder of the same mailbox, on the mail server. Local rows
// keep their id (and so everyone's read state, flags and claims) when the server
// reports the new UIDs.
export async function moveMessages(db: DB, ids: number[], targetFolderId: number) {
  const target = db.prepare("SELECT id, account_id, path FROM folders WHERE id = ?").get(targetFolderId) as { id: number; account_id: number; path: string };
  const rows = db.prepare(`SELECT m.id, m.uid, f.id AS folder_id, f.path, f.account_id FROM messages m JOIN folders f ON f.id = m.folder_id
    WHERE m.id IN (${ids.map(() => "?").join(",")})`).all(...ids) as { id: number; uid: number; folder_id: number; path: string; account_id: number }[];
  const bySource = new Map<string, typeof rows>();
  for (const r of rows) if (r.account_id === target.account_id && r.folder_id !== target.id) bySource.set(r.path, [...(bySource.get(r.path) ?? []), r]);
  if (!bySource.size) return 0;
  const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(target.account_id) as AccountRow;
  const client = imapClient(acc);
  await client.connect();
  let n = 0;
  try {
    for (const [path, list] of bySource) {
      const lock = await client.getMailboxLock(path);
      try {
        const res = await client.messageMove(list.map((r) => r.uid).join(","), target.path, { uid: true });
        db.transaction(() => {
          for (const r of list) {
            const newUid = res && res.uidMap?.get(r.uid);
            if (newUid) db.prepare("UPDATE OR REPLACE messages SET folder_id = ?, uid = ? WHERE id = ?").run(target.id, newUid, r.id);
            else db.prepare("DELETE FROM messages WHERE id = ?").run(r.id); // comes back with the next sync
            n++;
          }
        })();
      } finally { lock.release(); }
    }
  } finally { await client.logout().catch(() => {}); }
  return n;
}

export async function createFolder(db: DB, accountId: number, name: string) {
  const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(accountId) as AccountRow;
  const client = imapClient(acc);
  await client.connect();
  try {
    const r = await client.mailboxCreate(name);
    db.prepare("INSERT OR IGNORE INTO folders (account_id, path, name, special_use) VALUES (?, ?, ?, NULL)").run(accountId, r.path, name);
    return db.prepare("SELECT id, path, name FROM folders WHERE account_id = ? AND path = ?").get(accountId, r.path) as { id: number; path: string; name: string };
  } finally { await client.logout().catch(() => {}); }
}

// Search on the mail server itself, for what the local copy can't find: mail older than
// the downloaded period (INITIAL_SYNC_DAYS) and the text of mails not downloaded yet.
// Gmail gets the query as typed (X-GM-RAW: same results as the Gmail search box, the
// contents of attachments included); other servers get IMAP TEXT, one word at a time.
// Matching mails we didn't have are added to their folder (read for everyone: they are
// old mail) and the ids of every match are returned.
const SERVER_SEARCH_MAX = Number(process.env.SERVER_SEARCH_PER_FOLDER ?? 50);
export async function serverSearch(db: DB, accountId: number, q: string): Promise<number[]> {
  const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(accountId) as AccountRow | undefined;
  const words = q.match(/"[^"]+"|\S+/g)?.map((w) => w.replace(/"/g, "").trim()).filter(Boolean).slice(0, 10) ?? [];
  if (!acc || !words.length) return [];
  const folders = db.prepare("SELECT id, path FROM folders WHERE account_id = ?").all(accountId) as { id: number; path: string }[];
  return withPooled(acc, "search", async (client) => {
    const gmail = client.capabilities.has("X-GM-EXT-1");
    const found: number[] = [];
    for (const f of folders) {
      let lock: Awaited<ReturnType<ImapFlow["getMailboxLock"]>>;
      try { lock = await client.getMailboxLock(f.path, { readOnly: true }); } catch { continue; }
      try {
        let uids: number[];
        if (gmail) uids = (await client.search({ gmraw: q.trim() }, { uid: true })) || [];
        else {
          uids = (await client.search({ text: words[0] }, { uid: true })) || [];
          for (const w of words.slice(1)) {
            if (!uids.length) break;
            const more = new Set((await client.search({ text: w }, { uid: true })) || []);
            uids = uids.filter((u) => more.has(u));
          }
        }
        uids = uids.sort((a, b) => b - a).slice(0, SERVER_SEARCH_MAX);
        if (!uids.length) continue;
        const have = new Map((db.prepare(`SELECT id, uid FROM messages WHERE folder_id = ? AND uid IN (${uids.join(",")})`)
          .all(f.id) as { id: number; uid: number }[]).map((r) => [r.uid, r.id]));
        const missing = uids.filter((u) => !have.has(u));
        if (missing.length) {
          const insert = db.prepare(
            `INSERT OR IGNORE INTO messages
             (folder_id, uid, message_id, subject, from_addr, to_addr, cc_addr, date, snippet, has_attachments, flagged, in_reply_to)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
          for await (const msg of client.fetch(missing.join(","), { uid: true, envelope: true, flags: true, bodyStructure: true }, { uid: true })) {
            const env = msg.envelope;
            const hasAtt = JSON.stringify(msg.bodyStructure ?? {}).includes('"disposition":"attachment"');
            insert.run(f.id, msg.uid, env?.messageId ?? null, env?.subject ?? "", addr(env?.from), addr(env?.to), addr(env?.cc) || null,
              new Date(env?.date ?? Date.now()).toISOString(), null, hasAtt ? 1 : 0, msg.flags?.has("\\Flagged") ? 1 : 0, env?.inReplyTo ?? null);
          }
          const added = db.prepare(`SELECT id, uid FROM messages WHERE folder_id = ? AND uid IN (${missing.join(",")})`).all(f.id) as { id: number; uid: number }[];
          const read = db.prepare("INSERT OR IGNORE INTO reads (user_id, message_id) SELECT id, ? FROM users");
          db.transaction(() => added.forEach((r) => { read.run(r.id); have.set(r.uid, r.id); }))();
        }
        found.push(...have.values());
      } catch (e) {
        console.error(`[search] ${acc.email} ${f.path}: ${describeError(e)}`);
      } finally {
        lock.release();
      }
    }
    return found;
  });
}
