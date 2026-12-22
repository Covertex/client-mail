import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb, type DB } from "../src/db.js";
import { readStored, saveAttachments, reserve, storeFull, sweepAttachments } from "../src/attachstore.js";

let db: DB;
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "att-"));
  process.env.ATTACH_DIR = dir;
  db = openDb(":memory:");
  db.prepare("INSERT INTO accounts (name,email,imap_host,smtp_host,username,password_enc) VALUES ('A','a@x.ro','i','s','u','x')").run();
  db.prepare("INSERT INTO folders (account_id,path,name) VALUES (1,'INBOX','Inbox')").run();
  db.prepare("INSERT INTO messages (folder_id,uid,subject,from_addr,date,has_attachments,attachments) VALUES (1,1,'Oferta','x@y.ro','2026-12-02',1,?)")
    .run(JSON.stringify([{ index: 1, filename: "COVERTEX SRL.xlsx", contentType: "application/vnd.ms-excel", size: 4 }]));
});

describe("atașamente păstrate pe server", () => {
  it("se citesc de pe disc după ce au fost salvate", () => {
    expect(readStored(db, 1)).toBeNull();
    expect(saveAttachments(db, 1, [{ index: 1, content: Buffer.from("XLSX") }])).toBe(true);
    db.prepare("UPDATE messages SET att_cached = 1 WHERE id = 1").run();
    const [a] = readStored(db, 1, [1])!;
    expect(a).toMatchObject({ index: 1, filename: "COVERTEX SRL.xlsx" });
    expect(a.content.toString()).toBe("XLSX");
  });

  it("fișier lipsă: se aduce din nou de la serverul de mail", () => {
    db.prepare("UPDATE messages SET att_cached = 1 WHERE id = 1").run();
    expect(readStored(db, 1)).toBeNull();
    expect(db.prepare("SELECT att_cached FROM messages WHERE id = 1").pluck().get()).toBe(0);
  });

  it("curăță fișierele mailurilor șterse", () => {
    saveAttachments(db, 1, [{ index: 1, content: Buffer.from("XLSX") }]);
    saveAttachments(db, 99, [{ index: 0, content: Buffer.from("old") }]);
    db.prepare("UPDATE messages SET att_cached = 1 WHERE id = 1").run();
    sweepAttachments(db);
    expect(fs.readdirSync(dir)).toEqual(["1"]);
  });

  it("spațiul rezervat crește cu baza de date, ca backupul să aibă mereu loc", () => {
    const file = path.join(dir, "mare.db");
    const big = openDb(file);
    const size = fs.statSync(file).size + fs.statSync(`${file}-wal`).size;
    expect(reserve(big)).toBe(2 * 1024 ** 3 + 2 * size);
  });

  it("disc aproape plin: nu mai salvează și șterge fișierele vechi", () => {
    saveAttachments(db, 1, [{ index: 1, content: Buffer.from("XLSX") }]);
    db.prepare("UPDATE messages SET att_cached = 1 WHERE id = 1").run();
    expect(saveAttachments(db, 2, [{ index: 0, content: Buffer.from("x") }], 1000)).toBe(false);
    expect(storeFull(db, 1000)).toBe(true);
    sweepAttachments(db, 1000);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(db.prepare("SELECT att_cached FROM messages WHERE id = 1").pluck().get()).toBe(0);
  });
});
