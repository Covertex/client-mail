import type { DB } from "./db.js";

// Per-colleague read state. Reading a message marks it read only for that user;
// the shared mailbox on Gmail/Cyberfolk is never touched.
// The same mail often sits in several places (Cc to our own address, the same mail sent to
// two of our mailboxes, a copy in Inbox and in a folder): reading one copy marks every copy
// with the same Message-ID that this colleague can see, so it is not left bold elsewhere.
export function sameMail(db: DB, userId: number, messageIds: number[]) {
  const all = new Set(messageIds);
  const find = db.prepare(
    `SELECT c.id FROM messages m
     JOIN messages c ON c.message_id = m.message_id AND c.id <> m.id
     JOIN folders f ON f.id = c.folder_id
     JOIN user_accounts ua ON ua.account_id = f.account_id AND ua.user_id = ?
     WHERE m.id = ? AND m.message_id IS NOT NULL AND m.message_id <> ''`
  );
  for (const id of messageIds) for (const r of find.all(userId, id) as { id: number }[]) all.add(r.id);
  return [...all];
}

export function markRead(db: DB, userId: number, messageIds: number[]) {
  const stmt = db.prepare("INSERT OR IGNORE INTO reads (user_id, message_id) VALUES (?, ?)");
  db.transaction(() => sameMail(db, userId, messageIds).forEach((id) => stmt.run(userId, id)))();
}

export function markUnread(db: DB, userId: number, messageIds: number[]) {
  const stmt = db.prepare("DELETE FROM reads WHERE user_id = ? AND message_id = ?");
  db.transaction(() => sameMail(db, userId, messageIds).forEach((id) => stmt.run(userId, id)))();
}

// A mail this colleague sent that comes back into one of our inboxes (Cc to our own
// address, or sent to a colleague's mailbox) is already read for them, as in Outlook.
// Copies the colleague has already read elsewhere also arrive read.
export function markOwnAndKnownRead(db: DB, folderId: number, afterUid: number) {
  db.prepare(
    `INSERT OR IGNORE INTO reads (user_id, message_id)
     SELECT s.user_id, m.id FROM messages m JOIN sent_by s ON s.message_id = m.message_id
     WHERE m.folder_id = ? AND m.uid > ?`
  ).run(folderId, afterUid);
  db.prepare(
    `INSERT OR IGNORE INTO reads (user_id, message_id)
     SELECT DISTINCT r.user_id, m.id FROM messages m
     JOIN messages o ON o.message_id = m.message_id AND o.id <> m.id
     JOIN reads r ON r.message_id = o.id
     WHERE m.folder_id = ? AND m.uid > ? AND m.message_id IS NOT NULL AND m.message_id <> ''`
  ).run(folderId, afterUid);
}

// Snoozed mail ("amintește-mi") is hidden until its time, then comes back unread.
export function wakeReminders(db: DB) {
  const now = new Date().toISOString();
  const due = db.prepare("SELECT user_id, message_id FROM user_marks WHERE remind_at IS NOT NULL AND remind_at <= ?").all(now) as { user_id: number; message_id: number }[];
  if (!due.length) return;
  db.transaction(() => {
    for (const d of due) {
      db.prepare("DELETE FROM reads WHERE user_id = ? AND message_id = ?").run(d.user_id, d.message_id);
      db.prepare("UPDATE user_marks SET remind_at = NULL, reminded = 1 WHERE user_id = ? AND message_id = ?").run(d.user_id, d.message_id);
    }
  })();
}

// Mail from a sender on the colleague's "Nu mă interesează" list ("Name <addr>" or a bare address).
// Never in Sent/Drafts: there the sender is our own mailbox, and ignoring it would hide
// everything the team sent (it happened with office@covertex.ro).
const IGNORED = `(EXISTS (SELECT 1 FROM ignored_senders i WHERE i.user_id = @u
  AND (lower(trim(m.from_addr)) = i.sender OR instr(lower(m.from_addr), '<' || i.sender || '>') > 0))
  AND NOT EXISTS (SELECT 1 FROM folders sf WHERE sf.id = m.folder_id AND sf.special_use IN ('\\Sent', '\\Drafts')))`;
const NOT_HIDDEN = "NOT EXISTS (SELECT 1 FROM hidden h WHERE h.message_id = m.id AND h.user_id = @u)";
const VISIBLE = `${NOT_HIDDEN}
  AND NOT EXISTS (SELECT 1 FROM user_marks s WHERE s.message_id = m.id AND s.user_id = @u AND s.remind_at IS NOT NULL)
  AND NOT ${IGNORED}`;

export const senderAddress = (from: string | null) => ((from ?? "").match(/<([^>]+)>/)?.[1] ?? from ?? "").trim().toLowerCase();

// Our own mailboxes' addresses (an account's email or login), which can't be "Nu mă interesează".
export function isOwnMailbox(db: DB, address: string) {
  return !!db.prepare("SELECT 1 FROM accounts WHERE lower(email) = ? OR lower(username) = ?").get(address, address);
}

