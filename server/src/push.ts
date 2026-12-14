import webpush from "web-push";
import type { DB } from "./db.js";
import { allowedAccounts } from "./access.js";
import { ignoredSenders, senderAddress } from "./readstate.js";

// Notifications for new mail on PC and phone (Web Push). The keys are created once
// and kept in the database.
export function vapidKeys(db: DB) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'vapid'").get() as { value: string } | undefined;
  if (row) return JSON.parse(row.value) as { publicKey: string; privateKey: string };
  const keys = webpush.generateVAPIDKeys();
  db.prepare("INSERT INTO settings (key, value) VALUES ('vapid', ?)").run(JSON.stringify(keys));
  return keys;
}

export function saveSubscription(db: DB, userId: number, sub: { endpoint: string; keys: { p256dh: string; auth: string } }) {
  db.prepare("INSERT INTO push_subs (endpoint, user_id, keys) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys = excluded.keys")
    .run(sub.endpoint, userId, JSON.stringify(sub.keys));
}

// Tell every colleague who can see this mailbox, except for mail they've snoozed or hidden.
export async function notifyNewMail(db: DB, accountId: number, mails: { from: string; subject: string }[], send = webpush.sendNotification) {
  if (!mails.length) return;
  const keys = vapidKeys(db);
  const acc = db.prepare("SELECT name FROM accounts WHERE id = ?").get(accountId) as { name: string } | undefined;
  const subs = db.prepare("SELECT endpoint, user_id, keys FROM push_subs").all() as { endpoint: string; user_id: number; keys: string }[];
  const name = (a: string) => a.replace(/<.*>/, "").replace(/"/g, "").trim() || a;
  const payloadFor = (list: typeof mails) => JSON.stringify(list.length === 1
    ? { title: `${name(list[0].from)} · ${acc?.name ?? ""}`, body: list[0].subject || "(fără subiect)", tag: `acc${accountId}` }
    : { title: `${list.length} mailuri noi · ${acc?.name ?? ""}`, body: list.slice(0, 3).map((m) => `${name(m.from)}: ${m.subject}`).join("\n"), tag: `acc${accountId}` });
  for (const s of subs) {
    if (!allowedAccounts(db, s.user_id).has(accountId)) continue;
    // Nothing for senders this colleague marked "Nu mă interesează".
    const ignored = new Set(ignoredSenders(db, s.user_id));
    const mine = mails.filter((m) => !ignored.has(senderAddress(m.from)));
    if (!mine.length) continue;
    const payload = payloadFor(mine);
    try {
      await send({ endpoint: s.endpoint, keys: JSON.parse(s.keys) }, payload, { vapidDetails: { subject: "mailto:noreply@localhost", ...keys }, TTL: 3600 });
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) db.prepare("DELETE FROM push_subs WHERE endpoint = ?").run(s.endpoint); // browser unsubscribed
    }
  }
}
