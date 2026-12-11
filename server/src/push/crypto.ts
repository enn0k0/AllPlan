/**
 * Web Push ohne Fremdbibliotheken, nur WebCrypto:
 *  - VAPID (RFC 8292): JWT mit ES256, Header `Authorization: vapid t=<JWT>, k=<öffentlicher Schlüssel>`
 *  - Verschlüsselung der Nachricht (RFC 8291) mit Content-Encoding aes128gcm (RFC 8188), ein Datensatz
 */

const enc = new TextEncoder();

export function b64urlEncode(b: Uint8Array): string {
  let bin = '';
  for (const x of b) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url (auch mit Standard-Alphabet oder Füllzeichen) → Bytes; wirft bei ungültiger Eingabe. */
export function b64urlDecode(s: string): Uint8Array {
  const t = s.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(t) || t.length % 4 === 1) throw new Error('Ungültiges base64url');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** Unkomprimierter P-256-Punkt (0x04 ‖ X ‖ Y, 65 Bytes)? */
export const isP256Point = (b: Uint8Array) => b.length === 65 && b[0] === 4;

function jwkFromRaw(pub: Uint8Array, priv?: Uint8Array): JsonWebKey {
  if (!isP256Point(pub)) throw new Error('Öffentlicher Schlüssel muss ein unkomprimierter P-256-Punkt sein (65 Bytes).');
  const jwk: JsonWebKey = { kty: 'EC', crv: 'P-256', x: b64urlEncode(pub.slice(1, 33)), y: b64urlEncode(pub.slice(33, 65)), ext: true };
  if (priv) {
    if (priv.length !== 32) throw new Error('Privater Schlüssel muss 32 Bytes lang sein.');
    jwk.d = b64urlEncode(priv);
  }
  return jwk;
}

// ------------------------------------------------------------------------------------------- VAPID

export interface VapidKeys {
  /** base64url, 65 Bytes (unkomprimierter Punkt) – so auch im Browser für applicationServerKey. */
  publicKey: string;
  /** base64url, 32 Bytes (Skalar d). */
  privateKey: string;
  /** „mailto:…“ oder „https://…“. */
  subject: string;
}

/** Prüft die Schlüssel (Format, passendes Paar wird beim Signieren geprüft); null = gültig, sonst Fehlertext. */
export function vapidProblem(k: Partial<VapidKeys>): string | null {
  if (!k.publicKey || !k.privateKey || !k.subject) return 'VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY oder VAPID_SUBJECT fehlt.';
  try {
    if (!isP256Point(b64urlDecode(k.publicKey))) return 'VAPID_PUBLIC_KEY hat das falsche Format.';
    if (b64urlDecode(k.privateKey).length !== 32) return 'VAPID_PRIVATE_KEY hat das falsche Format.';
  } catch {
    return 'VAPID-Schlüssel sind kein gültiges base64url.';
  }
  if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(k.subject)) return 'VAPID_SUBJECT muss mit „mailto:“ oder „https://“ beginnen.';
  return null;
}

const signingKeys = new Map<string, Promise<CryptoKey>>();

