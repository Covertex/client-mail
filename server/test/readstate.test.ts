import { describe, it, expect, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: DB;
async function setup() {
  process.env.MAIL_SECRET_KEY = "test";
  db = openDb(":memory:");
  const hash = bcrypt.hashSync("pw", 4);
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1), ('ana','Ana',?,0)").run(hash, hash);
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Office','office@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox')").run();
  db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (2, 1)").run();
  db.prepare("INSERT INTO messages (folder_id,uid,subject,date) VALUES (1,1,'Ofertă','2026-12-01T10:00:00Z'), (1,2,'Factură','2026-12-02T10:00:00Z')").run();
  const app = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: null, text: "corp" }) });
  const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "pw" } })).json().token;
  return { app, marius: await login("marius"), ana: await login("ana") };
}

const unread = async (app: any, token: string) =>
  (await app.inject({ url: "/api/accounts", headers: { authorization: `Bearer ${token}` } })).json()[0].folders[0].unread;

describe("necitite per coleg", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => (ctx = await setup()));

  it("citirea unui mail de către Marius nu îl marchează citit pentru Ana", async () => {
    const { app, marius, ana } = ctx;
    expect(await unread(app, marius)).toBe(2);
    expect(await unread(app, ana)).toBe(2);
    const r = await app.inject({ url: "/api/messages/1", headers: { authorization: `Bearer ${marius}` } });
    expect(r.json().readBy.map((x: any) => x.display_name)).toEqual(["Marius"]);
    expect(await unread(app, marius)).toBe(1);
    expect(await unread(app, ana)).toBe(2);
  });

  it("marcare ca necitit afectează doar utilizatorul curent", async () => {
    const { app, marius, ana } = ctx;
    const h = (t: string) => ({ authorization: `Bearer ${t}` });
    await app.inject({ method: "POST", url: "/api/messages/read", headers: h(marius), payload: { ids: [1, 2], read: true } });
    await app.inject({ method: "POST", url: "/api/messages/read", headers: h(ana), payload: { ids: [2], read: true } });
    await app.inject({ method: "POST", url: "/api/messages/read", headers: h(marius), payload: { ids: [2], read: false } });
    expect(await unread(app, marius)).toBe(1);
    expect(await unread(app, ana)).toBe(1);
  });

  it("refuză cererile fără autentificare", async () => {
    const r = await ctx.app.inject({ url: "/api/accounts" });
    expect(r.statusCode).toBe(401);
  });
});
