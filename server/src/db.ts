import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per shared mailbox (Gmail or Cyberfolk).
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  imap_host TEXT NOT NULL,
  imap_port INTEGER NOT NULL DEFAULT 993,
  smtp_host TEXT NOT NULL,
  smtp_port INTEGER NOT NULL DEFAULT 465,
  username TEXT NOT NULL,
  password_enc TEXT NOT NULL,
  last_error TEXT,
  last_sync_at TEXT
);

CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  special_use TEXT,
  uid_validity TEXT,
  last_uid INTEGER NOT NULL DEFAULT 0,
  UNIQUE(account_id, path)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  uid INTEGER NOT NULL,
  message_id TEXT,
  subject TEXT,
  from_addr TEXT,
  to_addr TEXT,
  date TEXT,
  snippet TEXT,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0,
  body_html TEXT,
  body_text TEXT,
  UNIQUE(folder_id, uid)
);
CREATE INDEX IF NOT EXISTS messages_folder_date ON messages(folder_id, date DESC);
CREATE INDEX IF NOT EXISTS messages_msgid ON messages(message_id);

-- Message-ID of each mail a colleague sent from the app, so the copy that comes back
-- into one of our inboxes (Cc to ourselves, mail between our mailboxes) arrives read for them.
CREATE TABLE IF NOT EXISTS sent_by (
  message_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (message_id, user_id)
);

-- Which shared mailboxes each colleague may see (admins too; they pick theirs like everyone else).
CREATE TABLE IF NOT EXISTS user_accounts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, account_id)
);

-- Server settings set from the admin panel (secret values are stored encrypted).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Each colleague's own order of mailboxes in the sidebar.
CREATE TABLE IF NOT EXISTS user_account_order (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY (user_id, account_id)
);

-- "Delete for me": hides a message for one colleague only. The mailbox on the
-- mail server and the other colleagues' view are untouched.
CREATE TABLE IF NOT EXISTS hidden (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  hidden_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, message_id)
);

-- "Nu mă interesează": a colleague's own list of senders whose mail goes to his
-- personal "Nu mă interesează" view (all accounts) instead of his inbox. The mail
-- stays in the mailbox and colleagues still see it as before.
CREATE TABLE IF NOT EXISTS ignored_senders (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, sender)
);

-- "Citite până la": mail older than the cutoff counts as read for everyone,
-- including colleagues added later and old mail that syncs later.
CREATE TABLE IF NOT EXISTS read_cutoffs (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  before TEXT NOT NULL,
  applied_up_to INTEGER NOT NULL DEFAULT 0
);

-- Personal marks: flag, colored categories and "amintește-mi" (snooze), per colleague.
CREATE TABLE IF NOT EXISTS user_marks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  flagged INTEGER NOT NULL DEFAULT 0,
  categories TEXT NOT NULL DEFAULT '',
  remind_at TEXT,
  reminded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, message_id)
);
CREATE TABLE IF NOT EXISTS user_categories (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, name)
);

-- Automatic rules on incoming mail (shared: they move mail in the real mailbox).
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  field TEXT NOT NULL,            -- from | subject | to
  contains TEXT NOT NULL,
  folder_path TEXT NOT NULL,      -- move to this folder
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- Reply templates, shared by the team.
CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  html TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- Browser push subscriptions for new-mail notifications.
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  keys TEXT NOT NULL
);

-- Folders a colleague chose not to see in the sidebar.
CREATE TABLE IF NOT EXISTS hidden_folders (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, folder_id)
);

-- Mails waiting to be sent (undo window or scheduled time).
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL,
  to_addr TEXT, subject TEXT,
  payload TEXT NOT NULL,
  send_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  error TEXT
);

