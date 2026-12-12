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
       GROUP BY f.id`
    )
    .all(userId) as { folder_id: number; unread: number }[];
}

export function listMessages(db: DB, userId: number, folderId: number, limit = 50, before?: string) {
  return db
    .prepare(
      `SELECT m.id, m.subject, m.from_addr, m.to_addr, m.date, m.snippet,
              m.has_attachments, m.flagged,
              CASE WHEN r.message_id IS NULL THEN 0 ELSE 1 END AS is_read
       FROM messages m
       LEFT JOIN reads r ON r.message_id = m.id AND r.user_id = ?
       WHERE m.folder_id = ? AND (? IS NULL OR m.date < ?)
       ORDER BY m.date DESC
       LIMIT ?`
    )
    .all(userId, folderId, before ?? null, before ?? null, limit);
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
