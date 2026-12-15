import { useEffect, useState } from "react";
import { CompanyFields, SignatureFields, emptyCompany, emptySignature } from "./Signature";
import { api, type Account, type AccountInput, type AdminAccount, type AdminUser, type DiskInfo, type Rule, type UserInput } from "./backend";

// Presets so the admin only types the address and password.
const PRESETS: Record<string, Partial<AccountInput>> = {
  gmail: { imap_host: "imap.gmail.com", imap_port: 993, smtp_host: "smtp.gmail.com", smtp_port: 465 },
  cyberfolk: { imap_port: 993, smtp_port: 465 },
};

function AccountForm({ initial, onSave, onCancel }: { initial?: AdminAccount; onSave: (a: AccountInput) => Promise<void>; onCancel: () => void }) {
  const [kind, setKind] = useState(initial ? "" : "gmail");
  const [a, setA] = useState<AccountInput>(initial ?? ({ name: "", email: "", username: "", password: "", ...PRESETS.gmail } as AccountInput));
  const [err, setErr] = useState("");
  const set = (k: keyof AccountInput) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setA((cur) => {
      const v = k.endsWith("port") ? Number(e.target.value) : e.target.value;
      const next = { ...cur, [k]: v };
      // Cyberfolk (cPanel): server is mail.<domain>.
      if (k === "email" && kind === "cyberfolk" && typeof v === "string" && v.includes("@")) {
        next.imap_host = next.smtp_host = `mail.${v.split("@")[1]}`;
      }
      return next;
    });
  return (
    <form className="card form" onSubmit={async (e) => {
      e.preventDefault();
      try { await onSave(a); } catch (x) { setErr((x as Error).message); }
    }}>
      {!initial && (
        <div className="seg">
          {[["gmail", "Gmail"], ["cyberfolk", "Cyberfolk"], ["", "Alt server"]].map(([k, l]) => (
            <button type="button" key={k} className={kind === k ? "on" : ""} onClick={() => { setKind(k); setA({ ...a, ...PRESETS[k] }); }}>{l}</button>
          ))}
        </div>
      )}
      <label>Nume afișat <input required value={a.name} onChange={set("name")} placeholder="ex. Office" /></label>
      <label>Adresă <input required type="email" value={a.email} onChange={set("email")} /></label>
      <label>{kind === "gmail" ? "Parolă de aplicație" : "Parolă"}
        <input type="password" required={!initial} value={a.password ?? ""} onChange={set("password")} placeholder={initial ? "neschimbată" : ""} autoComplete="new-password" />
      </label>
      {kind === "gmail" && <p className="note">Pentru Gmail: Contul Google → Securitate → Verificare în 2 pași → Parole pentru aplicații.</p>}
      <details open={kind === ""}>
        <summary>Setări server</summary>
        <label>Server IMAP <input required value={a.imap_host} onChange={set("imap_host")} /></label>
        <label>Port IMAP <input type="number" value={a.imap_port} onChange={set("imap_port")} /></label>
        <label>Server SMTP <input required value={a.smtp_host} onChange={set("smtp_host")} /></label>
        <label>Port SMTP <input type="number" value={a.smtp_port} onChange={set("smtp_port")} /></label>
        <label>Utilizator <input value={a.username} onChange={set("username")} placeholder="aceeași cu adresa" /></label>
      </details>
      <CompanyFields value={a.signature ?? emptyCompany} onChange={(signature) => setA({ ...a, signature })} />
      {err && <p className="error">{err}</p>}
      <div className="row-btns"><button type="button" onClick={onCancel}>Renunță</button><button className="primary">Salvează</button></div>
    </form>
  );
}

