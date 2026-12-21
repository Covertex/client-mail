import { UpdateButton } from "./UpdateButton";
import DOMPurify from "dompurify";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Admin from "./Admin";
import { MailFrame, textToHtml } from "./MailFrame";
import { TranslatePanel } from "./Translate";
import { printMessage } from "./print";
import { AccountFolders, folderLabel } from "./Folders";
import { BodyEditor, type BodyEditorHandle } from "./BodyEditor";
import { CategoryEditor, CategoryMenu, CategoryPills, Popover, RemindMenu, threadKey, type Category } from "./Marks";
import { disablePush, enablePush, pushState } from "./Notify";
import { AttachmentViewer, type ViewedAttachment } from "./AttachmentViewer";
import { AddressInput, downloadAttachment, formatSize, readFile, type NewFile } from "./ComposeExtras";
import { api, DEMO, flushOutbox, session, type Account, type Folder, type MessageFull, type Template, type MessageRow, type Scheduled, type SearchFilters } from "./backend";

const FOLDER_LABELS: Record<string, string> = {
  "\\Inbox": "Inbox", "\\Sent": "Trimise", "\\Drafts": "Ciorne", "\\Junk": "Spam", "\\Trash": "Coș de gunoi",
};
const FOLDER_ORDER = ["\\Inbox", "\\Sent", "\\Drafts", "\\Junk", "\\Trash"];
// Standard folders first (Inbox, Trimise…), then your own folders alphabetically.
const rank = (f: Folder) => (f.special_use && FOLDER_ORDER.includes(f.special_use) ? FOLDER_ORDER.indexOf(f.special_use) : 10);
const sortFolders = (list: Folder[]) => [...list].sort((x, y) => rank(x) - rank(y) || x.path.localeCompare(y.path, "ro"));

function formatDate(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("ro-RO", { day: "2-digit", month: "short" });
}
const senderName = (from: string) => from.replace(/<.*>/, "").trim() || from;

function Login({ onDone }: { onDone: () => void }) {
  const [u, setU] = useState(""); const [p, setP] = useState(""); const [err, setErr] = useState("");
  return (
    <div className="login-page"><form className="login" onSubmit={async (e) => {
      e.preventDefault();
      try { const r = await api.login(u, p); session.save(r.token, r.name, r.isAdmin); onDone(); }
      catch (x) { setErr(String((x as Error).message)); }
    }}>
      <BrandLogo className="login-logo" />
      <h1>Mail echipă</h1>
      <input placeholder="Utilizator" value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" />
      <input placeholder="Parolă" type="password" value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" />
      <button type="submit">Intră</button>
      {DEMO && <p className="hint">Demo cu date de test. Intrați ca <b>marius</b> (administrator, vede tot), <b>ana</b> sau <b>george</b>, cu orice parolă. Citiți un mail, apoi apăsați Ieșire și intrați ca alt coleg: mailul e tot necitit pentru el. Ca Marius, din Administrare alegeți ce conturi vede fiecare. La Răspunde, încercați ✨ Asistent (în demo e simulat; în aplicația reală scrie Claude).</p>}
      {err && <p className="error">{err}</p>}
    </form></div>
  );
}

// Company logo (from the mail accounts' signature); hidden when none is set.
function BrandLogo({ className }: { className: string }) {
  const [ok, setOk] = useState(true);
  if (!ok) return null;
  return <img className={className} src={DEMO ? DEMO_LOGO : "/api/brand/logo"} alt="" onError={() => setOk(false)} />;
}
const DEMO_LOGO = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="180" height="48"><text x="90" y="33" font-family="Arial" font-size="28" font-weight="bold" fill="#f26a21" text-anchor="middle">COVERTEX</text></svg>');

interface Draft {
  accountId: number; to: string; cc: string; subject: string; text: string; inReplyTo?: string;
  replyToId?: number;                       // message the AI assistant answers
  quote?: { kind: "reply" | "forward"; message: MessageFull };  // original kept with its formatting
  html?: string;                            // whole body, when reopening a cancelled send
  files?: NewFile[];
  keepAttachments?: number[];               // forwarded mail's attachments still included
}
// What the compose window hands back after "Trimite": a message, and how to undo it.
type Sent = { text: string; scheduledId?: number; undoable?: boolean; draft: Draft };

// AI helper: the colleague writes price and notes, the assistant writes a draft
// into the message box. Sending stays a manual click on "Trimite".
function Assistant({ draft, onText }: { draft: Draft; onText: (t: string) => void }) {
  const [notes, setNotes] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="assistant">
      <b>✨ Asistent</b>
      <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)}
        placeholder={draft.replyToId ? "ex: preț 12 lei/mp + TVA, livrare în 3 zile, transport gratuit peste 500 mp" : "ex: email către client cu oferta pentru folie 0,5 mm, 12 lei/mp + TVA"} />
      <div className="row-btns">
        {err && <span className="error">{err}</span>}
        <button disabled={busy || !notes.trim()} onClick={async () => {
          setBusy(true); setErr(""); setNote(null);
          try { const r = await api.draft({ accountId: draft.accountId, messageId: draft.replyToId, notes }); onText(r.text); setNote(r.note ?? null); }
          catch (x) { setErr((x as Error).message); }
          setBusy(false);
        }}>{busy ? "Se scrie…" : "Scrie ciorna"}</button>
      </div>
      {note && <p className="ai-note">⚠ {note} <span className="muted">(doar pentru dumneavoastră, nu apare în mail)</span></p>}
      <p className="muted">Ciorna apare mai jos. O citiți, o corectați și apăsați Trimite. Asistentul nu trimite nimic singur.</p>
    </div>
  );
}

// "Mută în dosar": changes the real mailbox, so colleagues see the mail moved too.
// A selection can span several accounts (search, views): each account gets its own folder list.
export interface MoveGroup { account: Account; ids: number[]; current?: number; sender?: string }
function MoveMenu({ groups, onMove, isAdmin }: { groups: MoveGroup[]; onMove: (ids: number[], f: Folder, rule?: { accountId: number; sender: string }) => void; isAdmin?: boolean }) {
  const [rule, setRule] = useState(false);
  const many = groups.length > 1;
  return (
    <Popover label="📁 Mută" title="Mută în alt dosar (se mută pentru toți colegii)">
      {(close) => <>
        <p className="muted small">Se mută în căsuța de mail, deci și pentru colegi.{many && " Selecția are mailuri din mai multe conturi: alegeți dosarul pentru fiecare cont."}</p>
        {isAdmin && groups.some((g) => g.sender) && (
          <label className="check small" title="Creează o regulă: mailurile noi de la acest expeditor se mută automat în dosarul ales">
            <input type="checkbox" checked={rule} onChange={(e) => setRule(e.target.checked)} /> Și pe viitor (regulă pentru {groups.find((g) => g.sender)!.sender})
          </label>
        )}
        {groups.map((g) => <div key={g.account.id} className="move-group">
          {many && <h4>{g.account.name} ({g.ids.length})</h4>}
          {sortFolders(g.account.folders).filter((f) => f.id !== g.current).map((f) => (
            <button key={f.id} className="ghost" onClick={() => { if (!many) close(); onMove(g.ids, f, rule && g.sender ? { accountId: g.account.id, sender: g.sender } : undefined); }}>{FOLDER_LABELS[f.special_use ?? ""] ?? f.path}</button>
          ))}
        </div>)}
      </>}
    </Popover>
  );
}

const senderAddr = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();

// Team templates: insert into the reply, or save the current text as a new one.
function TemplateMenu({ onInsert, getHtml }: { onInsert: (html: string) => void; getHtml: () => string }) {
  const [list, setList] = useState<Template[] | null>(null);
  const [name, setName] = useState(""); const [err, setErr] = useState("");
  const load = () => api.templates().then(setList).catch((e) => setErr((e as Error).message));
  return (
    <span onMouseDown={() => { if (!list) void load(); }}>
      <Popover label="📄 Șabloane" title="Șabloane de răspuns, comune pentru echipă">
        {(close) => <>
          {!list && <span className="muted">Se încarcă…</span>}
          {list?.length === 0 && <span className="muted">Niciun șablon încă.</span>}
          {list?.map((t) => (
            <span key={t.id} className="tpl-row">
              <button className="ghost" onClick={() => { onInsert(t.html); close(); }} title={t.author ? `de ${t.author}` : ""}>{t.name}</button>
              <button className="ghost" title="Șterge șablonul" onClick={async () => { await api.deleteTemplate(t.id).catch((e) => setErr((e as Error).message)); void load(); }}>✕</button>
            </span>
          ))}
          <div className="row-btns">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nume șablon nou" />
            <button disabled={!name.trim()} title="Salvează textul scris acum ca șablon" onClick={async () => {
              try { await api.saveTemplate(name.trim(), getHtml()); setName(""); void load(); } catch (e) { setErr((e as Error).message); }
            }}>Salvează</button>
          </div>
          <span className="muted small">Salvează textul de sus (fără semnătură și fără mailul original).</span>
          {err && <span className="error">{err}</span>}
        </>}
      </Popover>
    </span>
  );
}

