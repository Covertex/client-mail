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
  const hash = bcrypt.hashSync("pw", 4);
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1), ('ana','Ana',?,0)").run(hash, hash);
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('A','a@x.ro','i','s','u','x'), ('B','b@x.ro','i','s','u','x'), ('C','c@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox')").run();
  db.prepare("INSERT INTO messages (folder_id,uid,subject,date) VALUES (1,1,'Reclamă','2026-12-01'), (1,2,'Comandă','2026-12-02')").run();
  db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (2,1), (2,2)").run();
  app = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: null, text: "x" }) });
});

describe("preferințe personale", () => {
  it("ordinea conturilor e salvată pentru fiecare utilizator", async () => {
    const marius = await login("marius");
    const ana = await login("ana");
    const names = async (t: string) => (await app.inject({ url: "/api/accounts", headers: h(t) })).json().map((a: any) => a.name);
    expect(await names(marius)).toEqual(["A", "B", "C"]);
    await app.inject({ method: "PUT", url: "/api/me/account-order", headers: h(marius), payload: { ids: [3, 1, 2] } });
    expect(await names(marius)).toEqual(["C", "A", "B"]);
    expect(await names(ana)).toEqual(["A", "B"]);
    // Ana cannot use the order call to see a mailbox she has no access to.
    await app.inject({ method: "PUT", url: "/api/me/account-order", headers: h(ana), payload: { ids: [3, 2, 1] } });
    expect(await names(ana)).toEqual(["B", "A"]);
  });

  it("ștergerea pentru mine ascunde mailul doar mie, fără să-l atingă pe server", async () => {
    const marius = await login("marius");
    const ana = await login("ana");
    const subjects = async (t: string) => (await app.inject({ url: "/api/folders/1/messages", headers: h(t) })).json().map((m: any) => m.subject);
    const unread = async (t: string) => (await app.inject({ url: "/api/accounts", headers: h(t) })).json()[0].folders[0].unread;
    await app.inject({ method: "POST", url: "/api/messages/hide", headers: h(marius), payload: { ids: [1], hidden: true } });
    expect(await subjects(marius)).toEqual(["Comandă"]);
    expect(await unread(marius)).toBe(1);
    expect(await subjects(ana)).toEqual(["Comandă", "Reclamă"]);
    expect(await unread(ana)).toBe(2);
    expect((db.prepare("SELECT COUNT(*) AS c FROM messages").get() as { c: number }).c).toBe(2);
    // "Șterse de mine" lists it for Marius only, so he can restore it later.
    const deleted = async (t: string) => (await app.inject({ url: "/api/search?deleted=1", headers: h(t) })).json().map((m: any) => m.subject);
    expect(await deleted(marius)).toEqual(["Reclamă"]);
    expect(await deleted(ana)).toEqual([]);
    // Restore
    await app.inject({ method: "POST", url: "/api/messages/hide", headers: h(marius), payload: { ids: [1], hidden: false } });
    expect(await subjects(marius)).toEqual(["Comandă", "Reclamă"]);
  });

  it("„Mă ocup eu” e vizibil colegilor și nu poate fi luat din greșeală", async () => {
    const marius = await login("marius");
    const ana = await login("ana");
    const r1 = await app.inject({ method: "POST", url: "/api/messages/2/claim", headers: h(ana), payload: {} });
    expect(r1.json().claim).toMatchObject({ name: "Ana", mine: true });
    const list = (await app.inject({ url: "/api/folders/1/messages", headers: h(marius) })).json();
    expect(list.find((m: any) => m.id === 2).claimed_by).toBe("Ana");
    expect((await app.inject({ url: "/api/messages/2", headers: h(marius) })).json().claim).toMatchObject({ name: "Ana", mine: false });
    // Marius gets a warning first, and takes over only when he confirms.
    expect((await app.inject({ method: "POST", url: "/api/messages/2/claim", headers: h(marius), payload: {} })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/api/messages/2/claim", headers: h(marius), payload: { takeOver: true } })).json().claim.name).toBe("Marius");
    // Ana cannot release a claim that is not hers; Marius can.
    expect((await app.inject({ method: "DELETE", url: "/api/messages/2/claim", headers: h(ana) })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: "/api/messages/2/claim", headers: h(marius) })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/folders/1/messages", headers: h(ana) })).json().find((m: any) => m.id === 2).claimed_by).toBeNull();
  });

  it("filtrul Necitite vine de la server și „Toate citite” e doar pentru mine", async () => {
    const marius = await login("marius");
    const ana = await login("ana");
    await app.inject({ method: "POST", url: "/api/messages/read", headers: h(marius), payload: { ids: [2], read: true } });
    const unread = async (t: string) => (await app.inject({ url: "/api/folders/1/messages?unread=1", headers: h(t) })).json().map((m: any) => m.id);
    expect(await unread(marius)).toEqual([1]);
    expect((await app.inject({ method: "POST", url: "/api/folders/1/read-all", headers: h(marius) })).json().marked).toBe(1);
    expect(await unread(marius)).toEqual([]);
    expect(await unread(ana)).toEqual([2, 1]);
  });

  it("„Citite până la” marchează mailurile vechi citite pentru toți, inclusiv colegii noi", async () => {
    const marius = await login("marius");
    const ana = await login("ana");
    // messages: 1 on 2026-12-01, 2 on 2026-12-02 (folder of account 1)
    const r = await app.inject({ method: "POST", url: "/api/admin/read-before", headers: h(marius), payload: { before: "2026-12-01T12:00:00.000Z", accountIds: [1] } });
    expect(r.json().marked).toBe(2); // Marius + Ana, message 1
    const unread = async (t: string) => (await app.inject({ url: "/api/folders/1/messages?unread=1", headers: h(t) })).json().map((m: any) => m.id);
    expect(await unread(marius)).toEqual([2]);
    expect(await unread(ana)).toEqual([2]);
    expect((await app.inject({ method: "POST", url: "/api/admin/read-before", headers: h(ana), payload: { before: "2026-12-05T00:00:00.000Z", accountIds: [1] } })).statusCode).toBe(403);
    // A colleague added later starts with old mail read as well.
    await app.inject({ method: "POST", url: "/api/admin/users", headers: h(marius), payload: { username: "ion", display_name: "Ion", password: "parola1", accountIds: [1] } });
    const ionT = (await app.inject({ method: "POST", url: "/api/login", payload: { username: "ion", password: "parola1" } })).json().token;
    expect(await unread(ionT)).toEqual([2]);
  });

  it("steguleț, categorii și amintește-mi sunt doar pentru mine", async () => {
    const marius = await login("marius");
    const ana = await login("ana");
    await app.inject({ method: "POST", url: "/api/messages/marks", headers: h(marius), payload: { ids: [2], flagged: true, categories: ["Ofertă"] } });
    const row = async (t: string) => (await app.inject({ url: "/api/folders/1/messages", headers: h(t) })).json().find((m: any) => m.id === 2);
    expect(await row(marius)).toMatchObject({ flagged: 1, categories: "Ofertă" });
    expect(await row(ana)).toMatchObject({ flagged: 0, categories: "" });
    expect((await app.inject({ url: "/api/search?flagged=1", headers: h(marius) })).json().map((m: any) => m.id)).toEqual([2]);
    expect((await app.inject({ url: "/api/search?category=Ofert%C4%83", headers: h(marius) })).json().map((m: any) => m.id)).toEqual([2]);
    // Snooze: hidden for Marius until the time, then back as unread.
    await app.inject({ method: "POST", url: "/api/messages/read", headers: h(marius), payload: { ids: [1], read: true } });
    await app.inject({ method: "POST", url: "/api/messages/marks", headers: h(marius), payload: { ids: [1], remindAt: "2099-01-01T08:00:00.000Z" } });
    expect(await row(ana)).toBeTruthy();
    const ids = async (t: string) => (await app.inject({ url: "/api/folders/1/messages", headers: h(t) })).json().map((m: any) => m.id);
    expect(await ids(marius)).toEqual([2]);
    expect(await ids(ana)).toEqual([2, 1]);
    expect((await app.inject({ url: "/api/search?snoozed=1", headers: h(marius) })).json().map((m: any) => m.id)).toEqual([1]);
    db.prepare("UPDATE user_marks SET remind_at = '2000-01-01T00:00:00.000Z' WHERE message_id = 1").run();
    const back = (await app.inject({ url: "/api/folders/1/messages", headers: h(marius) })).json().find((m: any) => m.id === 1);
    expect(back).toMatchObject({ is_read: 0, reminded: 1 });
  });
});
