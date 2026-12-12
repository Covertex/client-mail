import DOMPurify from "dompurify";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Admin from "./Admin";
import { MailFrame, textToHtml } from "./MailFrame";
import { BodyEditor, type BodyEditorHandle } from "./BodyEditor";
import { api, DEMO, flushOutbox, session, type Account, type MessageFull, type MessageRow, type Signature } from "./backend";

const FOLDER_LABELS: Record<string, string> = {
  "\\Inbox": "Inbox", "\\Sent": "Trimise", "\\Drafts": "Ciorne", "\\Junk": "Spam", "\\Trash": "Coș de gunoi",
};
const FOLDER_ORDER = ["\\Inbox", "\\Sent", "\\Drafts", "\\Junk", "\\Trash"];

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
    <form className="login" onSubmit={async (e) => {
      e.preventDefault();
      try { const r = await api.login(u, p); session.save(r.token, r.name, r.isAdmin); onDone(); }
      catch (x) { setErr(String((x as Error).message)); }
    }}>
      <h1>Mail echipă</h1>
      <input placeholder="Utilizator" value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" />
      <input placeholder="Parolă" type="password" value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" />
      <button type="submit">Intră</button>
      {DEMO && <p className="hint">Demo cu date de test. Intrați ca <b>marius</b> (administrator, vede tot), <b>ana</b> sau <b>george</b>, cu orice parolă. Citiți un mail, apoi apăsați Ieșire și intrați ca alt coleg: mailul e tot necitit pentru el. Ca Marius, din Administrare alegeți ce conturi vede fiecare. La Răspunde, încercați ✨ Asistent (în demo e simulat; în aplicația reală scrie Claude).</p>}
      {err && <p className="error">{err}</p>}
    </form>
  );
}

interface Draft {
  accountId: number; to: string; cc: string; subject: string; text: string; inReplyTo?: string;
  replyToId?: number;                       // message the AI assistant answers
  quote?: { kind: "reply" | "forward"; message: MessageFull };  // original kept with its formatting
}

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

