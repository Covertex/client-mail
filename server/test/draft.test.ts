import { describe, it, expect, beforeEach, vi } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: DB;
const h = (t: string) => ({ authorization: `Bearer ${t}` });

function setup() {
  process.env.MAIL_SECRET_KEY = "test";
  delete process.env.ANTHROPIC_API_KEY;
  db = openDb(":memory:");
  const hash = bcrypt.hashSync("pw", 4);
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1), ('ana','Ana',?,0)").run(hash, hash);
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Office','office@x.ro','i','s','u','x'), ('Secret','cristian@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox'), (2,'INBOX','Inbox','\\Inbox')").run();
  db.prepare("INSERT INTO messages (folder_id,uid,subject,from_addr,date) VALUES (1,1,'Cerere ofertă','ion@client.ro','2026-12-01'), (2,1,'Privat','x@y.ro','2026-12-01')").run();
  db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (2, 1)").run();
  const draftReply = vi.fn(async (_db: DB, input: any) => `Bună ziua,\n\nPreț: ${input.notes}\n\n${input.userName}`);
  const sendMail = vi.fn();
  const app = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: null, text: "Cât costă 500 mp?" }), draftReply, sendMail: sendMail as any, undoSeconds: 0 });
  const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "pw" } })).json().token;
  return { app, draftReply, sendMail, login };
}

describe("răspuns cu mailul original", () => {
  it("nu permite citarea unui mail dintr-un cont la care utilizatorul nu are acces", async () => {
    const ctx = setup();
    const ana = await ctx.login("ana");
    const r = await ctx.app.inject({ method: "POST", url: "/api/send", headers: h(ana), payload: { accountId: 1, to: "a@b.ro", subject: "Fw", text: "x", quote: { messageId: 2, kind: "forward" } } });
    expect(r.statusCode).toBe(403);
    expect(ctx.sendMail).not.toHaveBeenCalled();
  });
});

describe("ciornă AI", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => (ctx = setup()));

  it("întoarce doar text și nu trimite niciodată mailul", async () => {
    const ana = await ctx.login("ana");
    const r = await ctx.app.inject({ method: "POST", url: "/api/draft", headers: h(ana), payload: { accountId: 1, messageId: 1, notes: "12 lei/mp + TVA" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().text).toContain("12 lei/mp + TVA");
    expect(ctx.draftReply.mock.calls[0][1].original.text).toBe("Cât costă 500 mp?");
    expect(ctx.sendMail).not.toHaveBeenCalled();
  });

  it("nu permite ciorne pe mailuri din conturi la care utilizatorul nu are acces", async () => {
    const ana = await ctx.login("ana");
    expect((await ctx.app.inject({ method: "POST", url: "/api/draft", headers: h(ana), payload: { accountId: 1, messageId: 2, notes: "x" } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "POST", url: "/api/draft", headers: h(ana), payload: { accountId: 2, notes: "x" } })).statusCode).toBe(403);
    expect(ctx.draftReply).not.toHaveBeenCalled();
  });

  it("doar adminul setează cheia API, iar cheia nu e afișată întreagă", async () => {
    const ana = await ctx.login("ana");
    const marius = await ctx.login("marius");
    expect((await ctx.app.inject({ method: "PUT", url: "/api/admin/ai", headers: h(ana), payload: { apiKey: "sk-ant-x" } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ url: "/api/me", headers: h(ana) })).json().aiEnabled).toBe(false);
    await ctx.app.inject({ method: "PUT", url: "/api/admin/ai", headers: h(marius), payload: { apiKey: "sk-ant-api03-abcdef1234" } });
    const info = (await ctx.app.inject({ url: "/api/admin/ai", headers: h(marius) })).json();
    expect(info).toMatchObject({ configured: true, keyHint: "…1234" });
    expect(JSON.stringify(info)).not.toContain("abcdef");
    const stored = (db.prepare("SELECT value FROM settings").get() as { value: string }).value;
    expect(stored).not.toContain("sk-ant");
    expect((await ctx.app.inject({ url: "/api/me", headers: h(ana) })).json().aiEnabled).toBe(true);
  });
});
