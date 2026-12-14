import type { DB } from "./db.js";

export function isAdmin(db: DB, userId: number) {
  const u = db.prepare("SELECT is_admin FROM users WHERE id = ?").get(userId) as { is_admin: number } | undefined;
  return !!u?.is_admin;
}

// Mailbox ids this user sees. Admins too only see the mailboxes ticked for them
// (they can still manage every mailbox in Administrare).
export function allowedAccounts(db: DB, userId: number): Set<number> {
  const rows = db.prepare("SELECT account_id FROM user_accounts WHERE user_id = ?").all(userId);
  return new Set((rows as { account_id: number }[]).map((r) => r.account_id));
}

export function folderAccount(db: DB, folderId: number) {
  return (db.prepare("SELECT account_id FROM folders WHERE id = ?").get(folderId) as { account_id: number } | undefined)?.account_id;
}

export function messageAccount(db: DB, messageId: number) {
  return (db.prepare("SELECT f.account_id FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?").get(messageId) as
    | { account_id: number }
    | undefined)?.account_id;
}
