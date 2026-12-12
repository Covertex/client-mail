import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import jwt from "@fastify/jwt";
import cors from "@fastify/cors";
import bcrypt from "bcryptjs";
import { z, ZodError } from "zod";
import type { DB } from "./db.js";
import { applyCutoffsForUser, claim, getClaim, type Claim, listMessages, markFolderRead, readCutoffs, setReadCutoff, markRead, markUnread, readers, release, setHidden, unreadCounts } from "./readstate.js";
import { loadBody, syncAccount, type AccountRow } from "./sync.js";
import { sendMail } from "./send.js";
import { encrypt } from "./crypto.js";
import { allowedAccounts, folderAccount, isAdmin, messageAccount } from "./access.js";
import { buildBody, inlineImages, parseSignature, quoteParts, signatureHtml, signatureSchema } from "./signature.js";
import { draftReply, getApiKey, setApiKey, splitNote, DRAFT_MODEL } from "./draft.js";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    user: { id: number; name: string };
  }
}

interface Opts {
  jwtSecret: string;
  loadBody?: typeof loadBody;
  sendMail?: typeof sendMail;
  syncAccount?: typeof syncAccount;
  draftReply?: typeof draftReply;
}

const claimView = (c: Claim | undefined, me: number) => (c ? { name: c.display_name, at: c.claimed_at, mine: c.user_id === me } : null);