function Compose({ accounts, draft, aiEnabled, onClose }: { accounts: Account[]; draft: Draft; aiEnabled: boolean; onClose: (sent: Sent | null) => void }) {
  const [d, setD] = useState(draft); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const [withSig, setWithSig] = useState(true);
  const [start, setStart] = useState<{ signatureHtml: string | null; quoteHtml: string | null } | null>(null);
  const editor = useRef<BodyEditorHandle>(null);
  const q = d.quote;
  const fwdAtt = q?.kind === "forward" ? q.message.body?.attachments ?? [] : [];
  const [keep, setKeep] = useState<number[]>(draft.keepAttachments ?? fwdAtt.map((a) => a.index));
  const [files, setFiles] = useState<NewFile[]>(draft.files ?? []);
  const [later, setLater] = useState(false); const [sendAt, setSendAt] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const total = files.reduce((n, f) => n + f.size, 0);
  // The signature follows the "De la" account (each account has its own company block).
  const firstAcc = useRef(d.accountId);
  useEffect(() => {
    if (d.accountId === firstAcc.current) return;
    firstAcc.current = d.accountId;
    api.composeStart(undefined, d.accountId).then((r) => {
      setStart((st) => st && { ...st, signatureHtml: r.signatureHtml });
      if (withSig) editor.current?.setSignature(r.signatureHtml);
    }).catch(() => {});
  }, [d.accountId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.composeStart(q ? { messageId: q.message.id, kind: q.kind } : undefined, d.accountId)
      .then((r) => setStart({ signatureHtml: r.signatureHtml, quoteHtml: r.quoteHtml && DOMPurify.sanitize(r.quoteHtml, { FORBID_TAGS: ["form", "input", "button", "textarea", "select", "style"] }) }))
      // Offline: the original as this device has it, without the signature.
      .catch(() => setStart({ signatureHtml: null, quoteHtml: q ? offlineQuote(q) : null }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const upd = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setD({ ...d, [k]: k === "accountId" ? Number(e.target.value) : e.target.value });
  const tool = (cmd: string, label: React.ReactNode, title: string) =>
    <button type="button" title={title} onMouseDown={(e) => { e.preventDefault(); editor.current?.exec(cmd); }}>{label}</button>;
  return (
    <div className="overlay">
      <div className="compose">
        <div className="compose-head"><b>{q?.kind === "forward" ? "Redirecționare" : q ? "Răspuns" : "Mesaj nou"}</b><button className="ghost" onClick={() => onClose(null)}>✕</button></div>
        <label>De la <select value={d.accountId} onChange={upd("accountId")}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.email})</option>)}</select></label>
        <label>Către <AddressInput value={d.to} onChange={(to) => setD({ ...d, to })} /></label>
        <label>Cc <AddressInput value={d.cc} onChange={(cc) => setD({ ...d, cc })} /></label>
        <label>Subiect <input value={d.subject} onChange={upd("subject")} /></label>
        {aiEnabled && <Assistant draft={d} onText={(t) => editor.current?.setReply(textToHtml(t))} />}
        <div className="toolbar">
          {tool("bold", <b>B</b>, "Îngroșat")}{tool("italic", <i>I</i>, "Cursiv")}{tool("underline", <u>U</u>, "Subliniat")}
          {tool("insertUnorderedList", "• Listă", "Listă")}
          <button type="button" title="Atașează fișiere" onClick={() => fileInput.current?.click()}>📎 Atașează</button>
          <TemplateMenu getHtml={() => editor.current?.replyHtml() ?? ""} onInsert={(html) => editor.current?.setReply(html)} />
          <input ref={fileInput} type="file" multiple hidden onChange={async (e) => {
            const list = await Promise.all([...(e.target.files ?? [])].map(readFile));
            setFiles((f) => [...f, ...list]); e.target.value = "";
          }} />
          <div className="toolbar-send">
          {start?.signatureHtml && (
            <label className="check sig-toggle"><input type="checkbox" checked={withSig}
              onChange={(e) => { setWithSig(e.target.checked); editor.current?.setSignature(e.target.checked ? start.signatureHtml : null); }} /> Semnătura</label>
          )}
          <label className="check later" title="Trimite mai târziu, la ora aleasă"><input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} /> Mai târziu</label>
          {later && <input type="datetime-local" value={sendAt} min={new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)} onChange={(e) => setSendAt(e.target.value)} />}
          <button type="button" className="primary send-btn" disabled={busy || !d.to || !start || total > 20 * 1024 * 1024 || (later && !sendAt)} onClick={async () => {
            setBusy(true);
            try {
              const html = editor.current!.html();
              const r = await api.send({
                accountId: d.accountId, to: d.to.replace(/[,\s]+$/, ""), cc: d.cc.replace(/[,\s]+$/, "") || undefined, subject: d.subject,
                text: editor.current!.text(), html, inReplyTo: d.inReplyTo, withSignature: false,
                attachments: files.map(({ filename, contentType, data }) => ({ filename, contentType, data })),
                forwardFrom: q?.kind === "forward" && keep.length ? { messageId: q.message.id, indexes: keep } : undefined,
                sendAt: later && sendAt ? new Date(sendAt).toISOString() : undefined,
              });
              const back: Draft = { ...d, html, files, keepAttachments: keep };
              onClose(r.queued ? { text: "Ești offline. Mesajul pleacă automat când revine internetul.", draft: back }
                : later ? { text: `Mesaj programat pentru ${new Date(sendAt).toLocaleString("ro-RO")}.`, draft: back }
                : { text: "Mesaj trimis.", scheduledId: r.scheduledId, undoable: r.undoable, draft: back });
            } catch (x) { setErr(String((x as Error).message)); setBusy(false); }
          }}>{later ? "Programează" : "Trimite"}</button>
          </div>
        </div>
        {(files.length > 0 || fwdAtt.length > 0) && (
          <div className="att-list">
            {fwdAtt.map((a) => (
              <span key={`o${a.index}`} className={`att ${keep.includes(a.index) ? "" : "off"}`} title="Atașament din mailul redirecționat">
                📎 {a.filename} <span className="muted">{formatSize(a.size)}</span>
                <button type="button" className="ghost" title={keep.includes(a.index) ? "Scoate" : "Pune înapoi"}
                  onClick={() => setKeep(keep.includes(a.index) ? keep.filter((x) => x !== a.index) : [...keep, a.index])}>{keep.includes(a.index) ? "✕" : "↺"}</button>
              </span>
            ))}
            {files.map((f, i) => (
              <span key={`n${i}`} className="att">📎 {f.filename} <span className="muted">{formatSize(f.size)}</span>
                <button type="button" className="ghost" title="Scoate" onClick={() => setFiles(files.filter((_, j) => j !== i))}>✕</button></span>
            ))}
            {total > 20 * 1024 * 1024 && <span className="error">Atașamentele depășesc 20 MB.</span>}
          </div>
        )}
        {start ? (
          <BodyEditor ref={editor} initialHtml={draft.html ?? (
            `<div id="raspuns">${draft.text ? textToHtml(draft.text) : "<br>"}</div>` +
            (start.signatureHtml && withSig ? `<div id="semnatura">${start.signatureHtml}</div>` : "") +
            (start.quoteHtml ? `<br><div id="original">${start.quoteHtml}</div>` : ""))} />
        ) : <p className="muted">Se pregătește mesajul…</p>}
        {q && <p className="muted">Mailul original e în același corp, sub semnătură. Puteți șterge din el ce nu vreți să trimiteți.</p>}
        {err && <p className="error">{err}</p>}
      </div>
    </div>
  );
}

