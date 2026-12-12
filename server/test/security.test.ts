import { describe, it, expect, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { isPushEndpoint } from "../src/limits.js";

let db: DB;
let app: ReturnType<typeof buildApp>;
const h = (t: string) => ({ authorization: `Bearer ${t}` });
const loginRes = (u: string, p: string, ip = "1.2.3.4") =>
  app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: p }, remoteAddress: ip });

beforeEach(() => {
  process.env.MAIL_SECRET_KEY = "test";
  db = openDb(":memory:");
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1)").run(bcrypt.hashSync("parola123", 4));
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('ana','Ana',?,0)").run(bcrypt.hashSync("parola123", 4));
  app = buildApp(db, { jwtSecret: "s", undoSeconds: 0 });
});

describe("login protection", () => {
  it("locks a user name after 8 wrong passwords, even with the right one", async () => {
    for (let i = 0; i < 8; i++) expect((await loginRes("ana", "gresit", `9.9.9.${i}`)).statusCode).toBe(401);
    expect((await loginRes("ana", "parola123")).statusCode).toBe(429);
    expect((await loginRes("marius", "parola123")).statusCode).toBe(200);
  });
  it("locks an address after 30 wrong tries", { timeout: 30_000 }, async () => {
    for (let i = 0; i < 30; i++) await loginRes(`x${i}`, "gresit", "5.5.5.5");
    expect((await loginRes("marius", "parola123", "5.5.5.5")).statusCode).toBe(429);
    expect((await loginRes("marius", "parola123", "6.6.6.6")).statusCode).toBe(200);
  });
});

describe("sessions", () => {
  it("a password change logs the user out on other devices; own device stays in", async () => {
    const anaOld = (await loginRes("ana", "parola123")).json().token;
    const admin = (await loginRes("marius", "parola123")).json().token;
    const anaId = (db.prepare("SELECT id FROM users WHERE username='ana'").get() as { id: number }).id;
    expect((await app.inject({ method: "GET", url: "/api/me", headers: h(anaOld) })).statusCode).toBe(200);
    const r = await app.inject({ method: "PUT", url: `/api/admin/users/${anaId}`, headers: h(admin), payload: { username: "ana", display_name: "Ana", password: "parolanoua1" } });
    expect(r.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/me", headers: h(anaOld) })).statusCode).toBe(401);
    const me = (db.prepare("SELECT id FROM users WHERE username='marius'").get() as { id: number }).id;
    const own = await app.inject({ method: "PUT", url: `/api/admin/users/${me}`, headers: h(admin), payload: { username: "marius", display_name: "Marius", is_admin: true, password: "altaparola1" } });
    expect((await app.inject({ method: "GET", url: "/api/me", headers: h(admin) })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/me", headers: h(own.json().token) })).statusCode).toBe(200);
  });
  it("refuses short passwords", async () => {
    const admin = (await loginRes("marius", "parola123")).json().token;
    const r = await app.inject({ method: "POST", url: "/api/admin/users", headers: h(admin), payload: { username: "ion", display_name: "Ion", password: "1234567" } });
    expect(r.statusCode).toBe(400);
  });
  it("does not answer other sites (no CORS) and is not cached", async () => {
    const r = await app.inject({ method: "GET", url: "/api/me", headers: { origin: "https://rau.example" } });
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    expect(r.headers["cache-control"]).toBe("no-store");
  });
});

describe("push endpoints", () => {
  it("only accepts the browsers' push services", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushEndpoint("https://wns2-db5p.notify.windows.com/w/?token=x")).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isPushEndpoint("http://127.0.0.1:3000/api/send")).toBe(false);
    expect(isPushEndpoint("https://fcm.googleapis.com.evil.ro/x")).toBe(false);
    expect(isPushEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
  });
  it("refuses a subscription to another address", async () => {
    const t = (await loginRes("ana", "parola123")).json().token;
    const r = await app.inject({ method: "POST", url: "/api/push/subscribe", headers: h(t), payload: { endpoint: "http://169.254.169.254/latest", keys: { p256dh: "a", auth: "b" } } });
    expect(r.statusCode).toBe(400);
  });
});
