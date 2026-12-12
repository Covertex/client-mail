import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import jwt from "@fastify/jwt";
import bcrypt from "bcryptjs";
import { z, ZodError } from "zod";
import type { DB } from "./db.js";
import { applyCutoffsForUser, queryMessages, saveCategories, setMarks, userCategories, claim, getClaim, type Claim, listMessages, markFolderRead, readCutoffs, setReadCutoff, markRead, markUnread, readers, release, setHidden, unreadCounts } from "./readstate.js";
import { createFolder, loadAttachments, loadBody, moveMessages, syncAccount, type AccountRow } from "./sync.js";
import { saveSubscription, vapidKeys } from "./push.js";
import { sendMail } from "./send.js";
import { encrypt } from "./crypto.js";
import { allowedAccounts, folderAccount, isAdmin, messageAccount } from "./access.js";
import { buildBody, combineSignature, companySchema, inlineImages, parseCompany, parseSignature, quoteParts, signatureHtml, signatureSchema } from "./signature.js";
import { FailureLimiter, RateLimiter, isPushEndpoint } from "./limits.js";
import { draftReply, getApiKey, setApiKey, splitNote, DRAFT_MODEL } from "./draft.js";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    user: { id: number; name: string; v?: number };
  }
}

interface Opts {
  jwtSecret: string;
  loadBody?: typeof loadBody;
  loadAttachments?: typeof loadAttachments;
  undoSeconds?: number;
  moveMessages?: typeof moveMessages;
  createFolder?: typeof createFolder;
  sendMail?: typeof sendMail;
  syncAccount?: typeof syncAccount;
  draftReply?: typeof draftReply;
  /** Origins allowed to call the API from another site (none by default: the app is served from the same address). */
  corsOrigins?: string[];
}

// Same cost for a wrong user name as for a wrong password, so names can't be guessed by timing.
const DUMMY_HASH = bcrypt.hashSync("nu-exista-acest-utilizator", 12);
export const BCRYPT_ROUNDS = 12;

const claimView = (c: Claim | undefined, me: number) => (c ? { name: c.display_name, at: c.claimed_at, mine: c.user_id === me } : null);