// "De trimis": mails waiting to go out (scheduled, or still in the few seconds of "Anulează").
function ScheduledPanel({ items, accounts, reload, onToast, onClose, onEdit }: {
  items: Scheduled[]; accounts: Account[]; reload: () => Promise<void>; onToast: (t: string) => void; onClose: () => void; onEdit: (d: Draft) => void;
}) {
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => { const t = setInterval(() => void reload(), 15_000); return () => clearInterval(t); }, [reload]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  const run = async (id: number, f: () => Promise<void>) => {
    setBusy(id);
    try { await f(); } catch (e) { onToast((e as Error).message); }
    setBusy(null); void reload();
  };
  const edit = (x: Scheduled) => run(x.id, async () => {
    const m = await api.editScheduled(x.id);
    let quote: Draft["quote"];
    if (m.forwardFrom) { try { quote = { kind: "forward", message: (await api.message(m.forwardFrom.messageId)).data }; } catch { /* offline: send without them */ } }
    onEdit({
      accountId: m.accountId, to: m.to, cc: m.cc ?? "", subject: m.subject, text: m.text ?? "", html: m.html, inReplyTo: m.inReplyTo, quote,
      files: (m.attachments ?? []).map((a) => ({ ...a, size: Math.floor(a.data.length * 0.75) })),
      keepAttachments: m.forwardFrom?.indexes,
    });
    onToast("Mesajul a fost scos din coadă. Îl puteți modifica și trimite sau programa din nou.");
  });
  return (
    <div className="overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sched-panel" role="dialog" aria-label="De trimis">
        <div className="compose-head"><b>🕒 De trimis ({items.length})</b><button className="ghost" onClick={onClose} aria-label="Închide">✕</button></div>
        {items.length === 0 ? <p className="empty">Nu aveți mesaje care așteaptă să plece.</p> : (
          <ul className="sched-list">
            {items.map((x) => {
              const acc = accounts.find((a) => a.id === x.account_id);
              return (
                <li key={x.id} className={`sched-item ${x.status === "failed" ? "failed" : ""}`}>
                  <div className="sched-subject" title={x.subject}>{x.subject || "(fără subiect)"}</div>
                  <div className="sched-meta" title={x.to_addr}>către {x.to_addr}</div>
                  <div className="sched-meta">
                    {x.status === "failed" ? <span className="error">Nu a plecat: {x.error}</span>
                      : <>Pleacă {new Date(x.send_at).toLocaleString("ro-RO", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</>}
                    {acc && <> · din {acc.name}</>}
                  </div>
                  <div className="sched-btns">
                    <button disabled={busy !== null} onClick={() => void edit(x)}>✎ Editează</button>
                    <button disabled={busy !== null} className="primary" onClick={() => void run(x.id, async () => { await api.sendScheduledNow(x.id); onToast("Mesajul pleacă acum."); })}>
                      {x.status === "failed" ? "↻ Încearcă din nou" : "➤ Trimite acum"}</button>
                    <button disabled={busy !== null} onClick={() => void run(x.id, async () => { await api.cancelScheduled(x.id); onToast("Trimiterea a fost anulată."); })}>Anulează</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function offlineQuote(q: NonNullable<Draft["quote"]>) {
  const m = q.message;
  const orig = m.body?.html ? DOMPurify.sanitize(m.body.html, { FORBID_TAGS: ["form", "input", "button", "textarea", "select", "style"] }) : textToHtml(m.body?.text ?? "");
  const when = new Date(m.date).toLocaleString("ro-RO");
  return q.kind === "forward"
    ? `<div>---------- Mesaj redirecționat ----------<br>De la: ${textToHtml(m.from_addr)}<br>Data: ${when}<br>Subiect: ${textToHtml(m.subject)}<br>Către: ${textToHtml(m.to_addr)}<br><br>${orig}</div>`
    : `<div>Pe ${when}, ${textToHtml(m.from_addr)} a scris:<blockquote>${orig}</blockquote></div>`;
}

export default function App() {
  const [logged, setLogged] = useState(!!session.token);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [folderId, setFolderId] = useState<number | null>(null);
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [open, setOpen] = useState<MessageFull | null>(null);
  const [offline, setOffline] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [toast, setToastState] = useState<{ text: string; undo?: () => void }>({ text: "" });
  const setToast = (text: string, undo?: () => void) => setToastState({ text, undo });
  const [arranging, setArranging] = useState(false);
  const [dragId, setDragId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [confirmTake, setConfirmTake] = useState(false);
  const [confirmDanger, setConfirmDanger] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const [showScheduled, setShowScheduled] = useState(false);
  const loadScheduled = useCallback(() => api.scheduled().then(setScheduled).catch(() => {}), []);
  // Advanced search: runs on the server, across all mailboxes you can see.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Personal views and marks (flag, categories, "amintește-mi"): only this colleague sees them.
  const [categories, setCategories] = useState<Category[]>([]);
  const [catEdit, setCatEdit] = useState(false);
  const [viewing, setViewing] = useState<ViewedAttachment | null>(null);
  const [view, setView] = useState<null | { flagged?: boolean; snoozed?: boolean; ignored?: boolean; deleted?: boolean; category?: string }>(null);
  const [threads, setThreads] = useState(() => localStorage.getItem("threads") === "1");
  const [syncing, setSyncing] = useState(false);
  const [syncPct, setSyncPct] = useState<{ percent: number; account: string | null } | null>(null);
  const sendReceiveRef = useRef<() => Promise<void>>(async () => {});
  const printRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F9") { e.preventDefault(); void sendReceiveRef.current(); }
      // Ctrl+P on an open mail prints the mail (not the whole app), like Outlook.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p" && printRef.current) { e.preventDefault(); printRef.current(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [searchTick, setSearchTick] = useState(0);
  const searchSeq = useRef(0);
  const [deepSearch, setDeepSearch] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [hideAlerts, setHideAlerts] = useState("");
  const [newFolder, setNewFolder] = useState<{ accountId: number; name: string } | null>(null);
  const [push, setPush] = useState<"on" | "off" | "blocked" | "unsupported">("off");
  useEffect(() => { if (!DEMO) void pushState().then(setPush).catch(() => {}); }, []);
  const [filters, setFilters] = useState<SearchFilters>({});
  // Where to search: every mailbox you can see, the one you are in, or a chosen one.
  const [scope, setScopeState] = useState<string>(() => localStorage.getItem("search-scope") ?? "all");
  const setScope = (v: string) => { setScopeState(v); localStorage.setItem("search-scope", v); };
  const [phoneSearch, setPhoneSearch] = useState(false);
  const currentAccountId = accounts.find((a) => a.folders.some((f) => f.id === folderId))?.id;
  const scopeAccount = scope === "current" ? currentAccountId : scope === "all" ? undefined : accounts.some((a) => a.id === Number(scope)) ? Number(scope) : undefined;
  const [results, setResults] = useState<MessageRow[] | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const openIdRef = useRef<number | null>(null);
  const folderIdRef = useRef<number | null>(null);
  folderIdRef.current = folderId;
  const loadedFolder = useRef<number | null>(null);
  // Bulk selection in the list. Actions only change this colleague's own view.
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [lastPick, setLastPick] = useState<number | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);

  // Sidebar accordion: only one account is expanded; the others show name + Inbox count.
  const openAccKey = () => `open-acc:${session.name}`;
  const [openAcc, setOpenAccState] = useState<number | null>(() => Number(localStorage.getItem(openAccKey())) || null);
  const setOpenAcc = (id: number | null) => { setOpenAccState(id); localStorage.setItem(openAccKey(), String(id ?? 0)); };
  const inboxOf = (a?: Account) => a?.folders.find((f) => f.special_use === "\\Inbox") ?? a?.folders[0];
  const loadAccounts = useCallback(async () => {
    const r = await api.accounts(); setAccounts(r.data); setOffline(r.offline);
    // Remembered per user on this device; "0" means all collapsed.
    const raw = localStorage.getItem(`open-acc:${session.name}`);
    const remembered = raw === null ? r.data[0]?.id ?? null : r.data.find((a) => a.id === Number(raw))?.id ?? null;
    setOpenAccState(remembered);
    const start = r.data.find((a) => a.id === remembered) ?? r.data[0];
    setFolderId((cur) => cur ?? start?.folders.find((f) => f.special_use === "\\Inbox")?.id ?? null);
  }, []);
  const loadMessages = useCallback(async () => {
    if (folderId == null) return;
    const r = await api.messages(folderId, onlyUnread, threads);
    // An older answer for a folder no longer shown (slow server, or the 15 s refresh started
    // just before switching) must not replace the list: it showed another mailbox's mail.
    if (folderIdRef.current !== folderId) return;
    // Keep the mail being read in the list even when the unread filter would drop it.
    setMessages((prev) => {
      // New mail in this folder: refresh the unread counts at the same moment.
      if (loadedFolder.current === folderId && prev.length && r.data.some((m) => !prev.some((p) => p.id === m.id))) void loadAccounts().catch(() => {});
      const keep = openIdRef.current != null && loadedFolder.current === folderId && !r.data.some((m) => m.id === openIdRef.current) ? prev.filter((m) => m.id === openIdRef.current) : [];
      loadedFolder.current = folderId;
      return [...keep, ...r.data].sort((a, b) => b.date.localeCompare(a.date));
    });
    setHasMore(r.data.length >= 200); setOffline(r.offline);
  }, [folderId, onlyUnread, threads, loadAccounts]);

  useEffect(() => { if (logged) void loadAccounts().catch(() => {}); }, [logged, loadAccounts]);
  useEffect(() => { if (logged) void api.me().then((m) => { setAiEnabled(m.aiEnabled); }).catch(() => {}); }, [logged, adminOpen]);
  useEffect(() => { setConfirmTake(false); setTranslating(false); openIdRef.current = open?.id ?? null; }, [open?.id]);
  useEffect(() => setConfirmAll(false), [folderId]);
  useEffect(() => { if (logged) void loadScheduled(); }, [logged, loadScheduled]);
  const searching = !!view || search.trim().length >= 2 || !!(filters.from || filters.to || filters.attName || filters.after || filters.before || filters.attachments || filters.unread);
  useEffect(() => {
    // Only the answer to the latest search is shown: an older, slower answer (e.g. for "ma"
    // while typing "margelia") must not replace it.
    const seq = ++searchSeq.current;
    const current = () => seq === searchSeq.current;
    setDeepSearch(false);
    if (!logged || !searching) { setResults(null); return; }
    // The personal views (flagged, categories…) always cover all mailboxes.
    const f: SearchFilters = { ...filters, ...view, accountId: view ? undefined : scopeAccount, q: search.trim() };
    setSearchFailed(false);
    // A failed search shows an empty list with a message, never the folder as if it were the results.
    const t = setTimeout(() => { api.search(f).then((r) => { if (current()) setResults(r); }).catch(() => { if (current()) { setResults([]); setSearchFailed(true); } }); }, 300);
    // Then on the mail servers too (older mail, text not downloaded yet), once typing stops.
    const deep = !view && (f.q ?? "").length >= 3 ? setTimeout(() => {
      setDeepSearch(true);
      api.search({ ...f, deep: true }).then((r) => { if (current()) { setResults(r); setSearchFailed(false); } }).catch(() => {}).finally(() => { if (current()) setDeepSearch(false); });
    }, 1200) : undefined;
    return () => { clearTimeout(t); clearTimeout(deep); };
  }, [logged, searching, search, filters, view, searchTick, scopeAccount]);
  useEffect(() => { if (logged) void api.categories().then(setCategories).catch(() => {}); }, [logged]);
  useEffect(() => localStorage.setItem("threads", threads ? "1" : "0"), [threads]);
  useEffect(() => { setSelected(new Set()); setLastPick(null); }, [folderId]);
  useEffect(() => { setOpen(null); void loadMessages().catch(() => {}); }, [loadMessages]);
  useEffect(() => {
    if (!logged) return;
    // The "De trimis" count too: a mail that left in the meantime must drop out of it.
    const refresh = () => { void loadAccounts().catch(() => {}); void loadMessages().catch(() => {}); void loadScheduled(); };
    const t = setInterval(() => { void flushOutbox(); refresh(); }, 15_000);
    // Also right away when a new-mail notification arrives or the window comes back into view.
    const onSw = (e: MessageEvent) => { if (e.data?.type === "new-mail") refresh(); };
    const onVis = () => { if (document.visibilityState === "visible") refresh(); };
    navigator.serviceWorker?.addEventListener("message", onSw);
    document.addEventListener("visibilitychange", onVis); window.addEventListener("focus", onVis);
    return () => { clearInterval(t); navigator.serviceWorker?.removeEventListener("message", onSw); document.removeEventListener("visibilitychange", onVis); window.removeEventListener("focus", onVis); };
  }, [logged, loadAccounts, loadMessages, loadScheduled]);
  useEffect(() => { if (toast.text) { const t = setTimeout(() => setToast(""), toast.undo ? 8000 : 4000); return () => clearTimeout(t); } }, [toast]);

  const folder = useMemo(() => accounts.flatMap((a) => a.folders).find((f) => f.id === folderId), [accounts, folderId]);
  const account = accounts.find((a) => a.id === folder?.account_id);
  const visible: MessageRow[] = results ?? messages.filter((m) =>
    // Sent replies are only fetched to complete conversations.
    (threads || !m.sent) &&
    // The mail being read stays in the list even after it becomes read.
    (!onlyUnread || !m.is_read || m.id === open?.id) &&
    (!search || `${m.subject} ${m.from_addr} ${m.snippet ?? ""}`.toLowerCase().includes(search.toLowerCase())));

  // Conversations: one row per subject (newest first), expandable to the whole thread.
  // members: the received mails of a conversation row; opening or ticking the row as read
  // marks all of them, otherwise the row stays bold because of an older unread mail in it.
  type Shown = { m: (typeof visible)[number]; count: number; key: string; child: boolean; members?: number[] };
  const shown: Shown[] = [];
  if (threads) {
    const groups = new Map<string, (typeof visible)[number][]>();
    for (const m of visible) { const k = threadKey(m.subject || ""); groups.set(k, [...(groups.get(k) ?? []), m]); }
    for (const [key, list] of groups) {
      // The row shows the newest mail received (with the date of the latest reply);
      // replies sent from this mailbox only appear inside a conversation.
      const head = list.find((x) => !x.sent);
      if (!head) continue;
      shown.push({ m: { ...head, date: list[0].date, is_read: list.every((x) => x.is_read) ? 1 : 0, flagged: list.some((x) => x.flagged) ? 1 : 0 }, count: list.length, key, child: false, members: list.filter((x) => !x.sent).map((x) => x.id) });
      if (expanded === key && list.length > 1) list.forEach((x) => shown.push({ m: x, count: 1, key, child: true }));
    }
  } else visible.forEach((m) => shown.push({ m, count: 1, key: String(m.id), child: false }));

  // "Trimite/Primește" (Outlook, F9): sends what waits and checks all mailboxes now.
  const sendReceive = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncPct({ percent: 0, account: null });
    // Percent on the button while the mailboxes are checked (as in Outlook).
    const poll = setInterval(() => {
      api.syncProgress().then((p) => { if (p.running) setSyncPct({ percent: p.percent, account: p.account }); }).catch(() => {});
    }, 1000);
    try {
      await flushOutbox();
      const r = await api.syncNow();
      await Promise.all([loadAccounts(), loadMessages(), loadScheduled()]);
      setSearchTick((t) => t + 1);
      setToast(r.errors.length ? `Verificat. Probleme la: ${r.errors.map((e) => e.name).join(", ")}`
        : r.finished ? "Toate conturile au fost verificate." : "Unele conturi răspund greu; verificarea continuă în fundal.");
    } catch (e) { setToast((e as Error).message); }
    finally { clearInterval(poll); setSyncing(false); setSyncPct(null); }
  };
  sendReceiveRef.current = sendReceive;
  printRef.current = open && !open.loading && !draft ? () => printMessage(open, session.name) : null;

  if (!logged) return <Login onDone={() => setLogged(true)} />;

  const openMessage = async (m: MessageRow, members?: number[]) => {
    // A conversation row: the other unread mails in it become read too.
    const others = (members ?? []).filter((id) => id !== m.id && messages.some((x) => x.id === id && !x.is_read));
    if (others.length) {
      setMessages((ms) => ms.map((x) => (others.includes(x.id) ? { ...x, is_read: 1 } : x)));
      void api.setRead(others, true).then(() => loadAccounts()).catch(() => {});
    }
    // Show the header at once; the text follows as soon as it arrives.
    openIdRef.current = m.id;
    setOpen({ id: m.id, folder_id: m.folder_id ?? folderId ?? 0, subject: m.subject, from_addr: m.from_addr, to_addr: m.to_addr, date: m.date,
      message_id: null, body: null, readBy: [], claim: m.claimed_by ? { name: m.claimed_by, at: "", mine: !!m.claimed_by_me } : null,
      danger: m.danger_by ? { name: m.danger_by, at: "", mine: false } : null, loading: true });
    if (!m.is_read) setMessages((ms) => ms.map((x) => (x.id === m.id ? { ...x, is_read: 1 } : x)));
    // Opened before on this device: show that copy at once, then refresh it from the server.
    void api.messageSaved(m.id).then((saved) => {
      if (saved && openIdRef.current === m.id) setOpen((cur) => (cur?.id === m.id && cur.loading ? saved : cur));
    });
    let r;
    try { r = await api.message(m.id); } catch (e) { setToast((e as Error).message); return; }
    if (openIdRef.current !== m.id) return; // another mail was opened meanwhile
    setOpen(r.data);
    if (!m.is_read) {
      setMessages((ms) => ms.map((x) => (x.id === m.id ? { ...x, is_read: 1 } : x)));
      if (r.offline) void api.setRead([m.id], true);
      void loadAccounts();
    }
  };
  // Each colleague arranges the mailboxes in their own order.
  const saveOrder = (list: Account[]) => { setAccounts(list); void api.setAccountOrder(list.map((a) => a.id)).catch(() => {}); };
  const moveAccount = (id: number, toIndex: number) => {
    const list = accounts.filter((a) => a.id !== id);
    list.splice(Math.max(0, Math.min(toIndex, list.length)), 0, accounts.find((a) => a.id === id)!);
    saveOrder(list);
  };
  // "Mă ocup eu": show colleagues who is handling a mail.
  const setClaim = async (takeOver: boolean, releaseIt = false) => {
    if (!open) return;
    try {
      const r = releaseIt ? await api.release(open.id) : await api.claim(open.id, takeOver);
      setOpen({ ...open, claim: r.claim });
      setMessages((ms) => ms.map((x) => (x.id === open.id ? { ...x, claimed_by: r.claim?.name ?? null, claimed_by_me: r.claim?.mine ? 1 : 0 } : x)));
      setConfirmTake(false);
    } catch (e) { setToast((e as Error).message); void api.message(open.id).then((r) => setOpen(r.data)).catch(() => {}); }
  };
  // "⚠ Periculos": a red warning for every colleague (phishing, virus).
  const setDanger = async (on: boolean) => {
    if (!open) return;
    try {
      const id = open.id;
      const r = on ? await api.markDanger(id) : await api.clearDanger(id);
      // The mail may have finished loading meanwhile: keep that, only change the warning.
      setOpen((cur) => (cur?.id === id ? { ...cur, danger: r.danger } : cur));
      const mid = open.message_id ?? rowOf(id)?.message_id;
      setMessages((ms) => ms.map((x) => (x.id === id || (mid && x.message_id === mid) ? { ...x, danger_by: r.danger?.name ?? null } : x)));
      setConfirmDanger(false);
      if (on) setToast("Mailul este marcat periculos pentru toți colegii.");
    } catch (e) { setToast((e as Error).message); }
  };
  // Opening an attachment of a dangerous mail needs an explicit yes.
  const attGuard = (go: () => void) => {
    if (open?.danger && !window.confirm(`⚠ ATENȚIE: ${open.danger.name} a marcat acest mail ca PERICULOS (posibil virus sau înșelătorie).\n\nNu deschideți atașamentul decât dacă știți sigur că e în regulă.\n\nÎl deschideți totuși?`)) return;
    go();
  };
  const deleteForMe = async (m: { id: number }) => {
    const removed = messages.find((x) => x.id === m.id);
    const removedRes = results?.find((x) => x.id === m.id);
    await api.hide([m.id], true);
    setMessages((ms) => ms.filter((x) => x.id !== m.id));
    setResults((rs) => rs && rs.filter((x) => x.id !== m.id));
    if (open?.id === m.id) setOpen(null);
    void loadAccounts();
    setToast("Mesaj șters doar pentru dumneavoastră. Colegii îl văd în continuare.", async () => {
      await api.hide([m.id], false);
      if (removed) setMessages((ms) => [...ms, removed].sort((a, b) => b.date.localeCompare(a.date)));
      if (removedRes) setResults((rs) => rs && [...rs, removedRes].sort((a, b) => b.date.localeCompare(a.date)));
      void loadAccounts();
      setToast("");
    });
  };

  // "Șterse de mine" → back where it was (only for this colleague; the mailbox never changed).
  const restoreForMe = async (ids: number[]) => {
    try {
      await api.hide(ids, false);
      setResults((rs) => rs && rs.filter((x) => !ids.includes(x.id)));
      if (open && ids.includes(open.id)) setOpen(null);
      setSelected((s) => { const n = new Set(s); ids.forEach((i) => n.delete(i)); return n; });
      void loadAccounts(); void loadMessages();
      setToast(`${ids.length} ${ids.length === 1 ? "mesaj restaurat" : "mesaje restaurate"}: ${ids.length === 1 ? "a revenit" : "au revenit"} în dosarul ${ids.length === 1 ? "lui" : "lor"}.`);
    } catch (e) { setToast((e as Error).message); }
  };

  const toggleRead = async (m: MessageRow, members?: number[]) => {
    const ids = members?.length ? members : [m.id];
    await api.setRead(ids, !m.is_read);
    setMessages((ms) => ms.map((x) => (ids.includes(x.id) ? { ...x, is_read: m.is_read ? 0 : 1 } : x)));
    void loadAccounts();
  };
  const mark = async (ids: number[], m: { flagged?: boolean; categories?: string[]; remindAt?: string | null }) => {
    await api.marks(ids, m).catch((e) => setToast((e as Error).message));
    const patch = (x: MessageRow): MessageRow => (!ids.includes(x.id) ? x : {
      ...x, ...(m.flagged !== undefined ? { flagged: m.flagged ? 1 : 0 } : {}), ...(m.categories ? { categories: m.categories.join(",") } : {}),
      ...(m.remindAt !== undefined ? { remind_at: m.remindAt, reminded: 0 } : {}) });
    if (m.remindAt) {
      setMessages((ms) => ms.filter((x) => !ids.includes(x.id)));
      setResults((rs) => rs && rs.filter((x) => !ids.includes(x.id)));
      if (open && ids.includes(open.id)) setOpen(null);
      setToast(`Revine necitit pe ${new Date(m.remindAt).toLocaleString("ro-RO", { weekday: "long", hour: "2-digit", minute: "2-digit" })}.`);
      void loadAccounts();
    } else {
      setMessages((ms) => ms.map(patch));
      setResults((rs) => rs && rs.map(patch));
      if (view?.snoozed && m.remindAt === null) setSearchTick((t) => t + 1);
    }
  };
  const moveTo = async (ids: number[], f: Folder, rule?: { accountId: number; sender: string }) => {
    try {
      const r = await api.move(ids, f.id);
      let extra = "";
      if (rule) {
        await api.admin.addRule({ account_id: rule.accountId, field: "from", contains: rule.sender, folder_path: f.path });
        extra = ` Regulă creată: mailurile noi de la ${rule.sender} merg automat acolo.`;
      }
      // In search results the mail stays listed (now in its new folder); in a folder view it leaves.
      setMessages((ms) => ms.filter((x) => !ids.includes(x.id)));
      setResults((rs) => rs && rs.map((x) => ids.includes(x.id) ? { ...x, folder_id: f.id, folder_name: f.path } : x));
      if (open && ids.includes(open.id)) setOpen(null);
      setSelected((s) => { const n = new Set(s); ids.forEach((i) => n.delete(i)); return n; });
      setToast(`${r.moved} ${r.moved === 1 ? "mesaj mutat" : "mesaje mutate"} în ${folderLabel(f)}.${extra}`);
      void loadAccounts();
    } catch (e) { setToast((e as Error).message); }
  };
  // "Nu mă interesează": personal. The sender's mail (every account) leaves my inbox for
  // my "Nu mă interesează" view; colleagues see nothing change.
  const notInterested = async (m: { id: number }) => {
    try {
      const { sender } = await api.notInterested(m.id);
      const gone = (x: MessageRow) => x.id === m.id || senderAddr(x.from_addr) === sender;
      setMessages((ms) => ms.filter((x) => !gone(x)));
      setResults((rs) => rs && rs.filter((x) => !gone(x)));
      if (open && (open.id === m.id || senderAddr(open.from_addr) === sender)) setOpen(null);
      setSelected((s) => { const n = new Set(s); n.delete(m.id); return n; });
      setToast(`Mailurile de la ${sender} merg de acum în „Nu mă interesează”, doar pentru dumneavoastră. Colegii le văd în continuare.`,
        async () => { await api.unignoreSender(sender); void loadMessages(); setSearchTick((t) => t + 1); void loadAccounts(); });
      void loadAccounts();
    } catch (e) { setToast((e as Error).message); }
  };
  const interestedAgain = async (m: { id: number; from_addr: string }) => {
    const sender = senderAddr(m.from_addr);
    try {
      await api.unignoreSender(sender);
      setResults((rs) => rs && rs.filter((x) => senderAddr(x.from_addr) !== sender));
      if (open && senderAddr(open.from_addr) === sender) setOpen(null);
      setToast(`Mailurile de la ${sender} revin în Inbox.`);
      void loadAccounts(); void loadMessages();
    } catch (e) { setToast((e as Error).message); }
  };
  const rowOf = (id: number) => results?.find((x) => x.id === id) ?? messages.find((x) => x.id === id);
  // Groups a selection by account so "Mută" works in search results and views too.
  const moveGroups = (ids: number[]): MoveGroup[] => {
    const by = new Map<number, { account: Account; ids: number[]; folders: Set<number>; senders: Set<string> }>();
    for (const id of ids) {
      const row = rowOf(id); const fid = row?.folder_id ?? folder?.id;
      const acc = accounts.find((a) => a.folders.some((f) => f.id === fid)); if (!acc || fid == null) continue;
      const g = by.get(acc.id) ?? { account: acc, ids: [], folders: new Set(), senders: new Set() };
      g.ids.push(id); g.folders.add(fid); if (row) g.senders.add(senderAddr(row.from_addr)); by.set(acc.id, g);
    }
    const all = [...by.values()];
    const senders = new Set(all.flatMap((g) => [...g.senders]));
    return all.map((g) => ({ account: g.account, ids: g.ids, current: g.folders.size === 1 ? [...g.folders][0] : undefined,
      sender: all.length === 1 && senders.size === 1 ? [...senders][0] : undefined }));
  };
  const pick = (m: MessageRow, shift: boolean) => {
    const ids = visible.map((x) => x.id);
    const next = new Set(selected);
    const on = !selected.has(m.id);
    if (shift && lastPick != null && ids.includes(lastPick)) {
      const [a, b] = [ids.indexOf(lastPick), ids.indexOf(m.id)].sort((x, y) => x - y);
      ids.slice(a, b + 1).forEach((id) => (on ? next.add(id) : next.delete(id)));
    } else if (on) next.add(m.id); else next.delete(m.id);
    setSelected(next); setLastPick(m.id);
  };
  const loadMore = async () => {
    if (folderId == null || !messages.length) return;
    const more = await api.moreMessages(folderId, messages[messages.length - 1].date, onlyUnread);
    setMessages((ms) => [...ms, ...more.filter((m) => !ms.some((x) => x.id === m.id))]);
    setHasMore(more.length >= 200);
  };
  const readAll = async () => {
    if (folderId == null) return;
    const r = await api.readAll(folderId);
    setConfirmAll(false);
    void loadMessages(); void loadAccounts();
    setToast(`${r.marked} mesaje marcate citite doar pentru dumneavoastră.`);
  };
  const allPicked = visible.length > 0 && visible.every((m) => selected.has(m.id));
  const bulkRead = async (read: boolean) => {
    const ids = [...selected];
    await api.setRead(ids, read);
    setMessages((ms) => ms.map((x) => (selected.has(x.id) ? { ...x, is_read: read ? 1 : 0 } : x)));
    setSelected(new Set());
    void loadAccounts();
    setToast(`${ids.length} ${ids.length === 1 ? "mesaj marcat" : "mesaje marcate"} ${read ? "citite" : "necitite"} doar pentru dumneavoastră.`);
  };
  const bulkDelete = async () => {
    const ids = [...selected];
    const removed = messages.filter((x) => selected.has(x.id));
    const removedRes = results?.filter((x) => selected.has(x.id)) ?? [];
    await api.hide(ids, true);
    setMessages((ms) => ms.filter((x) => !selected.has(x.id)));
    // Search results and views (flagged, categories) list mail too: drop it there as well.
    setResults((rs) => rs && rs.filter((x) => !selected.has(x.id)));
    if (open && selected.has(open.id)) setOpen(null);
    setSelected(new Set());
    void loadAccounts();
    setToast(`${ids.length} ${ids.length === 1 ? "mesaj șters" : "mesaje șterse"} doar pentru dumneavoastră. Colegii le văd în continuare.`, async () => {
      await api.hide(ids, false);
      setMessages((ms) => [...ms, ...removed].sort((a, b) => b.date.localeCompare(a.date)));
      setResults((rs) => rs && [...rs, ...removedRes].sort((a, b) => b.date.localeCompare(a.date)));
      void loadAccounts();
      setToast("");
    });
  };
  const newDraft = (over: Partial<Draft> = {}): Draft =>
    ({ accountId: account?.id ?? accounts[0]?.id, to: "", cc: "", subject: "", text: "", ...over });
  // Answer from the mailbox the mail arrived in (it can still be changed in "De la").
  const accountOf = (m: MessageFull) => accounts.find((a) => a.folders.some((f) => f.id === m.folder_id))?.id;
  const reply = (all: boolean) => {
    if (!open) return;
    setDraft(newDraft({
      to: open.from_addr,
      cc: all ? open.to_addr : "",
      subject: open.subject.match(/^re:/i) ? open.subject : `Re: ${open.subject}`,
      inReplyTo: open.message_id ?? undefined,
      replyToId: open.id,
      quote: { kind: "reply", message: open },
      accountId: accountOf(open) ?? account?.id ?? accounts[0]?.id,
    }));
  };
  const forward = () => open && setDraft(newDraft({
    subject: open.subject.match(/^fw:/i) ? open.subject : `Fw: ${open.subject}`,
    quote: { kind: "forward", message: open },
    accountId: accountOf(open) ?? account?.id ?? accounts[0]?.id,
  }));

  return (
    <div className={`app ${open ? "reading" : folderId ? "listing" : ""}`}>
      <header className="topbar">
        <BrandLogo className="top-logo" />
        <button className="primary" onClick={() => setDraft(newDraft())}>✉ Mesaj nou</button>
        <button className="ghost phone-only" title="Caută" onClick={() => setPhoneSearch(!phoneSearch)}>🔍</button>
        <span className={`search-wrap ${phoneSearch ? "phone-open" : ""}`}>
          <select className="scope" value={scope} title="Unde caut" onChange={(e) => setScope(e.target.value)}>
            <option value="all">Toate conturile</option>
            <option value="current">Contul curent{currentAccountId ? ` (${accounts.find((a) => a.id === currentAccountId)?.name})` : ""}</option>
            {accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
          </select>
          <input className="search" type="search" placeholder={`Caută după nume, telefon, text, atașament… ${scopeAccount ? "(un cont)" : "(toate conturile)"}`}
            title={'Caută în subiect, expeditor, destinatari (Către, Cc), textul mailului, numere de telefon (scrise oricum) și numele atașamentelor. Puneți textul între ghilimele pentru o expresie exactă, de ex. "ofertă folie".'}
            value={search} onChange={(e) => setSearch(e.target.value)} />
          <button className={`ghost filt ${filtersOpen || Object.values(filters).some(Boolean) ? "on" : ""}`} title="Căutare avansată" onClick={() => setFiltersOpen(!filtersOpen)}>⚙</button>
          {filtersOpen && (
            <div className="filters">
              <label>De la <input value={filters.from ?? ""} onChange={(e) => setFilters({ ...filters, from: e.target.value })} placeholder="nume sau adresă" /></label>
              <label>Din data <input type="date" value={filters.after ?? ""} onChange={(e) => setFilters({ ...filters, after: e.target.value })} /></label>
              <label>Până la <input type="date" value={filters.before ?? ""} onChange={(e) => setFilters({ ...filters, before: e.target.value })} /></label>
              <label>Către / Cc <input value={filters.to ?? ""} onChange={(e) => setFilters({ ...filters, to: e.target.value })} placeholder="nume sau adresă" /></label>
              <label>Atașament <input value={filters.attName ?? ""} onChange={(e) => setFilters({ ...filters, attName: e.target.value })} placeholder="numele fișierului" /></label>
              <label className="check"><input type="checkbox" checked={!!filters.attachments} onChange={(e) => setFilters({ ...filters, attachments: e.target.checked })} /> Cu atașamente</label>
              <label className="check"><input type="checkbox" checked={!!filters.unread} onChange={(e) => setFilters({ ...filters, unread: e.target.checked })} /> Doar necitite</label>
              <div className="row-btns"><button onClick={() => { setFilters({}); setSearch(""); setScope("all"); }}>Șterge filtrele</button><button className="primary" onClick={() => setFiltersOpen(false)}>Gata</button></div>
            </div>
          )}
        </span>
        <button className="ghost sendrecv" disabled={syncing}
          title={syncing && syncPct?.account ? `Se verifică: ${syncPct.account}` : "Trimite mesajele care așteaptă și verifică acum toate conturile (F9)"}
          style={syncing ? { ["--pct" as string]: `${syncPct?.percent ?? 0}%` } : undefined} onClick={() => void sendReceive()}>
          {syncing ? `⟳ Se verifică… ${syncPct?.percent ?? 0}%` : "⟳ Trimite/Primește"}</button>
        <UpdateButton />
        {offline && <span className="offline">Offline</span>}
        {push !== "unsupported" && (
          <button className="ghost bell" title={push === "on" ? "Notificări pornite pe acest dispozitiv (clic pentru oprire)" : push === "blocked" ? "Notificările sunt blocate în setările browserului" : "Pornește notificările pentru mailuri noi"}
            onClick={async () => {
              try {
                if (push === "on") { await disablePush(); setToast("Notificări oprite pe acest dispozitiv."); }
                else { await enablePush(); setToast("Notificări pornite pe acest dispozitiv."); }
                setPush(await pushState());
              } catch (e) { setToast((e as Error).message); }
            }}>{push === "on" ? "🔔" : "🔕"}</button>
        )}
        <span className="user">{session.name}</span>
        {session.isAdmin && <button className="ghost" onClick={() => setAdminOpen(!adminOpen)}>⚙ Administrare</button>}
        <button className="ghost" onClick={() => { session.clear(); setAdminOpen(false); setAccounts([]); setFolderId(null); setMessages([]); setOpen(null); setLogged(false); }}>Ieșire</button>
      </header>

      {/* Administrators see mailbox errors right away, without opening Administrare. */}
      {session.isAdmin && !adminOpen && (() => {
        const bad = accounts.filter((a) => a.last_error);
        const key = bad.map((a) => `${a.id}:${a.last_error}`).join("|");
        if (!bad.length || hideAlerts === key) return null;
        return (
          <div className="admin-alert">
            <span>⚠ {bad.length === 1 ? "Un cont are probleme" : `${bad.length} conturi au probleme`}: {bad.map((a) => <span key={a.id}><b>{a.name}</b> ({(a.last_error ?? "").slice(0, 160)}) </span>)}</span>
            <button onClick={() => setAdminOpen(true)}>Detalii</button>
            <button className="ghost" title="Ascunde până apare altă eroare" onClick={() => setHideAlerts(key)}>✕</button>
          </div>
        );
      })()}
            {adminOpen ? <Admin onClose={() => { setAdminOpen(false); void loadAccounts(); }} /> : <>

      <nav className="folders">
        <div className="folders-head">
          {scheduled.length > 0 && <button className="ghost sched-link" title="Mesaje programate sau care așteaptă să plece" onClick={() => { setShowScheduled(true); void loadScheduled(); }}>🕒 De trimis ({scheduled.length})</button>}
          <button className={`ghost arrange ${arranging ? "on" : ""}`} onClick={() => setArranging(!arranging)} title="Aranjează conturile">{arranging ? "✓ Gata" : "⇅ Aranjează"}</button>
        </div>
          <div className="views">
            <button className={`folder ${view?.flagged ? "active" : ""}`} onClick={() => setView({ flagged: true })}><span>⚑ Cu steguleț</span></button>
            <button className={`folder ${view?.snoozed ? "active" : ""}`} onClick={() => setView({ snoozed: true })}><span>⏰ Amânate</span></button>
            <button className={`folder ${view?.ignored ? "active" : ""}`} onClick={() => setView({ ignored: true })} title="Mailurile de la expeditorii marcați „Nu mă interesează”, din toate conturile. Doar pentru dumneavoastră."><span>🚫 Nu mă interesează</span></button>
            <button className={`folder ${view?.deleted ? "active" : ""}`} onClick={() => setView({ deleted: true })} title="Mailurile șterse de dumneavoastră (doar pentru dumneavoastră), din toate conturile. De aici le puteți restaura."><span>🗑 Șterse de mine</span></button>
            {categories.map((c) => (
              <button key={c.name} className={`folder ${view?.category === c.name ? "active" : ""}`} onClick={() => setView({ category: c.name })}>
                <span><i className="dot" style={{ background: c.color }} />{c.name}</span></button>
            ))}
          </div>
        {accounts.map((a, i) => (
          <div key={a.id} className={`account ${dragId === a.id ? "dragging" : ""}`}
            draggable onDragStart={() => setDragId(a.id)} onDragEnd={() => setDragId(null)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); if (dragId !== null && dragId !== a.id) moveAccount(dragId, i); setDragId(null); }}>
            <div className={`account-name ${openAcc === a.id ? "open" : ""}`} title={a.last_error ?? a.email}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("button")) return;
                if (openAcc === a.id) { setOpenAcc(null); return; }
                setOpenAcc(a.id);
                const ib = inboxOf(a); if (ib) { setFolderId(ib.id); setView(null); setSearch(""); }
              }}>
              <span className="grip" aria-hidden>⋮⋮</span><span className="acc-caret">{openAcc === a.id ? "▾" : "▸"}</span>
              <span className="acc-label">{a.name}{a.last_error && " ⚠"}</span>
              <button className="ghost add-folder" title="Dosar nou în acest cont" onClick={() => { setNewFolder({ accountId: a.id, name: "" }); setOpenAcc(a.id); }}>+</button>
              {openAcc !== a.id && (inboxOf(a)?.unread ?? 0) > 0 && <b className="acc-count">{inboxOf(a)!.unread}</b>}
              {arranging && (
                <span className="order-btns">
                  <button className="ghost" disabled={i === 0} onClick={() => moveAccount(a.id, i - 1)} aria-label="Mută sus">↑</button>
                  <button className="ghost" disabled={i === accounts.length - 1} onClick={() => moveAccount(a.id, i + 1)} aria-label="Mută jos">↓</button>
                </span>
              )}
            </div>
            {newFolder?.accountId === a.id && (
              <form className="new-folder" onSubmit={async (e) => {
                e.preventDefault();
                try { await api.createFolder(a.id, newFolder.name.trim()); setNewFolder(null); void loadAccounts(); setToast("Dosar creat."); }
                catch (x) { setToast((x as Error).message); }
              }}>
                <input autoFocus value={newFolder.name} placeholder="Nume dosar" onChange={(e) => setNewFolder({ ...newFolder, name: e.target.value })} />
                <button disabled={!newFolder.name.trim()}>OK</button><button type="button" className="ghost" onClick={() => setNewFolder(null)}>✕</button>
              </form>
            )}
            {openAcc === a.id && <AccountFolders account={a} folderId={view || results ? null : folderId}
              onOpen={(f) => { setFolderId(f.id); setView(null); setSearch(""); }}
              onHide={async (f, hidden) => { await api.hideFolder(f.id, hidden).catch((e) => setToast((e as Error).message)); void loadAccounts(); }} />}
          </div>
        ))}
      </nav>

      <section className="list">
        <div className="list-top">
        <div className="list-head">
          <button className="ghost back" onClick={() => setFolderId(null)}>‹</button>
          <b>{results ? `${view?.flagged ? "⚑ Cu steguleț" : view?.snoozed ? "⏰ Amânate" : view?.ignored ? "🚫 Nu mă interesează" : view?.deleted ? "🗑 Șterse de mine" : view?.category ? `🏷 ${view.category}` : "Rezultate căutare"} (${results.length}${results.length >= 200 ? "+" : ""})${deepSearch ? " · caut și pe server…" : searchFailed ? " · căutarea nu a reușit, încearcă din nou" : ""}` : <>{account?.name} · {folder ? folderLabel(folder) : ""}</>}</b>
          <label className="filter" title="Grupează mailurile cu același subiect"><input type="checkbox" checked={threads} onChange={(e) => setThreads(e.target.checked)} /> Conversații</label>
          <label className="filter"><input type="checkbox" checked={onlyUnread} onChange={(e) => setOnlyUnread(e.target.checked)} /> Necitite</label>
        </div>
        <div className={`bulk-bar ${selected.size ? "active" : ""}`}>
          <label title="Selectează toate"><input type="checkbox" checked={allPicked}
            onChange={() => setSelected(allPicked ? new Set() : new Set(visible.map((m) => m.id)))} /> {selected.size ? `${selected.size} selectate` : "Selectează"}</label>
          {selected.size > 0 && <>
            <button onClick={() => void bulkRead(true)}>Citite</button>
            <button onClick={() => void bulkRead(false)}>Necitite</button>
            <button onClick={() => void mark([...selected], { flagged: !visible.filter((m) => selected.has(m.id)).every((m) => m.flagged) })} title="Steguleț">⚑</button>
            <CategoryMenu all={categories} current={[]} onEdit={() => setCatEdit(true)} onSet={(names) => void mark([...selected], { categories: names })} />
            <RemindMenu active={false} onSet={(d) => { void mark([...selected], { remindAt: d && d.toISOString() }); setSelected(new Set()); }} />
            <MoveMenu groups={moveGroups([...selected])} isAdmin={session.isAdmin} onMove={(ids, f, rule) => void moveTo(ids, f, rule)} />
            {view?.deleted
              ? <button onClick={() => void restoreForMe([...selected])} title="Mailurile revin în dosarele lor">↩ Restaurează</button>
              : <button onClick={() => void bulkDelete()} title="Șterge doar pentru mine: mailurile rămân pe server și la colegi">🗑 Șterge</button>}
            <button className="ghost" title="Renunță la selecție" onClick={() => setSelected(new Set())}>✕</button>
          </>}
          {selected.size === 0 && (folder?.unread ?? 0) > 0 && (confirmAll
            ? <button onClick={() => void readAll()}>Sigur marcați {folder!.unread} mesaje citite?</button>
            : <button onClick={() => setConfirmAll(true)} title="Doar pentru dumneavoastră">✓ Toate citite</button>)}
        </div>
        </div>
        {shown.map(({ m, count, key, child, members }) => (
          <div key={m.id} className={`row ${m.danger_by ? "danger" : ""} ${child ? "child" : ""} ${m.is_read ? "" : "unread"} ${open?.id === m.id ? "active" : ""} ${selected.has(m.id) ? "picked" : ""}`}
            onClick={(e) => (e.ctrlKey || e.metaKey || e.shiftKey || selected.size ? pick(m, e.shiftKey) : void openMessage(m, members))}>
            <input type="checkbox" className="pick" checked={selected.has(m.id)} onClick={(e) => { e.stopPropagation(); pick(m, e.shiftKey); }} onChange={() => {}} />
            <div className="row-top"><span className="from">{m.sent ? <><span className="sent-tag" title="Trimis din acest cont">📤 Trimis</span> către {senderName(m.to_addr.split(",")[0] ?? "")}</> : senderName(m.from_addr)}</span><span className="date">{formatDate(m.date)}</span></div>
            <div className="row-subject">
              {count > 1 && <button className="ghost thread-count" title="Arată toată conversația" onClick={(e) => { e.stopPropagation(); setExpanded(expanded === key ? null : key); }}>{expanded === key ? "▾" : "▸"} {count}</button>}
              {m.danger_by && <span className="danger-tag" title={`Marcat periculos de ${m.danger_by}`}>⚠ PERICULOS</span>}
              {m.has_attachments ? "📎 " : ""}{m.subject || "(fără subiect)"}
              {!!m.flagged && <span className="flag" title="Steguleț">⚑</span>}
              {!!m.reminded && <span className="remind" title="Amintire">⏰</span>}
              {view?.snoozed && m.remind_at && <span className="muted small"> · revine {new Date(m.remind_at).toLocaleString("ro-RO", { weekday: "short", hour: "2-digit", minute: "2-digit" })}</span>}
            </div>
            <CategoryPills names={m.categories ?? ""} all={categories} />
            {m.account_name && <div className="row-where">{m.account_name} · {m.folder_name}</div>}
            {m.claimed_by && <div className={`claim-tag ${m.claimed_by_me ? "mine" : ""}`}>✋ {m.claimed_by_me ? "Mă ocup eu" : `Se ocupă ${m.claimed_by}`}</div>}
            {m.snippet && <div className="row-snippet">{m.snippet}</div>}
            <span className="row-tools">
              <button className={`ghost ${m.flagged ? "flag" : ""}`} title={m.flagged ? "Scoate stegulețul" : "Pune steguleț"} onClick={(e) => { e.stopPropagation(); void mark([m.id], { flagged: !m.flagged }); }}>⚑</button>
              {m.sent ? null : view?.ignored
                ? <button className="ghost" title="Mă interesează din nou: mailurile de la acest expeditor revin în Inbox" onClick={(e) => { e.stopPropagation(); void interestedAgain(m); }}>↩</button>
                : <button className="ghost" title="Nu mă interesează: citit și, doar pentru mine, mailurile de la acest expeditor (și cele viitoare) merg în „Nu mă interesează”" onClick={(e) => { e.stopPropagation(); void notInterested(m); }}>🚫</button>}
              {view?.deleted
                ? <button className="ghost" title="Restaurează: mailul revine în dosarul lui" onClick={(e) => { e.stopPropagation(); void restoreForMe([m.id]); }}>↩</button>
                : <button className="ghost" title="Șterge doar pentru mine" onClick={(e) => { e.stopPropagation(); void deleteForMe(m); }}>🗑</button>}
              <button className="ghost" title={m.is_read ? "Marchează necitit" : "Marchează citit"} onClick={(e) => { e.stopPropagation(); void toggleRead(m, members); }}>{m.is_read ? "✉" : "✓"}</button>
            </span>
          </div>
        ))}
        {!visible.length && <p className="empty">{searching && !results ? "Se caută…" : searching && deepSearch ? "Caut și pe serverele de mail…" : onlyUnread ? "Niciun mesaj necitit." : "Niciun mesaj."}</p>}
        {!searching && folder?.last_error && <p className="empty">⚠ Dosarul nu s-a putut sincroniza: {folder.last_error}</p>}
        {hasMore && !search && <button className="ghost more" onClick={() => void loadMore()}>Încarcă mai multe…</button>}
      </section>

      <article className="reader">
        {open ? (
          <>
            <button className="ghost back" onClick={() => setOpen(null)}>‹ Înapoi</button>
            {open.danger && (
              <div className="danger-bar" role="alert">
                <span>⚠ <b>MAIL PERICULOS</b> — marcat de {open.danger.mine ? "dumneavoastră" : <b>{open.danger.name}</b>}{open.danger.at && ` (${new Date(open.danger.at.replace(" ", "T") + "Z").toLocaleString("ro-RO")})`}.
                  Posibil virus sau înșelătorie: nu deschideți atașamentele, nu apăsați pe linkuri și nu răspundeți.</span>
                {(open.danger.mine || session.isAdmin) && (confirmDanger
                  ? <button onClick={() => void setDanger(false)}>Sigur nu e periculos?</button>
                  : <button onClick={() => setConfirmDanger(true)}>Nu e periculos</button>)}
              </div>
            )}
            <h2>{open.subject || "(fără subiect)"}</h2>
            <div className="meta">
              <div><b>{open.from_addr}</b></div>
              <div>Către: {open.to_addr}</div>
              {open.cc_addr && <div>Cc: {open.cc_addr}</div>}
              <div>{new Date(open.date).toLocaleString("ro-RO")}</div>
              <div className="readby">Citit de: {open.loading ? "…" : open.readBy.map((r) => r.display_name).join(", ") || "nimeni"}</div>
            </div>
            <div className={`claim-bar ${open.claim ? (open.claim.mine ? "mine" : "other") : ""}`}>
              {!open.claim && <><span>Nu s-a ocupat nimeni încă de acest mail.</span><button className="primary" onClick={() => void setClaim(false)}>✋ Mă ocup eu</button></>}
              {open.claim?.mine && <><span>✋ <b>Vă ocupați dumneavoastră</b> de acest mail {open.claim.at && `(din ${new Date(open.claim.at.replace(" ", "T") + "Z").toLocaleString("ro-RO")})`}. Colegii văd asta.</span><button onClick={() => void setClaim(false, true)}>Renunț</button></>}
              {open.claim && !open.claim.mine && <>
                <span>✋ <b>Se ocupă {open.claim.name}</b> {open.claim.at && `(din ${new Date(open.claim.at.replace(" ", "T") + "Z").toLocaleString("ro-RO")})`}.</span>
                {confirmTake
                  ? <button className="danger" onClick={() => void setClaim(true)}>Sigur preiau de la {open.claim.name}?</button>
                  : <button onClick={() => setConfirmTake(true)}>Preiau eu</button>}
              </>}
            </div>
            <div className="actions">
              <button onClick={() => reply(false)}>Răspunde</button>
              <button onClick={() => reply(true)}>Răspunde tuturor</button>
              <button onClick={forward}>Redirecționează</button>
              {aiEnabled && <button className={translating ? "flag-on" : ""} onClick={() => setTranslating((t) => !t)} title="Traduce mailul cu asistentul AI (doar pentru dumneavoastră)">🌐 {translating ? "Ascunde traducerea" : "Traduce"}</button>}
              <button disabled={!!open.loading} onClick={() => printMessage(open, session.name)} title="Printează mailul (Ctrl+P)">🖨 Print</button>
              <button className={rowOf(open.id)?.flagged ? "flag-on" : ""} onClick={() => void mark([open.id], { flagged: !rowOf(open.id)?.flagged })} title="Doar pentru dumneavoastră">⚑ {rowOf(open.id)?.flagged ? "Scoate stegulețul" : "Steguleț"}</button>
              <CategoryMenu all={categories} current={(rowOf(open.id)?.categories ?? "").split(",").filter(Boolean)} onEdit={() => setCatEdit(true)} onSet={(names) => void mark([open.id], { categories: names })} />
              <RemindMenu active={!!rowOf(open.id)?.remind_at} onSet={(d) => void mark([open.id], { remindAt: d && d.toISOString() })} />
              <MoveMenu groups={accounts.filter((a) => a.folders.some((f) => f.id === open.folder_id)).map((a) => ({ account: a, ids: [open.id], current: open.folder_id }))} onMove={(ids, f) => void moveTo(ids, f)} />
              {rowOf(open.id)?.sent ? null : view?.ignored
                ? <button className="right" onClick={() => open && void interestedAgain(open)} title="Mailurile de la acest expeditor revin în Inbox">↩ Mă interesează din nou</button>
                : <button className="right" onClick={() => open && void notInterested(open)} title="Doar pentru dumneavoastră: citit, iar mailurile de la acest expeditor (și cele viitoare, din toate conturile) merg în „Nu mă interesează”. Colegii le văd în continuare.">🚫 Nu mă interesează</button>}
              {!open.danger && !rowOf(open.id)?.sent && <button className="warn" onClick={() => void setDanger(true)} title="Avertizează toți colegii: mail cu virus sau înșelătorie (phishing). Apare cu roșu la toți.">⚠ Periculos</button>}
              {view?.deleted
                ? <button className="primary" onClick={() => open && void restoreForMe([open.id])} title="Mailul revine în dosarul lui">↩ Restaurează</button>
                : <button onClick={() => open && void deleteForMe(open)} title="Mailul rămâne pe server și la colegi">🗑 Șterge pentru mine</button>}
            </div>
            <CategoryPills names={rowOf(open.id)?.categories ?? ""} all={categories} />
            {!!open.body?.attachments?.length && (
              <div className="att-list">
                {open.body.attachments.map((a) => (
                  <span key={a.index} className="att att-pair">
                    <button className="att-open" title="Deschide" onClick={() => attGuard(() => setViewing({ messageId: open.id, ...a }))}>
                      📎 {a.filename} <span className="muted">{formatSize(a.size)}</span></button>
                    <button className="att-dl" title="Deschide" onClick={() => attGuard(() => setViewing({ messageId: open.id, ...a }))}>👁 Deschide</button>
                    <button className="att-dl" title="Descarcă" aria-label={`Descarcă ${a.filename}`} onClick={() => attGuard(() => void downloadAttachment(open.id, a.index, a.filename).catch((e) => setToast((e as Error).message)))}>⬇ Descarcă</button>
                  </span>
                ))}
              </div>
            )}
            {translating && <TranslatePanel messageId={open.id} onClose={() => setTranslating(false)} />}
            {open.body?.html
              ? <MailFrame html={open.body.html} />
              : open.loading ? <p className="muted loading">Se încarcă mesajul…</p>
              : <pre className="body text">{open.body?.text ?? "Conținutul nu e disponibil offline."}</pre>}
          </>
        ) : <p className="empty">Selectează un mesaj.</p>}
      </article>

      </>}
      {showScheduled && <ScheduledPanel items={scheduled} accounts={accounts} reload={loadScheduled} onToast={setToast}
        onClose={() => setShowScheduled(false)}
        onEdit={(d) => { setShowScheduled(false); setDraft(d); }} />}
      {viewing && <AttachmentViewer att={viewing} onClose={() => setViewing(null)} />}
      {catEdit && <CategoryEditor initial={categories} onClose={() => setCatEdit(false)} onSave={async (l) => { await api.saveCategories(l); setCategories(await api.categories()); }} />}
      {draft && <Compose accounts={accounts} draft={draft} aiEnabled={aiEnabled} onClose={(r) => {
        setDraft(null);
        if (!r) return;
        void loadScheduled();
        // Check again once the 10 s of "Anulează" are over, so the mail that left drops out of "De trimis".
        if (r.scheduledId) setTimeout(() => void loadScheduled(), 13_000);
        setToast(r.text, r.undoable && r.scheduledId ? async () => {
          try { await api.cancelScheduled(r.scheduledId!); setToast("Trimiterea a fost anulată."); setDraft(r.draft); void loadScheduled(); }
          catch (e) { setToast((e as Error).message); }
        } : undefined);
      }} />}
      {toast.text && <div className="toast">{toast.text}{toast.undo && <button className="undo" onClick={toast.undo}>Anulează</button>}</div>}
    </div>
  );
}
