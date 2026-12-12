import nodemailer from "nodemailer";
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
    // On other ports the connection must switch to encryption (STARTTLS); never send the password in clear.
    requireTLS: acc.smtp_port !== 465,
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
  if (acc.smtp_host !== "smtp.gmail.com") {
    const sent = db.prepare("SELECT path FROM folders WHERE account_id = ? AND special_use = '\\Sent'").get(accountId) as { path: string } | undefined;
    if (sent) {
      const raw = await new Promise<Buffer>((resolve, reject) =>
        nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail({ ...message, messageId: info.messageId }, (err, r) =>
          err ? reject(err) : resolve(r!.message as Buffer)));
      const client = imapClient(acc);
      await client.connect();
      try { await client.append(sent.path, raw, ["\\Seen"]); } finally { await client.logout().catch(() => {}); }
    }
  }
  return info;
}
