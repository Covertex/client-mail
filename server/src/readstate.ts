import type { DB } from "./db.js";

// Per-colleague read state. Reading a message marks it read only for that user;
// the shared mailbox on Gmail/Cyberfolk is never touched.
export function markRead(db: DB, userId: number, messageIds: number[]) {
  const stmt = db.prepare("INSERT OR IGNORE INTO reads (user_id, message_id) VALUES (?, ?)");
  db.transaction(() => messageIds.forEach((id) => stmt.run(userId, id)))();
}

export function markUnread(db: DB, userId: number, messageIds: number[]) {
  const stmt = db.prepare("DELETE FROM reads WHERE user_id = ? AND message_id = ?");
  db.transaction(() => messageIds.forEach((id) => stmt.run(userId, id)))();
}

export function unreadCounts(db: DB, userId: number) {
  return db
    .prepare(
      `SELECT f.id AS folder_id, COUNT(m.id) AS unread
       FROM folders f
       JOIN messages m ON m.folder_id = f.id
       LEFT JOIN reads r ON r.message_id = m.id AND r.user_id = ?
       WHERE r.message_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h.message_id = m.id AND h.user_id = ?)
       GROUP BY f.id`
    )
    .all(userId, userId) as { folder_id: number; unread: number }[];
}

export function listMessages(db: DB, userId: number, folderId: number, limit = 50, before?: string, unreadOnly = false) {
  return db
    .prepare(
      `SELECT m.id, m.subject, m.from_addr, m.to_addr, m.date, m.snippet,
              m.has_attachments, m.flagged,
              CASE WHEN r.message_id IS NULL THEN 0 ELSE 1 END AS is_read,
              cu.display_name AS claimed_by, CASE WHEN c.user_id = ? THEN 1 ELSE 0 END AS claimed_by_me
       FROM messages m
       LEFT JOIN reads r ON r.message_id = m.id AND r.user_id = ?
       LEFT JOIN claims c ON c.message_id = m.id
       LEFT JOIN users cu ON cu.id = c.user_id
       WHERE m.folder_id = ? AND (? IS NULL OR m.date < ?)
         AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h.message_id = m.id AND h.user_id = ?)
         ${unreadOnly ? "AND r.message_id IS NULL" : ""}
       ORDER BY m.date DESC
       LIMIT ?`
    )
    .all(userId, userId, folderId, before ?? null, before ?? null, userId, limit);
}

// Who on the team has already read a message (shown in the reading pane).
export function readers(db: DB, messageId: number) {
  return db
    .prepare(
      `SELECT u.display_name, r.read_at FROM reads r JOIN users u ON u.id = r.user_id
       WHERE r.message_id = ? ORDER BY r.read_at`
    )
    .all(messageId);
}

export function setHidden(db: DB, userId: number, messageIds: number[], hidden: boolean) {
  const stmt = hidden
    ? db.prepare("INSERT OR IGNORE INTO hidden (user_id, message_id) VALUES (?, ?)")
    : db.prepare("DELETE FROM hidden WHERE user_id = ? AND message_id = ?");
  db.transaction(() => messageIds.forEach((id) => stmt.run(userId, id)))();
}

export interface Claim { user_id: number; display_name: string; claimed_at: string }

export function getClaim(db: DB, messageId: number) {
  return db
    .prepare("SELECT c.user_id, u.display_name, c.claimed_at FROM claims c JOIN users u ON u.id = c.user_id WHERE c.message_id = ?")
    .get(messageId) as Claim | undefined;
}

// Take charge of a message. A colleague's claim is only replaced when takeOver is set.
export function claim(db: DB, userId: number, messageId: number, takeOver = false): { ok: boolean; claim?: Claim } {
  const cur = getClaim(db, messageId);
  if (cur && cur.user_id !== userId && !takeOver) return { ok: false, claim: cur };
  db.prepare(
    "INSERT INTO claims (message_id, user_id) VALUES (?, ?) ON CONFLICT(message_id) DO UPDATE SET user_id = excluded.user_id, claimed_at = datetime('now')"
  ).run(messageId, userId);
  return { ok: true, claim: getClaim(db, messageId) };
}

// Only the colleague who claimed it, or an admin, can release it.
export function release(db: DB, userId: number, messageId: number, isAdmin: boolean) {
  const cur = getClaim(db, messageId);
  if (!cur) return true;
  if (cur.user_id !== userId && !isAdmin) return false;
  db.prepare("DELETE FROM claims WHERE message_id = ?").run(messageId);
  return true;
}

// "Toate citite": marks every message of a folder read for this colleague only.
export function markFolderRead(db: DB, userId: number, folderId: number) {
  return db.prepare(
    `INSERT OR IGNORE INTO reads (user_id, message_id)
     SELECT ?, m.id FROM messages m
     WHERE m.folder_id = ? AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h.message_id = m.id AND h.user_id = ?)`
  ).run(userId, folderId, userId).changes;
}

// Admin "fresh start": every mail received before `before` becomes read for every
// colleague, on the chosen mailboxes. Only our read state changes, never the mail server.
export function setReadCutoff(db: DB, accountIds: number[], before: string) {
  let total = 0;
  db.transaction(() => {
    for (const acc of accountIds) {
      const max = (db.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM messages").get() as { m: number }).m;
      db.prepare(
        `INSERT INTO read_cutoffs (account_id, before, applied_up_to) VALUES (?, ?, ?)
         ON CONFLICT(account_id) DO UPDATE SET before = MAX(before, excluded.before), applied_up_to = excluded.applied_up_to`
      ).run(acc, before, max);
      const cut = (db.prepare("SELECT before FROM read_cutoffs WHERE account_id = ?").get(acc) as { before: string }).before;
      total += db.prepare(
        `INSERT OR IGNORE INTO reads (user_id, message_id)
         SELECT u.id, m.id FROM users u, messages m JOIN folders f ON f.id = m.folder_id
         WHERE f.account_id = ? AND m.date < ?`
      ).run(acc, cut).changes;
    }
  })();
  return total;
}

export function readCutoffs(db: DB) {
  return db.prepare("SELECT account_id, before FROM read_cutoffs").all() as { account_id: number; before: string }[];
}

// A colleague who gets access to a mailbox later also starts with old mail read.
export function applyCutoffsForUser(db: DB, userId: number, accountIds: number[]) {
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO reads (user_id, message_id)
     SELECT ?, m.id FROM messages m JOIN folders f ON f.id = m.folder_id JOIN read_cutoffs c ON c.account_id = f.account_id
     WHERE f.account_id = ? AND m.date < c.before`
  );
  accountIds.forEach((a) => stmt.run(userId, a));
}

// Old mail that arrives in a later sync (e.g. a folder synced for the first time).
export function applyCutoffsToNewMail(db: DB, accountId: number) {
  const c = db.prepare("SELECT before, applied_up_to FROM read_cutoffs WHERE account_id = ?").get(accountId) as { before: string; applied_up_to: number } | undefined;
  if (!c) return;
  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO reads (user_id, message_id)
       SELECT u.id, m.id FROM users u, messages m JOIN folders f ON f.id = m.folder_id
       WHERE f.account_id = ? AND m.id > ? AND m.date < ?`
    ).run(accountId, c.applied_up_to, c.before);
    const max = (db.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM messages").get() as { m: number }).m;
    db.prepare("UPDATE read_cutoffs SET applied_up_to = ? WHERE account_id = ?").run(max, accountId);
  })();
}