function vapidSigningKey(k: VapidKeys): Promise<CryptoKey> {
  const id = `${k.publicKey}|${k.privateKey}`;
  let p = signingKeys.get(id);
  if (!p) {
    p = crypto.subtle.importKey('jwk', jwkFromRaw(b64urlDecode(k.publicKey), b64urlDecode(k.privateKey)),
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    signingKeys.clear();
    signingKeys.set(id, p);
  }
  return p;
}

/** Zielgruppe (`aud`) des JWT: Ursprung des Push-Endpunkts. */
export const audienceOf = (endpoint: string) => new URL(endpoint).origin;

/** Signiertes VAPID-JWT (ES256, Signatur r‖s wie von WebCrypto geliefert). `exp` höchstens 24 h (RFC 8292 §2). */
export async function vapidJwt(k: VapidKeys, aud: string, nowMs: number, ttlSec = 12 * 3600): Promise<string> {
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(enc.encode(JSON.stringify({ aud, exp: Math.floor(nowMs / 1000) + Math.min(ttlSec, 24 * 3600), sub: k.subject })));
  const input = `${header}.${claims}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await vapidSigningKey(k), enc.encode(input));
  return `${input}.${b64urlEncode(new Uint8Array(sig))}`;
}

export const vapidAuthorization = (jwt: string, publicKey: string) => `vapid t=${jwt}, k=${publicKey}`;

/** Prüft ein VAPID-JWT gegen einen öffentlichen Schlüssel (für Tests und den Nachbau eines Push-Dienstes). */
export async function verifyVapidJwt(jwt: string, publicKey: string): Promise<{ aud: string; exp: number; sub: string } | null> {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  const key = await crypto.subtle.importKey('jwk', jwkFromRaw(b64urlDecode(publicKey)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return null;
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
  if (header.alg !== 'ES256') return null;
  return JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
}

// ------------------------------------------------------------------------------------------- RFC 8291

export interface PushTarget {
  /** p256dh des Browsers (base64url, 65 Bytes). */
  p256dh: string;
  /** auth-Geheimnis des Browsers (base64url, 16 Bytes). */
  auth: string;
}

/** Nur für Tests (RFC 8291 Anhang A): fester Server-Schlüssel und Salt statt Zufall. */
export interface EncryptFixture {
  asPublic: Uint8Array;
  asPrivate: Uint8Array;
  salt: Uint8Array;
}

/** ECDH-Parameter (die Typdefinitionen von Workers und DOM benennen das Feld `public` unterschiedlich). */
const ecdh = (pub: CryptoKey) => ({ name: 'ECDH', public: pub }) as unknown as Parameters<SubtleCrypto['deriveBits']>[0];

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** Größte Klartextlänge (ein Datensatz mit rs = 4096: 4096 − 16 Tag − 1 Trennbyte). */
export const MAX_PLAINTEXT = 4096 - 16 - 1;

/**
 * Verschlüsselt eine Nachricht für ein Abonnement (RFC 8291, aes128gcm). Ergebnis ist der vollständige Body:
 * salt(16) ‖ rs(4) ‖ idlen(1) ‖ keyid = öffentlicher Server-Schlüssel(65) ‖ Chiffretext.
 */
export async function encryptPayload(target: PushTarget, plaintext: Uint8Array, fixture?: EncryptFixture): Promise<Uint8Array> {
  if (plaintext.length > MAX_PLAINTEXT) throw new Error('Nachricht zu lang');
  const uaPublic = b64urlDecode(target.p256dh);
  const authSecret = b64urlDecode(target.auth);
  if (!isP256Point(uaPublic)) throw new Error('p256dh ist kein gültiger P-256-Schlüssel');
  if (authSecret.length !== 16) throw new Error('auth muss 16 Bytes lang sein');

  let asPublic: Uint8Array;
  let asPrivate: CryptoKey;
  if (fixture) {
    asPublic = fixture.asPublic;
    asPrivate = await crypto.subtle.importKey('jwk', jwkFromRaw(fixture.asPublic, fixture.asPrivate), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  } else {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
    asPrivate = pair.privateKey;
  }
  const salt = fixture?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdh(uaKey), asPrivate, 256));

  // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" ‖ 0x00 ‖ ua_public ‖ as_public, 32)
  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  // Ein einziger (letzter) Datensatz: Klartext ‖ 0x02, ohne weiteres Padding
  const record = concat(plaintext, new Uint8Array([2]));
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, record));

  const header = new Uint8Array(16 + 4 + 1);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  return concat(header, asPublic, cipher);
}

/**
 * Entschlüsselt einen aes128gcm-Body mit dem privaten Schlüssel des Browsers (Gegenstück zu encryptPayload; für
 * Tests und den Push-Nachbau im Ende-zu-Ende-Test).
 */
export async function decryptPayload(body: Uint8Array, ua: { publicKey: Uint8Array; privateKey: Uint8Array; auth: Uint8Array }): Promise<Uint8Array> {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  const priv = await crypto.subtle.importKey('jwk', jwkFromRaw(ua.publicKey, ua.privateKey), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdh(asKey), priv, 256));
  const ikm = await hkdf(ua.auth, ecdhSecret, concat(enc.encode('WebPush: info\0'), ua.publicKey, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher));
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--;
  if (plain[end] !== 2) throw new Error('Ungültiges Padding');
  return plain.slice(0, end);
}
