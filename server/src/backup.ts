import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGzip } from "node:zlib";
import Database from "better-sqlite3";

// Daily backup of the database (scripts/backup.sh, from cron): a consistent copy, also
// while the server is writing, compressed. Only the newest few are kept, and it never
// takes the space the app itself needs.
const RESERVE = 1024 ** 3; // left free for the app while the copy is made

const isBackup = (f: string) => /^mail-\d{4}-\d{2}-\d{2}\.db(\.gz)?$/.test(f);

// Deletes all but the newest `keep` backups. Returns the deleted names.
export function pruneBackups(dir: string, keep: number): string[] {
  const old = fs.readdirSync(dir).filter(isBackup).sort().reverse().slice(Math.max(1, keep));
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return old;
}

export async function backup(dbFile: string, dir: string, opts: { keep: number; free?: number }): Promise<string> {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (f.endsWith(".tmp")) fs.rmSync(path.join(dir, f), { force: true }); // interrupted run
  pruneBackups(dir, opts.keep);
  const size = [dbFile, `${dbFile}-wal`].reduce((n, f) => n + (fs.existsSync(f) ? fs.statSync(f).size : 0), 0);
  const s = fs.statfsSync(dir);
  const free = opts.free ?? s.bavail * s.bsize;
  // Room for the plain copy and the compressed one, which exist together for a moment.
  if (free < size * 2 + RESERVE) {
    throw new Error(`spațiu insuficient pentru backup: liber ${Math.round(free / 2 ** 20)} MB, baza de date ${Math.round(size / 2 ** 20)} MB. Copiile existente au fost păstrate.`);
  }
  const name = `mail-${new Date().toISOString().slice(0, 10)}.db.gz`;
  const plain = path.join(dir, "copy.db.tmp");
  const packed = path.join(dir, `${name}.tmp`);
  try {
    const db = new Database(dbFile, { fileMustExist: true });
    try { db.prepare("VACUUM INTO ?").run(plain); } finally { db.close(); }
    await pipeline(fs.createReadStream(plain), createGzip(), fs.createWriteStream(packed, { mode: 0o600 }));
    fs.renameSync(packed, path.join(dir, name));
  } finally {
    fs.rmSync(plain, { force: true });
    fs.rmSync(packed, { force: true });
  }
  pruneBackups(dir, opts.keep);
  return path.join(dir, name);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  backup(process.env.DB_FILE ?? "data/mail.db", process.env.BACKUP_DIR ?? "/var/backups/client-mail", { keep: Number(process.env.BACKUP_KEEP ?? 3) })
    .then((f) => console.log(`Backup salvat: ${f}`))
    .catch((e) => { console.error(`Backup eșuat: ${(e as Error).message}`); process.exitCode = 1; });
}
