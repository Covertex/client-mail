import { useEffect, useRef, useState } from "react";
import { api } from "./backend";

// "Către"/"Cc" with suggestions from people you've exchanged mail with.
export function AddressInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [list, setList] = useState<{ name: string; email: string }[]>([]);
  const [hi, setHi] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const token = value.split(",").pop()!.trim();
  useEffect(() => {
    clearTimeout(timer.current);
    if (token.length < 2) { setList([]); return; }
    timer.current = setTimeout(() => { api.contacts(token).then((r) => { setList(r); setHi(0); }).catch(() => setList([])); }, 200);
    return () => clearTimeout(timer.current);
  }, [token]);
  const choose = (c: { name: string; email: string }) => {
    const parts = value.split(",").slice(0, -1).map((p) => p.trim()).filter(Boolean);
    parts.push(c.name ? `${c.name} <${c.email}>` : c.email);
    onChange(parts.join(", ") + ", ");
    setList([]);
  };
  return (
    <span className="addr">
      <input value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off"
        onBlur={() => setTimeout(() => setList([]), 150)}
        onKeyDown={(e) => {
          if (!list.length) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setHi((hi + 1) % list.length); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi((hi - 1 + list.length) % list.length); }
          else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(list[hi]); }
          else if (e.key === "Escape") setList([]);
        }} />
      {list.length > 0 && (
        <ul className="suggest">
          {list.map((c, i) => (
            <li key={c.email} className={i === hi ? "hi" : ""} onMouseDown={(e) => { e.preventDefault(); choose(c); }}>
              {c.name && <b>{c.name}</b>} <span>{c.email}</span>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}

export interface NewFile { filename: string; contentType: string; data: string; size: number }

export const readFile = (f: File) => new Promise<NewFile>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve({ filename: f.name, contentType: f.type || "application/octet-stream", data: String(r.result).split(",")[1] ?? "", size: f.size });
  r.onerror = () => reject(r.error);
  r.readAsDataURL(f);
});

export const formatSize = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// Downloads an attachment with the login token, then saves it as a file.
export async function downloadAttachment(messageId: number, index: number, filename: string) {
  const blob = await api.attachment(messageId, index);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