function UserForm({ initial, accounts, onSave, onCancel }: { initial?: AdminUser; accounts: AdminAccount[]; onSave: (u: UserInput) => Promise<void>; onCancel: () => void }) {
  const [u, setU] = useState<UserInput>(initial ?? { username: "", display_name: "", password: "", is_admin: false, accountIds: [], signature: null });
  const [err, setErr] = useState("");
  const toggle = (id: number) => setU({ ...u, accountIds: u.accountIds.includes(id) ? u.accountIds.filter((x) => x !== id) : [...u.accountIds, id] });
  return (
    <form className="card form" onSubmit={async (e) => {
      e.preventDefault();
      try { await onSave({ ...u, signature: u.signature ?? { ...emptySignature, name: u.display_name } }); } catch (x) { setErr((x as Error).message); }
    }}>
      <label>Nume <input required value={u.display_name} onChange={(e) => setU({ ...u, display_name: e.target.value })} /></label>
      <label>Utilizator <input required value={u.username} onChange={(e) => setU({ ...u, username: e.target.value })} autoComplete="off" /></label>
      <label>Parolă <input type="password" required={!initial} minLength={6} value={u.password ?? ""} onChange={(e) => setU({ ...u, password: e.target.value })} placeholder={initial ? "neschimbată" : "minim 6 caractere"} autoComplete="new-password" /></label>
      <label className="check"><input type="checkbox" checked={u.is_admin} onChange={(e) => setU({ ...u, is_admin: e.target.checked, accountIds: e.target.checked && !u.accountIds.length ? accounts.map((a) => a.id) : u.accountIds })} /> Administrator (poate face setări și administra toate conturile)</label>
      <fieldset>
        <legend>{u.is_admin ? "Vede în căsuța de mail" : "Are acces la"}</legend>
        {accounts.map((a) => (
          <label key={a.id} className="check"><input type="checkbox" checked={u.accountIds.includes(a.id)} onChange={() => toggle(a.id)} /> {a.name} <span className="muted">{a.email}</span></label>
        ))}
        {!accounts.length && <p className="muted">Adăugați întâi conturile de mail.</p>}
      </fieldset>
      <SignatureFields value={u.signature ?? { ...emptySignature, name: u.display_name }} onChange={(signature) => setU({ ...u, signature })} />
      {err && <p className="error">{err}</p>}
      <div className="row-btns"><button type="button" onClick={onCancel}>Renunță</button><button className="primary">Salvează</button></div>
    </form>
  );
}

// Deleting needs a second click, since it can't be undone.
// Duration of the last full sync, e.g. "3 s" or "1 min 20 s".
const syncTime = (ms: number) => ms < 1000 ? "sub 1 s" : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;

function DeleteButton({ onConfirm }: { onConfirm: () => Promise<void> }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (armed) { const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t); } }, [armed]);
  return armed
    ? <button className="danger" onClick={() => void onConfirm()}>Sigur ștergeți?</button>
    : <button onClick={() => setArmed(true)}>Șterge</button>;
}

