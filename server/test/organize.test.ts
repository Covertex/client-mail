import { describe, it, expect, vi, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { notifyNewMail, saveSubscription } from "../src/push.js";

let db: DB;
let app: ReturnType<typeof buildApp>;
const move = vi.fn(async (_db: DB, ids: number[], _f: number) => ids.length);
const h = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "pw" } })).json().token as string;

beforeEach(() => {
  process.env.MAIL_SECRET_KEY = "test";
  move.mockClear();
  db = openDb(":memory:");
  const hash = bcrypt.hashSync("pw", 4);
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1), ('ana','Ana',?,0)").run(hash, hash);
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('A','a@x.ro','i','s','u','x'), ('B','b@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox'), (1,'Oferte','Oferte',NULL), (2,'INBOX','Inbox','\\Inbox')").run();
  db.prepare("INSERT INTO messages (folder_id,uid,subject,from_addr,date) VALUES (1,1,'Cerere ofertă','Ion <ion@client.ro>','2026-12-02'), (3,1,'Altceva','x@y.ro','2026-12-02')").run();
  db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (2,1)").run();
  app = buildApp(db, { jwtSecret: "s", moveMessages: move, createFolder: async (_db, acc, name) => ({ id: 99, path: name, name }), loadBody: async () => ({ html: null, text: "x" }) });
});

describe("organizare", () => {
  it("mută doar în dosare ale aceluiași cont și doar cu acces", async () => {
    const ana = await login("ana");
    expect((await app.inject({ method: "POST", url: "/api/messages/move", headers: h(ana), payload: { ids: [1], folderId: 2 } })).json()).toEqual({ moved: 1 });
    expect((await app.inject({ method: "POST", url: "/api/messages/move", headers: h(ana), payload: { ids: [2], folderId: 3 } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/messages/move", headers: h(ana), payload: { ids: [2], folderId: 2 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/accounts/1/folders", headers: h(ana), payload: { name: "Facturi" } })).json().name).toBe("Facturi");
    expect((await app.inject({ method: "POST", url: "/api/accounts/2/folders", headers: h(ana), payload: { name: "X" } })).statusCode).toBe(403);
  });

  it("regulile sunt doar pentru administrator și se pot aplica pe inbox", async () => {
    const marius = await login("marius"); const ana = await login("ana");
    const rule = { account_id: 1, field: "subject", contains: "ofertă", folder_path: "Oferte" };
    expect((await app.inject({ method: "POST", url: "/api/admin/rules", headers: h(ana), payload: rule })).statusCode).toBe(403);
    const { id } = (await app.inject({ method: "POST", url: "/api/admin/rules", headers: h(marius), payload: rule })).json();
    expect((await app.inject({ method: "POST", url: `/api/admin/rules/${id}/run`, headers: h(marius) })).json()).toEqual({ moved: 1 });
    expect(move.mock.calls[0][1]).toEqual([1]);
    expect((await app.inject({ method: "POST", url: "/api/admin/rules", headers: h(marius), payload: { ...rule, folder_path: "Nu există" } })).statusCode).toBe(400);
  });

  it("șabloanele sunt comune; le șterge autorul sau administratorul", async () => {
    const marius = await login("marius"); const ana = await login("ana");
    const { id } = (await app.inject({ method: "POST", url: "/api/templates", headers: h(marius), payload: { name: "Ofertă standard", html: "<p>Bună ziua</p>" } })).json();
    expect((await app.inject({ url: "/api/templates", headers: h(ana) })).json()[0]).toMatchObject({ name: "Ofertă standard", author: "Marius" });
    expect((await app.inject({ method: "DELETE", url: `/api/templates/${id}`, headers: h(ana) })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: `/api/templates/${id}`, headers: h(marius) })).statusCode).toBe(200);
  });

  it("notificările ajung doar la cei cu acces la cont", async () => {
    saveSubscription(db, 1, { endpoint: "https://push.example/m", keys: { p256dh: "a", auth: "b" } });
    saveSubscription(db, 2, { endpoint: "https://push.example/a", keys: { p256dh: "a", auth: "b" } });
    const send = vi.fn(async () => ({}) as any);
    await notifyNewMail(db, 2, [{ from: "X <x@y.ro>", subject: "Salut" }], send as any);
    expect(send.mock.calls.map((c: any) => c[0].endpoint)).toEqual(["https://push.example/m"]);
    expect(JSON.parse((send.mock.calls[0] as any)[1])).toMatchObject({ title: "X · B", body: "Salut" });
  });
});

