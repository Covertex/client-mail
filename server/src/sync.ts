import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { DB } from "./db.js";
import { decrypt } from "./crypto.js";
import { applyCutoffsToNewMail } from "./readstate.js";

export interface AccountRow {
  id: number;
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

export function imapClient(acc: AccountRow) {
  return new ImapFlow({
    host: acc.imap_host,
    port: acc.imap_port,
    secure: true,
    auth: { user: acc.username, pass: decrypt(acc.password_enc) },
    logger: false,
  });
}

function addr(list?: { name?: string; address?: string }[]) {
  return (list ?? []).map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ");
}

export async function syncAccount(db: DB, acc: AccountRow) {
  const client = imapClient(acc);
  try {
    await client.connect();
    const boxes = await client.list();
    for (const box of boxes) {
      const isInbox = box.path.toUpperCase() === "INBOX";
      const special = isInbox ? "\\Inbox" : box.specialUse;
      if (!special || !WANTED.has(special)) continue;

      db.prepare(
        `INSERT INTO folders (account_id, path, name, special_use) VALUES (?, ?, ?, ?)
         ON CONFLICT(account_id, path) DO UPDATE SET name = excluded.name, special_use = excluded.special_use`
      ).run(acc.id, box.path, box.name, special);
      const folder = db
        .prepare("SELECT id, uid_validity, last_uid FROM folders WHERE account_id = ? AND path = ?")
        .get(acc.id, box.path) as { id: number; uid_validity: string | null; last_uid: number };

      const lock = await client.getMailboxLock(box.path);
      try {
        const mb = client.mailbox;
        if (!mb) continue;
        const validity = String(mb.uidValidity);
        if (folder.uid_validity && folder.uid_validity !== validity) {
          // Server renumbered the folder: drop our copy and re-fetch.
          db.prepare("DELETE FROM messages WHERE folder_id = ?").run(folder.id);
          folder.last_uid = 0;
        }

        const range = folder.last_uid > 0
          ? { uid: `${folder.last_uid + 1}:*` }
          : { since: new Date(Date.now() - INITIAL_DAYS * 86400_000) };
        const uids = (await client.search(range, { uid: true })) || [];
        const fresh = uids.filter((u) => u > folder.last_uid);

        const insert = db.prepare(
          `INSERT OR IGNORE INTO messages
           (folder_id, uid, message_id, subject, from_addr, to_addr, date, snippet, has_attachments, flagged)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        let maxUid = folder.last_uid;
        if (fresh.length) {
          for await (const msg of client.fetch(fresh, { uid: true, envelope: true, flags: true, bodyStructure: true }, { uid: true })) {
            const env = msg.envelope;
            const hasAtt = JSON.stringify(msg.bodyStructure ?? {}).includes('"disposition":"attachment"');
            insert.run(
              folder.id, msg.uid, env?.messageId ?? null, env?.subject ?? "",
              addr(env?.from), addr(env?.to), new Date(env?.date ?? Date.now()).toISOString(),
              null, hasAtt ? 1 : 0, msg.flags?.has("\\Flagged") ? 1 : 0
            );
            maxUid = Math.max(maxUid, msg.uid);
          }
        }
        // Drop messages deleted on the server (e.g. by someone using webmail).
        if (folder.last_uid > 0) {
          const all = new Set((await client.search({ all: true }, { uid: true })) || []);
          const local = db.prepare("SELECT id, uid FROM messages WHERE folder_id = ?").all(folder.id) as { id: number; uid: number }[];
          const del = db.prepare("DELETE FROM messages WHERE id = ?");
          db.transaction(() => local.filter((m) => !all.has(m.uid)).forEach((m) => del.run(m.id)))();
        }
        db.prepare("UPDATE folders SET uid_validity = ?, last_uid = ? WHERE id = ?").run(validity, maxUid, folder.id);
      } finally {
        lock.release();
      }
    }
    applyCutoffsToNewMail(db, acc.id);
    db.prepare("UPDATE accounts SET last_sync_at = datetime('now'), last_error = NULL WHERE id = ?").run(acc.id);
  } catch (e) {
    db.prepare("UPDATE accounts SET last_error = ? WHERE id = ?").run(String(e), acc.id);
    throw e;
  } finally {
    await client.logout().catch(() => {});
  }
}

// Body is fetched on demand and cached, so the server stays small.
// Opening it uses BODY.PEEK, so the shared \Seen flag on the server is not changed.
export interface AttachmentInfo { index: number; filename: string; contentType: string; size: number }
export interface Body { html: string | null; text: string | null; attachments?: AttachmentInfo[] }

// Downloads and parses the full message from the mail server.
async function fetchParsed(db: DB, messageId: number) {
  const row = db
    .prepare(`SELECT m.uid, f.path, f.account_id FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?`)
    .get(messageId) as { uid: number; path: string; account_id: number } | undefined;
  if (!row) return null;
  const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(row.account_id) as AccountRow;
  const client = imapClient(acc);
  await client.connect();
  try {
    const lock = await client.getMailboxLock(row.path);
    try {
      const msg = await client.fetchOne(String(row.uid), { source: true }, { uid: true });
      if (!msg || !msg.source) return null;
      return await simpleParser(msg.source);
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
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
  const html = parsed.html || null;
  const text = parsed.text ?? null;
  const attachments = infoOf(parsed);
  const snippet = (text ?? "").replace(/\s+/g, " ").slice(0, 200);
  db.prepare("UPDATE messages SET body_html = ?, body_text = ?, snippet = ?, attachments = ?, has_attachments = ? WHERE id = ?")
    .run(html, text, snippet, JSON.stringify(attachments), attachments.length ? 1 : 0, messageId);
  return { html, text, attachments };
}

// Attachment files, fetched from the mail server when needed (download, forward).
export async function loadAttachments(db: DB, messageId: number, indexes?: number[]) {
  const parsed = await fetchParsed(db, messageId);
  if (!parsed) return [];
  return realAttachments(parsed)
    .filter(({ i }) => !indexes || indexes.includes(i))
    .map(({ a, i }) => ({ index: i, filename: a.filename || `atasament-${i + 1}`, contentType: a.contentType, content: a.content }));
}

export function startSyncLoop(db: DB, intervalMs = 60_000) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    const accounts = db.prepare("SELECT * FROM accounts").all() as AccountRow[];
    for (const acc of accounts) {
      await syncAccount(db, acc).catch((e) => console.error(`[sync] ${acc.email}: ${e}`));
    }
    running = false;
  };
  tick();
  return setInterval(tick, intervalMs);
}