// Which mail account's logo shows in the top bar and on the login page.
function BrandSettings() {
  const [info, setInfo] = useState<{ accountId: number | null; accounts: { id: number; name: string }[] } | null>(null);
  const [v, setV] = useState(0); const [err, setErr] = useState("");
  const load = () => api.admin.brand().then(setInfo).catch((e) => setErr(e.message));
  useEffect(() => { void load(); }, []);
  if (!info) return null;
  return (
    <section>
      <div className="sec-head"><h3>Logo aplicație</h3></div>
      <p className="muted">Logoul din bara de sus și de la intrare. Se ia din semnătura contului de mail ales.</p>
      <div className="form">
        <label>Logo din contul{" "}
          <select value={info.accountId ?? ""} onChange={async (e) => {
            try { await api.admin.setBrand(e.target.value ? Number(e.target.value) : null); await load(); setV((x) => x + 1); }
            catch (x) { setErr((x as Error).message); }
          }}>
            <option value="">Automat (Covertex)</option>
            {info.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <img className="mini-logo" src={`/api/brand/logo?v=${v}`} alt="" />
        {err && <p className="error">{err}</p>}
      </div>
    </section>
  );
}

const gb = (b: number) => b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1).replace(".", ",")} GB` : `${Math.round(b / 2 ** 20)} MB`;
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);

// Server disk: how full it is, and how much of it the mail app's data takes.
function DiskSpace() {
  const [d, setD] = useState<DiskInfo | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.admin.disk().then(setD).catch((e) => setErr(e.message)); }, []);
  if (!d) return err ? <section><div className="sec-head"><h3>Spațiu pe server</h3></div><p className="error">{err}</p></section> : null;
  const usedPct = pct(d.used, d.total);
  const level = usedPct >= 90 ? "bad" : usedPct >= 75 ? "warn" : "ok";
  return (
    <section>
      <div className="sec-head"><h3>Spațiu pe server</h3></div>
      <div className={`disk-bar ${level}`} title={`${usedPct}% folosit`}>
        <div className="app" style={{ width: `${pct(d.app.total, d.total)}%` }} />
        <div className="rest" style={{ width: `${Math.max(0, usedPct - pct(d.app.total, d.total))}%` }} />
      </div>
      <p>
        <b>Liber: {gb(d.free)} ({pct(d.free, d.total)}%)</b> · Folosit: {gb(d.used)} ({usedPct}%) · Total: {gb(d.total)}
      </p>
      <p className="muted">
        Aplicația de mail ocupă {gb(d.app.total)} ({pct(d.app.total, d.total)}% din disc): mailuri (baza de date) {gb(d.app.database)},
        atașamente salvate {gb(d.app.attachments)} din maximum {gb(d.app.attachmentsLimit)}
        {d.app.other > 2 ** 20 && <>, altele {gb(d.app.other)}</>}.
        {level !== "ok" && <b className="error"> Discul se umple. Atașamentele vechi se șterg singure de pe server la limită, dar baza de date nu.</b>}
      </p>
    </section>
  );
}

function AiSettings() {
  const [info, setInfo] = useState<{ configured: boolean; keyHint: string | null; model: string } | null>(null);
  const [key, setKey] = useState(""); const [err, setErr] = useState("");
  const load = () => api.admin.ai().then(setInfo).catch((e) => setErr(e.message));
  useEffect(() => { void load(); }, []);
  if (!info) return null;
  return (
    <section>
      <div className="sec-head"><h3>Asistent AI (ciorne de răspuns)</h3></div>
      <p className="muted">
        {info.configured ? `Activ, cheie API ${info.keyHint}, model ${info.model}.` : "Inactiv. Adăugați o cheie API Anthropic ca să apară butonul ✨ Asistent la scrierea mailurilor."}
      </p>
      <form className="form" onSubmit={async (e) => { e.preventDefault(); try { await api.admin.setAiKey(key); setKey(""); await load(); } catch (x) { setErr((x as Error).message); } }}>
        <label>Cheie API <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" autoComplete="off" /></label>
        <div className="row-btns">
          {info.configured && <button type="button" onClick={async () => { await api.admin.setAiKey(null); await load(); }}>Dezactivează</button>}
          <button className="primary" disabled={!key.trim()}>Salvează cheia</button>
        </div>
        {err && <p className="error">{err}</p>}
      </form>
    </section>
  );
}

// Automatic rules: "mail from X goes to folder Y". They move mail in the real
// mailbox, so they act for every colleague; that's why only admins set them.
function Rules() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [accs, setAccs] = useState<Account[]>([]);
  const [r, setR] = useState<{ account_id: number; field: Rule["field"]; contains: string; folder_path: string }>({ account_id: 0, field: "from", contains: "", folder_path: "" });
  const [msg, setMsg] = useState("");
  const load = () => api.admin.rules().then(setRules).catch((e) => setMsg(e.message));
  useEffect(() => { void load(); void api.accounts().then((x) => { setAccs(x.data); if (x.data[0]) setR((c) => ({ ...c, account_id: x.data[0].id })); }); }, []);
  const acc = accs.find((a) => a.id === r.account_id);
  const own = (acc?.folders ?? []).filter((f) => f.special_use !== "\\Inbox" && f.special_use !== "\\Sent" && f.special_use !== "\\Drafts");
  const FIELD = { from: "De la", subject: "Subiectul", to: "Către" } as const;
  return (
    <section>
      <div className="sec-head"><h3>Reguli automate</h3></div>
      <p className="muted">Mailurile noi care se potrivesc sunt mutate automat în dosarul ales, în căsuța de mail, deci pentru toți colegii. Dosarele noi le creați din lista din stânga (butonul + de lângă cont).</p>
      <table>
        <thead><tr><th>Cont</th><th>Condiție</th><th>Mută în</th><th /></tr></thead>
        <tbody>
          {rules.map((x) => (
            <tr key={x.id}>
              <td>{accs.find((a) => a.id === x.account_id)?.name}</td>
              <td>{FIELD[x.field]} conține „{x.contains}”</td>
              <td>{x.folder_path}</td>
              <td className="row-btns">
                <button title="Aplică regula și pe mailurile care sunt deja în Inbox" onClick={async () => { try { const z = await api.admin.runRule(x.id); setMsg(`${z.moved} mailuri mutate.`); } catch (e) { setMsg((e as Error).message); } }}>Aplică acum</button>
                <DeleteButton onConfirm={async () => { await api.admin.deleteRule(x.id); await load(); }} />
              </td>
            </tr>
          ))}
          {!rules.length && <tr><td colSpan={4} className="muted">Nicio regulă.</td></tr>}
        </tbody>
      </table>
      <form className="form rule-form" onSubmit={async (e) => {
        e.preventDefault();
        try { await api.admin.addRule(r); setR({ ...r, contains: "" }); setMsg("Regulă adăugată."); await load(); } catch (x) { setMsg((x as Error).message); }
      }}>
        <label>Cont <select value={r.account_id} onChange={(e) => setR({ ...r, account_id: Number(e.target.value), folder_path: "" })}>{accs.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label>Dacă <select value={r.field} onChange={(e) => setR({ ...r, field: e.target.value as Rule["field"] })}>
          <option value="from">De la</option><option value="subject">Subiectul</option><option value="to">Către</option></select></label>
        <label>conține <input value={r.contains} onChange={(e) => setR({ ...r, contains: e.target.value })} placeholder="ex: emag.ro sau Factura" /></label>
        <label>Mută în <select value={r.folder_path} onChange={(e) => setR({ ...r, folder_path: e.target.value })}>
          <option value="">— alegeți dosarul —</option>{own.map((f) => <option key={f.id} value={f.path}>{f.path}</option>)}</select></label>
        <div className="row-btns"><button className="primary" disabled={!r.contains.trim() || !r.folder_path}>Adaugă regula</button></div>
        {msg && <p>{msg}</p>}
      </form>
    </section>
  );
}

// Fresh start: everything received before a date counts as read, for all colleagues.
function ReadBefore({ accounts }: { accounts: AdminAccount[] }) {
  const lastFriday = () => {
    const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 2) % 7 || 7)); d.setHours(17, 0, 0, 0);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T17:00`;
  };
  const [when, setWhen] = useState(lastFriday());
  const [ids, setIds] = useState<number[]>(accounts.map((a) => a.id));
  const [confirm, setConfirm] = useState(false); const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(""); const [cutoffs, setCutoffs] = useState<{ account_id: number; before: string }[]>([]);
  const load = () => api.admin.readCutoffs().then(setCutoffs).catch(() => {});
  useEffect(() => { void load(); }, []);
  const label = new Date(when).toLocaleString("ro-RO", { dateStyle: "full", timeStyle: "short" });
  return (
    <section>
      <div className="sec-head"><h3>Marchează citite până la o dată</h3></div>
      <p className="muted">Toate mailurile primite înainte de data aleasă devin citite pentru toți utilizatorii, inclusiv pentru cei adăugați mai târziu. Pe serverul de mail nu se schimbă nimic.</p>
      <div className="form">
        <label>Până la <input type="datetime-local" value={when} onChange={(e) => { setWhen(e.target.value); setConfirm(false); }} /></label>
        <fieldset><legend>Conturi</legend>
          <label className="check"><input type="checkbox" checked={ids.length === accounts.length} onChange={(e) => setIds(e.target.checked ? accounts.map((a) => a.id) : [])} /> <b>Toate</b></label>
          {accounts.map((a) => (
            <label key={a.id} className="check"><input type="checkbox" checked={ids.includes(a.id)}
              onChange={(e) => { setConfirm(false); setIds(e.target.checked ? [...ids, a.id] : ids.filter((x) => x !== a.id)); }} /> {a.name} ({a.email})</label>
          ))}
        </fieldset>
        <div className="row-btns">
          {confirm
            ? <><button onClick={() => setConfirm(false)}>Renunț</button>
                <button className="danger" disabled={busy} onClick={async () => {
                  setBusy(true);
                  try { const r = await api.admin.readBefore(new Date(when).toISOString(), ids); setMsg(`Gata: ${r.marked} marcaje de citire adăugate.`); await load(); }
                  catch (e) { setMsg((e as Error).message); }
                  setBusy(false); setConfirm(false);
                }}>{busy ? "Se marchează…" : `Da, marchează citite tot ce e înainte de ${label}`}</button></>
            : <button className="primary" disabled={!when || !ids.length} onClick={() => setConfirm(true)}>Marchează citite</button>}
        </div>
        {msg && <p>{msg}</p>}
        {cutoffs.length > 0 && <p className="muted">Activ: {cutoffs.map((c) => `${accounts.find((a) => a.id === c.account_id)?.name}: până la ${new Date(c.before).toLocaleString("ro-RO")}`).join(" · ")}</p>}
      </div>
    </section>
  );
}

