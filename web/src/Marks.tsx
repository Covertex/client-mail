import { useEffect, useRef, useState } from "react";

export interface Category { name: string; color: string }

// Small colored labels shown on a mail.
export function CategoryPills({ names, all }: { names: string; all: Category[] }) {
  const list = names.split(",").filter(Boolean);
  if (!list.length) return null;
  return <span className="pills">{list.map((n) => <span key={n} className="pill" style={{ background: all.find((c) => c.name === n)?.color ?? "#888" }}>{n}</span>)}</span>;
}

export function Popover({ label, title, children }: { label: React.ReactNode; title: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({});
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h);
  }, [open]);
  // Fixed to the viewport so a scrolling list or a narrow pane can't clip the menu.
  const toggle = () => {
    if (!open && ref.current) {
      const r = ref.current.getBoundingClientRect();
      const w = 260, top = r.bottom + 4;
      setPos({ position: "fixed", top, left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), maxHeight: window.innerHeight - top - 12, overflowY: "auto" });
    }
    setOpen(!open);
  };
  return (
    <span className="pop" ref={ref}>
      <button title={title} onClick={toggle}>{label}</button>
      {open && <div className="pop-body" style={pos}>{children(() => setOpen(false))}</div>}
    </span>
  );
}

export function CategoryMenu({ all, current, onSet, onEdit }: { all: Category[]; current: string[]; onSet: (names: string[]) => void; onEdit: () => void }) {
  return (
    <Popover label="🏷 Categorii" title="Categorii colorate (doar pentru dumneavoastră)">
      {(close) => <>
        {all.map((c) => (
          <label key={c.name} className="check">
            <input type="checkbox" checked={current.includes(c.name)}
              onChange={(e) => onSet(e.target.checked ? [...current, c.name] : current.filter((x) => x !== c.name))} />
            <span className="pill" style={{ background: c.color }}>{c.name}</span>
          </label>
        ))}
        <button className="ghost" onClick={() => { close(); onEdit(); }}>Editează categoriile…</button>
      </>}
    </Popover>
  );
}

const at = (d: Date, h: number) => { const x = new Date(d); x.setHours(h, 0, 0, 0); return x; };
export function RemindMenu({ onSet, active }: { onSet: (when: Date | null) => void; active: boolean }) {
  const [custom, setCustom] = useState("");
  const now = new Date();
  const tomorrow = at(new Date(now.getTime() + 86400000), 9);
  const monday = at(new Date(now.getTime() + (((8 - now.getDay()) % 7) || 7) * 86400000), 9);
  const opts: [string, Date][] = [
    ["Peste 1 oră", new Date(now.getTime() + 3600000)],
    ["Peste 3 ore", new Date(now.getTime() + 3 * 3600000)],
    [`Mâine, 9:00`, tomorrow],
    [`Luni, 9:00`, monday],
    ["Peste o săptămână", at(new Date(now.getTime() + 7 * 86400000), 9)],
  ];
  return (
    <Popover label="⏰ Amintește-mi" title="Ascunde mailul până atunci; revine necitit">
      {(close) => <>
        <p className="muted small">Mailul dispare din listă și revine necitit la ora aleasă. Doar pentru dumneavoastră.</p>
        {opts.map(([l, d]) => <button key={l} className="ghost" onClick={() => { onSet(d); close(); }}>{l} <span className="muted">{d.toLocaleString("ro-RO", { weekday: "short", hour: "2-digit", minute: "2-digit" })}</span></button>)}
        <div className="row-btns"><input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
          <button disabled={!custom} onClick={() => { onSet(new Date(custom)); close(); }}>OK</button></div>
        {active && <button className="ghost" onClick={() => { onSet(null); close(); }}>Anulează amintirea</button>}
      </>}
    </Popover>
  );
}

const PALETTE = ["#2e9e4f", "#1f6fb2", "#c0392b", "#e67e22", "#8e44ad", "#16a085", "#d35400", "#7f8c8d", "#c2185b", "#f1c40f"];
export function CategoryEditor({ initial, onSave, onClose }: { initial: Category[]; onSave: (l: Category[]) => Promise<void>; onClose: () => void }) {
  const [list, setList] = useState(initial);
  const [name, setName] = useState("");
  return (
    <div className="overlay"><div className="compose cat-edit">
      <div className="compose-head"><b>Categoriile mele</b><button className="ghost" onClick={onClose}>✕</button></div>
      <p className="muted">Doar dumneavoastră vedeți aceste categorii.</p>
      {list.map((c, i) => (
        <div key={i} className="cat-row">
          <input type="color" value={c.color} onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)))} />
          <input value={c.name} onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
          <button className="ghost" title="Șterge" onClick={() => setList(list.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <div className="cat-row">
        <input value={name} placeholder="Categorie nouă" onChange={(e) => setName(e.target.value)} />
        <button disabled={!name.trim()} onClick={() => { setList([...list, { name: name.trim(), color: PALETTE[list.length % PALETTE.length] }]); setName(""); }}>Adaugă</button>
      </div>
      <div className="compose-actions"><button className="primary" onClick={() => void onSave(list.filter((c) => c.name.trim())).then(onClose)}>Salvează</button></div>
    </div></div>
  );
}

// "Re: Fw: Ofertă" and "Ofertă" belong to the same conversation.
export const threadKey = (subject: string) => subject.replace(/^\s*((re|fw|fwd|tr|aw|răsp|r)\s*(\[\d+\])?\s*:\s*)+/i, "").trim().toLowerCase();
