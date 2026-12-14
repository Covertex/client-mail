import { describe, it, expect, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: DB;
let app: ReturnType<typeof buildApp>;

beforeEach(() => {
  process.env.MAIL_SECRET_KEY = "test";
  db = openDb(":memory:");
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1)").run(bcrypt.hashSync("parola1", 4));
  app = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: null, text: "x" }), sendMail: async () => ({ messageId: "<m>" }) as any, syncAccount: async () => {}, undoSeconds: 0 });
});

describe("deleting a mail account", () => {
  it("removes an account in error state with its folders, mails, reads and outbox", async () => {
    const token = (await app.inject({ method: "POST", url: "/api/login", payload: { username: "marius", password: "parola1" } })).json().token as string;
    const auth = { authorization: `Bearer ${token}` };
    const id = (await app.inject({ method: "POST", url: "/api/admin/accounts", headers: auth,
      payload: { name: "Cristal Flex.com", email: "office@cristal-flex.com", imap_host: "imap.gmail.com", smtp_host: "smtp.gmail.com", password: "x" } })).json().id as number;
    db.prepare("UPDATE accounts SET last_error = 'Invalid credentials' WHERE id = ?").run(id);
    const f = db.prepare("INSERT INTO folders (account_id, path, name) VALUES (?, 'INBOX', 'Inbox')").run(id).lastInsertRowid;
    const m = db.prepare("INSERT INTO messages (folder_id, uid, subject, date) VALUES (?, 1, 's', '2026-12-01')").run(f).lastInsertRowid;
    db.prepare("INSERT INTO reads (user_id, message_id) VALUES (1, ?)").run(m);
    db.prepare("INSERT INTO outbox (user_id, account_id, payload, send_at) VALUES (1, ?, '{}', '2099-01-01')").run(id);

    // The old browser request (JSON content-type, empty body) is what failed.
    const old = await app.inject({ method: "DELETE", url: `/api/admin/accounts/${id}`, headers: { ...auth, "content-type": "application/json" } });
    expect(old.statusCode).toBe(400);

    // Same request the browser now sends: DELETE without a body and without a JSON content-type.
    const r = await app.inject({ method: "DELETE", url: `/api/admin/accounts/${id}`, headers: auth });
    expect(r.statusCode).toBe(200);
    for (const t of ["accounts", "folders", "messages", "reads", "outbox"])
      expect((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n).toBe(0);
  });
});