export function ignoreSender(db: DB, userId: number, sender: string, ignored: boolean) {
  if (ignored) db.prepare("INSERT OR IGNORE INTO ignored_senders (user_id, sender) VALUES (?, ?)").run(userId, sender);
  else db.prepare("DELETE FROM ignored_senders WHERE user_id = ? AND sender = ?").run(userId, sender);
}
export function ignoredSenders(db: DB, userId: number) {
  return (db.prepare("SELECT sender FROM ignored_senders WHERE user_id = ? ORDER BY sender").all(userId) as { sender: string }[]).map((r) => r.sender);
}

export function unreadCounts(db: DB, userId: number) {
  wakeReminders(db);
  return db
    .prepare(
      `SELECT f.id AS folder_id, COUNT(m.id) AS unread
       FROM folders f
       JOIN messages m ON m.folder_id = f.id
       LEFT JOIN reads r ON r.message_id = m.id AND r.user_id = @u
       WHERE r.message_id IS NULL AND ${VISIBLE}
       GROUP BY f.id`
    )
    .all({ u: userId }) as { folder_id: number; unread: number }[];
}

// One query for every list (folder, search, flagged, snoozed, category).
export function queryMessages(db: DB, userId: number, where: string[], params: Record<string, unknown>, limit = 200, opts: { snoozed?: boolean; ignored?: boolean; deleted?: boolean } = {}) {
  wakeReminders(db);
  // "Șterse de mine": what this colleague deleted for himself, so he can restore it.
  const visible = opts.deleted ? "EXISTS (SELECT 1 FROM hidden h WHERE h.message_id = m.id AND h.user_id = @u)"
    : opts.snoozed ? `${NOT_HIDDEN} AND um.remind_at IS NOT NULL`
    : opts.ignored ? `${NOT_HIDDEN} AND ${IGNORED}`
    : VISIBLE;
  return db
    .prepare(
      `SELECT m.id, m.folder_id, m.subject, m.from_addr, m.to_addr, m.date, m.snippet, m.has_attachments, m.message_id,
              COALESCE(um.flagged, 0) AS flagged, COALESCE(um.categories, '') AS categories, um.remind_at, COALESCE(um.reminded, 0) AS reminded,
              CASE WHEN r.message_id IS NULL THEN 0 ELSE 1 END AS is_read,
              cu.display_name AS claimed_by, CASE WHEN c.user_id = @u THEN 1 ELSE 0 END AS claimed_by_me,
              du.display_name AS danger_by,
              f.name AS folder_name, a.name AS account_name
       FROM messages m
       JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = f.account_id
       LEFT JOIN reads r ON r.message_id = m.id AND r.user_id = @u
       LEFT JOIN user_marks um ON um.message_id = m.id AND um.user_id = @u
       LEFT JOIN claims c ON c.message_id = m.id
       LEFT JOIN users cu ON cu.id = c.user_id
       LEFT JOIN dangers d ON d.message_id = m.id
       LEFT JOIN users du ON du.id = d.user_id
       WHERE ${visible} ${where.length ? "AND " + where.join(" AND ") : ""}
       ORDER BY m.date DESC
       LIMIT @limit`
    )
    .all({ ...params, u: userId, limit });
}

export function listMessages(db: DB, userId: number, folderId: number, limit = 50, before?: string, unreadOnly = false) {
  const where = ["m.folder_id = @folder"];
  if (before) where.push("m.date < @before");
  if (unreadOnly) where.push("r.message_id IS NULL");
  return queryMessages(db, userId, where, { folder: folderId, before: before ?? null }, limit);
}

// Same rule as the conversation grouping in the app: subject without Re:/Fw:/Tr: prefixes.
export const threadKey = (subject: string) => subject.replace(/^\s*((re|fw|fwd|tr|aw|răsp|r)\s*(\[\d+\])?\s*:\s*)+/i, "").trim().toLowerCase();