export function buildApp(db: DB, opts: Opts) {
  // Bodies can carry the original mail's pictures, so allow larger requests.
  // trustProxy: requests come through Caddy on the same machine, which passes on the real address.
  const app = Fastify({ logger: false, bodyLimit: 30 * 1024 * 1024, trustProxy: "127.0.0.1" });
  const getBody = opts.loadBody ?? loadBody;
  const getAttachments = opts.loadAttachments ?? loadAttachments;
  const move = opts.moveMessages ?? moveMessages;
  const mkFolder = opts.createFolder ?? createFolder;
  const send = opts.sendMail ?? sendMail;
  const sync = opts.syncAccount ?? syncAccount;
  const draft = opts.draftReply ?? draftReply;
  const outboxRunner = { flush: async () => {} };
  if (opts.corsOrigins?.length) {
    app.addHook("onRequest", async (req, reply) => {
      const o = req.headers.origin;
      if (o && opts.corsOrigins!.includes(o)) reply.header("access-control-allow-origin", o).header("vary", "origin")
        .header("access-control-allow-headers", "authorization, content-type").header("access-control-allow-methods", "GET, POST, PUT, DELETE");
      if (req.method === "OPTIONS") return reply.code(204).send();
    });
  }
  // API answers are never cached by browsers or proxies, and are not shown inside other sites.
  app.addHook("onSend", async (_req, reply) => {
    if (!reply.hasHeader("cache-control")) reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff").header("x-frame-options", "DENY");
  });
  app.register(jwt, { secret: opts.jwtSecret, sign: { expiresIn: "30d" } });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: "Date invalide" });
    const code = (err as { statusCode?: number }).statusCode ?? 500;
    // Unexpected errors go to the server log; the browser gets a plain message without internals.
    if (code >= 500) { console.error(err); return reply.code(code).send({ error: "Eroare pe server. Încercați din nou." }); }
    reply.code(code).send({ error: (err as Error).message });
  });

  // 8 wrong passwords for one user name, or 30 from one address, lock further tries for 15 minutes.
  const byName = new FailureLimiter(8, 15 * 60_000);
  const byIp = new FailureLimiter(30, 15 * 60_000);

  // Company logo for the login page and the top bar: the logo of the first mail account
  // that has one in its signature. Public (the login page shows it), image only.
  app.get("/api/brand/logo", async (_req, reply) => {
    for (const r of db.prepare("SELECT signature FROM accounts WHERE signature IS NOT NULL ORDER BY id").all() as { signature: string }[]) {
      const m = parseCompany(r.signature)?.logo.match(/^data:(image\/(png|jpeg|gif));base64,(.+)$/);
      if (m) return reply.header("cache-control", "public, max-age=3600").type(m[1]).send(Buffer.from(m[3], "base64"));
    }
    return reply.code(404).send({ error: "Fără logo" });
  });

  app.post("/api/login", async (req, reply) => {
    const { username, password } = z.object({ username: z.string().max(100), password: z.string().max(200) }).parse(req.body);
    const name = username.trim().toLowerCase();
    if (byName.blocked(name) || byIp.blocked(req.ip))
      return reply.code(429).send({ error: "Prea multe încercări greșite. Încercați din nou peste 15 minute." });
    const u = db.prepare("SELECT * FROM users WHERE username = ?").get(name) as
      | { id: number; display_name: string; password_hash: string; is_admin: number; token_version: number }
      | undefined;
    const ok = await bcrypt.compare(password, u?.password_hash ?? DUMMY_HASH);
    if (!u || !ok) {
      byName.fail(name); byIp.fail(req.ip);
      // One line per failure, read by fail2ban on the server (the name is cleaned so it can't fake a line).
      console.warn(`login esuat: utilizator="${name.slice(0, 40).replace(/[^a-z0-9._@-]/g, "?")}" ip=${req.ip}`);
      return reply.code(401).send({ error: "Date de autentificare greșite" });
    }
    byName.reset(name);
    return { token: app.jwt.sign({ id: u.id, name: u.display_name, v: u.token_version }), name: u.display_name, isAdmin: !!u.is_admin };
  });

  const forbidden = (reply: FastifyReply) => reply.code(403).send({ error: "Nu aveți acces la acest cont de mail" });

  app.register(async (priv) => {
    priv.addHook("onRequest", async (req) => {
      await req.jwtVerify();
      // Deleted users lose access immediately, even with a valid token, and so do
      // logins made before the last password change.
      const u = db.prepare("SELECT token_version FROM users WHERE id = ?").get(req.user.id) as { token_version: number } | undefined;
      if (!u) throw Object.assign(new Error("Cont șters"), { statusCode: 401 });
      if ((req.user.v ?? 0) !== u.token_version) throw Object.assign(new Error("Sesiune expirată. Intrați din nou."), { statusCode: 401 });
    });

    const userSignature = (id: number) =>
      parseSignature((db.prepare("SELECT signature FROM users WHERE id = ?").get(id) as { signature: string | null }).signature);
    const accountCompany = (accountId: number) =>
      parseCompany((db.prepare("SELECT signature FROM accounts WHERE id = ?").get(accountId) as { signature: string | null } | undefined)?.signature ?? null);
    const fullSignature = (userId: number, accountId?: number) =>
      combineSignature(userSignature(userId), accountId !== undefined ? accountCompany(accountId) : null);

    priv.get("/api/me", async (req) => ({ name: req.user.name, isAdmin: isAdmin(db, req.user.id), aiEnabled: !!getApiKey(db), signature: userSignature(req.user.id) }));

    // AI draft: returns text for the compose window. It never sends mail.
    const aiLimit = new RateLimiter(60, 60 * 60_000);
    priv.post("/api/draft", async (req, reply) => {
      if (!aiLimit.take(String(req.user.id))) return reply.code(429).send({ error: "Prea multe ciorne într-o oră. Încercați puțin mai târziu." });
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
      const folders = db.prepare("SELECT id, account_id, path, name, special_use, delimiter FROM folders").all() as any[];
      const hiddenF = new Set((db.prepare("SELECT folder_id FROM hidden_folders WHERE user_id = ?").all(req.user.id) as { folder_id: number }[]).map((r) => r.folder_id));
      const unread = new Map(unreadCounts(db, req.user.id).map((r) => [r.folder_id, r.unread]));
      return accounts.map((a) => ({
        ...a,
        folders: folders.filter((f) => f.account_id === a.id).map((f) => ({ ...f, unread: unread.get(f.id) ?? 0, hidden: hiddenF.has(f.id) })),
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

    // Address book built from the mail the colleague can see: who wrote to us and
    // whom we wrote to, most frequent first. Used for autocomplete in Către/Cc.
    priv.get("/api/contacts", async (req) => {
      const { q } = z.object({ q: z.string().max(100).default("") }).parse(req.query);
      const ids = [...allowedAccounts(db, req.user.id)];
      if (!ids.length) return [];
      const like = `%${q.replace(/[%_]/g, "")}%`;
      const rows = db.prepare(
        `SELECT m.from_addr AS a, m.to_addr AS b FROM messages m JOIN folders f ON f.id = m.folder_id
         WHERE f.account_id IN (${ids.map(() => "?").join(",")}) AND (m.from_addr LIKE ? OR m.to_addr LIKE ?)
         ORDER BY m.date DESC LIMIT 3000`
      ).all(...ids, like, like) as { a: string | null; b: string | null }[];
      const own = new Set((db.prepare("SELECT email FROM accounts").all() as { email: string }[]).map((r) => r.email.toLowerCase()));
      const found = new Map<string, { name: string; email: string; n: number }>();
      const ql = q.toLowerCase();
      for (const r of rows)
        for (const part of `${r.a ?? ""},${r.b ?? ""}`.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
          const m = part.trim().match(/^"?([^"<]*?)"?\s*<([^>]+)>$/) ?? part.trim().match(/^()([^\s<>]+@[^\s<>]+)$/);
          if (!m) continue;
          const email = m[2].trim().toLowerCase();
          const name = m[1].trim();
          if (own.has(email) || /no-?reply|mailer-daemon/.test(email)) continue;
          if (ql && !email.includes(ql) && !name.toLowerCase().includes(ql)) continue;
          const c = found.get(email) ?? { name, email, n: 0 };
          c.n++; if (!c.name && name) c.name = name;
          found.set(email, c);
        }
      return [...found.values()].sort((x, y) => y.n - x.n).slice(0, 10).map(({ name, email }) => ({ name, email }));
    });

    // Advanced search across the mailboxes the colleague can see. Also serves the
    // personal views: flagged, snoozed ("Amânate") and one category.
    priv.get("/api/search", async (req) => {
      const f = z.object({
        q: z.string().max(200).default(""), from: z.string().max(200).default(""),
        after: z.string().max(30).default(""), before: z.string().max(30).default(""),
        attachments: z.coerce.number().default(0), accountId: z.coerce.number().optional(), unread: z.coerce.number().default(0),
        flagged: z.coerce.number().default(0), snoozed: z.coerce.number().default(0), category: z.string().max(60).default(""),
      }).parse(req.query);
      let ids = [...allowedAccounts(db, req.user.id)];
      if (f.accountId !== undefined) ids = ids.filter((i) => i === f.accountId);
      if (!ids.length) return [];
      const where = [`f.account_id IN (${ids.join(",")})`];
      const params: Record<string, unknown> = {};
      f.q.split(/\s+/).filter(Boolean).slice(0, 10).forEach((w, i) => {
        where.push(`(m.subject LIKE @w${i} OR m.from_addr LIKE @w${i} OR m.to_addr LIKE @w${i} OR m.snippet LIKE @w${i} OR m.body_text LIKE @w${i})`);
        params[`w${i}`] = `%${w}%`;
      });
      if (f.from) { where.push("m.from_addr LIKE @from"); params.from = `%${f.from}%`; }
      if (f.after) { where.push("m.date >= @after"); params.after = new Date(f.after).toISOString(); }
      if (f.before) { where.push("m.date < @before"); params.before = new Date(new Date(f.before).getTime() + 86400000).toISOString(); }
      if (f.attachments) where.push("m.has_attachments = 1");
      if (f.unread) where.push("r.message_id IS NULL");
      if (f.flagged) where.push("um.flagged = 1");
      if (f.category) { where.push("(',' || um.categories || ',') LIKE @cat"); params.cat = `%,${f.category.replace(/[%_,]/g, "")},%`; }
      return queryMessages(db, req.user.id, where, params, 200, { snoozed: !!f.snoozed });
    });

    // Move to a folder / new folder: these change the real mailbox, for everyone.
    priv.post("/api/messages/move", async (req, reply) => {
      const m = z.object({ ids: z.array(z.number()).min(1).max(1000), folderId: z.number() }).parse(req.body);
      const allowed = allowedAccounts(db, req.user.id);
      const target = folderAccount(db, m.folderId);
      if (target === undefined || !allowed.has(target)) return forbidden(reply);
      const ids = m.ids.filter((id) => messageAccount(db, id) === target);
      if (!ids.length) return reply.code(400).send({ error: "Mailurile se pot muta doar în dosare ale aceluiași cont" });
      return { moved: await move(db, ids, m.folderId) };
    });
    priv.post("/api/accounts/:id/folders", async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const { name } = z.object({ name: z.string().trim().min(1).max(100).regex(/^[^\/*%"]+$/, "Nume de dosar nepermis") }).parse(req.body);
      if (!allowedAccounts(db, req.user.id).has(id)) return forbidden(reply);
      return mkFolder(db, id, name);
    });

    // Reply templates, shared by the team.
    priv.get("/api/templates", async () => db.prepare("SELECT t.id, t.name, t.html, u.display_name AS author FROM templates t LEFT JOIN users u ON u.id = t.created_by ORDER BY t.name").all());
    priv.post("/api/templates", async (req) => {
      const t = z.object({ name: z.string().trim().min(1).max(100), html: z.string().max(200_000) }).parse(req.body);
      return { id: Number(db.prepare("INSERT INTO templates (name, html, created_by) VALUES (?, ?, ?)").run(t.name, t.html, req.user.id).lastInsertRowid) };
    });
    priv.delete("/api/templates/:id", async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const t = db.prepare("SELECT created_by FROM templates WHERE id = ?").get(id) as { created_by: number | null } | undefined;
      if (!t) return { ok: true };
      if (t.created_by !== req.user.id && !isAdmin(db, req.user.id)) return reply.code(403).send({ error: "Doar autorul sau un administrator poate șterge șablonul" });
      db.prepare("DELETE FROM templates WHERE id = ?").run(id);
      return { ok: true };
    });

    // New-mail notifications on this device.
    priv.get("/api/push/key", async () => ({ publicKey: vapidKeys(db).publicKey }));
    priv.post("/api/push/subscribe", async (req, reply) => {
      const sub = z.object({ endpoint: z.string().url().max(2000), keys: z.object({ p256dh: z.string().max(500), auth: z.string().max(500) }) }).parse(req.body);
      if (!isPushEndpoint(sub.endpoint)) return reply.code(400).send({ error: "Adresă de notificări nepermisă" });
      saveSubscription(db, req.user.id, sub);
      return { ok: true };
    });
    priv.post("/api/push/unsubscribe", async (req) => {
      const { endpoint } = z.object({ endpoint: z.string().max(2000) }).parse(req.body);
      db.prepare("DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?").run(endpoint, req.user.id);
      return { ok: true };
    });

    // Flag, categories and "amintește-mi": personal, colleagues don't see them.
    priv.post("/api/messages/marks", async (req) => {
      const m = z.object({
        ids: z.array(z.number()).min(1).max(1000), flagged: z.boolean().optional(),
        categories: z.array(z.string().min(1).max(60)).max(20).optional(), remindAt: z.string().datetime().nullable().optional(),
      }).parse(req.body);
      const allowed = allowedAccounts(db, req.user.id);
      setMarks(db, req.user.id, m.ids.filter((id) => { const a = messageAccount(db, id); return a !== undefined && allowed.has(a); }), m);
      return { ok: true };
    });
    priv.get("/api/me/categories", async (req) => userCategories(db, req.user.id));
    priv.put("/api/me/categories", async (req) => {
      const list = z.array(z.object({ name: z.string().min(1).max(60), color: z.string().regex(/^#[0-9a-fA-F]{6}$/) })).max(30).parse(req.body);
      saveCategories(db, req.user.id, list);
      return { ok: true };
    });

    // Download one attachment of a received mail.
    priv.get("/api/messages/:id/attachments/:index", async (req, reply) => {
      const { id, index } = z.object({ id: z.coerce.number(), index: z.coerce.number() }).parse(req.params);
      const acc = messageAccount(db, id);
      if (acc === undefined || !allowedAccounts(db, req.user.id).has(acc)) return forbidden(reply);
      const [a] = await getAttachments(db, id, [index]);
      if (!a) return reply.code(404).send({ error: "Atașamentul nu există" });
      return reply
        .header("content-type", a.contentType || "application/octet-stream")
        .header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(a.filename)}`)
        // Even if opened directly, a downloaded file can never run as part of the app.
        .header("content-security-policy", "sandbox; default-src 'none'")
        .send(a.content);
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

    // Folders a colleague hides from their own sidebar (others still see them).
    priv.put("/api/me/hidden-folders", async (req) => {
      const { folderId, hidden } = z.object({ folderId: z.number(), hidden: z.boolean() }).parse(req.body);
      if (hidden) db.prepare("INSERT OR IGNORE INTO hidden_folders (user_id, folder_id) VALUES (?, ?)").run(req.user.id, folderId);
      else db.prepare("DELETE FROM hidden_folders WHERE user_id = ? AND folder_id = ?").run(req.user.id, folderId);
      return { ok: true };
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
      const d = z.object({ quote: z.object({ messageId: z.number(), kind: z.enum(["reply", "forward"]) }).optional(), accountId: z.number().optional() }).parse(req.body ?? {});
      if (d.accountId !== undefined && !allowedAccounts(db, req.user.id).has(d.accountId)) return forbidden(reply);
      let quoteHtml: string | null = null;
      if (d.quote) {
        const qAcc = messageAccount(db, d.quote.messageId);
        if (qAcc === undefined || !allowedAccounts(db, req.user.id).has(qAcc)) return forbidden(reply);
        quoteHtml = quoteParts(await loadQuote(d.quote.messageId, d.quote.kind)).html;
      }
      const sig = fullSignature(req.user.id, d.accountId);
      return { signatureHtml: sig ? signatureHtml(sig, sig.logo || undefined) : null, quoteHtml };
    });

    const sendSchema = z.object({
      accountId: z.number(), to: z.string().min(3), cc: z.string().optional(), subject: z.string(),
      text: z.string().default(""), html: z.string().max(25_000_000).optional(), inReplyTo: z.string().optional(),
      withSignature: z.boolean().default(true),
      quote: z.object({ messageId: z.number(), kind: z.enum(["reply", "forward"]) }).optional(),
      // Files added by the colleague (base64), and attachments kept from a forwarded mail.
      attachments: z.array(z.object({ filename: z.string().min(1).max(255), contentType: z.string().max(200), data: z.string() })).max(30).default([]),
      forwardFrom: z.object({ messageId: z.number(), indexes: z.array(z.number()).max(100) }).optional(),
      // Scheduled send ("Trimite mai târziu"); without it the mail waits a few seconds so it can be undone.
      sendAt: z.string().datetime().optional(),
    });
    type SendInput = z.infer<typeof sendSchema>;
    class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

    // Checks access again at send time (access may change while a mail waits).
    const deliver = async (userId: number, m: SendInput) => {
      const allowed = allowedAccounts(db, userId);
      if (!allowed.has(m.accountId)) throw new HttpError(403, "Acces interzis");
      const files: { filename: string; contentType: string; content: Buffer }[] = m.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType || "application/octet-stream", content: Buffer.from(a.data, "base64") }));
      if (m.forwardFrom) {
        const fAcc = messageAccount(db, m.forwardFrom.messageId);
        if (fAcc === undefined || !allowed.has(fAcc)) throw new HttpError(403, "Acces interzis");
        if (m.forwardFrom.indexes.length)
          files.push(...(await getAttachments(db, m.forwardFrom.messageId, m.forwardFrom.indexes)).map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content })));
      }
      let quote = null;
      if (m.quote) {
        const qAcc = messageAccount(db, m.quote.messageId);
        if (qAcc === undefined || !allowed.has(qAcc)) throw new HttpError(403, "Acces interzis");
        quote = await loadQuote(m.quote.messageId, m.quote.kind);
      }
      const built = buildBody({ text: m.text, html: m.html }, m.withSignature ? fullSignature(userId, m.accountId) : null, quote);
      const inl = inlineImages(built.html);
      const body = { ...built, html: inl.html, attachments: [...built.attachments, ...inl.attachments, ...files] };
      return send(db, m.accountId, { to: m.to, cc: m.cc, subject: m.subject, inReplyTo: m.inReplyTo, ...body });
    };

    // Sends what is due. Called every couple of seconds by the server.
    outboxRunner.flush = async () => {
      const due = db.prepare("SELECT id, user_id, payload FROM outbox WHERE status = 'waiting' AND send_at <= ? ORDER BY send_at LIMIT 20")
        .all(new Date().toISOString()) as { id: number; user_id: number; payload: string }[];
      for (const o of due) {
        if (!db.prepare("UPDATE outbox SET status = 'sending' WHERE id = ? AND status = 'waiting'").run(o.id).changes) continue;
        try { await deliver(o.user_id, sendSchema.parse(JSON.parse(o.payload))); db.prepare("DELETE FROM outbox WHERE id = ?").run(o.id); }
        catch (e) { db.prepare("UPDATE outbox SET status = 'failed', error = ? WHERE id = ?").run(String((e as Error).message ?? e), o.id); }
      }
    };

    const undoSeconds = opts.undoSeconds ?? 10;
    priv.post("/api/send", async (req, reply) => {
      const m = sendSchema.parse(req.body);
      const allowed = allowedAccounts(db, req.user.id);
      if (!allowed.has(m.accountId)) return forbidden(reply);
      for (const id of [m.quote?.messageId, m.forwardFrom?.messageId]) {
        if (id === undefined) continue;
        const acc = messageAccount(db, id);
        if (acc === undefined || !allowed.has(acc)) return forbidden(reply);
      }
      if (m.attachments.reduce((n, a) => n + Math.floor(a.data.length * 0.75), 0) > 20 * 1024 * 1024) return reply.code(413).send({ error: "Atașamentele depășesc 20 MB" });
      if (!m.sendAt && undoSeconds === 0) {
        try { const info = await deliver(req.user.id, m); return { ok: true, messageId: info.messageId }; }
        catch (e) { if (e instanceof HttpError) return reply.code(e.status).send({ error: e.message }); throw e; }
      }
      const sendAt = m.sendAt ? new Date(m.sendAt) : new Date(Date.now() + undoSeconds * 1000);
      const r = db.prepare("INSERT INTO outbox (user_id, account_id, to_addr, subject, payload, send_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(req.user.id, m.accountId, m.to, m.subject, JSON.stringify(m), sendAt.toISOString());
      return { ok: true, scheduledId: Number(r.lastInsertRowid), sendAt: sendAt.toISOString(), undoable: !m.sendAt };
    });

    // Mails waiting to go out: the few seconds of "Anulează" and scheduled sends.
    priv.get("/api/scheduled", async (req) =>
      db.prepare("SELECT id, account_id, to_addr, subject, send_at, status, error FROM outbox WHERE user_id = ? AND status IN ('waiting','failed') ORDER BY send_at").all(req.user.id));
    priv.delete("/api/scheduled/:id", async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
      const r = db.prepare("DELETE FROM outbox WHERE id = ? AND user_id = ? AND status IN ('waiting','failed')").run(id, req.user.id);
      if (!r.changes) return reply.code(409).send({ error: "Mesajul a plecat deja" });
      return { ok: true };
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
        accounts: (db.prepare("SELECT id, name, email, imap_host, imap_port, smtp_host, smtp_port, username, last_sync_at, last_error, signature FROM accounts ORDER BY name").all() as any[])
          .map((a) => ({ ...a, signature: parseCompany(a.signature) })),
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
        signature: companySchema.nullable().optional(),
      });
      const saveCompany = (id: number, c: z.infer<typeof companySchema> | null | undefined) => {
        if (c !== undefined) db.prepare("UPDATE accounts SET signature = ? WHERE id = ?").run(c ? JSON.stringify(c) : null, id);
      };

      adm.post("/api/admin/accounts", async (req) => {
        const a = accountBody.extend({ password: z.string().min(1) }).parse(req.body);
        const r = db
          .prepare("INSERT INTO accounts (name, email, imap_host, imap_port, smtp_host, smtp_port, username, password_enc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(a.name, a.email, a.imap_host, a.imap_port, a.smtp_host, a.smtp_port, a.username || a.email, encrypt(a.password));
        saveCompany(Number(r.lastInsertRowid), a.signature);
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
        saveCompany(id, a.signature);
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

      // Automatic rules (admin only, because they move mail for everyone).
      adm.get("/api/admin/rules", async () => db.prepare("SELECT id, account_id, field, contains, folder_path, enabled FROM rules ORDER BY account_id, id").all());
      const ruleBody = z.object({ account_id: z.number(), field: z.enum(["from", "subject", "to"]), contains: z.string().trim().min(2).max(200), folder_path: z.string().min(1).max(300) });
      adm.post("/api/admin/rules", async (req, reply) => {
        const r = ruleBody.parse(req.body);
        if (!db.prepare("SELECT 1 FROM folders WHERE account_id = ? AND path = ?").get(r.account_id, r.folder_path)) return reply.code(400).send({ error: "Dosarul nu există în acest cont" });
        return { id: Number(db.prepare("INSERT INTO rules (account_id, field, contains, folder_path, created_by) VALUES (?, ?, ?, ?, ?)").run(r.account_id, r.field, r.contains, r.folder_path, req.user.id).lastInsertRowid) };
      });
      adm.delete("/api/admin/rules/:id", async (req) => {
        const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
        db.prepare("DELETE FROM rules WHERE id = ?").run(id);
        return { ok: true };
      });
      // Apply a rule to the mail already in the inbox.
      adm.post("/api/admin/rules/:id/run", async (req, reply) => {
        const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
        const r = db.prepare("SELECT account_id, field, contains, folder_path FROM rules WHERE id = ?").get(id) as { account_id: number; field: string; contains: string; folder_path: string } | undefined;
        if (!r) return reply.code(404).send({ error: "Regula nu există" });
        const col = { from: "from_addr", to: "to_addr", subject: "subject" }[r.field]!;
        const target = db.prepare("SELECT id FROM folders WHERE account_id = ? AND path = ?").get(r.account_id, r.folder_path) as { id: number } | undefined;
        if (!target) return reply.code(400).send({ error: "Dosarul nu mai există" });
        const ids = (db.prepare(`SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id WHERE f.account_id = ? AND f.special_use = '\\Inbox' AND m.${col} LIKE ?`)
          .all(r.account_id, `%${r.contains}%`) as { id: number }[]).map((x) => x.id);
        return { moved: ids.length ? await move(db, ids, target.id) : 0 };
      });

      adm.get("/api/admin/read-before", async () => readCutoffs(db));
      adm.post("/api/admin/read-before", async (req) => {
        const d = z.object({ before: z.string().datetime(), accountIds: z.array(z.number()).min(1) }).parse(req.body);
        const ids = (db.prepare("SELECT id FROM accounts").all() as { id: number }[]).map((r) => r.id).filter((id) => d.accountIds.includes(id));
        return { marked: setReadCutoff(db, ids, new Date(d.before).toISOString()) };
      });

      adm.post("/api/admin/users", async (req, reply) => {
        const u = userBody.extend({ password: z.string().min(8) }).parse(req.body);
        if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(u.username)) return reply.code(409).send({ error: "Utilizatorul există deja" });
        const id = db.transaction(() => {
          const r = db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin, signature) VALUES (?, ?, ?, ?, ?)")
            .run(u.username, u.display_name, bcrypt.hashSync(u.password, BCRYPT_ROUNDS), u.is_admin ? 1 : 0, u.signature ? JSON.stringify(u.signature) : null);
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
          if (u.password) {
            if (u.password.length < 8) throw Object.assign(new Error("Parola trebuie să aibă minim 8 caractere"), { statusCode: 400 });
            // New password: every device logged in with the old one must log in again.
            db.prepare("UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?").run(bcrypt.hashSync(u.password, BCRYPT_ROUNDS), id);
          }
          if (u.signature !== undefined) db.prepare("UPDATE users SET signature = ? WHERE id = ?").run(u.signature ? JSON.stringify(u.signature) : null, id);
          setAccess(id, u.accountIds, u.is_admin);
        })();
        // Changing one's own password keeps this device logged in.
        if (u.password && id === req.user.id) {
          const me = db.prepare("SELECT display_name, token_version FROM users WHERE id = ?").get(id) as { display_name: string; token_version: number };
          return { ok: true, token: app.jwt.sign({ id, name: me.display_name, v: me.token_version }) };
        }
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

  (app as any).flushOutbox = () => outboxRunner.flush();
  return app;
}
