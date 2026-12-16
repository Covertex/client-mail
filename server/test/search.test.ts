import { describe, it, expect, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { fold, parseQuery, excerpt } from "../src/search.js";

let db: DB;
let app: ReturnType<typeof buildApp>;
const h = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "pw" } })).json().token as string;
const find = async (tok: string, qs: string) => ((await app.inject({ method: "GET", url: `/api/search?${qs}`, headers: h(tok) })).json() as { id: number; snippet: string }[]);

beforeEach(() => {
  process.env.MAIL_SECRET_KEY = "test";
  db = openDb(":memory:");
  const hash = bcrypt.hashSync("pw", 4);
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1), ('ana','Ana',?,0)").run(hash, hash);
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('A','a@x.ro','i','s','u','x'), ('B','b@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox'), (2,'INBOX','Inbox','\\Inbox')").run();
  const ins = db.prepare("INSERT INTO messages (folder_id,uid,subject,from_addr,to_addr,cc_addr,date,body_text,attachments,has_attachments) VALUES (?,?,?,?,?,?,?,?,?,?)");
  ins.run(1, 1, "Cerere ofertă folie", "Ion Popescu <ion@client.ro>", "a@x.ro", "Ștefan Dobre <stefan@firma.ro>", "2026-12-02",
    "Bună ziua, vă rog oferta pentru 50 mp. Livrare în București. Tel: +40 722.123.456", '[{"index":0,"filename":"Schita terasa.pdf","contentType":"application/pdf","size":10}]', 1);
  ins.run(2, 1, "Factura decembrie", "Contabil <c@birou.ro>", "b@x.ro", null, "2026-12-03", "Factura atașată. Sunați la 0745 111 222.", "[]", 0);
  db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (2,1)").run();
  app = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: null, text: "x" }) });
});

describe("căutare", () => {
  it("pliază diacriticele fără să schimbe lungimea", () => {
    expect(fold("București ȘTEFAN")).toBe("bucuresti stefan");
    expect(parseQuery("0722 123 456")).toEqual(["722123456"]);
    expect(parseQuery("Ion 2026")).toEqual(["ion", "2026"]);
    expect(parseQuery('"0722 123 456" ofertă')).toEqual(["722123456", "oferta"]);
    expect(parseQuery("+40722123456")).toEqual(["722123456"]);
  });

  it("găsește după text, nume în Cc, telefon scris oricum și nume de atașament", async () => {
    const m = await login("marius");
    expect((await find(m, "q=bucuresti")).map((r) => r.id)).toEqual([1]);
    expect((await find(m, "q=stefan")).map((r) => r.id)).toEqual([1]);
    expect((await find(m, "q=0722123456")).map((r) => r.id)).toEqual([1]);
    expect((await find(m, "q=" + encodeURIComponent('"0722 123 456"'))).map((r) => r.id)).toEqual([1]);
    expect((await find(m, "q=0745111222")).map((r) => r.id)).toEqual([2]);
    expect((await find(m, "q=" + encodeURIComponent("+40 745 111 222"))).map((r) => r.id)).toEqual([2]);
    expect((await find(m, "q=terasa")).map((r) => r.id)).toEqual([1]);
    expect((await find(m, "attName=schita")).map((r) => r.id)).toEqual([1]);
    expect((await find(m, "to=firma.ro")).map((r) => r.id)).toEqual([1]);
    expect((await find(m, "q=100%25")).length).toBe(0);
    // Shows where the word is in the text.
    expect((await find(m, "q=livrare"))[0].snippet).toContain("Livrare în București");
  });

  it("caută doar în contul ales și doar în conturile permise", async () => {
    const m = await login("marius"); const ana = await login("ana");
    expect((await find(m, "q=factura")).map((r) => r.id)).toEqual([2]);
    expect((await find(m, "q=factura&accountId=1")).length).toBe(0);
    expect((await find(ana, "q=factura")).length).toBe(0);
    expect((await find(ana, "q=factura&accountId=2")).length).toBe(0);
  });

  it("un mail descărcat din nou e reindexat", async () => {
    const m = await login("marius");
    await find(m, "q=x");
    db.prepare("UPDATE messages SET body_text = 'cuvantnou', search_text = NULL WHERE id = 2").run();
    expect((await find(m, "q=cuvantnou")).map((r) => r.id)).toEqual([2]);
    expect(excerpt("abc", ["zz"])).toBeNull();
  });
});

describe("căutare pe serverul de mail", () => {
  it("cu deep=1 adaugă ce găsește serverul (text nedescărcat, mail vechi), doar din conturile permise", async () => {
    const asked: number[] = [];
    const deepApp = buildApp(db, { jwtSecret: "s", loadBody: async () => ({ html: null, text: "x" }),
      serverSearch: async (_db, accountId, q) => { asked.push(accountId); return q === "margelia" ? (accountId === 1 ? [1] : [2]) : []; } });
    const tok = (await deepApp.inject({ method: "POST", url: "/api/login", payload: { username: "ana", password: "pw" } })).json().token as string;
    const get = async (qs: string) => ((await deepApp.inject({ method: "GET", url: `/api/search?${qs}`, headers: h(tok) })).json() as { id: number }[]).map((r) => r.id);
    // Local copy doesn't have the word: nothing without deep.
    expect(await get("q=margelia")).toEqual([]);
    expect(asked).toEqual([]);
    // Ana sees only account 1; account 2 is not asked.
    expect(await get("q=margelia&deep=1")).toEqual([1]);
    expect(asked).toEqual([1]);
    // Asked again within minutes: the server's answer is reused.
    expect(await get("q=margelia&deep=1")).toEqual([1]);
    expect(asked).toEqual([1]);
    // Other filters still apply to server matches.
    expect(await get("q=margelia&deep=1&from=nimeni")).toEqual([]);
  });
});
