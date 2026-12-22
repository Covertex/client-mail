# client-mail

Client de mail pentru echipă: mai multe conturi Gmail și Cyberfolk într-un singur loc,
cu **necitite separate pentru fiecare coleg**.

- `server/`: server Node.js care sincronizează conturile prin IMAP, ține minte cine ce a citit și trimite prin SMTP.
- `web/`: aplicație web instalabilă (PWA) pentru PC și telefon, cu funcționare offline.

## Pornire server (dezvoltare)

```bash
cd server
npm install
export MAIL_SECRET_KEY=... JWT_SECRET=...
npm run admin -- add-admin marius "Marius" <parola>   # primul administrator; restul din aplicație (Administrare)
npm run admin -- add-gmail cont@gmail.com <parola-de-aplicatie> "Cont Gmail"
npm run admin -- add-imap office@domeniu.ro <parola> mail.domeniu.ro mail.domeniu.ro "Office"
npm run dev
```

## Pornire interfață (dezvoltare)

```bash
cd web
npm install
npm run dev   # http://localhost:5173, cererile /api merg la serverul de pe portul 3000
```

Pe telefon: deschideți adresa aplicației în browser și alegeți „Adaugă pe ecranul principal”.

## Asistent AI (ciorne de răspuns)

În fereastra de scriere, „✨ Asistent” primește indicațiile colegului (preț, termene etc.) și scrie o ciornă
cu Claude (`claude-opus-5-5`, configurabil cu `DRAFT_MODEL`). Ciorna ajunge doar în căsuța de text:
**serverul nu trimite niciodată un mail fără ca un coleg să apese Trimite.**
Cheia API Anthropic se pune din aplicație (Administrare → Asistent AI) și se păstrează criptată pe server.

## Instalare pe VPS (Ubuntu)

Vezi `scripts/install.sh`: instalează Node.js, Caddy (HTTPS automat), serviciul systemd, firewall și backup zilnic (comprimat, ultimele 3),
apoi cere în terminal datele primului administrator. Actualizări: `bash /opt/client-mail/scripts/update.sh`.
