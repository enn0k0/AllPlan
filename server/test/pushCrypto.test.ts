import { describe, expect, it } from 'vitest';
import {
  audienceOf, b64urlDecode, b64urlEncode, decryptPayload, encryptPayload, vapidAuthorization, vapidJwt, vapidProblem, verifyVapidJwt,
} from '../src/push/crypto';

// RFC 8291, Anhang A
const V = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_' +
    'yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

const enc = new TextEncoder();

describe('RFC 8291 (aes128gcm)', () => {
  it('erzeugt genau den Body aus Anhang A', async () => {
    const body = await encryptPayload({ p256dh: V.uaPublic, auth: V.authSecret }, enc.encode(V.plaintext), {
      asPublic: b64urlDecode(V.asPublic), asPrivate: b64urlDecode(V.asPrivate), salt: b64urlDecode(V.salt),
    });
    expect(b64urlEncode(body)).toBe(V.body);
  });

  it('entschlüsselt den Body aus Anhang A mit dem Browser-Schlüssel', async () => {
    const plain = await decryptPayload(b64urlDecode(V.body), {
      publicKey: b64urlDecode(V.uaPublic), privateKey: b64urlDecode(V.uaPrivate), auth: b64urlDecode(V.authSecret),
    });
    expect(new TextDecoder().decode(plain)).toBe(V.plaintext);
  });

  it('Hin und zurück mit zufälligem Schlüssel und Salt', async () => {
    const msg = enc.encode(JSON.stringify({ title: 'Sport', body: 'um 18:00 – äöü 🔔' }));
    const a = await encryptPayload({ p256dh: V.uaPublic, auth: V.authSecret }, msg);
    const b = await encryptPayload({ p256dh: V.uaPublic, auth: V.authSecret }, msg);
    expect(b64urlEncode(a)).not.toBe(b64urlEncode(b));
    expect(a.length).toBe(16 + 4 + 1 + 65 + msg.length + 1 + 16);
    const plain = await decryptPayload(a, { publicKey: b64urlDecode(V.uaPublic), privateKey: b64urlDecode(V.uaPrivate), auth: b64urlDecode(V.authSecret) });
    expect(plain).toEqual(msg);
  });

  it('lehnt falsche Schlüssel und zu lange Nachrichten ab', async () => {
    await expect(encryptPayload({ p256dh: 'AAAA', auth: V.authSecret }, enc.encode('x'))).rejects.toThrow();
    await expect(encryptPayload({ p256dh: V.uaPublic, auth: 'AAAA' }, enc.encode('x'))).rejects.toThrow();
    await expect(encryptPayload({ p256dh: V.uaPublic, auth: V.authSecret }, new Uint8Array(5000))).rejects.toThrow();
  });
});

async function newVapidKeys() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  return { publicKey: b64urlEncode(pub), privateKey: jwk.d!, subject: 'mailto:admin@example.org' };
}

describe('VAPID (RFC 8292)', () => {
  it('signiert ein ES256-JWT, das sich mit dem öffentlichen Schlüssel prüfen lässt', async () => {
    const k = await newVapidKeys();
    const now = Date.UTC(2026, 11, 11, 8);
    const aud = audienceOf('https://fcm.googleapis.com/fcm/send/abc:def');
    expect(aud).toBe('https://fcm.googleapis.com');
    const jwt = await vapidJwt(k, aud, now);
    const [h, , sig] = jwt.split('.');
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(h)))).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(b64urlDecode(sig).length).toBe(64);
    const claims = await verifyVapidJwt(jwt, k.publicKey);
    expect(claims).toEqual({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'mailto:admin@example.org' });
    // exp höchstens 24 h
    const long = await verifyVapidJwt(await vapidJwt(k, aud, now, 7 * 86400), k.publicKey);
    expect(long!.exp - now / 1000).toBe(24 * 3600);
    expect(vapidAuthorization(jwt, k.publicKey)).toBe(`vapid t=${jwt}, k=${k.publicKey}`);
  });

  it('erkennt manipulierte Token und fremde Schlüssel', async () => {
    const k = await newVapidKeys();
    const other = await newVapidKeys();
    const jwt = await vapidJwt(k, 'https://web.push.apple.com', Date.now());
    expect(await verifyVapidJwt(jwt, other.publicKey)).toBeNull();
    const [h, c, s] = jwt.split('.');
    const forged = b64urlEncode(enc.encode(JSON.stringify({ aud: 'https://evil.example', exp: 1, sub: 'mailto:x@y' })));
    expect(await verifyVapidJwt(`${h}.${forged}.${s}`, k.publicKey)).toBeNull();
    expect(await verifyVapidJwt(`${h}.${c}`, k.publicKey)).toBeNull();
  });

  it('prüft das Format der Secrets', async () => {
    const k = await newVapidKeys();
    expect(vapidProblem(k)).toBeNull();
    expect(vapidProblem({})).toMatch(/fehlt/);
    expect(vapidProblem({ ...k, publicKey: 'abc' })).toMatch(/VAPID_PUBLIC_KEY/);
    expect(vapidProblem({ ...k, privateKey: b64urlEncode(new Uint8Array(31)) })).toMatch(/VAPID_PRIVATE_KEY/);
    expect(vapidProblem({ ...k, subject: 'admin@example.org' })).toMatch(/VAPID_SUBJECT/);
    expect(vapidProblem({ ...k, subject: 'https://example.org' })).toBeNull();
  });
});
