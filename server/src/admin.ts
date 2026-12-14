// Usage:
//   npm run admin -- add-admin <username> "<Nume afișat>" <parolă>   (primul cont; restul se fac din aplicație)
//   npm run admin -- add-user <username> "<Nume afișat>" <parolă>
//   npm run admin -- add-gmail <email> <parolă-de-aplicație> "<Nume cont>"
//   npm run admin -- add-imap <email> <parolă> <imap-host> <smtp-host> "<Nume cont>"
import bcrypt from "bcryptjs";
import { openDb } from "./db.js";
import { encrypt } from "./crypto.js";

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
  default:
    console.log("Comenzi: add-admin, add-user, add-gmail, add-imap (vezi comentariul din src/admin.ts)");
}