export function buildApp(db: DB, opts: Opts) {
  // Bodies can carry the original mail's pictures, so allow larger requests.
  const app = Fastify({ logger: false, bodyLimit: 30 * 1024 * 1024 });
  const getBody = opts.loadBody ?? loadBody;
  const send = opts.sendMail ?? sendMail;
  const sync = opts.syncAccount ?? syncAccount;
  const draft = opts.draftReply ?? draftReply;
  app.register(cors, { origin: true });
  app.register(jwt, { secret: opts.jwtSecret, sign: { expiresIn: "30d" } });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: "Date invalide" });
    const code = (err as { statusCode?: number }).statusCode ?? 500;
    reply.code(code).send({ error: (err as Error).message });
  });

  app.post("/api/login", async (req, reply) => {
    const { username, password } = z.object({ username: z.string(), password: z.string() }).parse(req.body);
    const u = db.prepare("SELECT * FROM users WHERE username = ?").get(username.trim().toLowerCase()) as
      | { id: number; display_name: string; password_hash: string; is_admin: number }
      | undefined;
    if (!u || !bcrypt.compareSync(password, u.password_hash)) return reply.code(401).send({ error: "Date de autentificare greșite" });
    return { token: app.jwt.sign({ id: u.id, name: u.display_name }), name: u.display_name, isAdmin: !!u.is_admin };
  });

  const forbidden = (reply: FastifyReply) => reply.code(403).send({ error: "Nu aveți acces la acest cont de mail" });

  app.register(async (priv) => {
    priv.addHook("onRequest", async (req) => {
      await req.jwtVerify();
      // Deleted users lose access immediately, even with a valid token.
      if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(req.user.id)) throw Object.assign(new Error("Cont șters"), { statusCode: 401 });
    });

    const userSignature = (id: number) =>
      parseSignature((db.prepare("SELECT signature FROM users WHERE id = ?").get(id) as { signature: string | null }).signature);

    priv.get("/api/me", async (req) => ({ name: req.user.name, isAdmin: isAdmin(db, req.user.id), aiEnabled: !!getApiKey(db), signature: userSignature(req.user.id) }));

    // AI draft: returns text for the compose window. It never sends mail.
    priv.post("/api/draft", async (req, reply) => {
      const d = z.object({ accountId: z.number(), messageId: z.number().optional(), notes: z.string().min(1).max(5000) }).parse(req.body);
      const allowed = allowedAccounts(db, req.user.id);
      if (!allowed.has(d.accountId)) return forbidden(reply);
      const acc = db.prepare("SELECT name, email FROM accounts WHERE id = ?").get(d.accountId) as { name: string; email: string };
      let original;
      if (d.messageId !== undefined) {
        const mAcc = messageAccount(db, d.messageId);
        if (mAcc === undefined || !allowed.has(mAcc)) return forbidden(reply);
        const m = db.prepare("SELECT from_addr, subject, date FROM messages WHERE id = ?").get(d.messageId) as { from_addr: string; subject: string; date: string };
        const body = await getBody(db, d.messageId);
        const text = body?.text ?? (body?.html ?? "").replace(/<[^>]+>/g, " ");
        original = { from: m.from_addr, subject: m.subject, date: m.date, text };
      }
      return splitNote(await draft(db, { userName: req.user.name, fromAccount: acc, original, notes: d.notes }));
    });

    priv.get("/api/accounts", async (req) => {
      const allowed = allowedAccounts(db, req.user.id);
      const accounts = (db
        .prepare(
          `SELECT a.id, a.name, a.email, a.last_sync_at, a.last_error FROM accounts a
           LEFT JOIN user_account_order o ON o.account_id = a.id AND o.user_id = ?
           ORDER BY o.position IS NULL, o.position, a.name`
        )
        .all(req.user.id) as any[]).filter((a) => allowed.has(a.id));
      const folders = db.prepare("SELECT id, account_id, path, name, special_use FROM folders").all() as any[];
      const unread = new Map(unreadCounts(db, req.user.id).map((r) => [r.folder_id, r.unread]));
      return accounts.map((a) => ({
        ...a,
        folders: folders.filter((f) => f.account_id === a.id).map((f) => ({ ...f, unread: unread.get(f.id) ?? 0 })),
      }));
    });

    priv.get("/api/folders/:id/messages", async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const { before, limit, unread } = z.object({ before: z.string().optional(), limit: z.coerce.number().max(200).default(50), unread: z.coerce.number().default(0) }).parse(req.query);
      const acc = folderAccount(db, id);
      if (acc === undefined || !allowedAccounts(db, req.user.id).has(acc)) return forbidden(reply);
      return listMessages(db, req.user.id, id, limit, before, unread === 1);
    });

    priv.post("/api/folders/:id/read-all", async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const acc = folderAccount(db, id);
      if (acc === undefined || !allowedAccounts(db, req.user.id).has(acc)) return forbidden(reply);
      return { marked: markFolderRead(db, req.user.id, id) };
    });

    priv.get("/api/messages/:id", async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const acc = messageAccount(db, id);
      if (acc === undefined) return reply.code(404).send({ error: "Mesajul nu există" });
      if (!allowedAccounts(db, req.user.id).has(acc)) return forbidden(reply);
      const meta = db.prepare("SELECT id, folder_id, subject, from_addr, to_addr, date, has_attachments, message_id FROM messages WHERE id = ?").get(id);
      const body = await getBody(db, id);
      markRead(db, req.user.id, [id]);
      return { ...(meta as object), body, readBy: readers(db, id), claim: claimView(getClaim(db, id), req.user.id) };
    });

    priv.post("/api/messages/read", async (req) => {
      const { ids, read } = z.object({ ids: z.array(z.number()).max(1000), read: z.boolean() }).parse(req.body);
      const allowed = allowedAccounts(db, req.user.id);
      const ok = ids.filter((id) => {
        const acc = messageAccount(db, id);
        return acc !== undefined && allowed.has(acc);
      });
      (read ? markRead : markUnread)(db, req.user.id, ok);
      return { ok: true };
    });

    // "Mă ocup eu": take charge of a message, or let it go.
    priv.post("/api/messages/:id/claim", async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const { takeOver } = z.object({ takeOver: z.boolean().default(false) }).parse(req.body ?? {});
      const acc = messageAccount(db, id);
      if (acc === undefined || !allowedAccounts(db, req.user.id).has(acc)) return forbidden(reply);
      const r = claim(db, req.user.id, id, takeOver);
      if (!r.ok) return reply.code(409).send({ error: `Se ocupă deja ${r.claim!.display_name}`, claim: r.claim });
      return { claim: claimView(r.claim, req.user.id) };
    });

    priv.delete("/api/messages/:id/claim", async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const acc = messageAccount(db, id);
      if (acc === undefined || !allowedAccounts(db, req.user.id).has(acc)) return forbidden(reply);
      if (!release(db, req.user.id, id, isAdmin(db, req.user.id))) return reply.code(403).send({ error: "Doar cine l-a preluat (sau un administrator) îl poate elibera" });
      return { claim: null };
    });

    // Sidebar order of mailboxes, saved per colleague.
    priv.put("/api/me/account-order", async (req) => {
      const { ids } = z.object({ ids: z.array(z.number()).max(500) }).parse(req.body);
      const allowed = allowedAccounts(db, req.user.id);
      db.transaction(() => {
        db.prepare("DELETE FROM user_account_order WHERE user_id = ?").run(req.user.id);
        const ins = db.prepare("INSERT INTO user_account_order (user_id, account_id, position) VALUES (?, ?, ?)");
        ids.filter((id) => allowed.has(id)).forEach((id, i) => ins.run(req.user.id, id, i));
      })();
      return { ok: true };
    });

    // "Delete for me": hide (or restore) messages for this colleague only.
    priv.post("/api/messages/hide", async (req) => {
      const { ids, hidden } = z.object({ ids: z.array(z.number()).max(1000), hidden: z.boolean() }).parse(req.body);
      const allowed = allowedAccounts(db, req.user.id);
      setHidden(db, req.user.id, ids.filter((id) => {
        const acc = messageAccount(db, id);
        return acc !== undefined && allowed.has(acc);
      }), hidden);
      return { ok: true };
    });

    const loadQuote = async (messageId: number, kind: "reply" | "forward") => {
      const orig = db.prepare("SELECT from_addr, to_addr, date, subject FROM messages WHERE id = ?").get(messageId) as { from_addr: string; to_addr: string; date: string; subject: string };
      const body = await getBody(db, messageId);
      return { kind, from: orig.from_addr, to: orig.to_addr, date: orig.date, subject: orig.subject, html: body?.html ?? null, text: body?.text ?? null };
    };

    // Starting a reply or forward: the signature and the original mail, as HTML that
    // goes into the one editable body (the colleague may cut parts of the original).
    priv.post("/api/compose/start", async (req, reply) => {
      const d = z.object({ quote: z.object({ messageId: z.number(), kind: z.enum(["reply", "forward"]) }).optional() }).parse(req.body ?? {});
      let quoteHtml: string | null = null;
      if (d.quote) {
        const qAcc = messageAccount(db, d.quote.messageId);
        if (qAcc === undefined || !allowedAccounts(db, req.user.id).has(qAcc)) return forbidden(reply);
        quoteHtml = quoteParts(await loadQuote(d.quote.messageId, d.quote.kind)).html;
      }
      const sig = userSignature(req.user.id);
      return { signatureHtml: sig ? signatureHtml(sig, sig.logo || undefined) : null, quoteHtml };
    });

    priv.post("/api/send", async (req, reply) => {
      const m = z
        .object({
          accountId: z.number(), to: z.string().min(3), cc: z.string().optional(), subject: z.string(),
          text: z.string().default(""), html: z.string().max(25_000_000).optional(), inReplyTo: z.string().optional(),
          withSignature: z.boolean().default(true),
          quote: z.object({ messageId: z.number(), kind: z.enum(["reply", "forward"]) }).optional(),
        })
        .parse(req.body);
      const allowed = allowedAccounts(db, req.user.id);
      if (!allowed.has(m.accountId)) return forbidden(reply);
      let quote = null;
      if (m.quote) {
        const qAcc = messageAccount(db, m.quote.messageId);
        if (qAcc === undefined || !allowed.has(qAcc)) return forbidden(reply);
        quote = await loadQuote(m.quote.messageId, m.quote.kind);
      }
      const built = buildBody({ text: m.text, html: m.html }, m.withSignature ? userSignature(req.user.id) : null, quote);
      const inl = inlineImages(built.html);
      const body = { ...built, html: inl.html, attachments: [...built.attachments, ...inl.attachments] };
      const info = await send(db, m.accountId, { to: m.to, cc: m.cc, subject: m.subject, inReplyTo: m.inReplyTo, ...body });
      return { ok: true, messageId: info.messageId };
    });

    // ---- Administration: mailboxes, users and who sees what. Admins only. ----
    priv.register(async (adm) => {
      adm.addHook("onRequest", async (req: FastifyRequest) => {
        if (!isAdmin(db, req.user.id)) throw Object.assign(new Error("Doar administratorul are acces"), { statusCode: 403 });
      });

      adm.get("/api/admin/ai", async () => {
        const key = getApiKey(db);
        return { configured: !!key, keyHint: key ? `…${key.slice(-4)}` : null, model: DRAFT_MODEL };
      });
      adm.put("/api/admin/ai", async (req) => {
        const { apiKey } = z.object({ apiKey: z.string().nullable() }).parse(req.body);
        setApiKey(db, apiKey?.trim() || null);
        return { ok: true };
      });

      adm.get("/api/admin/overview", async () => ({
        accounts: db.prepare("SELECT id, name, email, imap_host, imap_port, smtp_host, smtp_port, username, last_sync_at, last_error FROM accounts ORDER BY name").all(),
        users: (db.prepare("SELECT id, username, display_name, is_admin, signature FROM users ORDER BY display_name").all() as any[]).map((u) => ({
          ...u,
          is_admin: !!u.is_admin,
          signature: parseSignature(u.signature),
          accountIds: (db.prepare("SELECT account_id FROM user_accounts WHERE user_id = ?").all(u.id) as { account_id: number }[]).map((r) => r.account_id),
        })),
      }));

      const accountBody = z.object({
        name: z.string().min(1),
        email: z.string().email(),
        imap_host: z.string().min(1),
        imap_port: z.number().default(993),
        smtp_host: z.string().min(1),
        smtp_port: z.number().default(465),
        username: z.string().optional(),
        password: z.string().optional(),
      });

      adm.post("/api/admin/accounts", async (req) => {
        const a = accountBody.extend({ password: z.string().min(1) }).parse(req.body);
        const r = db
          .prepare("INSERT INTO accounts (name, email, imap_host, imap_port, smtp_host, smtp_port, username, password_enc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(a.name, a.email, a.imap_host, a.imap_port, a.smtp_host, a.smtp_port, a.username || a.email, encrypt(a.password));
        const row = db.prepare("SELECT * FROM accounts WHERE id = ?").get(r.lastInsertRowid) as AccountRow;
        void sync(db, row).catch(() => {});
        return { id: Number(r.lastInsertRowid) };
      });

      adm.put("/api/admin/accounts/:id", async (req) => {
        const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
        const a = accountBody.parse(req.body);
        db.prepare("UPDATE accounts SET name = ?, email = ?, imap_host = ?, imap_port = ?, smtp_host = ?, smtp_port = ?, username = ? WHERE id = ?")
          .run(a.name, a.email, a.imap_host, a.imap_port, a.smtp_host, a.smtp_port, a.username || a.email, id);
        if (a.password) db.prepare("UPDATE accounts SET password_enc = ? WHERE id = ?").run(encrypt(a.password), id);
        return { ok: true };
      });

      adm.delete("/api/admin/accounts/:id", async (req) => {
        const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
        db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
        return { ok: true };
      });

      const userBody = z.object({
        username: z.string().min(2).transform((s) => s.trim().toLowerCase()),
        display_name: z.string().min(1),
        password: z.string().optional(),
        is_admin: z.boolean().default(false),
        accountIds: z.array(z.number()).default([]),
        signature: signatureSchema.nullable().optional(),
      });
      const setAccess = (userId: number, ids: number[], isAdminUser: boolean) => {
        const before = new Set((db.prepare("SELECT account_id FROM user_accounts WHERE user_id = ?").all(userId) as { account_id: number }[]).map((r) => r.account_id));
        db.prepare("DELETE FROM user_accounts WHERE user_id = ?").run(userId);
        const ins = db.prepare("INSERT OR IGNORE INTO user_accounts (user_id, account_id) SELECT ?, id FROM accounts WHERE id = ?");
        ids.forEach((a) => ins.run(userId, a));
        // Mailboxes this colleague sees for the first time start with old mail read.
        const visible = isAdminUser ? (db.prepare("SELECT id FROM accounts").all() as { id: number }[]).map((r) => r.id) : ids;
        applyCutoffsForUser(db, userId, visible.filter((a) => !before.has(a)));
      };

      adm.get("/api/admin/read-before", async () => readCutoffs(db));
      adm.post("/api/admin/read-before", async (req) => {
        const d = z.object({ before: z.string().datetime(), accountIds: z.array(z.number()).min(1) }).parse(req.body);
        const ids = (db.prepare("SELECT id FROM accounts").all() as { id: number }[]).map((r) => r.id).filter((id) => d.accountIds.includes(id));
        return { marked: setReadCutoff(db, ids, new Date(d.before).toISOString()) };
      });

      adm.post("/api/admin/users", async (req, reply) => {
        const u = userBody.extend({ password: z.string().min(6) }).parse(req.body);
        if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(u.username)) return reply.code(409).send({ error: "Utilizatorul există deja" });
        const id = db.transaction(() => {
          const r = db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin, signature) VALUES (?, ?, ?, ?, ?)")
            .run(u.username, u.display_name, bcrypt.hashSync(u.password, 10), u.is_admin ? 1 : 0, u.signature ? JSON.stringify(u.signature) : null);
          setAccess(Number(r.lastInsertRowid), u.accountIds, u.is_admin);
          return Number(r.lastInsertRowid);
        })();
        return { id };
      });

      adm.put("/api/admin/users/:id", async (req, reply) => {
        const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
        const u = userBody.parse(req.body);
        if (id === req.user.id && !u.is_admin) return reply.code(400).send({ error: "Nu vă puteți scoate singur drepturile de administrator" });
        db.transaction(() => {
          db.prepare("UPDATE users SET username = ?, display_name = ?, is_admin = ? WHERE id = ?").run(u.username, u.display_name, u.is_admin ? 1 : 0, id);
          if (u.password) db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(bcrypt.hashSync(u.password, 10), id);
          if (u.signature !== undefined) db.prepare("UPDATE users SET signature = ? WHERE id = ?").run(u.signature ? JSON.stringify(u.signature) : null, id);
          setAccess(id, u.accountIds, u.is_admin);
        })();
        return { ok: true };
      });

      adm.delete("/api/admin/users/:id", async (req, reply) => {
        const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
        if (id === req.user.id) return reply.code(400).send({ error: "Nu vă puteți șterge propriul cont" });
        db.prepare("DELETE FROM users WHERE id = ?").run(id);
        return { ok: true };
      });
    });
  });

  return app;
}
