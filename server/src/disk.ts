import fs from "node:fs";
import path from "node:path";
import type { DB } from "./db.js";
import { attachDir, MAX_TOTAL } from "./attachstore.js";

// Disk space on the server, for the Administrare page: the whole disk (used / free)
// and how much of it this app's data takes (database and saved attachments).

function dirSize(dir: string): number {
  let n = 0;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += dirSize(p);
    else if (e.isFile()) { try { n += fs.statSync(p).size; } catch { /* removed meanwhile */ } }
  }
  return n;
}

const fileSize = (p: string) => { try { return fs.statSync(p).size; } catch { return 0; } };

export type DiskInfo = {
  total: number; used: number; free: number; // bytes, whole disk
  app: { database: number; attachments: number; other: number; total: number; attachmentsLimit: number };
};

let cache: { at: number; info: DiskInfo } | null = null;

export function diskInfo(db: DB): DiskInfo {
  // Walking the attachments folder can take a moment: reuse the result for a minute.
  if (cache && Date.now() - cache.at < 60_000) return cache.info;
  const dbFile = path.resolve(db.name);
  const dataDir = path.dirname(dbFile);
  const s = fs.statfsSync(dataDir);
  const total = s.blocks * s.bsize;
  const free = s.bavail * s.bsize; // what the app can still use (excludes root-reserved blocks)
  const used = total - s.bfree * s.bsize;
  const database = fileSize(dbFile) + fileSize(`${dbFile}-wal`) + fileSize(`${dbFile}-shm`);
  const aDir = attachDir(db);
  const attachments = dirSize(aDir);
  // Anything else in the data folder (when the attachments folder lives inside it).
  const all = dirSize(dataDir);
  const inside = path.resolve(aDir).startsWith(dataDir + path.sep);
  const other = Math.max(0, all - database - (inside ? attachments : 0));
  const info: DiskInfo = {
    total, used, free,
    app: { database, attachments, other, total: database + attachments + other, attachmentsLimit: MAX_TOTAL },
  };
  cache = { at: Date.now(), info };
  return info;
}
