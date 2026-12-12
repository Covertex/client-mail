# client-mail

Client de mail pentru echipă: mai multe conturi Gmail și Cyberfolk într-un singur loc,
cu **necitite separate pentru fiecare coleg**.

- `server/`: server Node.js care sincronizează conturile prin IMAP, ține minte cine ce a citit și trimite prin SMTP.
- `web/` (urmează): aplicație web instalabilă (PWA) pentru PC și telefon, cu funcționare offline.

## Pornire server (dezvoltare)

```bash
cd server
npm install
export MAIL_SECRET_KEY=... JWT_SECRET=...
npm run admin -- add-user marius "Marius" <parola>
npm run admin -- add-gmail cont@gmail.com <parola-de-aplicatie> "Cont Gmail"
npm run admin -- add-imap office@domeniu.ro <parola> mail.domeniu.ro mail.domeniu.ro "Office"
npm run dev
```
