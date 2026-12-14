import nodemailer, { type SendMailOptions } from "nodemailer";
import type { DB } from "./db.js";
import { decrypt } from "./crypto.js";
import { imapClient, type AccountRow } from "./sync.js";

export async function sendMail(
  db: DB,
  accountId: number,
  mail: { to: string; cc?: string; subject: string; html?: string; text?: string; inReplyTo?: string; attachments?: { filename: string; content: Buffer; contentType: string; cid?: string }[] }
) {
  const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(accountId) as AccountRow | undefined;
  if (!acc) throw new Error("account not found");
  const transport = nodemailer.createTransport({
    host: acc.smtp_host,
    port: acc.smtp_port,
    secure: acc.smtp_port === 465,
    auth: { user: acc.username, pass: decrypt(acc.password_enc) },
  });
  const message = {
    from: acc.email,
    to: mail.to,
    cc: mail.cc,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    inReplyTo: mail.inReplyTo,
    references: mail.inReplyTo,
    attachments: mail.attachments,
  };
  const info = await transport.sendMail(message);
  // Gmail saves sent mail by itself; cPanel servers (Cyberfolk) don't, so we copy it to Sent.
  // The mail has already left at this point: a failed copy is logged, never reported as a
  // failed send (that would make the colleague send it twice).
  if (acc.smtp_host !== "smtp.gmail.com") {
    try { await copyToSent(db, acc, { ...message, messageId: info.messageId }); }
    catch (e) { console.error(`[send] ${acc.email}: copy to Sent failed:`, e); }
  }
  return info;
}

// The account's Sent folder: by its special-use flag, else by its usual names.
export function sentFolder(db: DB, accountId: number) {
  const rows = db.prepare("SELECT path, special_use FROM folders WHERE account_id = ?").all(accountId) as { path: string; special_use: string | null }[];
  return rows.find((f) => f.special_use === "\\Sent")?.path
    ?? rows.find((f) => /^(inbox[./])?(sent|sent items|sent messages|trimise)$/i.test(f.path))?.path;
}

async function copyToSent(db: DB, acc: AccountRow, message: SendMailOptions) {
  const path = sentFolder(db, acc.id);
  if (!path) throw new Error("no Sent folder");
  const raw = await new Promise<Buffer>((resolve, reject) =>
    nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail(message, (err, r) =>
      err ? reject(err) : resolve(r!.message as Buffer)));
  const client = imapClient(acc);
  await client.connect();
  try { await client.append(path, raw, ["\\Seen"]); } finally { await client.logout().catch(() => {}); }
}
