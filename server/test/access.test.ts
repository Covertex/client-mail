import { describe, it, expect, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: DB;
let app: ReturnType<typeof buildApp>;
const h = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (u: string, p = "parola12") =>
  (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: p } })).json().token as string;

beforeEach(() => {
  process.env.MAIL_SECRET_KEY = "test";
  db = openDb(":memory:");
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1)").run(bcrypt.hashSync("parola12", 4));
  app = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: null, text: "x" }), sendMail: async () => ({ messageId: "<m>" }) as any, syncAccount: async () => {}, undoSeconds: 0 });
});

async function setupMailboxes(admin: string) {
  const ids: number[] = [];
  for (const e of ["x", "y", "z", "t", "cristian.ardelean"]) {
    const r = await app.inject({ method: "POST", url: "/api/admin/accounts", headers: h(admin),
      payload: { name: e, email: `${e}@covertex.ro`, imap_host: "mail.covertex.ro", smtp_host: "mail.covertex.ro", password: "secret" } });
    ids.push(r.json().id);
    db.prepare("INSERT INTO folders (account_id, path, name, special_use) VALUES (?, 'INBOX', 'Inbox', '\\Inbox')").run(r.json().id);
    const f = db.prepare("SELECT id FROM folders WHERE account_id = ?").get(r.json().id) as { id: number };
    db.prepare("INSERT INTO messages (folder_id, uid, subject, date) VALUES (?, 1, ?, '2026-12-01')").run(f.id, `mail ${e}`);
  }
  return ids;
}

describe("acces pe conturi de mail", () => {
  it("adminul creează utilizatori care văd doar căsuțele primite", async () => {
    const admin = await login("marius");
    const [x, y, z, t, cristian] = await setupMailboxes(admin);
    await app.inject({ method: "POST", url: "/api/admin/users", headers: h(admin), payload: { username: "Ana", display_name: "Ana", password: "parola12", accountIds: [x, y, z] } });
    await app.inject({ method: "POST", url: "/api/admin/users", headers: h(admin), payload: { username: "ion", display_name: "Ion", password: "parola12", accountIds: [y, z, t] } });

    const ana = await login("ana");
    const ion = await login("ion");
    const names = async (tok: string) => (await app.inject({ url: "/api/accounts", headers: h(tok) })).json().map((a: any) => a.name);
    expect(await names(ana)).toEqual(["x", "y", "z"]);
    expect(await names(ion)).toEqual(["t", "y", "z"]);
    expect((await names(admin)).length).toBe(5);

    // Ana cannot reach Cristian's mailbox by guessing ids.
    const cf = (db.prepare("SELECT id FROM folders WHERE account_id = ?").get(cristian) as { id: number }).id;
    const cm = (db.prepare("SELECT id FROM messages WHERE folder_id = ?").get(cf) as { id: number }).id;
    expect((await app.inject({ url: `/api/folders/${cf}/messages`, headers: h(ana) })).statusCode).toBe(403);
    expect((await app.inject({ url: `/api/messages/${cm}`, headers: h(ana) })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/send", headers: h(ana), payload: { accountId: cristian, to: "a@b.ro", subject: "s", text: "t" } })).statusCode).toBe(403);
    // ...but can send from a mailbox she has, even replying to mail from another one.
    expect((await app.inject({ method: "POST", url: "/api/send", headers: h(ana), payload: { accountId: y, to: "a@b.ro", subject: "s", text: "t" } })).statusCode).toBe(200);
  });

  it("doar adminul poate administra, iar schimbarea accesului se aplică imediat", async () => {
    const admin = await login("marius");
    const [x, y] = await setupMailboxes(admin);
    const r = await app.inject({ method: "POST", url: "/api/admin/users", headers: h(admin), payload: { username: "ana", display_name: "Ana", password: "parola12", accountIds: [x] } });
    const ana = await login("ana");
    expect((await app.inject({ url: "/api/admin/overview", headers: h(ana) })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/admin/users", headers: h(ana), payload: { username: "hack", display_name: "H", password: "parola12", is_admin: true } })).statusCode).toBe(403);

    await app.inject({ method: "PUT", url: `/api/admin/users/${r.json().id}`, headers: h(admin), payload: { username: "ana", display_name: "Ana", accountIds: [y] } });
    expect((await app.inject({ url: "/api/accounts", headers: h(ana) })).json().map((a: any) => a.name)).toEqual(["y"]);

    await app.inject({ method: "DELETE", url: `/api/admin/users/${r.json().id}`, headers: h(admin) });
    expect((await app.inject({ url: "/api/accounts", headers: h(ana) })).statusCode).toBe(401);
  });

  it("parolele conturilor de mail nu ies niciodată din server", async () => {
    const admin = await login("marius");
    await setupMailboxes(admin);
    const body = (await app.inject({ url: "/api/admin/overview", headers: h(admin) })).body;
    expect(body).not.toContain("secret");
    expect(body).not.toContain("password");
  });
});
