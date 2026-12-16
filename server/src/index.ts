import { openDb } from "./db.js";
import { buildApp } from "./app.js";
import { runSync, serverSearch, setNewMailHook, startSyncLoop, warmBodies } from "./sync.js";
import { indexPendingInBackground } from "./search.js";
import { notifyNewMail } from "./push.js";

const db = openDb(process.env.DB_FILE ?? "data/mail.db");
const secret = process.env.JWT_SECRET;
if (!secret) throw new Error("JWT_SECRET is not set");

// Mail just sent shows up in its Sent folder (and its conversation) within seconds.
const app = buildApp(db, { jwtSecret: secret, warmBodies, serverSearch, afterSend: (ids) => void runSync(db, { full: true, accountIds: ids }).catch(() => {}) });
// Notify colleagues about mail that just arrived (not about old mail on first download).
setNewMailHook((accountId, mails) => void notifyNewMail(db, accountId, mails.filter((m) => Date.now() - new Date(m.date).getTime() < 86400_000)).catch(() => {}));
// Builds the search index in the background (all mail the first time after an update).
void indexPendingInBackground(db);
startSyncLoop(db, Number(process.env.SYNC_INTERVAL_MS ?? 60_000));
// Mails left "sending" by a restart go out again.
db.prepare("UPDATE outbox SET status = 'waiting' WHERE status = 'sending'").run();
setInterval(() => void (app as any).flushOutbox().catch(() => {}), 2000);
await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? "127.0.0.1" });
console.log("client-mail server pornit");
