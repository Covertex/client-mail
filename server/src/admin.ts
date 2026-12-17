// Usage:
//   npm run admin -- add-admin <username> "<Nume afișat>" <parolă>   (primul cont; restul se fac din aplicație)
//   npm run admin -- add-user <username> "<Nume afișat>" <parolă>
//   npm run admin -- add-gmail <email> <parolă-de-aplicație> "<Nume cont>"
//   npm run admin -- add-imap <email> <parolă> <imap-host> <smtp-host> "<Nume cont>"
//   npm run admin -- folder-diag <id-dosar>    starea salvată + ce răspunde serverul IMAP (STATUS/SELECT/SEARCH)
//   npm run admin -- folder-reset <id-dosar>   la următorul sync dosarul se reîncarcă (doar mesajele recente)
// Pe server: bash /opt/client-mail/scripts/admin.sh folder-diag 7
import bcrypt from "bcryptjs";
import { openDb } from "./db.js";
import { encrypt } from "./crypto.js";
import { imapClient, recentUids, describeError, type AccountRow } from "./sync.js";

const db = openDb(process.env.DB_FILE ?? "data/mail.db");
const [cmd, ...a] = process.argv.slice(2);

function addAccount(email: string, pass: string, imap: string, smtp: string, name: string) {
  db.prepare(
    `INSERT INTO accounts (name, email, imap_host, smtp_host, username, password_enc) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(name, email, imap, smtp, email, encrypt(pass));
  console.log(`Cont adăugat: ${email}`);
}

switch (cmd) {
  case "has-admin":
    process.exit((db.prepare("SELECT COUNT(*) AS c FROM users WHERE is_admin = 1").get() as { c: number }).c ? 0 : 1);
  case "add-admin":
  case "add-user": {
    // Password from ADMIN_PASSWORD (keeps it out of the process list) or the 3rd argument.
    const pass = process.env.ADMIN_PASSWORD || a[2];
    if (!pass) { console.error("Lipsește parola"); process.exit(1); }
    db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES (?, ?, ?, ?)")
      .run(a[0].toLowerCase(), a[1], bcrypt.hashSync(pass, 10), cmd === "add-admin" ? 1 : 0);
    // A new admin starts out seeing every mailbox; it can untick some in Administrare.
    if (cmd === "add-admin")
      db.prepare("INSERT OR IGNORE INTO user_accounts (user_id, account_id) SELECT u.id, a.id FROM users u, accounts a WHERE u.username = ?").run(a[0].toLowerCase());
    console.log(`Utilizator adăugat: ${a[0]}`);
    break;
  }
  case "add-gmail":
    addAccount(a[0], a[1], "imap.gmail.com", "smtp.gmail.com", a[2] ?? a[0]);
    break;
  case "add-imap":
    addAccount(a[0], a[1], a[2], a[3], a[4] ?? a[0]);
    break;
  case "folder-diag":
    await folderDiag(Number(a[0]));
    break;
  case "folder-reset": {
    const id = Number(a[0]);
    const r = db.prepare("UPDATE folders SET last_uid = 0, uid_validity = NULL, last_error = NULL WHERE id = ?").run(id);
    if (!r.changes) { console.error(`Dosarul ${id} nu există`); process.exit(1); }
    console.log(`Dosarul ${id} resetat: la următoarea sincronizare se aduc mesajele recente (mesajele deja salvate rămân).`);
    break;
  }
  default:
    console.log("Comenzi: add-admin, add-user, add-gmail, add-imap, folder-diag, folder-reset (vezi comentariul din src/admin.ts)");
}

// Shows what we saved for a folder next to what the IMAP server says about it, without
// printing any password. Opens one IMAP connection, reads only (EXAMINE, no flags change).
async function folderDiag(id: number) {
  const f = db.prepare(
    `SELECT f.id, f.account_id, f.path, f.special_use, f.uid_validity, f.last_uid, f.last_error, f.last_sync_at,
       (SELECT COUNT(*) FROM messages m WHERE m.folder_id = f.id) AS local,
       (SELECT MAX(uid) FROM messages m WHERE m.folder_id = f.id) AS max_local_uid
     FROM folders f WHERE f.id = ?`).get(id) as Record<string, unknown> & { account_id: number; path: string } | undefined;
  if (!f) { console.error(`Dosarul ${id} nu există`); process.exit(1); }
  const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(f.account_id) as AccountRow & { last_error: string | null; last_sync_at: string | null; last_sync_ms: number | null };
  console.log(`Cont ${acc.id}: ${acc.email} (${acc.imap_host}:${acc.imap_port}) last_sync_at=${acc.last_sync_at} last_sync_ms=${acc.last_sync_ms} last_error=${acc.last_error}`);
  console.log("În baza de date:", { ...f });
  const client = imapClient(acc);
  try {
    await client.connect();
    const st = await client.status(f.path, { messages: true, uidNext: true, uidValidity: true, unseen: true });
    if (!st) throw new Error(`STATUS refuzat de server pentru ${f.path}`);
    console.log(`STATUS: MESSAGES=${st.messages} UIDNEXT=${st.uidNext} UIDVALIDITY=${st.uidValidity} UNSEEN=${st.unseen}`);
    const lock = await client.getMailboxLock(f.path, { readOnly: true });
    try {
      const mb = client.mailbox;
      if (!mb) throw new Error("SELECT eșuat");
      console.log(`SELECT: EXISTS=${mb.exists} UIDNEXT=${mb.uidNext} UIDVALIDITY=${mb.uidValidity}`);
      const after = await client.search({ uid: `${Number(f.last_uid) + 1}:*` }, { uid: true });
      console.log(`UID SEARCH ${Number(f.last_uid) + 1}:* →`, Array.isArray(after) ? `${after.filter((u) => u > Number(f.last_uid)).length} mesaje noi` : `REFUZAT (${after})`);
      try {
        const recent = await recentUids(client, mb.exists ?? 0);
        console.log(`Mesaje recente care s-ar aduce la reîncărcare: ${recent.length}${recent.length ? ` (UID ${recent[0]} … ${recent[recent.length - 1]})` : ""}`);
      } catch (e) { console.log(`Căutarea mesajelor recente a EȘUAT: ${describeError(e)}`); }
      if (Number(f.last_uid) > 0 && Number(f.local) === 0 && (mb.exists ?? 0) > 0)
        console.log("DIAGNOSTIC: dosar blocat (last_uid > 0, 0 mesaje local, server plin). Versiunea nouă îl reîncarcă singură; sau rulați folder-reset.");
      if (st.uidValidity && f.uid_validity && String(st.uidValidity) !== String(f.uid_validity))
        console.log("DIAGNOSTIC: UIDVALIDITY diferit de cel salvat; la sync dosarul se reîncarcă.");
    } finally { lock.release(); }
  } catch (e) {
    console.log(`EROARE IMAP: ${describeError(e)}`);
  } finally {
    await client.logout().catch(() => {});
  }
}
