import { describe, it, expect, vi, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { openDb, type DB } from "../src/db.js";
import { buildApp } from "../src/app.js";

let db: DB;
let app: ReturnType<typeof buildApp>;
const runSync = vi.fn(async (..._a: any[]) => {});
const h = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (u: string) => (await app.inject({ method: "POST", url: "/api/login", payload: { username: u, password: "pw" } })).json().token as string;

beforeEach(() => {
  process.env.MAIL_SECRET_KEY = "test";
  runSync.mockClear();
  db = openDb(":memory:");
  const hash = bcrypt.hashSync("pw", 4);
  db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin) VALUES ('marius','Marius',?,1), ('ana','Ana',?,0)").run(hash, hash);
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('A','a@x.ro','i','s','u','x'), ('B','b@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name,special_use) VALUES (1,'INBOX','Inbox','\\Inbox'), (1,'INBOX.Sent','Sent','\\Sent'), (2,'INBOX','Inbox','\\Inbox')").run();
  db.prepare(`INSERT INTO messages (folder_id,uid,message_id,subject,from_addr,to_addr,date,in_reply_to) VALUES
    (1,1,'<rfq@client>','RFQ – 500 m² membrane','Arber <arber@client.al>','a@x.ro','2026-12-12T10:00:00Z',NULL),
    (1,2,'<x@y>','Altceva','x@y.ro','a@x.ro','2026-12-12T11:00:00Z',NULL),
    (2,1,'<s1@a>','Re: RFQ – 500 m² membrane','a@x.ro','arber@client.al','2026-12-14T09:00:00Z','<rfq@client>'),
    (2,2,'<s2@a>','Oferta fara legatura','a@x.ro','z@z.ro','2026-12-14T09:30:00Z',NULL),
    (2,3,'<s3@a>','Raspuns cu alt subiect','a@x.ro','arber@client.al','2026-12-14T10:00:00Z','<rfq@client>')`).run();
  db.prepare("INSERT INTO user_accounts (user_id, account_id) VALUES (2,1)").run();
  app = buildApp(db, { jwtSecret: "s", runSync: runSync as any });
});

describe("conversații cu mailurile trimise", () => {
  it("adaugă răspunsurile trimise din același cont, după subiect sau In-Reply-To", async () => {
    const ana = await login("ana");
    const rows = (await app.inject({ url: "/api/folders/1/messages?limit=200&sent=1", headers: h(ana) })).json() as any[];
    const sent = rows.filter((r) => r.sent);
    expect(sent.map((r) => r.subject).sort()).toEqual(["Raspuns cu alt subiect", "Re: RFQ – 500 m² membrane"]);
    expect(sent.every((r) => r.is_read === 1)).toBe(true);
  });

  it("fără Conversații lista rămâne doar cu Inbox", async () => {
    const ana = await login("ana");
    const rows = (await app.inject({ url: "/api/folders/1/messages?limit=200", headers: h(ana) })).json() as any[];
    expect(rows).toHaveLength(2);
  });
});

describe("Trimite/Primește", () => {
  it("sincronizează acum doar conturile la care are acces colegul", async () => {
    const ana = await login("ana");
    const r = (await app.inject({ method: "POST", url: "/api/sync", headers: h(ana), payload: {} })).json();
    expect(r.finished).toBe(true);
    expect(runSync).toHaveBeenCalledWith(db, expect.objectContaining({ full: true, accountIds: [1] }));
    const p = (await app.inject({ url: "/api/sync/progress", headers: h(ana) })).json();
    expect(p).toMatchObject({ running: false, percent: 100 });
  });
});
