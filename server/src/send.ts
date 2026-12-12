import nodemailer from "nodemailer";
import type { DB } from "./db.js";
import { decrypt } from "./crypto.js";
import type { AccountRow } from "./sync.js";

export async function sendMail(
  db: DB,
  accountId: number,
  mail: { to: string; cc?: string; subject: string; html?: string; text?: string; inReplyTo?: string }
) {
  const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(accountId) as AccountRow | undefined;
  if (!acc) throw new Error("account not found");
  const transport = nodemailer.createTransport({
    host: acc.smtp_host,
    port: acc.smtp_port,
    secure: acc.smtp_port === 465,
    auth: { user: acc.username, pass: decrypt(acc.password_enc) },
  });
  return transport.sendMail({
    from: acc.email,
    to: mail.to,
    cc: mail.cc,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    inReplyTo: mail.inReplyTo,
    references: mail.inReplyTo,
  });
}
