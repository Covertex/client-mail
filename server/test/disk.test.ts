import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../src/db.js";
import { diskInfo } from "../src/disk.js";

describe("spațiu pe server", () => {
  it("arată discul și cât ocupă aplicația (bază de date + atașamente)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "disk-"));
    delete process.env.ATTACH_DIR;
    const db = openDb(path.join(dir, "mail.db"));
    fs.mkdirSync(path.join(dir, "attachments", "7"), { recursive: true });
    fs.writeFileSync(path.join(dir, "attachments", "7", "1"), Buffer.alloc(5000));
    const d = diskInfo(db);
    expect(d.total).toBeGreaterThan(0);
    expect(d.free).toBeGreaterThan(0);
    expect(d.used).toBeLessThanOrEqual(d.total);
    expect(d.app.attachments).toBe(5000);
    expect(d.app.database).toBeGreaterThan(0);
    expect(d.app.total).toBe(d.app.database + d.app.attachments + d.app.other);
  });
});
