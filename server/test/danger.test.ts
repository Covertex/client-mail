import { describe, it, expect, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";

// "⚠ Periculos": one colleague warns everyone about a phishing / virus mail.
let db: DB;
async function setup() {
  process.env.MAIL_SECRET_KEY = "test";
  db = openDb(":memory:");
  const hash = bcrypt.hashSync("pw", 4);
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1), ('ana','Ana',?,0), ('ion','Ion',?,0)").run(hash, hash, hash);
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Office','office@x.ro','i','s','u','x'), ('Vanzari','v@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox'), (2,'INBOX','Inbox','\\Inbox')").run();
  db.prepare("INSERT OR IGNORE INTO user_accounts (user_id, account_id) VALUES (1,1),(1,2),(2,1),(2,2),(3,1)").run();
  // The same phishing mail arrived in both mailboxes, plus a normal one.
  db.prepare("INSERT INTO messages (folder_id,uid,message_id,subject,date) VALUES (1,1,'<x@evil>','Factura','2026-12-01T10:00:00Z'), (2,1,'<x@evil>','Factura','2026-12-01T10:00:00Z'), (1,2,'<ok@a>','Ofertă','2026-12-02T10:00:00Z')").run();
  const app = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: null, text: "corp" }) });
  const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "pw" } })).json().token;
  return { app, marius: await login("marius"), ana: await login("ana"), ion: await login("ion") };
}
const h = (t: string) => ({ authorization: `Bearer ${t}` });

describe("mail periculos", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => (ctx = await setup()));

  it("marcat de Ana: toți colegii văd avertizarea, în listă și în mail, și în celălalt cont", async () => {
    const { app, ana, ion, marius } = ctx;
    const r = await app.inject({ method: "POST", url: "/api/messages/1/danger", headers: h(ana), payload: {} });
    expect(r.json().danger).toMatchObject({ name: "Ana", mine: true });
    const m = (await app.inject({ url: "/api/messages/1", headers: h(ion) })).json();
    expect(m.danger).toMatchObject({ name: "Ana", mine: false });
    const list = (await app.inject({ url: "/api/folders/1/messages", headers: h(ion) })).json();
    const rows = Array.isArray(list) ? list : list.messages;
    expect(rows.find((x: any) => x.id === 1).danger_by).toBe("Ana");
    expect(rows.find((x: any) => x.id === 3).danger_by).toBeNull();
    expect((await app.inject({ url: "/api/messages/2", headers: h(marius) })).json().danger).toMatchObject({ name: "Ana" });
  });

  it("doar cine a marcat sau un administrator scoate avertizarea", async () => {
    const { app, ana, ion, marius } = ctx;
    await app.inject({ method: "POST", url: "/api/messages/1/danger", headers: h(ana), payload: {} });
    expect((await app.inject({ method: "DELETE", url: "/api/messages/1/danger", headers: h(ion), payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: "/api/messages/1/danger", headers: h(marius), payload: {} })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/messages/1", headers: h(ion) })).json().danger).toBeNull();
    expect((await app.inject({ url: "/api/messages/2", headers: h(marius) })).json().danger).toBeNull();
  });

  it("nu se poate marca un mail dintr-un cont la care nu ai acces", async () => {
    const { app, ion } = ctx;
    expect((await app.inject({ method: "POST", url: "/api/messages/2/danger", headers: h(ion), payload: {} })).statusCode).toBe(403);
  });
});
