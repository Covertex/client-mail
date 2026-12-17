import { describe, it, expect, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: DB;
let app: ReturnType<typeof buildApp>;
const h = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "pw" } })).json().token as string;

beforeEach(() => {
  process.env.MAIL_SECRET_KEY = "test";
  db = openDb(":memory:");
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('george','George',?,0)").run(bcrypt.hashSync("pw", 4));
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Office','office@covertex.ro','i','s','office@covertex.ro','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox'), (1,'[Gmail]/Mesaje trimise','Trimise','\\Sent')").run();
  db.prepare(`INSERT INTO messages (folder_id,uid,subject,from_addr,date) VALUES
    (1,1,'Cc înapoi','Office <office@covertex.ro>','2026-12-01'), (2,1,'Ofertă','Office <office@covertex.ro>','2026-12-02'),
    (1,2,'Reclamă','spam@x.ro','2026-12-03')`).run();
  db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (1,1)").run();
  app = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: null, text: "x" }) });
});

describe("„Nu mă interesează” și conturile noastre", () => {
  it("nu se poate aplica pe adresa unui cont din aplicație", async () => {
    const t = await login("george");
    const r = await app.inject({ method: "POST", url: "/api/messages/1/not-interested", headers: h(t) });
    expect(r.statusCode).toBe(400);
    expect(db.prepare("SELECT COUNT(*) AS c FROM ignored_senders").get()).toEqual({ c: 0 });
  });

  it("nu ascunde niciodată Trimise, iar intrările vechi pe conturile noastre dispar la pornire", async () => {
    db.prepare("INSERT INTO ignored_senders (user_id, sender) VALUES (1,'office@covertex.ro')").run();
    const t = await login("george");
    const sent = async () => (await app.inject({ url: "/api/folders/2/messages", headers: h(t) })).json().map((m: any) => m.subject);
    expect(await sent()).toEqual(["Ofertă"]);
    db.exec("DELETE FROM ignored_senders WHERE sender IN (SELECT lower(email) FROM accounts UNION SELECT lower(username) FROM accounts)");
    expect(db.prepare("SELECT COUNT(*) AS c FROM ignored_senders").get()).toEqual({ c: 0 });
  });

  it("un expeditor străin se poate ignora în continuare", async () => {
    const t = await login("george");
    const r = await app.inject({ method: "POST", url: "/api/messages/3/not-interested", headers: h(t) });
    expect(r.json()).toEqual({ sender: "spam@x.ro" });
  });
});
