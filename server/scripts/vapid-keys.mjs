#!/usr/bin/env node
/**
 * Erzeugt lokal ein VAPID-Schlüsselpaar für Web Push (P-256) und gibt die Werte für die Worker-Secrets aus.
 * Die Schlüssel verlassen deinen Rechner nur, wenn du sie selbst bei Cloudflare einträgst – NIE ins Repository
 * committen.
 *
 *   node server/scripts/vapid-keys.mjs [mailto:du@example.org]
 */
import { webcrypto as crypto } from 'node:crypto';

const b64url = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const subject = process.argv[2] || 'mailto:du@example.org';
if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) {
  console.error('Kontakt muss mit „mailto:“ oder „https://“ beginnen, z. B. mailto:du@example.org');
  process.exit(1);
}

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);

console.log(`
VAPID-Schlüssel für AllPlan (Web Push) – nur für dich, nicht weitergeben und nicht committen.

  VAPID_PUBLIC_KEY   ${b64url(pub)}
  VAPID_PRIVATE_KEY  ${d}
  VAPID_SUBJECT      ${subject}

So trägst du sie ein (eine der beiden Möglichkeiten):

  A) Cloudflare-Dashboard: Workers & Pages → allplan-api → Settings → Variables and Secrets → „Add“
     → Typ „Secret“, Name und Wert wie oben (alle drei), danach „Deploy“ bzw. speichern.

  B) Kommandozeile (im Ordner server/):
       npx wrangler secret put VAPID_PUBLIC_KEY
       npx wrangler secret put VAPID_PRIVATE_KEY
       npx wrangler secret put VAPID_SUBJECT
     und jeweils den Wert einfügen.

Danach in der App: Einstellungen → Benachrichtigungen → „Auf diesem Gerät aktivieren“.
Wichtig: Werden die Schlüssel später ausgetauscht, müssen alle Geräte Benachrichtigungen neu aktivieren.
${subject === 'mailto:du@example.org' ? '\nHinweis: Als Kontakt am besten deine eigene Adresse angeben: node server/scripts/vapid-keys.mjs mailto:du@example.org\n' : ''}`);