function Compose({ accounts, draft, aiEnabled, signature, onClose }: { accounts: Account[]; draft: Draft; aiEnabled: boolean; signature: Signature | null; onClose: (sent: string | null) => void }) {
  const [d, setD] = useState(draft); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const [withSig, setWithSig] = useState(!!signature);
  const [start, setStart] = useState<{ signatureHtml: string | null; quoteHtml: string | null } | null>(null);
  const editor = useRef<BodyEditorHandle>(null);
  const q = d.quote;
  useEffect(() => {
    api.composeStart(q ? { messageId: q.message.id, kind: q.kind } : undefined)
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
        <label>Către <input value={d.to} onChange={upd("to")} /></label>
        <label>Cc <input value={d.cc} onChange={upd("cc")} /></label>
        <label>Subiect <input value={d.subject} onChange={upd("subject")} /></label>
        {aiEnabled && <Assistant draft={d} onText={(t) => editor.current?.setReply(textToHtml(t))} />}
        <div className="toolbar">
          {tool("bold", <b>B</b>, "Îngroșat")}{tool("italic", <i>I</i>, "Cursiv")}{tool("underline", <u>U</u>, "Subliniat")}
          {tool("insertUnorderedList", "• Listă", "Listă")}
          {start?.signatureHtml && (
            <label className="check sig-toggle"><input type="checkbox" checked={withSig}
              onChange={(e) => { setWithSig(e.target.checked); editor.current?.setSignature(e.target.checked ? start.signatureHtml : null); }} /> Semnătura</label>
          )}
        </div>
        {start ? (
          <BodyEditor ref={editor} initialHtml={
            `<div id="raspuns">${draft.text ? textToHtml(draft.text) : "<br>"}</div>` +
            (start.signatureHtml && withSig ? `<div id="semnatura">${start.signatureHtml}</div>` : "") +
            (start.quoteHtml ? `<br><div id="original">${start.quoteHtml}</div>` : "")} />
        ) : <p className="muted">Se pregătește mesajul…</p>}
        {q && <p className="muted">Mailul original e în același corp, sub semnătură. Puteți șterge din el ce nu vreți să trimiteți.</p>}
        {err && <p className="error">{err}</p>}
        <div className="compose-actions">
          <button className="primary" disabled={busy || !d.to || !start} onClick={async () => {
            setBusy(true);
            try {
              const r = await api.send({
                accountId: d.accountId, to: d.to, cc: d.cc || undefined, subject: d.subject,
                text: editor.current!.text(), html: editor.current!.html(), inReplyTo: d.inReplyTo, withSignature: false,
              });
              onClose(r.queued ? "Ești offline. Mesajul pleacă automat când revine internetul." : "Mesaj trimis.");
            } catch (x) { setErr(String((x as Error).message)); setBusy(false); }
          }}>Trimite</button>
        </div>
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
  const [hasMore, setHasMore] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const openIdRef = useRef<number | null>(null);
  const loadedFolder = useRef<number | null>(null);
  // Bulk selection in the list. Actions only change this colleague's own view.
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [lastPick, setLastPick] = useState<number | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [signature, setSignature] = useState<Signature | null>(null);

  const loadAccounts = useCallback(async () => {
    const r = await api.accounts(); setAccounts(r.data); setOffline(r.offline);
    setFolderId((cur) => cur ?? r.data[0]?.folders.find((f) => f.special_use === "\\Inbox")?.id ?? null);
  }, []);
  const loadMessages = useCallback(async () => {
    if (folderId == null) return;
    const r = await api.messages(folderId, onlyUnread);
    // Keep the mail being read in the list even when the unread filter would drop it.
    setMessages((prev) => {
      const keep = openIdRef.current != null && loadedFolder.current === folderId && !r.data.some((m) => m.id === openIdRef.current) ? prev.filter((m) => m.id === openIdRef.current) : [];
      loadedFolder.current = folderId;
      return [...keep, ...r.data].sort((a, b) => b.date.localeCompare(a.date));
    });
    setHasMore(r.data.length >= 200); setOffline(r.offline);
  }, [folderId, onlyUnread]);

  useEffect(() => { if (logged) void loadAccounts().catch(() => {}); }, [logged, loadAccounts]);
  useEffect(() => { if (logged) void api.me().then((m) => { setAiEnabled(m.aiEnabled); setSignature(m.signature); }).catch(() => {}); }, [logged, adminOpen]);
  useEffect(() => { setConfirmTake(false); openIdRef.current = open?.id ?? null; }, [open?.id]);
  useEffect(() => setConfirmAll(false), [folderId]);
  useEffect(() => { setSelected(new Set()); setLastPick(null); }, [folderId]);
  useEffect(() => { setOpen(null); void loadMessages().catch(() => {}); }, [loadMessages]);
  useEffect(() => {
    if (!logged) return;
    const t = setInterval(() => { void flushOutbox(); void loadAccounts().catch(() => {}); void loadMessages().catch(() => {}); }, 30_000);
    return () => clearInterval(t);
  }, [logged, loadAccounts, loadMessages]);
  useEffect(() => { if (toast.text) { const t = setTimeout(() => setToast(""), toast.undo ? 8000 : 4000); return () => clearTimeout(t); } }, [toast]);

  const folder = useMemo(() => accounts.flatMap((a) => a.folders).find((f) => f.id === folderId), [accounts, folderId]);
  const account = accounts.find((a) => a.id === folder?.account_id);
  const visible = messages.filter((m) =>
    // The mail being read stays in the list even after it becomes read.
    (!onlyUnread || !m.is_read || m.id === open?.id) &&
    (!search || `${m.subject} ${m.from_addr} ${m.snippet ?? ""}`.toLowerCase().includes(search.toLowerCase())));

  if (!logged) return <Login onDone={() => setLogged(true)} />;

  const openMessage = async (m: MessageRow) => {
    const r = await api.message(m.id);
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
  const deleteForMe = async (m: { id: number }) => {
    const removed = messages.find((x) => x.id === m.id);
    await api.hide([m.id], true);
    setMessages((ms) => ms.filter((x) => x.id !== m.id));
    if (open?.id === m.id) setOpen(null);
    void loadAccounts();
    setToast("Mesaj șters doar pentru dumneavoastră. Colegii îl văd în continuare.", async () => {
      await api.hide([m.id], false);
      if (removed) setMessages((ms) => [...ms, removed].sort((a, b) => b.date.localeCompare(a.date)));
      void loadAccounts();
      setToast("");
    });
  };

  const toggleRead = async (m: MessageRow) => {
    await api.setRead([m.id], !m.is_read);
    setMessages((ms) => ms.map((x) => (x.id === m.id ? { ...x, is_read: m.is_read ? 0 : 1 } : x)));
    void loadAccounts();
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
    await api.hide(ids, true);
    setMessages((ms) => ms.filter((x) => !selected.has(x.id)));
    if (open && selected.has(open.id)) setOpen(null);
    setSelected(new Set());
    void loadAccounts();
    setToast(`${ids.length} ${ids.length === 1 ? "mesaj șters" : "mesaje șterse"} doar pentru dumneavoastră. Colegii le văd în continuare.`, async () => {
      await api.hide(ids, false);
      setMessages((ms) => [...ms, ...removed].sort((a, b) => b.date.localeCompare(a.date)));
      void loadAccounts();
      setToast("");
    });
  };
  const newDraft = (over: Partial<Draft> = {}): Draft =>
    ({ accountId: account?.id ?? accounts[0]?.id, to: "", cc: "", subject: "", text: "", ...over });
  const reply = (all: boolean) => {
    if (!open) return;
    setDraft(newDraft({
      to: open.from_addr,
      cc: all ? open.to_addr : "",
      subject: open.subject.match(/^re:/i) ? open.subject : `Re: ${open.subject}`,
      inReplyTo: open.message_id ?? undefined,
      replyToId: open.id,
      quote: { kind: "reply", message: open },
    }));
  };
  const forward = () => open && setDraft(newDraft({
    subject: open.subject.match(/^fw:/i) ? open.subject : `Fw: ${open.subject}`,
    quote: { kind: "forward", message: open },
  }));

  return (
    <div className={`app ${open ? "reading" : folderId ? "listing" : ""}`}>
      <header className="topbar">
        <button className="primary" onClick={() => setDraft(newDraft())}>✉ Mesaj nou</button>
        <input className="search" placeholder="Caută" value={search} onChange={(e) => setSearch(e.target.value)} />
        {offline && <span className="offline">Offline</span>}
        <span className="user">{session.name}</span>
        {session.isAdmin && <button className="ghost" onClick={() => setAdminOpen(!adminOpen)}>⚙ Administrare</button>}
        <button className="ghost" onClick={() => { session.clear(); setAdminOpen(false); setAccounts([]); setFolderId(null); setMessages([]); setOpen(null); setLogged(false); }}>Ieșire</button>
      </header>

      {adminOpen ? <Admin onClose={() => { setAdminOpen(false); void loadAccounts(); }} /> : <>

      <nav className="folders">
        <div className="folders-head">
          <button className={`ghost arrange ${arranging ? "on" : ""}`} onClick={() => setArranging(!arranging)} title="Aranjează conturile">{arranging ? "✓ Gata" : "⇅ Aranjează"}</button>
        </div>
        {accounts.map((a, i) => (
          <div key={a.id} className={`account ${dragId === a.id ? "dragging" : ""}`}
            draggable onDragStart={() => setDragId(a.id)} onDragEnd={() => setDragId(null)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); if (dragId !== null && dragId !== a.id) moveAccount(dragId, i); setDragId(null); }}>
            <div className="account-name" title={a.last_error ?? a.email}>
              <span className="grip" aria-hidden>⋮⋮</span>{a.name}{a.last_error && " ⚠"}
              {arranging && (
                <span className="order-btns">
                  <button className="ghost" disabled={i === 0} onClick={() => moveAccount(a.id, i - 1)} aria-label="Mută sus">↑</button>
                  <button className="ghost" disabled={i === accounts.length - 1} onClick={() => moveAccount(a.id, i + 1)} aria-label="Mută jos">↓</button>
                </span>
              )}
            </div>
            {[...a.folders].sort((x, y) => FOLDER_ORDER.indexOf(x.special_use ?? "") - FOLDER_ORDER.indexOf(y.special_use ?? "")).map((f) => (
              <button key={f.id} className={`folder ${f.id === folderId ? "active" : ""}`} onClick={() => setFolderId(f.id)}>
                <span>{FOLDER_LABELS[f.special_use ?? ""] ?? f.name}</span>
                {f.unread > 0 && f.special_use !== "\\Sent" && <b>{f.unread}</b>}
              </button>
            ))}
          </div>
        ))}
      </nav>

      <section className="list">
        <div className="list-head">
          <button className="ghost back" onClick={() => setFolderId(null)}>‹</button>
          <b>{account?.name} · {FOLDER_LABELS[folder?.special_use ?? ""] ?? folder?.name}</b>
          <label className="filter"><input type="checkbox" checked={onlyUnread} onChange={(e) => setOnlyUnread(e.target.checked)} /> Necitite</label>
        </div>
        <div className={`bulk-bar ${selected.size ? "active" : ""}`}>
          <label title="Selectează toate"><input type="checkbox" checked={allPicked}
            onChange={() => setSelected(allPicked ? new Set() : new Set(visible.map((m) => m.id)))} /> {selected.size ? `${selected.size} selectate` : "Selectează"}</label>
          {selected.size > 0 && <>
            <button onClick={() => void bulkRead(true)}>Citite</button>
            <button onClick={() => void bulkRead(false)}>Necitite</button>
            <button onClick={() => void bulkDelete()} title="Șterge doar pentru mine: mailurile rămân pe server și la colegi">🗑 Șterge</button>
            <button className="ghost" title="Renunță la selecție" onClick={() => setSelected(new Set())}>✕</button>
          </>}
          {selected.size === 0 && (folder?.unread ?? 0) > 0 && (confirmAll
            ? <button onClick={() => void readAll()}>Sigur marcați {folder!.unread} mesaje citite?</button>
            : <button onClick={() => setConfirmAll(true)} title="Doar pentru dumneavoastră">✓ Toate citite</button>)}
        </div>
        {visible.map((m) => (
          <div key={m.id} className={`row ${m.is_read ? "" : "unread"} ${open?.id === m.id ? "active" : ""} ${selected.has(m.id) ? "picked" : ""}`}
            onClick={(e) => (e.ctrlKey || e.metaKey || e.shiftKey || selected.size ? pick(m, e.shiftKey) : void openMessage(m))}>
            <input type="checkbox" className="pick" checked={selected.has(m.id)} onClick={(e) => { e.stopPropagation(); pick(m, e.shiftKey); }} onChange={() => {}} />
            <div className="row-top"><span className="from">{senderName(m.from_addr)}</span><span className="date">{formatDate(m.date)}</span></div>
            <div className="row-subject">{m.has_attachments ? "📎 " : ""}{m.subject || "(fără subiect)"}</div>
            {m.claimed_by && <div className={`claim-tag ${m.claimed_by_me ? "mine" : ""}`}>✋ {m.claimed_by_me ? "Mă ocup eu" : `Se ocupă ${m.claimed_by}`}</div>}
            {m.snippet && <div className="row-snippet">{m.snippet}</div>}
            <span className="row-tools">
              <button className="ghost" title="Șterge doar pentru mine" onClick={(e) => { e.stopPropagation(); void deleteForMe(m); }}>🗑</button>
              <button className="ghost" title={m.is_read ? "Marchează necitit" : "Marchează citit"} onClick={(e) => { e.stopPropagation(); void toggleRead(m); }}>{m.is_read ? "○" : "●"}</button>
            </span>
          </div>
        ))}
        {!visible.length && <p className="empty">{onlyUnread ? "Niciun mesaj necitit." : "Niciun mesaj."}</p>}
        {hasMore && !search && <button className="ghost more" onClick={() => void loadMore()}>Încarcă mai multe…</button>}
      </section>

      <article className="reader">
        {open ? (
          <>
            <button className="ghost back" onClick={() => setOpen(null)}>‹ Înapoi</button>
            <h2>{open.subject || "(fără subiect)"}</h2>
            <div className="meta">
              <div><b>{open.from_addr}</b></div>
              <div>Către: {open.to_addr}</div>
              <div>{new Date(open.date).toLocaleString("ro-RO")}</div>
              <div className="readby">Citit de: {open.readBy.map((r) => r.display_name).join(", ") || "nimeni"}</div>
            </div>
            <div className={`claim-bar ${open.claim ? (open.claim.mine ? "mine" : "other") : ""}`}>
              {!open.claim && <><span>Nu s-a ocupat nimeni încă de acest mail.</span><button className="primary" onClick={() => void setClaim(false)}>✋ Mă ocup eu</button></>}
              {open.claim?.mine && <><span>✋ <b>Vă ocupați dumneavoastră</b> de acest mail (din {new Date(open.claim.at.replace(" ", "T") + "Z").toLocaleString("ro-RO")}). Colegii văd asta.</span><button onClick={() => void setClaim(false, true)}>Renunț</button></>}
              {open.claim && !open.claim.mine && <>
                <span>✋ <b>Se ocupă {open.claim.name}</b> (din {new Date(open.claim.at.replace(" ", "T") + "Z").toLocaleString("ro-RO")}).</span>
                {confirmTake
                  ? <button className="danger" onClick={() => void setClaim(true)}>Sigur preiau de la {open.claim.name}?</button>
                  : <button onClick={() => setConfirmTake(true)}>Preiau eu</button>}
              </>}
            </div>
            <div className="actions">
              <button onClick={() => reply(false)}>Răspunde</button>
              <button onClick={() => reply(true)}>Răspunde tuturor</button>
              <button onClick={forward}>Redirecționează</button>
              <button className="right" onClick={() => open && void deleteForMe(open)} title="Mailul rămâne pe server și la colegi">🗑 Șterge pentru mine</button>
            </div>
            {open.body?.html
              ? <MailFrame html={open.body.html} />
              : <pre className="body text">{open.body?.text ?? "Conținutul nu e disponibil offline."}</pre>}
          </>
        ) : <p className="empty">Selectează un mesaj.</p>}
      </article>

      </>}
      {draft && <Compose accounts={accounts} draft={draft} aiEnabled={aiEnabled} signature={signature} onClose={(msg) => { setDraft(null); if (msg) setToast(msg); }} />}
      {toast.text && <div className="toast">{toast.text}{toast.undo && <button className="undo" onClick={toast.undo}>Anulează</button>}</div>}
    </div>
  );
}