-- "Mă ocup eu": one colleague takes charge of a message; everyone sees who.
CREATE TABLE IF NOT EXISTS claims (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claimed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- "⚠ Periculos": a colleague warns everyone that a mail is phishing / carries a virus.
CREATE TABLE IF NOT EXISTS dangers (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  marked_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The core feature: read state per colleague, independent of the IMAP \\Seen flag.
CREATE TABLE IF NOT EXISTS reads (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, message_id)
);
`;

export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  // Per-user email signature (added after the first release).
  const cols = new Set((db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("signature")) db.exec("ALTER TABLE users ADD COLUMN signature TEXT");
  // List of a message's attachments (names and sizes; the files stay on the mail server).
  const mcols = new Set((db.prepare("PRAGMA table_info(messages)").all() as { name: string }[]).map((c) => c.name));
  if (!mcols.has("attachments")) db.exec("ALTER TABLE messages ADD COLUMN attachments TEXT");
  // 1 when the attachment files are saved on this server (see attachstore.ts).
  if (!mcols.has("att_cached")) db.exec("ALTER TABLE messages ADD COLUMN att_cached INTEGER NOT NULL DEFAULT 0");
  // Message-ID this mail answers, so a sent reply joins its conversation.
  if (!mcols.has("in_reply_to")) db.exec("ALTER TABLE messages ADD COLUMN in_reply_to TEXT");
  // Cc recipients, and the folded text used by search (see search.ts; NULL = to be filled).
  if (!mcols.has("cc_addr")) db.exec("ALTER TABLE messages ADD COLUMN cc_addr TEXT");
  if (!mcols.has("search_text")) db.exec("ALTER TABLE messages ADD COLUMN search_text TEXT");
  // Search index (search.ts), kept out of the messages table: its search_text column sits
  // after the mail bodies, so every search read every body from disk (10+ s, blocking the server).
  // A trigram index finds any piece of a word without reading the whole text.
  const hadIndex = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'search_fts'").get();
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(text, tokenize = 'trigram');
    CREATE TABLE IF NOT EXISTS search_pending (message_id INTEGER PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS search_new AFTER INSERT ON messages BEGIN
      INSERT OR IGNORE INTO search_pending VALUES (new.id); END;
    CREATE TRIGGER IF NOT EXISTS search_changed AFTER UPDATE OF subject, from_addr, to_addr, cc_addr, body_text, snippet, attachments ON messages BEGIN
      INSERT OR IGNORE INTO search_pending VALUES (new.id); END;
    CREATE TRIGGER IF NOT EXISTS search_gone AFTER DELETE ON messages BEGIN
      DELETE FROM search_fts WHERE rowid = old.id; DELETE FROM search_pending WHERE message_id = old.id; END;
  `);
  if (!hadIndex) db.exec("INSERT OR IGNORE INTO search_pending SELECT id FROM messages");
  // Folder hierarchy separator ("/" on Gmail, "." on many cPanel servers).
  const fcols = new Set((db.prepare("PRAGMA table_info(folders)").all() as { name: string }[]).map((c) => c.name));
  if (!fcols.has("delimiter")) db.exec("ALTER TABLE folders ADD COLUMN delimiter TEXT");
  // Why the folder's last sync failed (NULL = fine) and when it was last checked.
  if (!fcols.has("last_error")) db.exec("ALTER TABLE folders ADD COLUMN last_error TEXT");
  if (!fcols.has("last_sync_at")) db.exec("ALTER TABLE folders ADD COLUMN last_sync_at TEXT");
  // Company part of the signature, per mail account. On first start, the company details
  // colleagues already had in their own signatures are copied to every account.
  const acols = new Set((db.prepare("PRAGMA table_info(accounts)").all() as { name: string }[]).map((c) => c.name));
  // How long the last full sync of the account took (shown in Administrare, to spot slow servers).
  if (!acols.has("last_sync_ms")) db.exec("ALTER TABLE accounts ADD COLUMN last_sync_ms INTEGER");
  if (!acols.has("signature")) {
    db.exec("ALTER TABLE accounts ADD COLUMN signature TEXT");
    const counts = new Map<string, number>();
    for (const r of db.prepare("SELECT signature FROM users WHERE signature IS NOT NULL").all() as { signature: string }[]) {
      try {
        const s = JSON.parse(r.signature);
        const c = { company: s.company ?? "", address: s.address ?? "", website: s.website ?? "", logo: s.logo ?? "", legal: "" };
        if (c.company || c.address || c.website || c.logo) { const k = JSON.stringify(c); counts.set(k, (counts.get(k) ?? 0) + 1); }
      } catch { /* ignore bad rows */ }
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) db.prepare("UPDATE accounts SET signature = ?").run(best[0]);
  }
  // Admins used to see every mailbox automatically. Now they choose theirs too, so on the
  // first start after the change, existing admins keep seeing all the current mailboxes.
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'admin_accounts_migrated'").get()) {
    db.transaction(() => {
      db.exec("INSERT OR IGNORE INTO user_accounts (user_id, account_id) SELECT u.id, a.id FROM users u, accounts a WHERE u.is_admin = 1");
      db.prepare("INSERT INTO settings (key, value) VALUES ('admin_accounts_migrated', '1')").run();
    })();
  }
  // Read state now follows every copy of the same mail (readstate.ts sameMail). Once, copies
  // a colleague had already read in another mailbox or folder become read for them too.
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'reads_copies_migrated'").get()) {
    db.transaction(() => {
      db.exec(`INSERT OR IGNORE INTO reads (user_id, message_id)
        SELECT DISTINCT r.user_id, c.id FROM reads r
        JOIN messages m ON m.id = r.message_id AND m.message_id IS NOT NULL AND m.message_id <> ''
        JOIN messages c ON c.message_id = m.message_id AND c.id <> m.id
        JOIN folders f ON f.id = c.folder_id
        JOIN user_accounts ua ON ua.account_id = f.account_id AND ua.user_id = r.user_id`);
      db.prepare("INSERT INTO settings (key, value) VALUES ('reads_copies_migrated', '1')").run();
    })();
  }
  // Our own mailboxes can't be on a "Nu mă interesează" list (it hid their whole Sent folder).
  db.exec("DELETE FROM ignored_senders WHERE sender IN (SELECT lower(email) FROM accounts UNION SELECT lower(username) FROM accounts)");
  // A newly added mailbox shows up for every admin (who can untick it in Administrare).
  db.exec(`CREATE TRIGGER IF NOT EXISTS new_account_to_admins AFTER INSERT ON accounts BEGIN
    INSERT OR IGNORE INTO user_accounts (user_id, account_id) SELECT id, NEW.id FROM users WHERE is_admin = 1;
  END`);
  return db;
}
