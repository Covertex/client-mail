import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cors from "@fastify/cors";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { DB } from "./db.js";
import { listMessages, markRead, markUnread, readers, unreadCounts } from "./readstate.js";
import { loadBody } from "./sync.js";
import { sendMail } from "./send.js";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    user: { id: number; name: string };
  }
}

export function buildApp(db: DB, opts: { jwtSecret: string; loadBody?: typeof loadBody; sendMail?: typeof sendMail }) {
  const app = Fastify({ logger: false });
  const getBody = opts.loadBody ?? loadBody;
  const send = opts.sendMail ?? sendMail;
  app.register(cors, { origin: true });
  app.register(jwt, { secret: opts.jwtSecret, sign: { expiresIn: "30d" } });

  app.post("/api/login", async (req, reply) => {
    const { username, password } = z.object({ username: z.string(), password: z.string() }).parse(req.body);
    const u = db.prepare("SELECT * FROM users WHERE username = ?").get(username) as
      | { id: number; display_name: string; password_hash: string }
      | undefined;
    if (!u || !bcrypt.compareSync(password, u.password_hash)) return reply.code(401).send({ error: "Date de autentificare greșite" });
    return { token: app.jwt.sign({ id: u.id, name: u.display_name }), name: u.display_name };
  });

  app.register(async (priv) => {
    priv.addHook("onRequest", async (req) => {
      await req.jwtVerify();
    });

    priv.get("/api/accounts", async (req) => {
      const accounts = db.prepare("SELECT id, name, email, last_sync_at, last_error FROM accounts ORDER BY name").all() as any[];
      const folders = db.prepare("SELECT id, account_id, path, name, special_use FROM folders").all() as any[];
      const unread = new Map(unreadCounts(db, req.user.id).map((r) => [r.folder_id, r.unread]));
      return accounts.map((a) => ({
        ...a,
        folders: folders
          .filter((f) => f.account_id === a.id)
          .map((f) => ({ ...f, unread: unread.get(f.id) ?? 0 })),
      }));
    });

    priv.get("/api/folders/:id/messages", async (req) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const { before, limit } = z.object({ before: z.string().optional(), limit: z.coerce.number().max(200).default(50) }).parse(req.query);
      return listMessages(db, req.user.id, id, limit, before);
    });

    priv.get("/api/messages/:id", async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const meta = db.prepare("SELECT id, folder_id, subject, from_addr, to_addr, date, has_attachments, message_id FROM messages WHERE id = ?").get(id);
      if (!meta) return reply.code(404).send({ error: "not found" });
      const body = await getBody(db, id);
      markRead(db, req.user.id, [id]);
      return { ...meta, body, readBy: readers(db, id) };
    });

    priv.post("/api/messages/read", async (req) => {
      const { ids, read } = z.object({ ids: z.array(z.number()).max(1000), read: z.boolean() }).parse(req.body);
      (read ? markRead : markUnread)(db, req.user.id, ids);
      return { ok: true };
    });

    priv.post("/api/send", async (req) => {
      const m = z
        .object({ accountId: z.number(), to: z.string().min(3), cc: z.string().optional(), subject: z.string(), html: z.string().optional(), text: z.string().optional(), inReplyTo: z.string().optional() })
        .parse(req.body);
      const info = await send(db, m.accountId, m);
      return { ok: true, messageId: info.messageId };
    });
  });

  return app;
}
