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
    db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1)").run(bcrypt.hashSync("parola12", 4));
    db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Office','office@x.ro','i','s','u','x')").run();
    const sendMail = vi.fn(async () => ({ messageId: "<m>" }));
    const app = buildApp(db, { jwtSecret: "s", sendMail: sendMail as any, syncAccount: async () => {}, undoSeconds: 0 });
    const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "parola12" } })).json().token;
    const admin = await login("marius");
    await app.inject({ method: "POST", url: "/api/admin/users", headers: h(admin), payload: {
      username: "ana", display_name: "Ana", password: "parola12", accountIds: [1],
      signature: { name: "Ana Pop", title: "Vânzări", company: "Covertex SRL", phone: "0722 000 000", address: "Calea Aradului 48, Timișoara", website: "covertex.ro", logo: PNG },
    } });
    await app.inject({ method: "POST", url: "/api/admin/users", headers: h(admin), payload: {
      username: "ion", display_name: "Ion", password: "parola12", accountIds: [1], signature: { name: "Ion Ionescu", phone: "0733 111 111" },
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
    db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1)").run(bcrypt.hashSync("parola12", 4));
    const app = buildApp(db, { jwtSecret: "s" });
    const t = (await app.inject({ method: "POST", url: "/api/login", payload: { username: "marius", password: "parola12" } })).json().token;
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

describe("semnătura pe cont + utilizator", () => {
  it("combină numele/telefonul utilizatorului cu blocul firmei contului din care pleacă", async () => {
    process.env.MAIL_SECRET_KEY = "test";
    const db = openDb(":memory:");
    db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin, signature) VALUES ('marius','Marius',?,1,?)")
      .run(bcrypt.hashSync("parola12", 4), JSON.stringify({ name: "Marius", phone: "0700" }));
    db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Office','office@x.ro','i','s','u','x')").run();
    db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Folie','folie@x.ro','i','s','u2','x')").run();
    const sendMail = vi.fn(async () => ({ messageId: "<m>" }));
    const app = buildApp(db, { jwtSecret: "s", sendMail: sendMail as any, syncAccount: async () => {}, undoSeconds: 0 });
    const t = (await app.inject({ method: "POST", url: "/api/login", payload: { username: "marius", password: "parola12" } })).json().token;
    const base = { name: "Office", email: "office@x.ro", imap_host: "i", imap_port: 993, smtp_host: "s", smtp_port: 465 };
    await app.inject({ method: "PUT", url: "/api/admin/accounts/1", headers: h(t), payload: { ...base, signature: { company: "Covertex SRL", address: "Timișoara", website: "covertex.ro", logo: PNG, legal: "CUI RO123 https://covertex.ro/gdpr" } } });
    await app.inject({ method: "PUT", url: "/api/admin/accounts/2", headers: h(t), payload: { ...base, name: "Folie", email: "folie@x.ro", signature: { company: "Folie PVC", address: "", website: "foliepvctransparenta.ro", logo: "", legal: "" } } });
    const s1 = (await app.inject({ method: "POST", url: "/api/compose/start", headers: h(t), payload: { accountId: 1 } })).json().signatureHtml;
    const s2 = (await app.inject({ method: "POST", url: "/api/compose/start", headers: h(t), payload: { accountId: 2 } })).json().signatureHtml;
    expect(s1).toContain("Covertex SRL"); expect(s1).toContain("Marius"); expect(s1).toContain('href="https://covertex.ro/gdpr"');
    expect(s2).toContain("Folie PVC"); expect(s2).not.toContain("Covertex SRL"); expect(s2).toContain("Tel: 0700");
    await app.inject({ method: "POST", url: "/api/send", headers: h(t), payload: { accountId: 2, to: "c@d.ro", subject: "x", text: "Salut" } });
    expect((sendMail.mock.calls[0] as any[])[2].text).toContain("Marius\nFolie PVC\nTel: 0700");
    const ov = (await app.inject({ url: "/api/admin/overview", headers: h(t) })).json();
    expect(ov.accounts.find((a: any) => a.id === 1).signature.company).toBe("Covertex SRL");
  });

  it("la prima pornire copiază datele firmei din semnăturile vechi pe conturi", async () => {
    const os = await import("node:os"); const path = await import("node:path"); const fs = await import("node:fs");
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sig-")), "db.sqlite");
    const db0 = openDb(file);
    db0.prepare("INSERT INTO users (username, display_name, password_hash, signature) VALUES ('a','A','x',?)").run(JSON.stringify({ name: "A", company: "Covertex SRL", logo: PNG }));
    db0.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('Office','office@x.ro','i','s','u','x')").run();
    db0.exec("ALTER TABLE accounts DROP COLUMN signature"); db0.close();
    const db = openDb(file);
    expect(JSON.parse((db.prepare("SELECT signature FROM accounts").get() as any).signature).company).toBe("Covertex SRL");
  });
});
