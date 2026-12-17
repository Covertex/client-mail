import { useState } from "react";
import type { Account, Folder } from "./backend";

export const FOLDER_LABELS: Record<string, string> = {
  "\\Inbox": "Inbox", "\\Drafts": "Ciorne", "\\Sent": "Trimise", "\\Junk": "Spam", "\\Trash": "Coș de gunoi",
};
export const STANDARD = ["\\Inbox", "\\Drafts", "\\Sent", "\\Junk", "\\Trash"];
export const folderLabel = (f: Folder) => FOLDER_LABELS[f.special_use ?? ""] ?? f.path.split(f.delimiter || "/").pop() ?? f.name;

type Node = { name: string; path: string; folder?: Folder; children: Node[] };

// Builds a tree from paths like "Clienți/2026/Ion" so subfolders show under their parent.
function tree(list: Folder[]): Node[] {
  const root: Node = { name: "", path: "", children: [] };
  for (const f of [...list].sort((a, b) => a.path.localeCompare(b.path, "ro"))) {
    const parts = f.path.split(f.delimiter || "/").filter(Boolean);
    let cur = root;
    parts.forEach((p, i) => {
      const path = parts.slice(0, i + 1).join(f.delimiter || "/");
      let n = cur.children.find((c) => c.path === path);
      if (!n) { n = { name: p, path, children: [] }; cur.children.push(n); }
      if (i === parts.length - 1) n.folder = f;
      cur = n;
    });
  }
  return root.children;
}
const unreadIn = (n: Node): number => (n.folder?.unread ?? 0) + n.children.reduce((s, c) => s + unreadIn(c), 0);

const remembered = (k: string) => localStorage.getItem(k) === "1";
const remember = (k: string, v: boolean) => localStorage.setItem(k, v ? "1" : "0");

export function AccountFolders({ account, folderId, onOpen, onHide }: {
  account: Account; folderId: number | null; onOpen: (f: Folder) => void; onHide: (f: Folder, hidden: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [openOthers, setOpenOthers] = useState(() => remembered(`fold-others:${account.id}`));
  const [, force] = useState(0);
  const toggle = (k: string) => { remember(k, !remembered(k)); force((x) => x + 1); };

  // Standard folders: the first of each kind, in a fixed order. Everything else is "Alte dosare".
  const standard: Folder[] = [];
  for (const su of STANDARD) { const f = account.folders.find((x) => x.special_use === su); if (f) standard.push(f); }
  const others = account.folders.filter((f) => !standard.includes(f));
  const visible = (f: Folder) => editing || !f.hidden;

  const row = (f: Folder, label: string, depth: number, extra?: React.ReactNode) => (
    <div key={f.id} className={`folder-row ${f.hidden ? "is-hidden" : ""}`} style={{ paddingLeft: depth * 12 }}>
      {extra}
      {editing && <input type="checkbox" title="Arată în listă" checked={!f.hidden} onChange={(e) => onHide(f, !e.target.checked)} />}
      <button className={`folder ${f.id === folderId ? "active" : ""}`} onClick={() => onOpen(f)} title={f.last_error ? `Eroare la sincronizare: ${f.last_error}` : undefined}>
        <span>{label}{f.last_error && " ⚠"}</span>
        {f.unread > 0 && f.special_use !== "\\Sent" && f.special_use !== "\\Drafts" && <b>{f.unread}</b>}
      </button>
    </div>
  );

  const renderNodes = (nodes: Node[], depth: number): React.ReactNode[] => nodes.flatMap((n) => {
    // Hiding a folder hides its subfolders too.
    if (n.folder && !visible(n.folder)) return [];
    const kids = n.children.filter((c) => !c.folder || visible(c.folder));
    const key = `fold:${account.id}:${n.path}`;
    const open = remembered(key);
    const caret = kids.length
      ? <button className="ghost caret" onClick={() => toggle(key)} aria-label={open ? "Restrânge" : "Extinde"}>{open ? "▾" : "▸"}</button>
      : <span className="caret" />;
    const u = unreadIn(n);
    const self = n.folder
      ? row(n.folder, n.name, depth, caret)
      : <div key={n.path} className="folder-row" style={{ paddingLeft: depth * 12 }}>{caret}
          <button className="folder group" onClick={() => toggle(key)}><span>{n.name}</span>{!open && u > 0 && <b>{u}</b>}</button></div>;
    return [self, ...(open ? renderNodes(kids, depth + 1) : [])];
  });

  const othersUnread = others.filter((f) => !f.hidden).reduce((s, f) => s + f.unread, 0);
  return (
    <>
      {standard.filter(visible).map((f) => row(f, FOLDER_LABELS[f.special_use!] ?? f.name, 0))}
      {others.length > 0 && (
        <>
          <div className="folder-row others-head">
            <button className="ghost caret" onClick={() => { remember(`fold-others:${account.id}`, !openOthers); setOpenOthers(!openOthers); }}>{openOthers ? "▾" : "▸"}</button>
            <button className="folder group" onClick={() => { remember(`fold-others:${account.id}`, !openOthers); setOpenOthers(!openOthers); }}>
              <span>Alte dosare ({others.filter(visible).length})</span>{!openOthers && othersUnread > 0 && <b>{othersUnread}</b>}
            </button>
            {openOthers && <button className={`ghost edit-folders ${editing ? "on" : ""}`} title="Alege ce dosare vedeți (doar pentru dumneavoastră)" onClick={() => setEditing(!editing)}>{editing ? "✓" : "✎"}</button>}
          </div>
          {openOthers && editing && <p className="muted small fold-help">Debifați dosarele pe care nu vreți să le vedeți. Colegii le văd în continuare.</p>}
          {openOthers && renderNodes(tree(others), 1)}
        </>
      )}
    </>
  );
}
