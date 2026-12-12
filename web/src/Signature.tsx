import type { Signature } from "./api";

export const emptySignature: Signature = { name: "", title: "", company: "", phone: "", address: "", website: "", logo: "" };

export function SignaturePreview({ sig }: { sig: Signature }) {
  const lines = [[sig.title, sig.company].filter(Boolean).join(", "), sig.phone && `Tel: ${sig.phone}`, sig.address, sig.website].filter(Boolean);
  return (
    <div className="sig">
      {sig.logo && <img src={sig.logo} alt="" />}
      <div className="sig-text">
        {sig.name && <b>{sig.name}</b>}
        {lines.map((l, i) => <div key={i}>{l}</div>)}
      </div>
    </div>
  );
}

// Shrinks the uploaded logo so emails stay light (max 320×120 px, PNG).
export function readLogo(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 320 / img.width, 120 / img.height);
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL("image/png"));
    };
    img.onerror = () => reject(new Error("Fișierul nu e o imagine"));
    img.src = URL.createObjectURL(file);
  });
}

export function SignatureFields({ value, onChange }: { value: Signature; onChange: (s: Signature) => void }) {
  const f = (k: keyof Signature, label: string, ph = "") => (
    <label>{label} <input value={value[k]} placeholder={ph} onChange={(e) => onChange({ ...value, [k]: e.target.value })} /></label>
  );
  return (
    <fieldset>
      <legend>Semnătură email</legend>
      {f("name", "Nume", "ex. Ana Popescu")}
      {f("title", "Funcție", "ex. Vânzări")}
      {f("company", "Firmă", "ex. Covertex SRL")}
      {f("phone", "Telefon")}
      {f("address", "Adresă")}
      {f("website", "Site", "ex. covertex.ro")}
      <label>Logo
        <span className="logo-pick">
          <input type="file" accept="image/png,image/jpeg,image/gif" onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) onChange({ ...value, logo: await readLogo(file) });
          }} />
          {value.logo && <button type="button" onClick={() => onChange({ ...value, logo: "" })}>Scoate logo</button>}
        </span>
      </label>
      <div className="muted">Previzualizare:</div>
      <SignaturePreview sig={value} />
    </fieldset>
  );
}
