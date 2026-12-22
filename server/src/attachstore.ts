import fs from "node:fs";
import path from "node:path";
import type { DB } from "./db.js";

// Attachment files saved on this server (next to the database), so opening or
// downloading one does not wait for Gmail / Cyberfolks. One folder per message:
// <dir>/<message id>/<attachment index>. The mail server keeps the original.
const MAX_FILE = Number(process.env.ATTACH_MAX_MB ?? 25) * 1024 * 1024;
export const MAX_TOTAL = Number(process.env.ATTACH_CACHE_GB ?? 10) * 1024 * 1024 * 1024;

export const attachDir = (db: DB) =>
  process.env.ATTACH_DIR ?? path.join(path.dirname(path.resolve(db.name)), "attachments");
const msgDir = (db: DB, messageId: number) => path.join(attachDir(db), String(messageId));

// Disk space always left free: when the disk fills up, the database can no longer write
// (SQLITE_FULL, SQLITE_IOERR_SHMSIZE) and the whole app stops. Saved attachments are only
// a cache, so they give way first. Twice the database size is added so that the daily
// backup (backup.ts) always has room, also as the database grows.
const MIN_FREE = Number(process.env.DISK_RESERVE_GB ?? 2) * 1024 * 1024 * 1024;
export function reserve(db: DB): number {
  const size = (f: string) => { try { return fs.statSync(f).size; } catch { return 0; } };
  return MIN_FREE + 2 * (size(db.name) + size(`${db.name}-wal`));
}
export function diskFree(dir: string): number {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return Infinity; } // folder not made yet
}

let full = false;
// True when the store reached its size limit or the disk is low: sync stops saving
// attachments ahead of time (opening a mail still saves its files, if the disk has room).
export const storeFull = (db: DB, free = diskFree(attachDir(db))) => full || free < reserve(db);

// Saves a message's attachments. False when one is too large to keep (it is then
// always read from the mail server).
export function saveAttachments(db: DB, messageId: number, files: { index: number; content: Buffer }[], free?: number) {
  if (files.some((f) => f.content.length > MAX_FILE)) return false;
  const dir = msgDir(db, messageId);
  try {
    fs.mkdirSync(attachDir(db), { recursive: true });
    if ((free ?? diskFree(attachDir(db))) < reserve(db)) return false;
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) {
      const tmp = path.join(dir, `${f.index}.tmp`);
      fs.writeFileSync(tmp, f.content);
      fs.renameSync(tmp, path.join(dir, String(f.index)));
    }
    return true;
  } catch (e) {
    console.error(`[attachments] save ${messageId}:`, e);
    return false;
  }
}

export function readStored(db: DB, messageId: number, indexes?: number[]) {
  const row = db.prepare("SELECT attachments, att_cached FROM messages WHERE id = ?").get(messageId) as { attachments: string | null; att_cached: number } | undefined;
  if (!row?.att_cached || !row.attachments) return null;
  const list = (JSON.parse(row.attachments) as { index: number; filename: string; contentType: string }[])
    .filter((a) => !indexes || indexes.includes(a.index));
  try {
    return list.map((a) => ({ index: a.index, filename: a.filename, contentType: a.contentType, content: fs.readFileSync(path.join(msgDir(db, messageId), String(a.index))) }));
  } catch {
    db.prepare("UPDATE messages SET att_cached = 0 WHERE id = ?").run(messageId); // file gone: fetch again
    return null;
  }
}

// Removes files of mails that no longer exist here (deleted, or renumbered by the
// mail server), then the oldest mails' files while the store is over its limit or the disk is low.
export function sweepAttachments(db: DB, freeNow?: number) {
  const dir = attachDir(db);
  if (!fs.existsSync(dir)) { full = false; return; }
  const live = new Map((db.prepare("SELECT id, date FROM messages WHERE att_cached = 1").all() as { id: number; date: string }[]).map((r) => [String(r.id), r.date]));
  const kept: { id: string; date: string; size: number }[] = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (!live.has(name)) { fs.rmSync(p, { recursive: true, force: true }); continue; }
    const size = fs.readdirSync(p).reduce((n, f) => n + fs.statSync(path.join(p, f)).size, 0);
    kept.push({ id: name, date: live.get(name)!, size });
  }
  let total = kept.reduce((n, k) => n + k.size, 0);
  full = total > MAX_TOTAL * 0.9;
  let missing = reserve(db) - (freeNow ?? diskFree(dir)); // bytes to give back to the disk
  kept.sort((a, b) => a.date.localeCompare(b.date));
  const forget = db.prepare("UPDATE messages SET att_cached = 0 WHERE id = ?");
  for (const k of kept) {
    if (total <= MAX_TOTAL * 0.8 && missing <= 0) break;
    fs.rmSync(path.join(dir, k.id), { recursive: true, force: true });
    forget.run(Number(k.id));
    total -= k.size;
    missing -= k.size;
  }
}
