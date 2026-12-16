import type { DB } from "./db.js";

// Full-mail search. Each message has one text in the search index (search_fts): subject, sender,
// recipients (To and Cc), the text of the mail and the attachment names, in lower case
// and without diacritics ("București" is found by "bucuresti"). Digits separated by
// spaces, dots, dashes or slashes are joined, so a phone number is found however it
// was written ("0722 123 456", "0722.123.456", "+40 722 123 456").

// Same length as the input, so a position found in the folded text is valid in the original.
export function fold(s: string) {
  let out = "";
  for (const ch of s) {
    const base = ch.normalize("NFD")[0] ?? ch;
    const low = base.toLowerCase();
    out += low.length === base.length ? low : base;
  }
  return out;
}

const joinDigits = (s: string) => s.replace(/(\d)[\s.\-\/()]+(?=\+?\d)/g, "$1").replace(/\+(?=\d)/g, "");

export function searchText(m: { subject?: string | null; from_addr?: string | null; to_addr?: string | null; cc_addr?: string | null; body_text?: string | null; snippet?: string | null; attachments?: string | null }) {
  let names = "";
  try { names = ((m.attachments ? JSON.parse(m.attachments) : []) as { filename?: string }[]).map((a) => a.filename ?? "").join(" "); } catch { /* bad row */ }
  const parts = [m.subject, m.from_addr, m.to_addr, m.cc_addr, names, m.body_text ?? m.snippet].filter(Boolean).join("\n");
  return joinDigits(fold(parts.replace(/\s+/g, " ")));
}

// Indexes the mails waiting in search_pending (new mail, or a mail whose text was just
// downloaded; filled by triggers, see db.ts). At most maxRows per call, so a request
// never stalls the server; indexPendingInBackground() works through a big backlog.
export function indexPending(db: DB, maxRows = 2000, batch = 500) {
  const pick = db.prepare(`SELECT p.message_id AS id, m.subject, m.from_addr, m.to_addr, m.cc_addr, m.body_text, m.snippet, m.attachments
    FROM search_pending p JOIN messages m ON m.id = p.message_id LIMIT ${batch}`);
  const del = db.prepare("DELETE FROM search_fts WHERE rowid = ?");
  const add = db.prepare("INSERT INTO search_fts (rowid, text) VALUES (?, ?)");
  const done = db.prepare("DELETE FROM search_pending WHERE message_id = ?");
  let total = 0;
  while (total < maxRows) {
    const rows = pick.all() as (Parameters<typeof searchText>[0] & { id: number })[];
    if (!rows.length) {
      // Leftovers whose mail is gone.
      db.prepare("DELETE FROM search_pending WHERE message_id NOT IN (SELECT id FROM messages)").run();
      return total;
    }
    db.transaction(() => { for (const r of rows) { del.run(r.id); add.run(r.id, searchText(r)); done.run(r.id); } })();
    total += rows.length;
  }
  return total;
}

let backgroundRun: Promise<void> | null = null;
export function indexPendingInBackground(db: DB) {
  backgroundRun ??= (async () => {
    try {
      while (indexPending(db, 500) > 0) await new Promise((r) => setImmediate(r));
    } catch (e) {
      console.error("[search] index:", e);
    } finally {
      backgroundRun = null;
    }
  })();
  return backgroundRun;
}

// Mail ids whose text contains every term (all folded, see parseQuery).
export function matchSql(terms: string[], params: Record<string, unknown>) {
  return terms.map((t, i) => { params[`w${i}`] = likeArg(t); return `m.id IN (SELECT rowid FROM search_fts WHERE text LIKE @w${i} ESCAPE '\\')`; });
}

// The words typed in the search box. "Text in quotes" stays one phrase. A term with
// at least 6 digits is a phone number: its leading +40 / 0040 / 0 is dropped, so
// "0722123456" also finds "+40 722 123 456".
export function parseQuery(q: string) {
  const terms: string[] = [];
  // Numbers split by spaces are joined first, as in the index: "0722 123 456" is one phone.
  for (const m of joinDigits(q).matchAll(/"([^"]+)"|(\S+)/g)) {
    let t = fold((m[1] ?? m[2]).trim());
    const digits = t.replace(/[\s.\-\/()+]/g, "");
    if (/^\d{6,}$/.test(digits)) t = digits.replace(/^(0040|40|0)(?=\d{6})/, "");
    else t = joinDigits(t.replace(/\s+/g, " "));
    if (t) terms.push(t);
  }
  return terms.slice(0, 10);
}

export const likeArg = (t: string) => `%${t.replace(/[\\%_]/g, (c) => "\\" + c)}%`;

// A short piece of the mail text around the first word found, for the result list.
export function excerpt(text: string | null | undefined, terms: string[]) {
  if (!text) return null;
  const flat = text.replace(/\s+/g, " ");
  const low = fold(flat);
  for (const t of terms) {
    const i = low.indexOf(t);
    if (i < 0) continue;
    const start = Math.max(0, i - 60);
    return (start > 0 ? "…" : "") + flat.slice(start, start + 200).trim() + (start + 200 < flat.length ? "…" : "");
  }
  return null;
}
