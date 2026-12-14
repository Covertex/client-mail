import { describe, it, expect, vi } from "vitest";
import bcrypt from "bcryptjs";
import { openDb } from "../src/db.js";
import { buildApp } from "../src/app.js";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const h = (t: string) => ({ authorization: `Bearer ${t}` });

describe("logo aplicație", () => {
  it("preferă contul Covertex, apoi contul ales de administrator", async () => {
    process.env.MAIL_SECRET_KEY = "test";
    const db = openDb(":memory:");
    db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1)").run(bcrypt.hashSync("parola1", 4));
    const add = db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc,signature) VALUES (?,?,'i','s','u','x',?)");
    add.run("Cristal Flex Office", "office@cristalflex.ro", JSON.stringify({ company: "Cristal Flex", logo: GIF }));
    add.run("Office Covertex", "office@covertex.ro", JSON.stringify({ company: "Covertex", logo: PNG }));
    const app = buildApp(db, { jwtSecret: "s", sendMail: vi.fn() as any, syncAccount: async () => {}, undoSeconds: 0 });
    const admin = (await app.inject({ method: "POST", url: "/api/login", payload: { username: "marius", password: "parola1" } })).json().token;

    expect((await app.inject({ url: "/api/brand/logo" })).headers["content-type"]).toBe("image/png");
    const brand = (await app.inject({ url: "/api/admin/brand", headers: h(admin) })).json();
    expect(brand).toEqual({ accountId: null, accounts: [{ id: 1, name: "Cristal Flex Office" }, { id: 2, name: "Office Covertex" }] });

    await app.inject({ method: "PUT", url: "/api/admin/brand", headers: h(admin), payload: { accountId: 1 } });
    expect((await app.inject({ url: "/api/brand/logo" })).headers["content-type"]).toBe("image/gif");
    await app.inject({ method: "PUT", url: "/api/admin/brand", headers: h(admin), payload: { accountId: null } });
    expect((await app.inject({ url: "/api/brand/logo" })).headers["content-type"]).toBe("image/png");
  });
});
