import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import Database from "better-sqlite3";
import { openDb } from "../src/db.js";
import { backup } from "../src/backup.js";
import { describeError } from "../src/sync.js";

const setup = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bk-"));
  const file = path.join(root, "mail.db");
  const db = openDb(file);
  db.prepare("INSERT INTO settings (key, value) VALUES ('proba', 'da')").run();
  const dir = path.join(root, "backups");
  fs.mkdirSync(dir);
  for (const d of ["01", "02", "03", "04"]) fs.writeFileSync(path.join(dir, `mail-2026-01-${d}.db`), "vechi");
  return { root, file, dir };
};

describe("backup", () => {
  it("copie comprimată, cu datele încă nescrise din WAL, și doar ultimele 3", async () => {
    const { root, file, dir } = setup(); // the server's connection stays open
    const out = await backup(file, dir, { keep: 3, free: 1e12 });
    expect(fs.readdirSync(dir).sort()).toEqual(["mail-2026-01-03.db", "mail-2026-01-04.db", path.basename(out)]);
    const restored = path.join(root, "restored.db");
    fs.writeFileSync(restored, gunzipSync(fs.readFileSync(out)));
    const r = new Database(restored);
    expect(r.prepare("SELECT value FROM settings WHERE key = 'proba'").pluck().get()).toBe("da");
    expect(r.pragma("integrity_check", { simple: true })).toBe("ok");
  });

  it("fără spațiu: nu face copia și păstrează ultimele 3 existente", async () => {
    const { file, dir } = setup();
    await expect(backup(file, dir, { keep: 3, free: 1000 })).rejects.toThrow("spațiu insuficient");
    expect(fs.readdirSync(dir)).toHaveLength(3);
  });
});

it("disc plin: mesaj clar în loc de codul SQLite", () => {
  const m = describeError(Object.assign(new Error("disk I/O error"), { code: "SQLITE_IOERR_SHMSIZE" }));
  expect(m).toContain("nu poate scrie pe discul serverului");
  expect(m).toContain("SQLITE_IOERR_SHMSIZE");
});