// Conversations, as in Outlook: the replies the team sent from this mailbox (its Sent
// folder) that belong to the conversations in the list, matched by In-Reply-To or subject.
export function sentReplies(db: DB, userId: number, folderId: number, rows: { subject: string | null; message_id: string | null; date: string | null }[]) {
  const f = db.prepare("SELECT account_id, special_use FROM folders WHERE id = ?").get(folderId) as { account_id: number; special_use: string | null } | undefined;
  if (!f || f.special_use === "\\Sent" || !rows.length) return [];
  const sent = db.prepare("SELECT id FROM folders WHERE account_id = ? AND special_use = '\\Sent'").all(f.account_id) as { id: number }[];
  if (!sent.length) return [];
  const keys = new Set(rows.map((r) => threadKey(r.subject ?? "")).filter(Boolean));
  const ids = new Set(rows.map((r) => r.message_id).filter(Boolean));
  // A reply is never older than the oldest mail in the list.
  const oldest = rows.reduce((d, r) => (r.date && r.date < d ? r.date : d), rows[0].date ?? "");
  const cand = queryMessages(db, userId, [`m.folder_id IN (${sent.map((x) => x.id).join(",")})`, "m.date >= @oldest"], { oldest }, 1000) as
    ({ subject: string | null; message_id: string | null; is_read: number } & Record<string, unknown>)[];
  const irt = new Map((db.prepare(`SELECT id, in_reply_to FROM messages WHERE folder_id IN (${sent.map((x) => x.id).join(",")}) AND in_reply_to IS NOT NULL`).all() as { id: number; in_reply_to: string }[]).map((r) => [r.id, r.in_reply_to]));
  // Your own sent mail is never "unread".
  return cand.filter((m) => keys.has(threadKey(m.subject ?? "")) || ids.has(irt.get(m.id as number) ?? ""))
    .map((m) => ({ ...m, is_read: 1, sent: 1 }));
}

export interface Marks { flagged?: boolean; categories?: string[]; remindAt?: string | null }
export function setMarks(db: DB, userId: number, ids: number[], m: Marks) {
  const up = db.prepare("INSERT OR IGNORE INTO user_marks (user_id, message_id) VALUES (?, ?)");
  db.transaction(() => {
    for (const id of ids) {
      up.run(userId, id);
      if (m.flagged !== undefined) db.prepare("UPDATE user_marks SET flagged = ? WHERE user_id = ? AND message_id = ?").run(m.flagged ? 1 : 0, userId, id);
      if (m.categories !== undefined) db.prepare("UPDATE user_marks SET categories = ? WHERE user_id = ? AND message_id = ?").run(m.categories.join(","), userId, id);
      if (m.remindAt !== undefined) db.prepare("UPDATE user_marks SET remind_at = ?, reminded = 0 WHERE user_id = ? AND message_id = ?").run(m.remindAt, userId, id);
    }
  })();
}

const DEFAULT_CATEGORIES = [
  { name: "Ofertă", color: "#2e9e4f" }, { name: "Comandă", color: "#1f6fb2" }, { name: "Urgent", color: "#c0392b" },
  { name: "Factură", color: "#e67e22" }, { name: "De discutat", color: "#8e44ad" },
];
export function userCategories(db: DB, userId: number) {
  const rows = db.prepare("SELECT name, color FROM user_categories WHERE user_id = ? ORDER BY position").all(userId) as { name: string; color: string }[];
  return rows.length ? rows : DEFAULT_CATEGORIES;
}
export function saveCategories(db: DB, userId: number, list: { name: string; color: string }[]) {
  db.transaction(() => {
    db.prepare("DELETE FROM user_categories WHERE user_id = ?").run(userId);
    const ins = db.prepare("INSERT OR IGNORE INTO user_categories (user_id, name, color, position) VALUES (?, ?, ?, ?)");
    list.forEach((c, i) => ins.run(userId, c.name, c.color, i));
  })();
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

export interface Danger { user_id: number; display_name: string; marked_at: string }

export function getDanger(db: DB, messageId: number) {
  return db
    .prepare("SELECT d.user_id, u.display_name, d.marked_at FROM dangers d JOIN users u ON u.id = d.user_id WHERE d.message_id = ?")
    .get(messageId) as Danger | undefined;
}

// Copies of the same mail (same Message-ID) in the mailboxes this colleague can see.
function copiesOf(db: DB, messageId: number, accounts: Set<number>) {
  const rows = db.prepare(
    `SELECT m.id, f.account_id FROM messages m JOIN folders f ON f.id = m.folder_id
     WHERE m.id = @id OR (m.message_id IS NOT NULL AND m.message_id = (SELECT message_id FROM messages WHERE id = @id))`
  ).all({ id: messageId }) as { id: number; account_id: number }[];
  return rows.filter((r) => r.id === messageId || accounts.has(r.account_id)).map((r) => r.id);
}

// "⚠ Periculos": visible to every colleague. The same mail received in other mailboxes is marked too.
export function markDanger(db: DB, userId: number, messageId: number, accounts: Set<number>) {
  const up = db.prepare("INSERT INTO dangers (message_id, user_id) VALUES (?, ?) ON CONFLICT(message_id) DO NOTHING");
  db.transaction(() => copiesOf(db, messageId, accounts).forEach((id) => up.run(id, userId)))();
  return getDanger(db, messageId);
}

// Only the colleague who marked it, or an admin, can take the warning off.
export function clearDanger(db: DB, userId: number, messageId: number, isAdmin: boolean, accounts: Set<number>) {
  const cur = getDanger(db, messageId);
  if (!cur) return true;
  if (cur.user_id !== userId && !isAdmin) return false;
  const del = db.prepare("DELETE FROM dangers WHERE message_id = ?");
  db.transaction(() => copiesOf(db, messageId, accounts).forEach((id) => del.run(id)))();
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