describe("Nu mă interesează", () => {
  it("e personal: ascunde expeditorul doar pentru mine, în toate conturile, fără să mute nimic", async () => {
    db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (2,2)").run();
    db.prepare("INSERT INTO messages (folder_id,uid,subject,from_addr,date) VALUES (1,2,'Promo','ION <Ion@client.ro>','2026-12-03'), (3,2,'Promo B','ion@client.ro','2026-12-03'), (1,3,'Alt','Leon <leon@client.ro>','2026-12-03')").run();
    const ana = await login("ana"); const marius = await login("marius");
    const inbox = async (t: string, f: number) => (await app.inject({ url: `/api/folders/${f}/messages`, headers: h(t) })).json().map((m: any) => m.id).sort();
    expect((await app.inject({ method: "POST", url: "/api/messages/1/not-interested", headers: h(ana) })).json()).toEqual({ sender: "ion@client.ro" });
    expect(move).not.toHaveBeenCalled();
    expect(db.prepare("SELECT COUNT(*) AS n FROM rules").get()).toEqual({ n: 0 });
    // Ana: Ion's mail is gone from every inbox; Leon (similar address) stays.
    expect(await inbox(ana, 1)).toEqual([5]);
    expect(await inbox(ana, 3)).toEqual([2]);
    const view = (await app.inject({ url: "/api/search?ignored=1", headers: h(ana) })).json();
    expect(view.map((m: any) => m.id).sort()).toEqual([1, 3, 4]);
    expect(view.find((m: any) => m.id === 1).is_read).toBe(1);
    expect(view.find((m: any) => m.id === 3).is_read).toBe(0);
    // Not counted as unread for Ana; Marius sees everything as before.
    const accs = (await app.inject({ url: "/api/accounts", headers: h(ana) })).json();
    expect(accs.find((a: any) => a.id === 1).folders.find((f: any) => f.id === 1).unread).toBe(1);
    expect(await inbox(marius, 1)).toEqual([1, 3, 5]);
    expect(await inbox(marius, 3)).toEqual([2, 4]);
    // Back again.
    expect((await app.inject({ url: "/api/me/ignored-senders", headers: h(ana) })).json()).toEqual(["ion@client.ro"]);
    await app.inject({ method: "POST", url: "/api/me/ignored-senders/remove", headers: h(ana), payload: { sender: "ion@client.ro" } });
    expect(await inbox(ana, 1)).toEqual([1, 3, 5]);
  });

  it("nu trimite notificări pentru expeditorii ignorați", async () => {
    saveSubscription(db, 2, { endpoint: "https://push.example/a", keys: { p256dh: "a", auth: "b" } });
    db.prepare("INSERT INTO ignored_senders (user_id, sender) VALUES (2, 'ion@client.ro')").run();
    const send = vi.fn(async () => ({}) as any);
    await notifyNewMail(db, 1, [{ from: "Ion <ion@client.ro>", subject: "Promo" }], send as any);
    expect(send).not.toHaveBeenCalled();
    await notifyNewMail(db, 1, [{ from: "Ion <ion@client.ro>", subject: "Promo" }, { from: "x@y.ro", subject: "Salut" }], send as any);
    expect(JSON.parse((send.mock.calls[0] as any)[1])).toMatchObject({ title: "x@y.ro · A", body: "Salut" });
  });
});
