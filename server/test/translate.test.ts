import { describe, it, expect, vi } from "vitest";
import bcrypt from "bcryptjs";
import { openDb } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { htmlToText } from "../src/translate.js";

const h = (t: string) => ({ authorization: `Bearer ${t}` });

function setup() {
  process.env.MAIL_SECRET_KEY = "test";
  const db = openDb(":memory:");
  const hash = bcrypt.hashSync("pw", 4);
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('ana','Ana',?,0)").run(hash);
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Office','office@x.ro','i','s','u','x'), ('Secret','c@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox'), (2,'INBOX','Inbox','\\Inbox')").run();
  db.prepare("INSERT INTO messages (folder_id,uid,subject,from_addr,date) VALUES (1,1,'Price request','john@client.com','2026-12-01'), (2,1,'Privat','x@y.ro','2026-12-01')").run();
  db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (1, 1)").run();
  const translateMail = vi.fn(async (_db: unknown, input: { subject: string; text: string; lang: string }) => `Subiect: tradus\n\n[${input.lang}] ${input.text}`);
  const sendMail = vi.fn();
  const app = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: "<style>p{color:red}</style><p>How much for 500 m2?</p>", text: null }) as any, translateMail, sendMail: sendMail as any });
  const login = async () => (await app.inject({ method: "POST", url: "/api/login", payload: { username: "ana", password: "pw" } })).json().token;
  return { app, translateMail, sendMail, login };
}

describe("traducere mail", () => {
  it("traduce în română implicit, din textul mailului, fără să trimită nimic", async () => {
    const ctx = setup();
    const r = await ctx.app.inject({ method: "POST", url: "/api/translate", headers: h(await ctx.login()), payload: { messageId: 1 } });
    expect(r.statusCode).toBe(200);
    expect(r.json().text).toContain("[ro] How much for 500 m2?");
    expect(ctx.translateMail.mock.calls[0][1].text).not.toContain("color");
    expect(ctx.sendMail).not.toHaveBeenCalled();
  });

  it("acceptă altă limbă din listă și refuză una necunoscută", async () => {
    const ctx = setup();
    const t = await ctx.login();
    expect((await ctx.app.inject({ method: "POST", url: "/api/translate", headers: h(t), payload: { messageId: 1, lang: "en" } })).json().text).toContain("[en]");
    expect((await ctx.app.inject({ method: "POST", url: "/api/translate", headers: h(t), payload: { messageId: 1, lang: "xx" } })).statusCode).toBe(400);
  });

  it("nu traduce mailuri din conturi la care utilizatorul nu are acces", async () => {
    const ctx = setup();
    const r = await ctx.app.inject({ method: "POST", url: "/api/translate", headers: h(await ctx.login()), payload: { messageId: 2 } });
    expect(r.statusCode).toBe(403);
    expect(ctx.translateMail).not.toHaveBeenCalled();
  });

  it("htmlToText păstrează paragrafele și scoate stilurile", () => {
    expect(htmlToText("<style>x{}</style><p>Hello&nbsp;there</p><p>Second &amp; last</p>")).toBe("Hello there\nSecond & last");
  });
});
