import { describe, it, expect, vi, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: DB;
let app: ReturnType<typeof buildApp>;
const sendMail = vi.fn(async (..._a: any[]) => ({ messageId: "<m>" }));
const h = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "pw" } })).json().token as string;
const flush = () => (app as any).flushOutbox();

beforeEach(() => {
  process.env.MAIL_SECRET_KEY = "test";
  sendMail.mockClear();
  db = openDb(":memory:");
  const hash = bcrypt.hashSync("pw", 4);
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1), ('ana','Ana',?,0)").run(hash, hash);
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('A','a@x.ro','i','s','u','x'), ('B','b@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox'), (2,'INBOX','Inbox','\\Inbox')").run();
  db.prepare("INSERT INTO messages (folder_id,uid,subject,from_addr,date) VALUES (1,1,'Comandă','Ion <ion@client.ro>','2026-12-02'), (2,1,'Secret','x@y.ro','2026-12-02')").run();
  db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (2,1)").run();
  app = buildApp(db, {
    jwtSecret: "s", sendMail: sendMail as any, undoSeconds: 10,
    loadBody: async () => ({ html: null, text: "x" }),
    loadAttachments: async (_db, _id, idx) => [{ index: 0, filename: "oferta.pdf", contentType: "application/pdf", content: Buffer.from("PDF") }].filter((a) => !idx || idx.includes(a.index)),
  });
});

describe("trimitere", () => {
  it("așteaptă câteva secunde și poate fi anulată", async () => {
    const ana = await login("ana");
    const r = (await app.inject({ method: "POST", url: "/api/send", headers: h(ana), payload: { accountId: 1, to: "c@d.ro", subject: "s", text: "t" } })).json();
    expect(r.undoable).toBe(true);
    await flush();
    expect(sendMail).not.toHaveBeenCalled();
    expect((await app.inject({ method: "DELETE", url: `/api/scheduled/${r.scheduledId}`, headers: h(ana) })).statusCode).toBe(200);
    db.prepare("UPDATE outbox SET send_at = '2000-01-01'").run();
    await flush();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("trimite la ora programată, cu fișiere și atașamentele mailului redirecționat", async () => {
    const ana = await login("ana");
    const r = (await app.inject({ method: "POST", url: "/api/send", headers: h(ana), payload: {
      accountId: 1, to: "c@d.ro", subject: "Fw", text: "t", sendAt: "2030-01-01T08:00:00.000Z",
      attachments: [{ filename: "poza.png", contentType: "image/png", data: Buffer.from("PNG").toString("base64") }],
      forwardFrom: { messageId: 1, indexes: [0] },
    } })).json();
    expect(r.undoable).toBe(false);
    expect((await app.inject({ url: "/api/scheduled", headers: h(ana) })).json()).toHaveLength(1);
    await flush();
    expect(sendMail).not.toHaveBeenCalled();
    db.prepare("UPDATE outbox SET send_at = '2000-01-01'").run();
    await flush();
    const names = (sendMail.mock.calls[0][2] as any).attachments.map((a: any) => a.filename);
    expect(names).toEqual(["poza.png", "oferta.pdf"]);
    expect((await app.inject({ url: "/api/scheduled", headers: h(ana) })).json()).toHaveLength(0);
  });

  it("„Trimite acum” și „Editează” pe un mesaj programat, doar pentru autor", async () => {
    const ana = await login("ana"); const marius = await login("marius");
    const mk = async (subject: string) => (await app.inject({ method: "POST", url: "/api/send", headers: h(ana), payload: {
      accountId: 1, to: "c@d.ro", subject, text: "t", html: "<p>corp</p>", sendAt: "2030-01-01T08:00:00.000Z",
      attachments: [{ filename: "poza.png", contentType: "image/png", data: "UE5H" }] } })).json().scheduledId as number;
    const a = await mk("Acum"); const b = await mk("De editat");
    expect((await app.inject({ method: "POST", url: `/api/scheduled/${a}/now`, headers: h(marius) })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/scheduled/${a}/now`, headers: h(ana) })).statusCode).toBe(200);
    await flush();
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect((sendMail.mock.calls[0][2] as any).subject).toBe("Acum");
    expect((await app.inject({ method: "POST", url: `/api/scheduled/${b}/edit`, headers: h(marius) })).statusCode).toBe(409);
    const e = (await app.inject({ method: "POST", url: `/api/scheduled/${b}/edit`, headers: h(ana) })).json();
    expect(e).toMatchObject({ subject: "De editat", to: "c@d.ro", html: "<p>corp</p>", attachments: [{ filename: "poza.png" }] });
    expect((await app.inject({ url: "/api/scheduled", headers: h(ana) })).json()).toHaveLength(0);
    expect((await app.inject({ method: "POST", url: `/api/scheduled/${b}/edit`, headers: h(ana) })).statusCode).toBe(409);
  });

  it("nu se pot redirecționa atașamente din conturi fără acces", async () => {
    const ana = await login("ana");
    expect((await app.inject({ method: "POST", url: "/api/send", headers: h(ana), payload: { accountId: 1, to: "c@d.ro", subject: "s", forwardFrom: { messageId: 2, indexes: [0] } } })).statusCode).toBe(403);
    expect((await app.inject({ url: "/api/messages/2/attachments/0", headers: h(ana) })).statusCode).toBe(403);
    const dl = await app.inject({ url: "/api/messages/1/attachments/0", headers: h(ana) });
    expect(dl.body).toBe("PDF");
    expect(dl.headers["content-disposition"]).toContain("oferta.pdf");
  });

  it("contacte și căutare doar din conturile permise", async () => {
    const ana = await login("ana");
    const c = (await app.inject({ url: "/api/contacts?q=ion", headers: h(ana) })).json();
    expect(c).toEqual([{ name: "Ion", email: "ion@client.ro" }]);
    expect((await app.inject({ url: "/api/contacts?q=y.ro", headers: h(ana) })).json()).toEqual([]);
    const s1 = (await app.inject({ url: "/api/search?q=Secret", headers: h(ana) })).json();
    expect(s1).toEqual([]);
    const s2 = (await app.inject({ url: "/api/search?from=ion&after=2026-12-01", headers: h(ana) })).json();
    expect(s2.map((m: any) => m.subject)).toEqual(["Comandă"]);
  });
});