export default function Admin({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<{ accounts: AdminAccount[]; users: AdminUser[] } | null>(null);
  const [editAcc, setEditAcc] = useState<AdminAccount | "new" | null>(null);
  const [editUser, setEditUser] = useState<AdminUser | "new" | null>(null);
  const [err, setErr] = useState("");
  const load = () => api.admin.overview().then(setData).catch((e) => setErr(e.message));
  useEffect(() => { void load(); }, []);
  if (!data) return <div className="admin"><p>{err || "Se încarcă…"}</p></div>;
  const accName = (id: number) => data.accounts.find((a) => a.id === id)?.name;

  return (
    <div className="admin">
      <div className="admin-head"><h2>Administrare</h2><button onClick={onClose}>Înapoi la mail</button></div>

      <DiskSpace />

      <section>
        <div className="sec-head"><h3>Conturi de mail</h3>{!editAcc && <button className="primary" onClick={() => setEditAcc("new")}>+ Adaugă cont</button>}</div>
        {editAcc && (
          <AccountForm initial={editAcc === "new" ? undefined : editAcc} onCancel={() => setEditAcc(null)}
            onSave={async (a) => { await api.admin.saveAccount(a, editAcc === "new" ? undefined : editAcc.id); setEditAcc(null); await load(); }} />
        )}
        <table>
          <thead><tr><th>Nume</th><th>Adresă</th><th>Stare</th><th /></tr></thead>
          <tbody>
            {data.accounts.map((a) => (
              <tr key={a.id}>
                <td>{a.name}{a.signature?.logo && <img className="mini-logo" src={a.signature.logo} alt="" />}</td><td>{a.email}</td>
                <td className={a.last_error ? "error" : "muted"}>{a.last_error ? `Eroare: ${a.last_error}` : a.last_sync_at ? <>Sincronizat{a.last_sync_ms != null && <> · {syncTime(a.last_sync_ms)}{a.last_sync_ms > 20_000 && <b className="error"> (lent)</b>}</>}</> : "În așteptare"}</td>
                <td className="row-btns">
                  <button onClick={() => setEditAcc(a)}>Modifică</button>
                  <DeleteButton onConfirm={async () => { try { await api.admin.deleteAccount(a.id); await load(); } catch (e) { setErr((e as Error).message); } }} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <div className="sec-head"><h3>Utilizatori</h3>{!editUser && <button className="primary" onClick={() => setEditUser("new")}>+ Adaugă utilizator</button>}</div>
        {editUser && (
          <UserForm initial={editUser === "new" ? undefined : editUser} accounts={data.accounts} onCancel={() => setEditUser(null)}
            onSave={async (u) => { await api.admin.saveUser(u, editUser === "new" ? undefined : editUser.id); setEditUser(null); await load(); }} />
        )}
        <table>
          <thead><tr><th>Nume</th><th>Utilizator</th><th>Acces la</th><th /></tr></thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.id}>
                <td>{u.display_name}</td><td>{u.username}</td>
                <td>{u.is_admin && <b>Administrator · </b>}{u.accountIds.length === data.accounts.length && data.accounts.length ? "toate conturile" : u.accountIds.map(accName).filter(Boolean).join(", ") || <span className="muted">niciun cont</span>}</td>
                <td className="row-btns">
                  <button onClick={() => setEditUser(u)}>Modifică</button>
                  <DeleteButton onConfirm={async () => { try { await api.admin.deleteUser(u.id); await load(); } catch (e) { setErr((e as Error).message); } }} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {err && <p className="error">{err}</p>}
      </section>

      <Rules />

      <ReadBefore accounts={data.accounts} />

      <BrandSettings />
      <AiSettings />
    </div>
  );
}
