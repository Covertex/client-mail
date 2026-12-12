import crypto from "node:crypto";

// Mailbox passwords are stored encrypted with a key that lives only in the
// server's environment (MAIL_SECRET_KEY), never in the database.
function key(): Buffer {
  const k = process.env.MAIL_SECRET_KEY;
  if (!k) throw new Error("MAIL_SECRET_KEY is not set");
  return crypto.createHash("sha256").update(k).digest();
}

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}

export function decrypt(enc: string): string {
  const [iv, tag, data] = enc.split(".").map((s) => Buffer.from(s, "base64"));
  const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString("utf8");
}
