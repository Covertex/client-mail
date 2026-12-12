import { describe, it, expect, vi } from "vitest";
import bcrypt from "bcryptjs";
import { openDb } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { buildBody } from "../src/signature.js";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const h = (t: string) => ({ authorization: `Bearer ${t}` });

describe("semnături", () => {
  it("fiecare utilizator trimite cu semnătura lui, cu logo inline", async () => {
    process.env.MAIL_SECRET_KEY = "test";
    const db = openDb(":memory:");
    db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1)").run(bcrypt.hashSync("parola1", 4));
    db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Office','office@x.ro','i','s','u','x')").run();
    const sendMail = vi.fn(async () => ({ messageId: "<m>" }));
    const app = buildApp(db, { jwtSecret: "s", sendMail: sendMail as any, syncAccount: async () => {}, undoSeconds: 0 });
    const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "parola1" } })).json().token;
    const admin = await login("marius");
    await app.inject({ method: "POST", url: "/api/admin/users", headers: h(admin), payload: {
      username: "ana", display_name: "Ana", password: "parola1", accountIds: [1],
      signature: { name: "Ana Pop", title: "Vânzări", company: "Covertex SRL", phone: "0722 000 000", address: "Calea Aradului 48, Timișoara", website: "covertex.ro", logo: PNG },
    } });
    await app.inject({ method: "POST", url: "/api/admin/users", headers: h(admin), payload: {
      username: "ion", display_name: "Ion", password: "parola1", accountIds: [1], signature: { name: "Ion Ionescu", phone: "0733 111 111" },
    } });
    const ana = await login("ana");
    const ion = await login("ion");
    expect((await app.inject({ url: "/api/me", headers: h(ana) })).json().signature.name).toBe("Ana Pop");

    await app.inject({ method: "POST", url: "/api/send", headers: h(ana), payload: { accountId: 1, to: "c@d.ro", subject: "Ofertă", text: "Bună ziua,\n\nPreț 12 lei.\n\nCu stimă," } });
    await app.inject({ method: "POST", url: "/api/send", headers: h(ion), payload: { accountId: 1, to: "c@d.ro", subject: "Ofertă", text: "Salut" } });
    const [anaMail, ionMail] = sendMail.mock.calls.map((c: any[]) => c[2]);
    expect(anaMail.text).toContain("Ana Pop\nVânzări, Covertex SRL\nTel: 0722 000 000");
    expect(anaMail.html).toContain('src="cid:semnatura-logo"');
    expect(anaMail.attachments[0]).toMatchObject({ cid: "semnatura-logo", contentType: "image/png" });
    expect(ionMail.text).toContain("Ion Ionescu");
    expect(ionMail.text).not.toContain("Ana Pop");
    expect(ionMail.attachments).toEqual([]);
  });

  it("semnătura stă înaintea mesajului citat, iar textul e escapat în HTML", () => {
    const b = buildBody({ text: "Mulțumesc <b>" }, { name: "Ana", title: "", company: "", phone: "", address: "", website: "", logo: "" },
      { kind: "reply", from: "Ion <ion@x.ro>", to: "office@x.ro", date: "2026-12-01T10:00:00Z", subject: "Ofertă", html: "<html><body><p style=\"color:red\">Original <img src=\"https://x/logo.png\"></p></body></html>", text: "Original" });
    expect(b.text.indexOf("Ana")).toBeLessThan(b.text.indexOf("Ion <ion@x.ro> a scris"));
    expect(b.text).toContain("> Original");
    expect(b.html).toContain("Mulțumesc &lt;b&gt;");
    // Original keeps its formatting and images, nested in a blockquote after the signature.
    expect(b.html).toMatch(/<blockquote[^>]*><p style="color:red">Original <img src="https:\/\/x\/logo.png"><\/p><\/blockquote>/);
    expect(b.html.indexOf("Ana")).toBeLessThan(b.html.indexOf("<blockquote"));
  });

  it("refuză un logo care nu e imagine", async () => {
    process.env.MAIL_SECRET_KEY = "test";
    const db = openDb(":memory:");
    db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1)").run(bcrypt.hashSync("parola1", 4));
    const app = buildApp(db, { jwtSecret: "s" });
    const t = (await app.inject({ method: "POST", url: "/api/login", payload: { username: "marius", password: "parola1" } })).json().token;
    const r = await app.inject({ method: "PUT", url: "/api/admin/users/1", headers: h(t), payload: { username: "marius", display_name: "Marius", is_admin: true, signature: { logo: "data:text/html;base64,PHNjcmlwdD4=" } } });
    expect(r.statusCode).toBe(400);
  });
});

describe("un singur corp editabil", () => {
  it("imaginile data: devin atașamente cid, o singură dată fiecare", async () => {
    const { inlineImages } = await import("../src/signature.js");
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const r = inlineImages(`<p>x</p><img src="data:image/png;base64,${png}"><img alt="a" src='data:image/png;base64,${png}'><img src="https://x.ro/a.png">`);
    expect(r.attachments).toHaveLength(1);
    expect(r.html).not.toContain("data:");
    expect(r.html.match(/cid:img1@covertex/g)).toHaveLength(2);
    expect(r.html).toContain("https://x.ro/a.png");
  });

  it("nota pentru coleg nu ajunge în ciornă", async () => {
    const { splitNote } = await import("../src/draft.js");
    expect(splitNote("Bună ziua,\n\nCu stimă,\n###NOTA###\nAdresa e no-reply.")).toEqual({ text: "Bună ziua,\n\nCu stimă,", note: "Adresa e no-reply." });
    expect(splitNote("Bună ziua")).toEqual({ text: "Bună ziua", note: null });
  });
});
