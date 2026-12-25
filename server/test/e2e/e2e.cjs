/**
 * Ende-zu-Ende-Test: App (vite preview) + Worker (wrangler dev --local) + nachgebautes iCloud, mit Playwright.
 *
 * Erwartet laufende Dienste (am einfachsten über `npm run e2e`, siehe run.mjs):
 *   APP_URL        App, Standard http://localhost:4173 (muss in ALLOWED_ORIGINS stehen)
 *   WORKER_URL     Worker mit Apple-Zugang zum Nachbau, Standard http://127.0.0.1:8787
 *   WORKER2_URL    Worker ohne Apple-Secrets, Standard http://127.0.0.1:8788 (leer = Schritt f überspringen)
 *   FAKE_URL       Nachgebautes iCloud (Einstieg), Standard http://127.0.0.1:8790
 *   APP_PASSWORD   Passwort beider Worker, Standard e2e-geheim
 *   PUSH_PORT      Port des nachgebauten Push-Dienstes (Standard 8792; der Worker braucht PUSH_ALLOW_LOOPBACK=1 und VAPID-Secrets)
 *   SHOTS          Ordner für Screenshots (optional)
 *   E2E_ONLY       nur Schritt a) und Schritte, deren Name auf diesen regulären Ausdruck passt (optional)
 *
 * Die Datenbank des Workers muss zu Beginn leer sein. Ergebnis: je Schritt „PASS“/„FAIL“, Exit-Code 1 bei Fehlern.
 */
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const APP_URL = process.env.APP_URL || 'http://localhost:4173';
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';
const WORKER2 = process.env.WORKER2_URL ?? 'http://127.0.0.1:8788';
const FAKE = process.env.FAKE_URL || 'http://127.0.0.1:8790';
const PW = process.env.APP_PASSWORD || 'e2e-geheim';
const SHOTS = process.env.SHOTS || '';
const VERBOSE = !!process.env.VERBOSE;

const results = [];
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, what, timeout = 20000, every = 250) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) { last = e; }
    await sleep(every);
  }
  throw new Error(`Zeitüberschreitung: ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}

/** E2E_ONLY=<Regex>: nur Schritt a) (Anmelden) und die passenden Schritte (zum Eingrenzen von Fehlern). */
const ONLY = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY) : null;

async function step(name, fn) {
  if (ONLY && !name.startsWith('a)') && !ONLY.test(name)) return;
  log(`\n▶ ${name}`);
  try {
    const note = await fn();
    results.push({ name, ok: true, note });
    log(`  PASS${note ? ` – ${note}` : ''}`);
  } catch (e) {
    results.push({ name, ok: false, note: e.message });
    log(`  FAIL – ${e.stack || e.message}`);
  }
}

const assert = (c, msg) => { if (!c) throw new Error(msg); };

async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

// ------------------------------------------------------------------------------------------ Server

async function api(base, method, p, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(`${base}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* kein JSON */ }
  return { status: r.status, json };
}
let TOKEN;
let PUSH, PUSHKEYS;
const serverDoc = async () => (await api(WORKER, 'GET', '/api/docs/planner', undefined, TOKEN)).json;
const fake = async (method, p, body) => {
  const r = await fetch(`${FAKE}${p}`, { method, body });
  return r.json();
};
const fakeCal = async name => (await fake('GET', '/__fake/calendars')).find(c => c.name === name);
const fakeLogLen = async () => (await fake('GET', '/__fake/log')).length;

// ------------------------------------------------------------------------------------------ Push-Nachbau

const PUSH_PORT = Number(process.env.PUSH_PORT || 8792);
const { webcrypto } = require('node:crypto');
const http = require('node:http');
const b64u = b => Buffer.from(b).toString('base64url');
const unb64u = s => new Uint8Array(Buffer.from(s, 'base64url'));

/** Nachgebauter Push-Dienst: nimmt POSTs an, antwortet mit einstellbarem Status (Standard 201). */
function startPushService() {
  const svc = { reqs: [], status: 201 };
  svc.server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      svc.reqs.push({ path: req.url, headers: req.headers, body: new Uint8Array(Buffer.concat(chunks)) });
      res.writeHead(svc.status).end();
    });
  }).listen(PUSH_PORT, '127.0.0.1');
  return svc;
}

/** Schlüssel eines „Browsers“ und Entschlüsselung nach RFC 8291 (Gegenstück zum Server). */
async function browserPushKeys() {
  const s = webcrypto.subtle;
  const pair = await s.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await s.exportKey('raw', pair.publicKey));
  const auth = webcrypto.getRandomValues(new Uint8Array(16));
  const hkdf = async (salt, ikm, info, n) => new Uint8Array(await s.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info },
    await s.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
  const cat = (...a) => Buffer.concat(a.map(x => Buffer.from(x)));
  const decrypt = async body => {
    const salt = body.slice(0, 16), idlen = body[20], asPub = body.slice(21, 21 + idlen), cipher = body.slice(21 + idlen);
    const asKey = await s.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = new Uint8Array(await s.deriveBits({ name: 'ECDH', public: asKey }, pair.privateKey, 256));
    const ikm = await hkdf(auth, secret, cat(Buffer.from('WebPush: info\0'), pub, asPub), 32);
    const cek = await hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
    const plain = new Uint8Array(await s.decrypt({ name: 'AES-GCM', iv: nonce }, await s.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
    let end = plain.length - 1;
    while (plain[end] === 0) end--;
    return JSON.parse(Buffer.from(plain.slice(0, end)).toString('utf8'));
  };
  /** VAPID-JWT (ES256) mit dem öffentlichen Schlüssel prüfen. */
  const verifyJwt = async (jwt, publicKey) => {
    const [h, c, sig] = jwt.split('.');
    const k = unb64u(publicKey);
    const key = await s.importKey('jwk', { kty: 'EC', crv: 'P-256', x: b64u(k.slice(1, 33)), y: b64u(k.slice(33, 65)) }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await s.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unb64u(sig), Buffer.from(`${h}.${c}`));
    return ok ? JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) : null;
  };
  return { p256dh: b64u(pub), auth: b64u(auth), decrypt, verifyJwt };
}

// ------------------------------------------------------------------------------------------ App

const localData = page => page.evaluate(() => JSON.parse(localStorage.getItem('allplan:v1') || 'null'));
const syncDocState = page => page.evaluate(() => JSON.parse(localStorage.getItem('allplan:sync:planner') || 'null'));

/** Schließt ein offenes Sheet (Einstellungen/Verwalten), damit der Kalender wieder bedienbar ist. */
/** Abschnitt „Erweitert“ eines Formulars öffnen (falls zu); `form` = data-form, z. B. 'goal', 'event', 'settings-apple'. */
async function openAdvanced(scope, form) {
  const d = scope.locator(`details.advanced[data-form="${form}"]`).first();
  await d.waitFor({ timeout: 10000 });
  if (!(await d.evaluate(e => e.open))) await d.locator('summary').first().click();
}

async function closeSheet(page) {
  if (await page.locator('.msheet').count()) {
    await page.locator('.msheet-head button[aria-label="Schließen"]').click();
    await page.locator('.msheet').waitFor({ state: 'detached', timeout: 5000 });
  }
}

/** Öffnet einen Bereich: '⚙' = Sheet „Einstellungen“, sonst Reiter im Sheet „Verwalten“ (Zahnrad bzw. Listen-Symbol in der Kopfzeile). */
async function tab(page, label) {
  if (label === '⚙') {
    if (await page.locator('.msheet[aria-label="Einstellungen"]').count()) return;
    await closeSheet(page);
    await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
    await page.locator('.msheet[aria-label="Einstellungen"]').waitFor({ timeout: 5000 });
    return;
  }
  if (!(await page.locator('.msheet[aria-label="Verwalten"]').count())) {
    await closeSheet(page);
    await page.getByRole('button', { name: /^Verwalten/ }).click();
    await page.locator('.msheet[aria-label="Verwalten"]').waitFor({ timeout: 5000 });
  }
  await page.locator('.msheet nav.tabs button', { hasText: label }).first().click();
}

async function login(page, server, password) {
  await tab(page, '⚙');
  await page.getByLabel('Server-Adresse').fill(server);
  await page.getByLabel('Passwort', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
}

const badge = page => page.locator('.sync-badge');
async function badgeState(page) {
  const b = badge(page);
  if (!(await b.count())) return 'none';
  const cls = (await b.getAttribute('class')) || '';
  return cls.includes(' ok') ? 'ok' : cls.includes(' busy') ? 'busy' : cls.includes(' off') ? 'off' : cls.includes(' err') ? 'err' : cls;
}

/** Wartet, bis lokal nichts mehr ungespeichert ist und der Status „✓“ zeigt. */
async function settled(page, what = 'Sync abgeschlossen') {
  try {
    await waitFor(async () => {
      const st = await syncDocState(page);
      return st && !st.dirty && (await badgeState(page)) === 'ok';
    }, what, 30000);
  } catch (e) {
    const st = await syncDocState(page);
    const title = await badge(page).getAttribute('title').catch(() => null);
    throw new Error(`${e.message} – Status: ${await badgeState(page)} „${title}“, Version ${st?.version}, dirty ${st?.dirty}`);
  }
}

async function syncNow(page) {
  await tab(page, '⚙');
  await page.getByRole('button', { name: 'Jetzt synchronisieren' }).click();
  await sleep(300);
  await settled(page);
}

async function editGoal(page, oldTitle, patch) {
  await tab(page, 'Ziele');
  await page.locator('ul.list li', { hasText: oldTitle }).first().click();
  if (patch.title !== undefined) await page.getByLabel('Name').fill(patch.title);
  if (patch.target !== undefined) await page.getByLabel('Wie oft').fill(String(patch.target));
  if (patch.location !== undefined || patch.alarm !== undefined) {
    await openAdvanced(page, 'goal');
    if (patch.location !== undefined) await page.getByLabel('Ort').fill(patch.location);
    if (patch.alarm !== undefined) await page.locator('details.extras .alarms button', { hasText: patch.alarm }).first().click();
  }
  await page.getByRole('button', { name: 'Speichern' }).click();
}

async function editEvent(page, oldTitle, newTitle) {
  await tab(page, 'Termine');
  await page.locator('ul.list li', { hasText: oldTitle }).first().click();
  await page.locator('form.form').first().getByLabel('Titel').fill(newTitle);
  await page.locator('form.form').first().getByRole('button', { name: 'Speichern' }).click();
}

const overlaps = (a, b) => a.date === b.date && a.start < b.end && b.start < a.end;
const runningSessionOf = d => (d.focusSessions ?? []).find(s => s.end === undefined);

// ------------------------------------------------------------------------------------------ Ablauf

(async () => {
  const browser = await chromium.launch();
  const iphone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  const mac = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  const A = await iphone.newPage();
  const B = await mac.newPage();
  const responses = { A: [], B: [] };
  A.on('response', r => { if (r.url().startsWith(WORKER)) responses.A.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); });
  B.on('response', r => { if (r.url().startsWith(WORKER)) responses.B.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); });
  for (const [n, p] of [['A', A], ['B', B]]) p.on('pageerror', e => log(`  [${n} pageerror] ${e.message}`));
  // Verstöße gegen die Content-Security-Policy (meta-Tag im Build) sammeln – am Ende darf es keine geben
  const cspViolations = [];
  for (const [n, p] of [['A', A], ['B', B]]) {
    p.on('console', m => { if (/Content Security Policy/i.test(m.text())) cspViolations.push(`${n}: ${m.text()}`); });
  }
  await A.goto(APP_URL);
  await B.goto(APP_URL);
  TOKEN = (await api(WORKER, 'POST', '/api/login', { password: PW })).json.token;

  await step('a) Anmelden; A lädt Beispieldaten hoch, B übernimmt sie', async () => {
    const empty = await serverDoc();
    assert(empty.version === 0 && empty.data === null, `Server nicht leer: Version ${empty.version}`);
    await tab(A, 'Assistent');
    await A.getByRole('button', { name: 'Beispieldaten laden' }).click();
    await login(A, WORKER, PW);
    await settled(A, 'A hochgeladen');
    const doc = await waitFor(async () => { const d = await serverDoc(); return d.data && d.data.goals.filter(g => !g.focusTime).length === 4 && d.data.goals.some(g => g.focusTime) && d; }, 'Beispieldaten auf dem Server');
    await login(B, WORKER, PW);
    await settled(B, 'B übernommen');
    const b = await localData(B);
    const titles = d => d.goals.map(g => g.title).sort().join(',');
    assert(titles(b) === titles(doc.data), `B hat andere Ziele: ${titles(b)}`);
    assert(b.events.length === doc.data.events.length && b.tasks.length === doc.data.tasks.length, 'B: Termine/Aufgaben fehlen');
    // B hatte lokal nichts → keine Rückfrage
    assert(!(await B.getByText('Was soll gelten?').count()), 'B wurde nach der Zusammenführung gefragt');
    await shot(A, 'a-iphone'); await shot(B, 'a-mac');
    return `Server v${doc.version}, ${doc.data.goals.length} Ziele, ${doc.data.blocks.length} Blöcke`;
  });

  await step('b) A legt ein Ziel an, B sieht es nach „Jetzt synchronisieren“', async () => {
    await tab(A, 'Ziele');
    await A.getByLabel('Name').fill('E2E-Ziel');
    await A.getByRole('button', { name: 'Hinzufügen' }).click();
    // Das Formular muss die Browser-Prüfung bestehen (früher: „Wie oft“ = 3 passte nicht zu min 0.5/step 1)
    await waitFor(async () => (await localData(A)).goals.some(g => g.title === 'E2E-Ziel'), 'Ziel lokal angelegt', 5000);
    await settled(A);
    await waitFor(async () => (await serverDoc()).data.goals.some(g => g.title === 'E2E-Ziel'), 'Ziel auf dem Server');
    assert(!(await localData(B)).goals.some(g => g.title === 'E2E-Ziel'), 'B hatte das Ziel schon vor dem Synchronisieren');
    await syncNow(B);
    await tab(B, 'Ziele');
    await B.locator('ul.list li', { hasText: 'E2E-Ziel' }).waitFor({ timeout: 5000 });
    await shot(B, 'b-mac-ziele');
  });

  await step('c) Gleichzeitige Änderungen: A ändert ein Ziel, B einen Termin → beides bleibt', async () => {
    const before = responses.B.length;
    // B ist kurz offline, damit sein Hochladen sicher auf den veralteten Stand trifft (409 → Zusammenführung)
    await mac.setOffline(true);
    await editEvent(B, 'Zahnarzt', 'Zahnarzt (B)');
    await editGoal(A, 'Lesen', { title: 'Lesen (A)' });
    await settled(A);
    await mac.setOffline(false);
    await syncNow(B);
    await syncNow(A);
    const d = (await serverDoc()).data;
    assert(d.goals.some(g => g.title === 'Lesen (A)'), 'Server: Ziel-Änderung von A fehlt');
    assert(d.events.some(e => e.title === 'Zahnarzt (B)'), 'Server: Termin-Änderung von B fehlt');
    for (const [n, p] of [['A', A], ['B', B]]) {
      const l = await localData(p);
      assert(l.goals.some(g => g.title === 'Lesen (A)') && l.events.some(e => e.title === 'Zahnarzt (B)'), `${n}: nicht beide Änderungen`);
    }
    const conflicts = responses.B.slice(before).filter(r => r.includes('PUT') && r.endsWith(' 409'));
    return `409-Konflikte bei B: ${conflicts.length} (zusammengeführt)`;
  });

  await step('d) Offline: A ändert etwas (⏸), wieder online → kommt an', async () => {
    await iphone.setOffline(true);
    await editGoal(A, 'Sport', { target: 4 });
    await waitFor(async () => (await badgeState(A)) === 'off', 'Status ⏸');
    const icon = await badge(A).innerText();
    assert(icon.includes('⏸'), `Symbol: ${icon}`);
    await shot(A, 'd-iphone-offline');
    assert((await serverDoc()).data.goals.find(g => g.title === 'Sport').target === 3, 'Server hat die Offline-Änderung schon');
    await iphone.setOffline(false);
    await waitFor(async () => (await serverDoc()).data.goals.find(g => g.title === 'Sport').target === 4, 'Änderung nach Online auf dem Server');
    await settled(A);
    return `Symbol offline: ${icon.trim()}`;
  });

  let C;
  await step('e) Falsches Passwort zeigt die Fehlermeldung', async () => {
    const ctx = await browser.newContext({ locale: 'de-DE' });
    C = await ctx.newPage();
    await C.goto(APP_URL);
    await login(C, WORKER, 'falsch');
    const msg = await C.locator('.account [role=alert]').innerText({ timeout: 5000 });
    assert(/Falsches Passwort/.test(msg), `Meldung: ${msg}`);
    await shot(C, 'e-falsches-passwort');
    return msg;
  });

  await step('f) Apple-Bereich ohne Secrets: „nicht eingerichtet“', async () => {
    if (!WORKER2) return 'übersprungen (WORKER2_URL leer)';
    await login(C, WORKER2, PW);
    await C.locator('.apple').getByText('Eingerichtet:').waitFor({ timeout: 10000 });
    const text = await C.locator('.apple').innerText();
    assert(/Eingerichtet:\s*nein/.test(text), `Text: ${text}`);
    assert(/fehlen die Apple-Zugangsdaten/.test(text), 'Hinweis auf fehlende Secrets fehlt');
    assert(await C.getByLabel('Mit Apple Kalender abgleichen').isDisabled(), 'Schalter ist nicht gesperrt');
    await shot(C, 'f-apple-nicht-eingerichtet');
  });

  // ---------------------------------------------------------------------------------- Apple

  await step('Apple 0) ausgeschaltet (Standard): weder Knopf/API noch Cron fragen iCloud an', async () => {
    const n0 = await fakeLogLen();
    const r = await api(WORKER, 'POST', '/api/apple/sync', {}, TOKEN);
    assert(r.json.ok === false && r.json.skipped === true && r.json.error === 'Apple-Abgleich ist ausgeschaltet.', JSON.stringify(r.json));
    await fetch(`${WORKER}/cdn-cgi/local/scheduled`);
    await sleep(500);
    assert((await fakeLogLen()) === n0, 'Nachbau wurde angefragt');
    const st = (await api(WORKER, 'GET', '/api/apple/status', undefined, TOKEN)).json;
    assert(st.enabled === false && st.mode === 'auto' && st.configured === true && st.lastSync === null, JSON.stringify(st));
  });

  await step('Apple 1) Ort/Erinnerung am Ziel setzen, einschalten, Modus manuell, erster Abgleich', async () => {
    await editGoal(A, 'Sport', { location: 'Fitnessstudio', alarm: '10 min' });
    await settled(A);
    const g = (await serverDoc()).data.goals.find(x => x.title === 'Sport');
    assert(g.location === 'Fitnessstudio' && JSON.stringify(g.alarms) === '[10]', `Ziel: ${JSON.stringify(g)}`);
    await tab(A, '⚙');
    await A.getByLabel('Mit Apple Kalender abgleichen').check();
    await openAdvanced(A, 'settings-apple');
    await A.getByLabel('Nur auf Knopfdruck').check();
    await waitFor(async () => { const s = (await api(WORKER, 'GET', '/api/apple/status', undefined, TOKEN)).json; return s.enabled && s.mode === 'manual'; }, 'Einstellungen gespeichert');
    await A.getByRole('button', { name: 'Jetzt mit Apple abgleichen' }).click();
    const msg = await waitFor(async () => {
      const t = await A.locator('.apple .acc-msg').first().innerText().catch(() => '');
      return /Abgleich fertig|fehlgeschlagen|Fehler/.test(t) && t;
    }, 'Ergebnis des Abgleichs', 30000);
    assert(/Abgleich fertig/.test(msg), msg);
    await settled(A);
    const cals = await A.locator('.apple ul.acc-cals li').allInnerTexts();
    assert(cals.map(s => s.trim()).sort().join(',') === 'Arbeit,Privat', `Kalenderliste: ${cals.join(',')}`);
    await shot(A, 'apple1-einstellungen');
    return `${msg}; Kalender: ${cals.join(', ')}`;
  });

  let ext;
  await step('Apple 2) Kalender „Privat“ wählen, externer Termin erscheint (🍎) und die Planung weicht aus', async () => {
    // Einen geplanten Sport-Block ab morgen suchen und genau dort einen Apple-Termin anlegen (am Wochenende plant die
    // App die nächste Woche schon mit, siehe planWeeks in src/scheduler.ts – so klappt das an jedem Wochentag)
    const d0 = await localData(A);
    const sport = d0.goals.find(g => g.title === 'Sport');
    const todayStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const cand = d0.blocks.filter(b => b.status === 'planned' && b.source.type === 'goal' && b.source.id === sport.id && b.date > todayStr)
      .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    assert(cand.length, 'kein geplanter Sport-Block ab morgen');
    const blk = cand[0];
    const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}00`;
    const ymd = blk.date.replace(/-/g, '');
    ext = { date: blk.date, start: blk.start - 30, end: blk.end + 30, blockId: blk.id };
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//E2E//DE', 'BEGIN:VEVENT', 'UID:e2e-konzert', 'SUMMARY:Konzert',
      `DTSTART;TZID=Europe/Berlin:${ymd}T${hm(ext.start)}`, `DTEND;TZID=Europe/Berlin:${ymd}T${hm(ext.end)}`, 'LOCATION:Philharmonie',
      'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    await fake('PUT', '/__fake/object?cal=Privat&name=konzert.ics', ics);

    await A.locator('.apple ul.acc-cals li', { hasText: 'Privat' }).getByRole('checkbox').check();
    await waitFor(async () => (await api(WORKER, 'GET', '/api/apple/status', undefined, TOKEN)).json.calendars.find(c => c.name === 'Privat').read, 'Auswahl gespeichert');
    await A.getByRole('button', { name: 'Jetzt mit Apple abgleichen' }).click();
    await waitFor(async () => (await localData(A)).external?.some(e => e.title === 'Konzert'), 'externer Termin in der App', 30000);
    await settled(A);
    const d1 = await localData(A);
    const e = d1.external.find(x => x.title === 'Konzert');
    assert(e.calendar === 'Privat' && e.date === ext.date && e.start === ext.start && e.end === ext.end, `extern: ${JSON.stringify(e)}`);
    const clash = d1.blocks.filter(b => b.status === 'planned' && d1.external.some(x => !x.allDay && overlaps(b, x)));
    assert(!clash.length, `Blöcke überschneiden externe Termine: ${clash.map(b => `${b.date} ${b.start}-${b.end}`).join(', ')}`);
    // In der Wochenansicht mit 🍎 sichtbar (Mac: Wochenansicht)
    await syncNow(B);
    // B zeigt die auf A geänderten Apple-Einstellungen nach dem Synchronisieren an
    await waitFor(async () => B.getByLabel('Mit Apple Kalender abgleichen').isChecked(), 'Apple-Status auf B aktualisiert', 10000);
    const item = B.locator('.item.ext', { hasText: 'Konzert' });
    await item.first().waitFor({ timeout: 10000 });
    // 🍎 nur mit Einstellung „Apple-Termine hervorheben“; sonst erkennbar an der Kalenderfarbe von „Privat“
    const extStyle = (await item.first().getAttribute('style')) || '';
    assert(/#1BADF8/i.test(extStyle) || (await item.first().innerText()).includes('🍎'), `Apple-Termin ohne Kalenderfarbe: ${extStyle}`);
    await shot(B, 'apple2-mac-woche-extern');
    await shot(A, 'apple2-iphone');
    const moved = d1.blocks.find(b => b.id === ext.blockId);
    return `Sport-Block ${blk.date} ${blk.start}–${blk.end} → ${moved ? `${moved.date} ${moved.start}–${moved.end} (${moved.status})` : 'neu verteilt'}`;
  });

  await step('Apple 2b) Ganztägige Termine (1 Tag und 3 Tage) aus „Privat“: in Woche, Tag und Monat sichtbar, blockieren nicht', async () => {
    const todayStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const plus = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    const ymd = d => d.replace(/-/g, '');
    const vcal = (uid, title, from, toExcl) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Apple Inc.//macOS 15.0//EN', 'BEGIN:VEVENT',
      `UID:${uid}`, `SUMMARY:${title}`, `DTSTART;VALUE=DATE:${ymd(from)}`, `DTEND;VALUE=DATE:${ymd(toExcl)}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    await fake('PUT', '/__fake/object?cal=Privat&name=feiertag.ics', vcal('e2e-feiertag', 'Feiertag', todayStr, plus(todayStr, 1)));
    await fake('PUT', '/__fake/object?cal=Privat&name=messe.ics', vcal('e2e-messe', 'Messe', todayStr, plus(todayStr, 3)));
    await tab(A, '⚙');
    await A.getByRole('button', { name: 'Jetzt mit Apple abgleichen' }).click();
    await waitFor(async () => (await localData(A)).external?.filter(e => e.title === 'Messe').length === 3, 'ganztägige Termine in der App', 30000);
    await settled(A);
    const d = await localData(A);
    const all = d.external.filter(e => e.title === 'Messe' || e.title === 'Feiertag');
    assert(all.every(e => e.allDay && e.start === 0 && e.end === 1440), `nicht ganztägig: ${JSON.stringify(all)}`);
    assert(JSON.stringify(all.filter(e => e.title === 'Messe').map(e => e.date)) === JSON.stringify([todayStr, plus(todayStr, 1), plus(todayStr, 2)]), 'Messe nicht an 3 Tagen');
    // Ganztägige Termine blockieren die Planung nicht: an den Messe-Tagen ab morgen wird weiter geplant (in den Wochen,
    // die die App gerade plant: laufende Woche, am Wochenende auch die nächste)
    const wsOf = x => { const t = new Date(`${x}T12:00:00Z`); return plus(x, -((t.getUTCDay() + 6) % 7)); };
    const plannedWeeks = new Set(d.blocks.filter(b => b.status === 'planned' && b.date > todayStr).map(b => b.weekStart));
    const later = [plus(todayStr, 1), plus(todayStr, 2)].filter(x => plannedWeeks.has(wsOf(x)));
    assert(later.length, 'keine geplante Woche nach heute');
    assert(d.blocks.some(b => b.status === 'planned' && later.includes(b.date)), `keine Blöcke an ${later.join(', ')}`);
    // Mac: „Heute“ → Wochenansicht, ganztägige Termine in der Kopfzeile des heutigen Tages
    await syncNow(B);
    await closeSheet(B);
    await B.getByRole('button', { name: 'Heute', exact: true }).click();
    await B.locator('.week-head .dh.today .allday', { hasText: 'Feiertag' }).waitFor({ timeout: 10000 });
    await B.locator('.week-head .dh.today .allday', { hasText: 'Messe' }).waitFor({ timeout: 10000 });
    assert(!(await B.locator('.item.ext', { hasText: 'Messe' }).count()), 'ganztägiger Termin im Zeitraster statt in der Kopfzeile');
    await shot(B, 'apple2b-mac-woche-ganztaegig');
    // Monat: mehrtägiger ganztägiger Apple-Termin als ein durchgehender Balken ab heute (wie in Apple Kalender)
    await B.getByRole('button', { name: 'Monat', exact: true }).click();
    const bar = B.locator(`.car-pane[data-off="0"] .month-row .mev.mbar.allday[data-from="${todayStr}"]`, { hasText: 'Messe' });
    await bar.first().waitFor({ timeout: 10000 });
    assert((await bar.count()) === 1, 'Messe nicht genau einmal als Balken');
    assert(!(await B.locator('.car-pane[data-off="0"] .month-row .mev:not(.mbar)', { hasText: 'Messe' }).count()), 'Messe zusätzlich als Tageseintrag');
    await shot(B, 'apple2b-mac-monat');
    await B.getByRole('button', { name: 'Woche', exact: true }).click();
    // iPhone: „Heute“ → Tagesansicht mit Ganztagszeile
    await closeSheet(A);
    await A.getByRole('button', { name: 'Heute', exact: true }).click();
    await A.locator('.week-head.allday-row .car-pane[data-off="0"] .allday', { hasText: 'Feiertag' }).waitFor({ timeout: 10000 });
    await A.locator('.week-head.allday-row .car-pane[data-off="0"] .allday', { hasText: 'Messe' }).waitFor({ timeout: 10000 });
    await shot(A, 'apple2b-iphone-tag');
    await tab(A, '⚙'); // die folgenden Schritte starten in den Einstellungen
    return `${all.length} ganztägige Tageseinträge (Feiertag ${todayStr}, Messe 3 Tage)`;
  });

  await step('Apple 3) Blöcke landen im Kalender „AllPlan“ (inkl. LOCATION/VALARM)', async () => {
    // Weiterer Abgleich überträgt die nach dem Ausweichen geänderten Blöcke
    await A.getByRole('button', { name: 'Jetzt mit Apple abgleichen' }).click();
    await sleep(500);
    await waitFor(async () => !(await A.getByRole('button', { name: 'Gleiche ab …' }).count()), 'Abgleich beendet', 30000);
    await settled(A);
    const d = await localData(A);
    const cal = await fakeCal('AllPlan');
    assert(cal, 'Kalender „AllPlan“ fehlt im Nachbau');
    const byName = new Map(cal.objects.map(o => [o.name, o.data]));
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const sport = d.goals.find(g => g.title === 'Sport');
    const planned = d.blocks.filter(b => b.status === 'planned' && b.date >= today);
    const missing = planned.filter(b => !byName.has(`allplan-${b.id}.ics`));
    assert(!missing.length, `${missing.length} geplante Blöcke fehlen im Kalender`);
    const sportObjs = planned.filter(b => b.source.id === sport.id).map(b => byName.get(`allplan-${b.id}.ics`));
    assert(sportObjs.length && sportObjs.every(t => t.includes('LOCATION:Fitnessstudio') && t.includes('BEGIN:VALARM') && t.includes('TRIGGER:-PT10M')),
      'Sport-Termine ohne LOCATION/VALARM');
    // Zeiten im Kalender entsprechen der (ausgewichenen) Planung
    for (const b of planned) {
      const t = byName.get(`allplan-${b.id}.ics`);
      const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}00`;
      assert(t.includes(`DTSTART;TZID=Europe/Berlin:${b.date.replace(/-/g, '')}T${hm(b.start)}`), `Block ${b.id}: Zeit im Kalender veraltet`);
    }
    return `${cal.objects.length} Termine im Kalender „AllPlan“, ${planned.length} geplante Blöcke ab heute`;
  });

  await step('Apple 4) AllPlan-Termin im Nachbau verschieben → Block in der App verschoben und fixiert (📌)', async () => {
    const d = await localData(A);
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const sport = d.goals.find(g => g.title === 'Sport');
    const b = d.blocks.filter(x => x.status === 'planned' && x.source.id === sport.id && x.date > today && !x.locked)
      .sort((x, y) => (x.date + x.start).localeCompare(y.date + y.start))[0];
    assert(b, 'kein verschiebbarer Sport-Block');
    const cal = await fakeCal('AllPlan');
    const obj = cal.objects.find(o => o.name === `allplan-${b.id}.ics`);
    const ymd = b.date.replace(/-/g, '');
    const newStart = 6 * 60 + 30;
    const newEnd = newStart + (b.end - b.start);
    const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}00`;
    const edited = obj.data
      .replace(/DTSTART;TZID=Europe\/Berlin:\d{8}T\d{6}/, `DTSTART;TZID=Europe/Berlin:${ymd}T${hm(newStart)}`)
      .replace(/DTEND;TZID=Europe\/Berlin:\d{8}T\d{6}/, `DTEND;TZID=Europe/Berlin:${ymd}T${hm(newEnd)}`);
    assert(edited !== obj.data, 'ICS konnte nicht geändert werden');
    await fake('PUT', `/__fake/object?cal=AllPlan&name=${encodeURIComponent(obj.name)}`, edited);
    await A.getByRole('button', { name: 'Jetzt mit Apple abgleichen' }).click();
    const nb = await waitFor(async () => {
      const x = (await localData(A)).blocks.find(y => y.id === b.id);
      return x && x.start === newStart && x.locked && x;
    }, 'Block verschoben und fixiert', 30000);
    await settled(A);
    assert(nb.date === b.date && nb.end === newEnd && nb.status === 'planned', JSON.stringify(nb));
    // Planung lässt ihn dort (auch nach erneutem Synchronisieren)
    await syncNow(A);
    const again = (await localData(A)).blocks.find(y => y.id === b.id);
    assert(again.start === newStart && again.locked, 'Block wurde wieder verschoben');
    const sd = (await serverDoc()).data.blocks.find(y => y.id === b.id);
    assert(sd.start === newStart && sd.locked, 'Server-Stand nicht verschoben');
    // Sichtbar mit 📌 (Mac, Wochenansicht)
    await syncNow(B);
    const pin = B.locator('.item.block', { hasText: '📌' });
    await pin.first().waitFor({ timeout: 10000 });
    await shot(B, 'apple4-mac-fixiert');
    return `${b.date} ${b.start}–${b.end} → ${newStart}–${newEnd}, locked`;
  });

  /** „Jetzt mit Apple abgleichen“ (ggf. mehrmals, falls das Anfragekontingent je Lauf nicht reicht), bis `done` gilt. */
  async function appleSyncUntil(page, done, what) {
    await tab(page, '⚙');
    await waitFor(async () => {
      if (await done()) return true;
      const btn = page.getByRole('button', { name: 'Jetzt mit Apple abgleichen' });
      if (await btn.isEnabled()) await btn.click();
      await sleep(800);
      await waitFor(async () => !(await page.getByRole('button', { name: 'Gleiche ab …' }).count()), 'Abgleich beendet', 30000);
      return done();
    }, what, 60000, 500);
    await settled(page);
  }
  const today0 = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  const sportFiles = async page => {
    const d = await localData(page);
    const sport = d.goals.find(g => g.title === 'Sport');
    const in28 = new Date(Date.now() + 27 * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    return d.blocks.filter(b => b.source.id === sport.id && (b.status === 'planned' || b.status === 'done') && b.date >= today0() && b.date <= in28)
      .map(b => `allplan-${b.id}.ics`);
  };
  const names = cal => new Set((cal?.objects ?? []).map(o => o.name));

  await step('Apple 4b) Apple-Kalender „Arbeit“ für Ziel und neuen Termin: Auswahl, Schreiben, Farbe auf beiden Geräten', async () => {
    await tab(A, 'Ziele');
    await A.locator('ul.list li', { hasText: 'Sport' }).first().click();
    await openAdvanced(A, 'goal');
    const sel = A.getByLabel('Apple-Kalender');
    await sel.waitFor({ timeout: 10000 });
    const opts = (await sel.locator('option').allInnerTexts()).map(s => s.trim());
    assert(opts.length === 3 && opts[0] === 'AllPlan (Standard)' && opts.includes('● Privat') && opts.includes('● Arbeit'), `Optionen: ${opts.join(' | ')}`);
    await sel.selectOption({ label: '● Arbeit' });
    await A.getByRole('button', { name: 'Speichern' }).click();
    await tab(A, 'Termine');
    const f = A.locator('form.form').first();
    await f.getByLabel('Titel').fill('E2E-Kurs');
    await openAdvanced(f, 'event');
    await f.getByLabel('Apple-Kalender').selectOption({ label: '● Arbeit' });
    await f.getByRole('button', { name: 'Hinzufügen' }).click();
    await settled(A);
    const d = (await serverDoc()).data;
    const arbeitId = d.appleCalendars.find(c => c.name === 'Arbeit').id;
    assert(d.goals.find(g => g.title === 'Sport').appleCalendar === arbeitId, 'Zuweisung am Ziel fehlt auf dem Server');
    const kurs = d.events.find(e => e.title === 'E2E-Kurs');
    assert(kurs && kurs.appleCalendar === arbeitId, 'Zuweisung am Termin fehlt auf dem Server');
    const kursFile = `allplan-ev-${kurs.id}-${kurs.date.replace(/-/g, '')}.ics`;
    let files = [];
    await appleSyncUntil(A, async () => {
      files = await sportFiles(A);
      const arbeit = names(await fakeCal('Arbeit'));
      const allplan = names(await fakeCal('AllPlan'));
      return files.length && files.every(n => arbeit.has(n) && !allplan.has(n)) && arbeit.has(kursFile);
    }, 'Sport-Blöcke und Termin im Kalender „Arbeit“');
    const obj = (await fakeCal('Arbeit')).objects.find(o => o.name === kursFile);
    assert(obj.data.includes('SUMMARY:E2E-Kurs') && obj.data.includes('X-ALLPLAN-EVENT:'), 'Termin-ICS unvollständig');
    // Mac: Blöcke und Termin in der Farbe von „Arbeit“ (#FF2968)
    await syncNow(B);
    const blk = B.locator('.item.block', { hasText: 'Sport' }).first();
    await blk.waitFor({ timeout: 10000 });
    assert(/#FF2968/i.test((await blk.getAttribute('style')) || ''), 'Sport-Block nicht in der Farbe von „Arbeit“');
    const ev = B.locator('.item.event', { hasText: 'E2E-Kurs' }).first();
    await ev.waitFor({ timeout: 10000 });
    assert(/#FF2968/i.test((await ev.getAttribute('style')) || ''), 'Termin nicht in der Farbe von „Arbeit“');
    await shot(B, 'apple7-mac-farbe-arbeit');
    return `${files.length} Sport-Blöcke + 1 Termin in „Arbeit“`;
  });

  await step('Vorschläge beim Tippen: „E2E-K“ schlägt „E2E-Kurs“ vor (iPhone antippen, Mac Pfeiltaste + Enter), übernimmt Kalender und Dauer', async () => {
    // iPhone: ＋ → Titel tippen → Vorschlag antippen
    await closeSheet(A);
    await A.getByRole('button', { name: 'Neuer Eintrag', exact: true }).click();
    const dlg = A.locator('form.create');
    await dlg.waitFor({ timeout: 5000 });
    await dlg.getByLabel('Titel').pressSequentially('e2e-k', { delay: 20 });
    const opt = dlg.getByRole('option', { name: /E2E-Kurs/ });
    await opt.waitFor({ timeout: 5000 });
    const hint = await opt.innerText();
    assert(/Arbeit/.test(hint), `Hinweis ohne Kalender: ${hint}`);
    const box = await opt.boundingBox();
    const vh = A.viewportSize().height;
    assert(box && box.y >= 0 && box.y + box.height <= vh, `Vorschlag nicht sichtbar: ${JSON.stringify(box)}`);
    await shot(A, 'vorschlaege-iphone');
    await opt.tap();
    assert((await dlg.getByLabel('Titel').inputValue()) === 'E2E-Kurs', 'Titel nicht übernommen');
    assert(!(await dlg.getByRole('listbox').count()), 'Liste nach dem Übernehmen noch offen');
    const arbeitId = (await localData(A)).appleCalendars.find(c => c.name === 'Arbeit').id;
    await openAdvanced(dlg, 'create');
    assert((await dlg.getByLabel('Apple-Kalender').inputValue()) === arbeitId, 'Apple-Kalender nicht übernommen');
    await dlg.getByRole('button', { name: 'Abbrechen' }).click();
    // Mac: Termine → Titel tippen → ↓ + Enter wählt, Esc schließt nur die Liste
    await tab(B, 'Termine');
    const f = B.locator('form.form').first();
    const title = f.getByLabel('Titel');
    await title.pressSequentially('E2E-ku', { delay: 20 });
    await f.getByRole('option', { name: /E2E-Kurs/ }).waitFor({ timeout: 5000 });
    await title.press('ArrowDown');
    await title.press('Enter');
    assert((await title.inputValue()) === 'E2E-Kurs', 'Titel per Tastatur nicht übernommen');
    await openAdvanced(f, 'event');
    assert((await f.getByLabel('Apple-Kalender').inputValue()) === arbeitId, 'Apple-Kalender (Mac) nicht übernommen');
    await title.fill('');
    await title.pressSequentially('E2E', { delay: 20 });
    await f.getByRole('listbox').waitFor({ timeout: 5000 });
    await title.press('Escape');
    assert(!(await f.getByRole('listbox').count()) && (await B.locator('.msheet[aria-label="Verwalten"]').count()), 'Esc hat mehr als die Liste geschlossen');
    await title.fill('');
    await closeSheet(B);
    const d = (await localData(B)).events.filter(e => e.title === 'E2E-Kurs');
    assert(d.length === 1, `Termin wurde doppelt angelegt (${d.length})`);
    return 'iPhone antippen + Mac Tastatur';
  });

  await step('Apple 4c) Kalender wechseln (→ „Privat“, wird gelesen): Termine ziehen um, keine Doppel, fremde Termine unberührt', async () => {
    const konzert0 = (await fakeCal('Privat')).objects.find(o => o.name === 'konzert.ics');
    await tab(A, 'Ziele');
    await A.locator('ul.list li', { hasText: 'Sport' }).first().click();
    await openAdvanced(A, 'goal');
    await A.getByLabel('Apple-Kalender').selectOption({ label: '● Privat' });
    await A.getByRole('button', { name: 'Speichern' }).click();
    await settled(A);
    let files = [];
    await appleSyncUntil(A, async () => {
      files = await sportFiles(A);
      const privat = names(await fakeCal('Privat'));
      const arbeit = names(await fakeCal('Arbeit'));
      return files.length && files.every(n => privat.has(n) && !arbeit.has(n));
    }, 'Sport-Blöcke nach „Privat“ verschoben');
    // Noch ein Abgleich, damit „Privat“ (gelesen) neu ausgewertet ist
    await appleSyncUntil(A, async () => true, 'Abgleich');
    const d = await localData(A);
    assert(!d.external.some(e => e.uid.startsWith('allplan-')), 'AllPlan-Termine als fremde Termine gelesen');
    assert(d.external.some(e => e.title === 'Konzert'), 'fremder Termin fehlt');
    const konzert1 = (await fakeCal('Privat')).objects.find(o => o.name === 'konzert.ics');
    assert(konzert1 && konzert1.etag === konzert0.etag && konzert1.data === konzert0.data, 'fremder Termin wurde verändert');
    // Kalenderfarbe „Privat“ im Block-Dialog (Mac)
    await syncNow(B);
    const blk = B.locator('.item.block', { hasText: 'Sport' }).first();
    await blk.waitFor({ timeout: 10000 });
    assert(/#1BADF8/i.test((await blk.getAttribute('style')) || ''), 'Sport-Block nicht in der Farbe von „Privat“');
    await closeSheet(B);
    await blk.click();
    const badge = B.locator('.apple-cal-badge');
    await badge.waitFor({ timeout: 5000 });
    assert((await badge.innerText()).includes('Privat'), 'Kalender im Dialog fehlt');
    await shot(B, 'apple8-mac-dialog');
    await B.keyboard.press('Escape');
    await B.locator('.overlay').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
    return `${files.length} Sport-Blöcke in „Privat“, ${d.external.length} fremde Termine`;
  });

  /** Tage der laufenden Woche (Mo–So) und Index von heute (0 = Mo). */
  const weekOfToday = () => {
    const t = today0();
    const i = (new Date(`${t}T12:00:00Z`).getUTCDay() + 6) % 7;
    const add = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    return { i, days: Array.from({ length: 7 }, (_, k) => add(t, k - i)), add };
  };
  /** Ziehen mit der Maus von (x0, y0) nach (x1, y1) in mehreren Schritten. */
  const mouseDrag = async (page, x0, y0, x1, y1) => {
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x0 + 6, y0 + 3, { steps: 2 });
    await page.mouse.move(x1, y1, { steps: 10 });
    await page.mouse.up();
  };
  const center = b => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

  await step('Apple 4d) Ganztägiger Termin (Mac): in der Ganztagszeile anlegen, ziehen, verlängern → Apple VALUE=DATE; in Apple verschoben → zurück in AllPlan', async () => {
    try {
    const { i, days, add } = weekOfToday();
    // Beginn heute; Ziel ein Tag weiter (am Wochenende ein Tag früher), Ende ziehen auf den Tag danach (bleibt in der Woche)
    const t = i < 5 ? i + 1 : i - 1, r = t + 1;
    await closeSheet(B);
    await B.getByRole('button', { name: 'Woche', exact: true }).click();
    await B.getByRole('button', { name: 'Heute', exact: true }).click();
    const head = d => B.locator(`.week-head .car-pane[data-off="0"] .dh:nth-child(${days.indexOf(d) + 1})`);
    // Tippen auf eine freie Stelle der Ganztagszeile → „Neu“ mit „Ganztägig“ angehakt
    await head(days[i]).click({ position: { x: 3, y: 3 } });
    const dlg = B.locator('form.create');
    await dlg.waitFor({ timeout: 5000 });
    assert(await dlg.getByLabel('Ganztägig').isChecked(), '„Ganztägig“ nicht vorausgewählt');
    await dlg.getByLabel('Titel').fill('E2E-Ganztag');
    await dlg.getByRole('button', { name: 'Anlegen' }).click();
    const ev0 = await waitFor(async () => (await localData(B)).events.find(e => e.title === 'E2E-Ganztag'), 'Termin angelegt');
    assert(ev0.allDay === true && ev0.date === days[i] && ev0.start === 0 && ev0.end === 1440 && !ev0.endDate, JSON.stringify(ev0));
    const chip = () => B.locator('.week-head .car-pane[data-off="0"] .allday.own', { hasText: 'E2E-Ganztag' });
    await chip().first().waitFor({ timeout: 5000 });
    assert(!(await B.locator('.item.event', { hasText: 'E2E-Ganztag' }).count()), 'ganztägiger Termin im Zeitraster');
    // Verschieben: Chip auf die Spalte des Zieltags ziehen
    const from = center(await chip().first().boundingBox());
    const to = center(await head(days[t]).boundingBox());
    await mouseDrag(B, from.x, from.y, to.x, from.y);
    await waitFor(async () => (await localData(B)).events.find(e => e.id === ev0.id)?.date === days[t], `auf ${days[t]} verschoben`, 5000);
    // Ende ziehen (Griff am rechten Rand) bis in die nächste Spalte
    const grip = B.locator(`.week-head .car-pane[data-off="0"] .allday.own[data-allday="${ev0.id}"] .rs-x`);
    await grip.waitFor({ timeout: 5000 });
    const g = center(await grip.boundingBox());
    const tr = center(await head(days[r]).boundingBox());
    await mouseDrag(B, g.x, g.y, tr.x, g.y);
    const ev1 = await waitFor(async () => { const e = (await localData(B)).events.find(x => x.id === ev0.id); return e?.endDate === days[r] && e; }, `bis ${days[r]} verlängert`, 5000);
    assert(ev1.date === days[t] && ev1.allDay, JSON.stringify(ev1));
    assert(await chip().count() >= 2, 'mehrtägiger Termin nicht an beiden Tagen');
    await shot(B, 'allday-mac-woche');
    await settled(B);
    // Apple: ganztägig (DATE-Werte, Ende exklusiv), „frei“
    const ymd = d => d.replace(/-/g, '');
    const file = d => `allplan-ev-${ev0.id}-${ymd(d)}.ics`;
    let obj;
    await appleSyncUntil(B, async () => {
      obj = (await fakeCal('AllPlan')).objects.find(o => o.name === file(days[t]));
      return obj && obj.data.includes(`DTEND;VALUE=DATE:${ymd(add(days[r], 1))}`);
    }, 'ganztägiger Termin im Kalender „AllPlan“');
    assert(obj.data.includes(`DTSTART;VALUE=DATE:${ymd(days[t])}`) && obj.data.includes('TRANSP:TRANSPARENT') && !obj.data.includes('BEGIN:VALARM'), obj.data);
    assert(!(await fakeCal('AllPlan')).objects.some(o => o.name === file(days[i])), 'altes Objekt (vor dem Verschieben) noch da');
    // In Apple Kalender auf einen Tag (den bisherigen letzten) verschoben → AllPlan übernimmt die Tage
    const moved = obj.data.replace(`DTSTART;VALUE=DATE:${ymd(days[t])}`, `DTSTART;VALUE=DATE:${ymd(days[r])}`);
    await fake('PUT', `/__fake/object?cal=AllPlan&name=${encodeURIComponent(obj.name)}`, moved);
    await appleSyncUntil(B, async () => {
      const e = (await localData(B)).events.find(x => x.id === ev0.id);
      const names = new Set((await fakeCal('AllPlan')).objects.map(o => o.name));
      return e?.date === days[r] && !e.endDate && names.has(file(days[r])) && !names.has(file(days[t]));
    }, 'Änderung aus Apple übernommen');
    const sd = (await serverDoc()).data.events.find(x => x.id === ev0.id);
    assert(sd.date === days[r] && !sd.endDate && sd.allDay, `Server: ${JSON.stringify(sd)}`);
    await closeSheet(B);
    return `angelegt ${days[i]}, gezogen → ${days[t]}–${days[r]}, aus Apple → ${days[r]}`;
    } catch (e) { await shot(B, 'allday-fail-mac'); throw e; }
  });

  await step('Zeitfenster (Mac): am Namen auf einen anderen Tag/später ziehen, am unteren Rand verlängern; Tippen ins Fenster legt einen Eintrag an', async () => {
    try {
    const { i, days } = weekOfToday();
    const t = i < 6 ? i + 1 : i - 1;
    // Ort und Zeitfenster (heute 2:00–4:00, nachts: dort plant der Assistent nichts) über „Verwalten“ anlegen
    await tab(B, 'Orte');
    const pf = B.locator('.msheet form.form').first();
    // Feld nach seiner Beschriftung (<label class="field"><span>…</span>…</label>; getByLabel enthielte bei <select> die Optionen)
    const field = (form, text) => form.locator('label.field', { has: B.locator(':scope > span', { hasText: new RegExp(`^${text}$`) }) }).locator('input, select').first();
    await field(pf, 'Name').fill('E2E-Ort');
    await pf.getByRole('button', { name: 'Hinzufügen' }).click();
    await tab(B, 'Termine');
    const f = B.locator('.msheet form.form').first();
    await field(f, 'Art').selectOption('window');
    await field(f, 'Ort').selectOption({ label: 'E2E-Ort' });
    await field(f, 'Datum').fill(days[i]);
    await field(f, 'Von').fill('02:00');
    await field(f, 'Bis').fill('04:00');
    await f.getByRole('button', { name: 'Hinzufügen' }).click();
    const w0 = await waitFor(async () => {
      const d = await localData(B);
      const p = d.places.find(x => x.name === 'E2E-Ort');
      return p && d.events.find(e => e.kind === 'window' && e.placeId === p.id);
    }, 'Zeitfenster angelegt');
    assert(w0.date === days[i] && w0.start === 120 && w0.end === 240, JSON.stringify(w0));
    await closeSheet(B);
    await B.getByRole('button', { name: 'Heute', exact: true }).click();
    const stripe = () => B.locator(`.week-body .car-pane[data-off="0"] .place-window[data-window="${w0.id}"]`);
    // Raster so scrollen, dass 1:00 direkt unter dem (klebenden) Tageskopf steht – das Fenster liegt dann frei darunter
    await B.evaluate(() => {
      for (let p = document.querySelector('.week')?.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) { p.scrollTop = 44; return; }
      }
      window.scrollTo(0, 44);
    });
    await sleep(200);
    const label = stripe().first().locator('.place-window-label');
    const lb = await label.boundingBox();
    const col = await B.locator(`.week-body .car-pane[data-off="0"] .day[data-date="${days[t]}"]`).boundingBox();
    // +1 Stunde (44 px) und in die Spalte des Zieltags
    await mouseDrag(B, lb.x + lb.width / 2, lb.y + lb.height / 2, col.x + col.width / 2, lb.y + lb.height / 2 + 44);
    const w1 = await waitFor(async () => { const e = (await localData(B)).events.find(x => x.id === w0.id); return e?.date === days[t] && e; }, 'Zeitfenster verschoben', 5000);
    assert(w1.start === 180 && w1.end === 300 && w1.kind === 'window', JSON.stringify(w1));
    // Länge: unteren Rand um 1 Stunde nach unten ziehen
    const grip = stripe().first().locator('.place-window-rs');
    await grip.waitFor({ timeout: 5000 });
    const g = center(await grip.boundingBox());
    await mouseDrag(B, g.x, g.y, g.x, g.y + 44);
    const w2 = await waitFor(async () => { const e = (await localData(B)).events.find(x => x.id === w0.id); return e?.end === 360 && e; }, 'Zeitfenster verlängert', 5000);
    assert(w2.start === 180 && w2.date === days[t], JSON.stringify(w2));
    await shot(B, 'window-mac-woche');
    // Tippen in die Fläche des Fensters (nicht auf den Namen) → „Neuer Eintrag“ wie auf freier Fläche
    const sb = await stripe().first().boundingBox();
    await B.mouse.click(sb.x + 10, sb.y + sb.height - 20);
    const dlg = B.locator('form.create');
    await dlg.waitFor({ timeout: 5000 });
    await dlg.getByRole('button', { name: 'Abbrechen' }).click();
    // Antippen des Namens öffnet das Popup des Zeitfensters
    await stripe().first().locator('.place-window-label').click();
    await B.locator('.event-dialog', { hasText: 'Zeitfenster an einem Ort' }).waitFor({ timeout: 5000 });
    await B.keyboard.press('Escape');
    await settled(B);
    return `${days[i]} 2:00–4:00 → ${days[t]} 3:00–6:00`;
    } catch (e) { await shot(B, 'window-fail-mac'); throw e; }
  });

  await step('Apple 5) ausgeschaltet: es passiert nichts', async () => {
    await tab(A, '⚙');
    await A.getByLabel('Mit Apple Kalender abgleichen').uncheck();
    await waitFor(async () => !(await api(WORKER, 'GET', '/api/apple/status', undefined, TOKEN)).json.enabled, 'ausgeschaltet');
    assert(!(await A.getByRole('button', { name: 'Jetzt mit Apple abgleichen' }).count()), 'Knopf noch sichtbar');
    // Nutzer ändert in Apple Kalender etwas → darf nicht ankommen
    const cal = await fakeCal('AllPlan');
    const obj = cal.objects[0];
    await fake('PUT', `/__fake/object?cal=AllPlan&name=${encodeURIComponent(obj.name)}`, obj.data.replace(/SUMMARY:[^\r\n]*/, 'SUMMARY:geändert'));
    const v0 = (await serverDoc()).version;
    const n0 = await fakeLogLen();
    const r = await api(WORKER, 'POST', '/api/apple/sync', {}, TOKEN);
    assert(r.json.skipped === true && r.json.ok === false, JSON.stringify(r.json));
    await fetch(`${WORKER}/cdn-cgi/local/scheduled`);
    await sleep(800);
    assert((await fakeLogLen()) === n0, 'Nachbau wurde trotzdem angefragt');
    assert((await serverDoc()).version === v0, 'Dokument hat sich geändert');
    await shot(A, 'apple5-aus');
  });

  await step('Apple 6) Modus „automatisch“: Cron gleicht ab', async () => {
    await tab(A, '⚙');
    await A.getByLabel('Mit Apple Kalender abgleichen').check();
    await openAdvanced(A, 'settings-apple');
    await A.getByLabel('Automatisch (alle 15 min)').check();
    await waitFor(async () => { const s = (await api(WORKER, 'GET', '/api/apple/status', undefined, TOKEN)).json; return s.enabled && s.mode === 'auto'; }, 'auto');
    const n0 = await fakeLogLen();
    await fetch(`${WORKER}/cdn-cgi/local/scheduled`);
    await waitFor(async () => (await fakeLogLen()) > n0, 'Cron fragt den Nachbau an', 15000);
    const st = await waitFor(async () => { const s = (await api(WORKER, 'GET', '/api/apple/status', undefined, TOKEN)).json; return s.lastError === null && s.lastSync && s; }, 'Status nach Cron');
    return `lastSync ${st.lastSync}`;
  });

  // ---------------------------------------------------------------------------------- Web Push

  await step('Push 1) Schlüssel, Gerät anmelden, Testnachricht kommt verschlüsselt und mit VAPID beim Push-Dienst an', async () => {
    const key = (await api(WORKER, 'GET', '/api/push/key')).json;
    assert(key.configured && /^B[A-Za-z0-9_-]{86}$/.test(key.publicKey), `Schlüssel: ${JSON.stringify(key)}`);
    PUSH = startPushService();
    PUSHKEYS = await browserPushKeys();
    const endpoint = `http://127.0.0.1:${PUSH_PORT}/push/e2e-geraet`;
    const r = await api(WORKER, 'POST', '/api/push/subscribe', { subscription: { endpoint, keys: { p256dh: PUSHKEYS.p256dh, auth: PUSHKEYS.auth } }, label: 'E2E-Gerät' }, TOKEN);
    assert(r.status === 201, `subscribe: ${r.status} ${JSON.stringify(r.json)}`);
    const bad = await api(WORKER, 'POST', '/api/push/subscribe', { subscription: { endpoint: 'https://evil.example/x', keys: { p256dh: PUSHKEYS.p256dh, auth: PUSHKEYS.auth } } }, TOKEN);
    assert(bad.status === 400, `fremder Host angenommen: ${bad.status}`);
    const t = await api(WORKER, 'POST', '/api/push/test', {}, TOKEN);
    assert(t.json.sent === 1, `test: ${JSON.stringify(t.json)}`);
    const req = await waitFor(() => PUSH.reqs[0], 'Push-Dienst bekommt die Nachricht', 5000);
    assert(req.headers['content-encoding'] === 'aes128gcm', `Content-Encoding: ${req.headers['content-encoding']}`);
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(req.headers.authorization || '');
    assert(m && m[2] === key.publicKey, `Authorization: ${req.headers.authorization}`);
    const claims = await PUSHKEYS.verifyJwt(m[1], key.publicKey);
    assert(claims && claims.aud === `http://127.0.0.1:${PUSH_PORT}` && /^mailto:/.test(claims.sub), `JWT: ${JSON.stringify(claims)}`);
    const msg = await PUSHKEYS.decrypt(req.body);
    assert(msg.title === 'AllPlan' && msg.kind === 'test', `Nachricht: ${JSON.stringify(msg)}`);
    return msg.body;
  });

  await step('Push 2) Einstellungen → Benachrichtigungen: Gerät sichtbar, Testnachricht per Knopf, Gerät entfernen', async () => {
    // Sheet neu öffnen, damit die Geräteliste frisch geladen wird
    await closeSheet(A);
    await tab(A, '⚙');
    const box = A.locator('.notify');
    await openAdvanced(box, 'settings-notify');
    await box.getByText('E2E-Gerät').waitFor({ timeout: 10000 });
    const n0 = PUSH.reqs.length;
    await box.getByRole('button', { name: 'Testnachricht senden' }).click();
    await box.getByText('Testnachricht an 1 Gerät gesendet.').waitFor({ timeout: 10000 });
    assert(PUSH.reqs.length === n0 + 1, 'Knopf hat nichts gesendet');
    // Kanal der Erinnerungen ist automatisch (keine Auswahl mehr): mit aktivem Apple-Abgleich über Apple, sonst per Push
    assert(!(await box.getByLabel('Erinnerungen über').count()), 'Auswahl „Erinnerungen über“ noch da');
    const st = (await api(WORKER, 'GET', '/api/apple/status', undefined, TOKEN)).json;
    const want = st.configured && st.enabled ? 'über Apple Kalender' : 'per Push';
    await waitFor(async () => (await box.locator('.notify-channel').innerText()).includes(want), `Kanal „${want}“ angezeigt`, 10000);
    await shot(A, 'push-einstellungen');
    await box.locator('.notify-devices li', { hasText: 'E2E-Gerät' }).getByRole('button', { name: 'Entfernen' }).click();
    await box.getByText('„E2E-Gerät“ entfernt.').waitFor({ timeout: 10000 });
    const list = (await api(WORKER, 'GET', '/api/push/subscriptions', undefined, TOKEN)).json;
    assert(list.subscriptions.length === 0, `noch ${list.subscriptions.length} Geräte`);
    await closeSheet(A);
  });

  await step('Push 3) Push-Dienst meldet 410 → Gerät wird entfernt; Cron läuft fehlerfrei', async () => {
    const endpoint = `http://127.0.0.1:${PUSH_PORT}/push/abgelaufen`;
    await api(WORKER, 'POST', '/api/push/subscribe', { subscription: { endpoint, keys: { p256dh: PUSHKEYS.p256dh, auth: PUSHKEYS.auth } } }, TOKEN);
    PUSH.status = 410;
    const t = await api(WORKER, 'POST', '/api/push/test', {}, TOKEN);
    assert(t.json.sent === 0 && t.json.results[0].outcome === 'gone', JSON.stringify(t.json));
    assert((await api(WORKER, 'GET', '/api/push/subscriptions', undefined, TOKEN)).json.subscriptions.length === 0, 'Gerät nicht entfernt');
    PUSH.status = 201;
    const c = await fetch(`${WORKER}/cdn-cgi/local/scheduled`);
    assert(c.ok, `Cron: ${c.status}`);
    PUSH.server.close();
  });

  await step('Push 5) Antippen einer Mitteilung (?day=…&block=…): Tag und Block öffnen sich, Adresse wird bereinigt', async () => {
    const d = (await serverDoc()).data;
    const b = d.blocks.find(x => x.status === 'planned');
    assert(b, 'kein geplanter Block');
    await A.goto(`${APP_URL}/?day=${b.date}&block=${encodeURIComponent(b.id)}`);
    await A.locator('[aria-label="Block"]').first().waitFor({ timeout: 10000 });
    await waitFor(async () => !(await A.evaluate(() => location.search)), 'Adresse ohne Parameter', 5000);
    await shot(A, 'push-deeplink');
    await A.keyboard.press('Escape');
    return `${b.date} ${b.id}`;
  });

  await step('Push 4) Server ohne VAPID-Secrets: „Server nicht eingerichtet“', async () => {
    if (!WORKER2) return 'übersprungen (WORKER2_URL leer)';
    const key = (await api(WORKER2, 'GET', '/api/push/key')).json;
    assert(key.configured === false && key.publicKey === null, JSON.stringify(key));
    await tab(C, '⚙');
    await C.locator('.notify').getByText('Server nicht eingerichtet.').waitFor({ timeout: 10000 });
    assert(await C.getByRole('button', { name: 'Auf diesem Gerät aktivieren' }).isDisabled(), 'Knopf nicht gesperrt');
    await shot(C, 'push-nicht-eingerichtet');
  });

  await step('Trackpad: zwei Wische mit Schwung-Nachlauf, ohne Mausbewegung → zwei Tageswechsel (Chrome und Safari-artig)', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    const P = await ctx.newPage();
    try {
      await P.goto(APP_URL);
      await P.getByRole('button', { name: 'Tag', exact: true }).click();
      const label = () => P.locator('.nav .wk-long').textContent();
      const area = await P.locator('.cal-scroll').boundingBox();
      // Fingerphase plus ~1,2 s Nachlauf (exponentiell abklingend), alle 16 ms; der zweite Wisch beginnt 300 ms nach dem Abheben
      const finger = [4, 12, 24, 36, 40, 40, 34, 20];
      const tail = n => Array.from({ length: n }, (_, i) => Math.max(1, Math.round(36 * 0.955 ** i)));
      const seq = [...finger, ...tail(19), ...finger, ...tail(75)];
      const changes = async (play, what) => {
        const seen = [await label()];
        const watch = setInterval(async () => { const l = await label().catch(() => null); if (l && l !== seen.at(-1)) seen.push(l); }, 40);
        await play();
        await sleep(600);
        clearInterval(watch);
        const l = await label();
        if (l !== seen.at(-1)) seen.push(l);
        assert(seen.length === 3, `${what}: ${seen.length - 1} Wechsel statt 2 (${seen.join(' → ')})`);
        return seen;
      };
      // Chrome: echte Wheel-Ereignisse über das Eingabesystem; Zeiger einmal vorab hinstellen, danach keine Mausbewegung
      await P.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
      const chrome = await changes(async () => {
        const t0 = Date.now();
        for (let i = 0; i < seq.length; i++) {
          await P.mouse.wheel(seq[i], 0);
          const wait = t0 + (i + 1) * 16 - Date.now();
          if (wait > 0) await sleep(wait);
        }
      }, 'Chrome');
      // Safari-artig: WheelEvent mit deltaMode 0 direkt im Seitenkontext, exakt alle 16 ms, Leerereignis am Phasenwechsel
      const safari = await changes(() => P.evaluate(({ seq, x, y }) => new Promise(done => {
        const el = document.elementFromPoint(x, y);
        let i = 0;
        const id = setInterval(() => {
          if (i >= seq.length) { clearInterval(id); done(); return; }
          const dx = i === 8 ? 0 : seq[i];
          el.dispatchEvent(new WheelEvent('wheel', { deltaX: dx, deltaY: 0, deltaMode: 0, bubbles: true, cancelable: true, clientX: x, clientY: y }));
          i++;
        }, 16);
      }), { seq, x: area.x + area.width / 2, y: area.y + area.height / 2 }), 'Safari-artig');
      return `Chrome: ${chrome.join(' → ')}; Safari-artig: ${safari.join(' → ')}`;
    } finally { await ctx.close(); }
  });

  await step('Projekte/MCP/OAuth/Erinnerungen: Server-API gegen echtes D1 (wrangler)', async () => {
    const tok = async (name, scopes) => {
      const r = await api(WORKER, 'POST', '/api/tokens', { name, scopes }, TOKEN);
      assert(r.status === 201 && /^ap_/.test(r.json.token), `Token: ${r.status} ${JSON.stringify(r.json)}`);
      return r.json.token;
    };
    const mcpToken = await tok('Claude Code (E2E)', ['projects:read', 'projects:write']);
    const remToken = await tok('Kurzbefehl (E2E)', ['reminders']);
    // App: Projekt + Aufgabe per Batch
    const b = await api(WORKER, 'POST', '/api/projects/batch', { ops: [
      { type: 'project', id: 'e2e-p', base: 0, set: { name: 'E2E-Projekt', remindersList: 'E2E-Liste' } },
      { type: 'item', id: 'e2e-a', base: 0, set: { projectId: 'e2e-p', title: 'Aus der App', estimate: 30 } },
    ] }, TOKEN);
    assert(b.status === 200 && b.json.results.every(r => r.ok), `Batch: ${JSON.stringify(b.json)}`);
    // MCP (Streamable HTTP, JSON-Antworten)
    let rpcId = 0;
    const mcp = async (method, params, token = mcpToken, version = '2025-11-25') => {
      const r = await fetch(`${WORKER}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, 'MCP-Protocol-Version': version },
        body: JSON.stringify(method.startsWith('notifications/') ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', id: ++rpcId, method, params }),
      });
      const text = await r.text();
      return { status: r.status, json: text ? JSON.parse(text) : null, headers: r.headers };
    };
    const init = await mcp('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
    assert(init.status === 200 && init.json.result.protocolVersion === '2025-11-25', `initialize: ${JSON.stringify(init.json)}`);
    assert((await mcp('notifications/initialized')).status === 202, 'notifications/initialized ≠ 202');
    const tools = await mcp('tools/list', {});
    assert(tools.json.result.tools.length === 9, 'tools/list');
    const created = await mcp('tools/call', { name: 'create_task', arguments: { project: 'E2E-Projekt', title: 'Von Claude', estimateMinutes: 45, priority: 'high' } });
    assert(created.json.result.isError === false, `create_task: ${JSON.stringify(created.json)}`);
    const listed = await mcp('tools/call', { name: 'list_tasks', arguments: { project: 'e2e-p' } });
    assert(listed.json.result.structuredContent.tasks.length === 2, `list_tasks: ${listed.json.result.content[0].text}`);
    const denied = await mcp('ping', {}, remToken);
    assert(denied.status === 403, `Erinnerungen-Token an /mcp: ${denied.status}`);
    const anon = await fetch(`${WORKER}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert(anon.status === 401 && (anon.headers.get('www-authenticate') || '').includes('resource_metadata'), 'ohne Token kein 401 mit resource_metadata');
    // Erinnerungen (Kurzbefehl)
    const rs = async body => api(WORKER, 'POST', '/api/reminders/sync', body, remToken);
    const s1 = await rs({ reminders: [{ id: 'rem-1', title: 'Aus Erinnerungen', list: 'E2E-Liste', due: '2026-12-24T09:00:00+01:00', priority: 1, completed: false }] });
    assert(s1.status === 200 && s1.json.counts.imported === 1, `sync 1: ${JSON.stringify(s1.json)}`);
    const claudeId = JSON.parse(created.json.result.content[0].text).created.id;
    const offered = s1.json.create.map(c => c.itemId).sort().join(',');
    assert(offered === ['e2e-a', claudeId].sort().join(','), `create: ${offered}`);
    const s2 = await rs({ created: s1.json.create.map((c, i) => ({ itemId: c.itemId, reminderId: `rem-new-${i}` })) });
    assert(s2.json.counts.linked === s1.json.create.length, `created: ${JSON.stringify(s2.json)}`);
    // OAuth 2.1 (claude.ai Connector): Registrierung → Zustimmung → Code + PKCE → Token → MCP
    const crypto = require('node:crypto');
    const b64 = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const redirect = 'https://claude.ai/api/mcp/auth_callback';
    const reg = await api(WORKER, 'POST', '/oauth/register', { redirect_uris: [redirect], client_name: 'Claude (E2E)' });
    assert(reg.status === 201, `register: ${JSON.stringify(reg.json)}`);
    const verifier = b64(crypto.randomBytes(48));
    const params = new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: redirect, code_challenge: b64(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', state: 'xyz', resource: `${WORKER}/mcp` });
    const page = await fetch(`${WORKER}/oauth/authorize?${params}`);
    const html = await page.text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
    const cookie = page.headers.get('set-cookie').split(';')[0];
    const post = await fetch(`${WORKER}/oauth/authorize`, {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ ...Object.fromEntries(params), csrf, password: PW, decision: 'allow' }).toString(),
    });
    assert(post.status === 302, `authorize POST: ${post.status}`);
    const loc = new URL(post.headers.get('location'));
    assert(loc.searchParams.get('state') === 'xyz', 'state fehlt');
    const tr = await fetch(`${WORKER}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), code_verifier: verifier, client_id: reg.json.client_id, redirect_uri: redirect }).toString() });
    const tj = await tr.json();
    assert(tr.status === 200 && /^apo_/.test(tj.access_token), `token: ${JSON.stringify(tj)}`);
    assert((await mcp('ping', {}, tj.access_token)).status === 200, 'MCP mit OAuth-Token');
    const rf = await fetch(`${WORKER}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tj.refresh_token, client_id: reg.json.client_id }).toString() });
    assert(rf.status === 200, `refresh: ${rf.status}`);
    // Delta + Protokoll
    const d = await api(WORKER, 'GET', '/api/projects/changes?since=0', undefined, TOKEN);
    assert(d.json.items.length === 3 && d.json.items.every(i => i.reminder), `Delta: ${JSON.stringify(d.json.items.map(i => [i.title, i.reminder]))}`);
    const lg = await api(WORKER, 'GET', '/api/projects/log?limit=50', undefined, TOKEN);
    const sources = [...new Set(lg.json.entries.map(e => e.source))].sort().join(',');
    assert(sources === 'app,claude,shortcut', `Quellen im Protokoll: ${sources}`);
    const list = await api(WORKER, 'GET', '/api/tokens', undefined, TOKEN);
    return `${list.json.tokens.length} Tokens (davon ${list.json.tokens.filter(t => t.kind === 'oauth').length} OAuth), ${d.json.items.length} Aufgaben, Quellen ${sources}`;
  });

  await step('Projekte (App): Projekt + Aufgabe anlegen → steht in der Fokus-Liste (kein fester Block), Ziehen auf dem Board, zweites Gerät', async () => {
    try { // bei Fehlern Bildschirmfotos (SHOTS) zum Nachsehen
    // B (Mac): Projekte öffnen, Projekt anlegen, Karte anlegen
    await closeSheet(B);
    await B.getByRole('button', { name: 'Projekte', exact: true }).click();
    await B.locator('.msheet[aria-label="Projekte"]').waitFor({ timeout: 5000 });
    await B.getByLabel('Name des neuen Projekts').fill('E2E-Umzug');
    await B.getByRole('button', { name: 'Anlegen' }).click();
    await B.locator('.pj-head-name', { hasText: 'E2E-Umzug' }).waitFor({ timeout: 5000 });
    await B.locator('.pj-views button', { hasText: 'Board' }).click();
    const todo = B.locator('section.pj-col[aria-label="Spalte To do"]');
    await todo.getByRole('button', { name: '+ Karte' }).click();
    await todo.getByLabel('Neue Karte in To do').fill('Kartons packen');
    await todo.getByLabel('Neue Karte in To do').press('Enter');
    const card = B.locator('.pj-card', { hasText: 'Kartons packen' });
    await card.waitFor({ timeout: 5000 });
    // Detail: Dauer „1:30“ getippt (= 90 min) → steht in der Fokus-Liste (Fokuszeit statt fester Blöcke)
    await card.click();
    await B.locator('.pj-detail').waitFor({ timeout: 5000 });
    const dur = B.getByLabel('Dauer (Minuten)');
    await dur.click();
    await dur.pressSequentially('1:30', { delay: 40 });
    assert(await dur.inputValue() === '1:30', `Text springt beim Tippen: ${await dur.inputValue()}`);
    await dur.press('Enter');
    assert(await dur.inputValue() === '90', `nach Enter: ${await dur.inputValue()}`);
    await B.locator('.pj-detail').getByText('Steht in der Fokus-Liste').waitFor({ timeout: 5000 });
    await B.locator('.pj-detail').getByRole('button', { name: 'Fertig' }).click();
    // Ziehen & Ablegen (Maus): „To do“ → „In Arbeit“
    const target = B.locator('section.pj-col[aria-label="Spalte In Arbeit"]');
    const from = await card.boundingBox(), to = await target.boundingBox();
    await B.mouse.move(from.x + 20, from.y + 10);
    await B.mouse.down();
    await B.mouse.move(from.x + 40, from.y + 20, { steps: 3 });
    await B.mouse.move(to.x + to.width / 2, to.y + 50, { steps: 8 });
    await B.mouse.up();
    await target.locator('.pj-card', { hasText: 'Kartons packen' }).waitFor({ timeout: 5000 });
    // Server: Aufgabe mit Dauer und neuer Spalte
    const item = await waitFor(async () => {
      const d = await api(WORKER, 'GET', '/api/projects/changes?since=0', undefined, TOKEN);
      return d.json.items.find(i => i.title === 'Kartons packen' && i.estimate === 90 && i.status === 'doing');
    }, 'Aufgabe auf dem Server (Dauer 90, Spalte In Arbeit)');
    // Fokus-Ansicht (Kopfzeile „Fokus“): die Aufgabe steht in der Fokus-Liste; feste Blöcke gibt es nicht
    await closeSheet(B);
    await B.getByRole('button', { name: 'Fokus', exact: true }).click();
    await B.locator('.msheet[aria-label="Fokuszeit"]').waitFor({ timeout: 5000 });
    await B.locator('ol.focus-queue li', { hasText: 'Kartons packen' }).waitFor({ timeout: 10000 });
    assert(!(await localData(B)).blocks.some(b => b.source.type === 'project'), 'Projektaufgabe hat feste Blöcke');
    await shot(B, 'p-mac-fokus-liste');
    await closeSheet(B);
    await settled(B, 'Planer mit Spiegel hochgeladen');
    const doc = await waitFor(async () => { const d = await serverDoc(); return d.data.projectTasks?.some(t => t.id === item.id && t.project === 'E2E-Umzug' && !t.done) && d; }, 'Spiegel im Planer-Dokument');
    // A (iPhone): nach dem Abgleich sind Projekt und Aufgabe da – auf dem Board und in der Fokus-Liste
    await syncNow(A);
    await closeSheet(A);
    await A.getByRole('button', { name: 'Projekte', exact: true }).click();
    await A.locator('.pj-projects li', { hasText: 'E2E-Umzug' }).click();
    await A.locator('.pj-views button', { hasText: 'Board' }).click();
    await A.locator('section.pj-col[aria-label="Spalte In Arbeit"] .pj-card', { hasText: 'Kartons packen' }).waitFor({ timeout: 10000 });
    await shot(A, 'p-iphone-board');
    await closeSheet(A);
    await A.getByRole('button', { name: 'Fokus', exact: true }).click();
    await A.locator('ol.focus-queue li', { hasText: 'Kartons packen' }).waitFor({ timeout: 10000 });
    await shot(A, 'p-iphone-fokus');
    await closeSheet(A);
    return `in der Fokus-Liste auf beiden Geräten, Planer v${doc.version}`;
    } catch (e) { await shot(B, 'p-fail-mac'); await shot(A, 'p-fail-iphone'); throw e; }
  });

  await step('Fokuszeit (Mac): Stunden pro Woche + feste Fokuszeit anlegen, Fokusblöcke im Kalender, Punkt in der Fokuszeit starten, Erledigt → nächster', async () => {
    try {
    await closeSheet(B);
    const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const nowMin = () => { const p = new Date().toLocaleTimeString('sv-SE', { timeZone: 'Europe/Berlin' }).split(':'); return +p[0] * 60 + +p[1]; };
    const sheet = B.locator('.msheet[aria-label="Fokuszeit"]');
    await B.getByRole('button', { name: 'Fokus', exact: true }).click();
    await sheet.waitFor({ timeout: 5000 });
    // 1. Einstellungen: 6 Stunden pro Woche
    await sheet.locator('nav.tabs button', { hasText: 'Einstellungen' }).click();
    // „1,5“ und „1:30“ werden als Stunden verstanden, danach 6
    const hours = sheet.getByLabel('Fokuszeit Stunden pro Woche');
    await hours.fill('1,5');
    await waitFor(async () => (await localData(B)).goals.find(g => g.focusTime && g.target === 1.5), 'Fokuszeit „1,5“ = 1,5 h', 5000);
    await hours.fill('2:30');
    await waitFor(async () => (await localData(B)).goals.find(g => g.focusTime && g.target === 2.5), 'Fokuszeit „2:30“ = 2,5 h', 5000);
    await hours.fill('6');
    await waitFor(async () => (await localData(B)).goals.find(g => g.focusTime && g.target === 6), 'Fokuszeit 6 h pro Woche', 5000);
    // Standard ist Mo–Fr: Freitagabend bzw. am Wochenende hätte die Woche dann keinen Platz mehr für Fokusblöcke.
    // Damit der Schritt zu jeder Uhrzeit läuft, alle sieben Tage erlauben.
    const goalDays = sheet.locator('.days').first();
    for (const w of ['Sa', 'So']) {
      const btn = goalDays.getByRole('button', { name: w, exact: true });
      if (!/\bon\b/.test((await btn.getAttribute('class')) || '')) await btn.click();
    }
    const fg = await waitFor(async () => (await localData(B)).goals.find(g => g.focusTime && g.target === 6 && g.days.length === 7), 'Fokuszeit an allen Tagen', 5000);
    // 2. Feste Fokuszeit jetzt (einmalig, heute ab der laufenden Viertelstunde, 1 h)
    const s0 = Math.floor(nowMin() / 15) * 15;
    const e0 = Math.min(s0 + 60, 23 * 60 + 59);
    const fx = sheet.locator('.focus-settings');
    await fx.getByLabel('Wiederholung').selectOption('o');
    await fx.getByLabel('Datum').fill(today0());
    await fx.getByLabel('Von').fill(hm(s0));
    await fx.getByLabel('Bis').fill(hm(e0));
    await fx.getByRole('button', { name: 'Feste Fokuszeit hinzufügen' }).click();
    const fev = await waitFor(async () => (await localData(B)).events.find(e => e.kind === 'focus' && e.date === today0() && e.start === s0), 'feste Fokuszeit angelegt', 5000);
    // 3. Fokusblöcke der Wochenstunden im Kalender (ohne Aufgabe)
    const fblocks = await waitFor(async () => { const bs = (await localData(B)).blocks.filter(b => b.source.type === 'goal' && b.source.id === fg.id && b.status === 'planned'); return bs.length && bs; }, 'Fokusblöcke geplant', 15000);
    assert(fblocks.every(b => !b.projectTask), 'Fokusblock mit fester Aufgabe');
    // 4. „Jetzt“: Fokuszeit läuft, Vorschlag; „Andere wählen“ → „Kartons packen“, 15 min, Start
    await sheet.locator('nav.tabs button', { hasText: 'Fokus-Liste' }).click();
    await sheet.locator('.focus-status', { hasText: 'Fokuszeit bis' }).waitFor({ timeout: 10000 });
    await sheet.getByRole('button', { name: 'Andere wählen' }).click();
    await sheet.getByRole('option', { name: /Kartons packen/ }).click();
    await sheet.locator('.fr-title', { hasText: 'Kartons packen' }).waitFor({ timeout: 5000 });
    await sheet.getByRole('radio', { name: '15', exact: true }).click();
    await sheet.getByRole('button', { name: /^▶ Start/ }).click();
    const run = await waitFor(async () => (await localData(B)).focusSessions?.find(s => s.end === undefined && /Kartons packen/.test(s.title)), 'Fokus-Einheit läuft', 5000);
    assert(run.plan === 15 && run.eventId === fev.id, `Einheit: ${JSON.stringify(run)}`);
    await sheet.getByRole('region', { name: 'Laufende Fokus-Einheit' }).waitFor({ timeout: 5000 });
    await shot(B, 'f-mac-laeuft');
    // im Kalender: Beschriftung in der festen Fokuszeit (Tagesansicht)
    await closeSheet(B);
    await B.getByRole('button', { name: 'Tag', exact: true }).click().catch(() => {});
    await B.getByRole('button', { name: 'Heute', exact: true }).click();
    await B.locator('.focus-session.run', { hasText: 'Kartons packen' }).first().waitFor({ state: 'attached', timeout: 10000 });
    await shot(B, 'f-mac-kalender');
    // 5. Erledigt → Aufgabe im Projektmanager erledigt, nächster Vorschlag erscheint
    await B.getByRole('button', { name: 'Fokus', exact: true }).click();
    await sheet.getByRole('button', { name: '✓ Erledigt' }).click();
    await waitFor(async () => { const d = await localData(B); return d.focusSessions.some(s => s.id === run.id && s.done && s.end !== undefined) && !runningSessionOf(d); }, 'Einheit erledigt', 5000);
    await waitFor(async () => {
      const d = await api(WORKER, 'GET', '/api/projects/changes?since=0', undefined, TOKEN);
      return d.json.items.find(i => i.title === 'Kartons packen' && i.status === 'done');
    }, '„Kartons packen“ im Projektmanager erledigt', 10000);
    const nextTitle = await sheet.locator('.fr-title b').innerText({ timeout: 5000 }).catch(() => '');
    assert(nextTitle && !nextTitle.includes('Kartons packen'), `nächster Vorschlag: „${nextTitle}“`);
    assert(!(await sheet.locator('ol.focus-queue li', { hasText: 'Kartons packen' }).count()), '„Kartons packen“ noch in der Fokus-Liste');
    await shot(B, 'f-mac-naechster');
    await closeSheet(B);
    await settled(B, 'Planer nach der Fokus-Einheit hochgeladen');
    // A (iPhone) sieht die Einheit
    await syncNow(A);
    await waitFor(async () => (await localData(A)).focusSessions?.some(s => s.id === run.id && s.done), 'Einheit auf A');
    await closeSheet(A);
    return `${fblocks.length} Fokusblöcke, feste Fokuszeit ${hm(s0)}–${hm(e0)}, erledigt „Kartons packen“ → nächster „${nextTitle}“`;
    } catch (e) { await shot(B, 'f-fail-mac'); throw e; }
  });

  await step('Verlängern und Teilen (Mac): Fokusblock vor festem Termin, „+30“ → Fortsetzung nach dem Termin (zusätzliche Fokuszeit); „Teilen“ → zwei Blöcke', async () => {
    try {
    await closeSheet(B);
    const nowMin = () => { const p = new Date().toLocaleTimeString('sv-SE', { timeZone: 'Europe/Berlin' }).split(':'); return +p[0] * 60 + +p[1]; };
    const fg = (await localData(B)).goals.find(g => g.focusTime);
    assert(fg, 'Fokuszeit fehlt');
    const mine = d => d.blocks.filter(b => b.source.type === 'goal' && b.source.id === fg.id && b.status === 'planned')
      .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
    const b0 = await waitFor(async () => mine(await localData(B)).find(b => (b.date > today0() || b.start > nowMin() + 30) && b.end <= 20 * 60 + 30 && b.end - b.start >= 60), 'Fokusblock (B)', 15000);
    const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const wsOf = x => { const t = new Date(`${x}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
    const showWeek = async () => {
      await B.getByRole('button', { name: 'Woche', exact: true }).click();
      await B.getByRole('button', { name: 'Heute', exact: true }).click();
      if (b0.weekStart !== wsOf(today0())) await B.getByRole('button', { name: 'Nächste Woche' }).click();
    };
    const blockEl = id => B.locator(`.week-body .car-pane[data-off="0"] .item.block[data-block="${id}"]`);
    const openBlock = async id => { await blockEl(id).scrollIntoViewIfNeeded(); await blockEl(id).click(); await B.locator('.pop-extend').waitFor({ timeout: 5000 }); };
    // 1. Block fixieren, direkt danach einen festen Termin „E2E-Lunch“ (1 h) anlegen
    await showWeek();
    await openBlock(b0.id);
    await B.getByRole('button', { name: '📌 Fixieren' }).click();
    await waitFor(async () => (await localData(B)).blocks.find(b => b.id === b0.id)?.locked, 'Block fixiert', 5000);
    await tab(B, 'Termine');
    const f = B.locator('.msheet form.form').first();
    const field = (form, text) => form.locator('label.field', { has: B.locator(':scope > span', { hasText: new RegExp(`^${text}$`) }) }).locator('input, select').first();
    await f.getByLabel('Titel').fill('E2E-Lunch');
    await field(f, 'Datum').fill(b0.date);
    await field(f, 'Von').fill(hm(b0.end));
    await field(f, 'Bis').fill(hm(b0.end + 60));
    await f.getByRole('button', { name: 'Hinzufügen' }).click();
    await waitFor(async () => (await localData(B)).events.some(e => e.title === 'E2E-Lunch'), 'Termin angelegt', 5000);
    await closeSheet(B);
    await showWeek();
    // 2. Popup → „+30“: Block bleibt vor dem Termin, Fortsetzung direkt danach (fixiert, zusätzliche Fokuszeit), Meldung
    await openBlock(b0.id);
    await B.locator('.pop-body .focus-run').waitFor({ timeout: 5000 });
    await shot(B, 'x-mac-popup-verlaengern');
    await B.getByRole('button', { name: 'Um 30 Minuten verlängern' }).click();
    const cont = await waitFor(async () => {
      const d = await localData(B);
      const a = d.blocks.find(b => b.id === b0.id);
      // direkt nach „E2E-Lunch“ – bzw. (liegt dort schon etwas Festes aus den Beispieldaten) nach dem nächsten Hindernis
      const cs = mine(d).filter(b => b.id !== b0.id && b.date === b0.date && b.start >= b0.end + 60 && b.locked);
      return a && a.end === b0.end && cs.length && cs.reduce((n, b) => n + b.end - b.start, 0) === 30 && cs.every(b => b.extra) && cs[0];
    }, 'Fortsetzung nach „E2E-Lunch“', 10000).catch(async e => {
      const d = await localData(B);
      const toast = await B.locator('.toast').allInnerTexts();
      throw new Error(`${e.message}: b0 ${b0.date} ${b0.start}-${b0.end}; Blöcke ${mine(d).map(b => `${b.date} ${b.start}-${b.end}${b.locked ? ' L' : ''}${b.extra ? ' +' : ''}`).join('; ')}; Termin ${JSON.stringify(d.events.find(x => x.title === 'E2E-Lunch'))}; Meldung ${toast.join(' | ')}; Popup ${await B.locator('.pop-body .merge-msg').allInnerTexts()}`);
    });
    const toast = await B.locator('.toast', { hasText: '+30 Min.' }).innerText({ timeout: 5000 });
    assert(toast.includes(`um ${hm(cont.start)} weiter`) && toast.includes('zusätzliche Fokuszeit') && (cont.start !== b0.end + 60 || toast.includes('geht nach „E2E-Lunch“')), `Meldung: ${toast}`);
    await blockEl(cont.id).waitFor({ timeout: 5000 });
    await shot(B, 'x-mac-fortsetzung');
    // 3. „Teilen“ (Mitte): zwei fixierte Blöcke derselben Fokuszeit
    await openBlock(b0.id);
    await B.getByRole('button', { name: '✂︎ Teilen' }).click();
    await B.locator('.pop-split').getByRole('button', { name: 'Teilen', exact: true }).click();
    const mid = Math.min(b0.end - 15, Math.max(b0.start + 15, Math.round((b0.start + b0.end) / 2 / 15) * 15));
    await waitFor(async () => {
      const d = await localData(B);
      const a = d.blocks.find(b => b.id === b0.id);
      return a && a.end === mid && mine(d).some(b => b.id !== b0.id && b.date === b0.date && b.start === mid && b.end === b0.end && b.locked);
    }, 'Block geteilt', 10000);
    await settled(B, 'Planer nach Verlängern/Teilen hochgeladen');
    return `${b0.date} ${hm(b0.start)}–${hm(b0.end)} +30 → ${hm(cont.start)}–${hm(cont.end)}, geteilt um ${hm(mid)}`;
    } catch (e) { await shot(B, 'x-fail-mac'); throw e; }
  });

  await step('Neu planen (Mac): Menü → „Woche neu planen“ → Bestätigung → offene Blöcke neu verteilt; Tag leeren → „⏸ Pause“ → Pause aufheben', async () => {
    try {
    await closeSheet(B);
    const nowMin = () => { const p = new Date().toLocaleTimeString('sv-SE', { timeZone: 'Europe/Berlin' }).split(':'); return +p[0] * 60 + +p[1]; };
    const wsOf = x => { const t = new Date(`${x}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
    const ws = wsOf(today0());
    const open = (d, n = nowMin()) => d.blocks.filter(b => b.weekStart === ws && (b.status === 'planned' || b.status === 'skipped') && (b.date > today0() || (b.date === today0() && b.start > n + 1)));
    await B.getByRole('button', { name: 'Woche', exact: true }).click();
    await B.getByRole('button', { name: 'Heute', exact: true }).click();
    const before = await localData(B);
    const old = open(before);
    const oldIds = new Set(old.map(b => b.id));
    const doneBefore = before.blocks.filter(b => b.weekStart === ws && b.status === 'done').map(b => b.id).sort();
    // 1. Menü öffnen (Knopf neben den Pfeilen) → „Woche neu planen“ → Bestätigung mit Vorschau
    await B.getByRole('button', { name: 'Neu planen…' }).click();
    const pop = B.locator('.dialog.popup.replan-pop');
    await pop.waitFor({ timeout: 5000 });
    await shot(B, 'r-mac-menu');
    await pop.getByRole('button', { name: /Woche neu planen/ }).click();
    const pv = await pop.locator('.replan-preview').innerText();
    assert(old.length === 0 ? /Keine offenen Blöcke/.test(pv) : pv.includes(`${old.length === 1 ? '1 Block wird' : `${old.length} Blöcke werden`} entfernt und neu verteilt`), `Vorschau: ${pv} (offen: ${old.length})`);
    const locked = old.filter(b => b.locked && !b.extra).length;
    if (locked) assert(pv.includes(`${locked} selbst verschoben/fixiert`), `Vorschau ohne fixierte: ${pv}`);
    await shot(B, 'r-mac-bestaetigung');
    await pop.getByRole('button', { name: 'Neu planen', exact: true }).click();
    await pop.waitFor({ state: 'detached', timeout: 5000 });
    const after = await waitFor(async () => {
      const d = await localData(B);
      const now = open(d);
      return now.every(b => !oldIds.has(b.id) && !b.locked && !b.extra) && d;
    }, 'offene Blöcke neu verteilt (neue ids, nichts fixiert/verlängert)', 10000);
    const fresh = open(after);
    assert(after.blocks.filter(b => b.weekStart === ws && b.status === 'done').map(b => b.id).sort().join() === doneBefore.join(), 'Erledigte Blöcke verändert');
    if (old.length && nowMin() < before.settings.dayEnd - 120) assert(fresh.length > 0, 'nichts neu geplant');
    await B.locator('.toast', { hasText: 'Woche neu geplant' }).waitFor({ timeout: 5000 });
    // Rückgängig (↶) stellt den alten Plan wieder her, erneut ausführen
    await B.getByRole('button', { name: 'Rückgängig' }).click();
    await waitFor(async () => { const d = await localData(B); const n = nowMin(); return old.filter(b => b.date > today0() || b.start > n + 1).every(b => open(d, n).some(x => x.id === b.id && x.start === b.start)); },
      'Rückgängig: alte Blöcke zurück', 5000);
    await B.getByRole('button', { name: 'Neu planen…' }).click();
    await pop.getByRole('button', { name: /Woche neu planen/ }).click();
    await pop.getByRole('button', { name: 'Neu planen', exact: true }).click();
    await waitFor(async () => open(await localData(B)).every(b => !oldIds.has(b.id)), 'erneut neu geplant', 5000);
    // stabil: das normale Neuplanen (Timer) behält die neue Verteilung
    const d1 = await localData(B);
    await sleep(31_000);
    const n2 = nowMin();
    const key = d => open(d, n2).map(b => `${b.id} ${b.date} ${b.start}-${b.end}`).sort().join();
    const placed = key(d1), again = key(await localData(B));
    assert(again === placed, `Plan nach 30 s anders:\n${placed}\n${again}`);
    // 2. Tag leeren: ein anderer Tag dieser Woche (sonntags: heute)
    const days = Array.from({ length: 7 }, (_, i) => { const t = new Date(`${ws}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + i); return t.toISOString().slice(0, 10); });
    const target = days.find(x => x > today0()) ?? today0();
    await B.getByRole('button', { name: 'Neu planen…' }).click();
    if (target === today0()) await pop.getByRole('button', { name: /Heute leeren/ }).click();
    else {
      await pop.getByRole('button', { name: /Tag leeren…/ }).click();
      const [, m, dd] = target.split('-').map(Number);
      await pop.getByRole('button', { name: new RegExp(` ${dd}\\.${m}\\.`) }).click();
    }
    await pop.locator('.replan-preview').waitFor({ timeout: 5000 });
    await pop.getByRole('button', { name: 'Leeren', exact: true }).click();
    const tag = B.locator(`.week-head .car-pane[data-off="0"] .dh.paused .pause-tag[data-pause="day:${target}"]`);
    await tag.waitFor({ timeout: 5000 });
    const paused = await localData(B);
    assert((paused.pauses ?? []).some(p => p.id === `day:${target}`), 'Pause nicht gespeichert');
    assert(!open(paused).some(b => b.date === target), 'am pausierten Tag liegen noch Blöcke');
    await B.locator(`.week-body .car-pane[data-off="0"] .day.paused[data-date="${target}"]`).waitFor({ timeout: 5000 });
    await shot(B, 'r-mac-pause');
    // das zweite Gerät bekommt die Pause per Sync
    await settled(B, 'Pause hochgeladen');
    await syncNow(A);
    await closeSheet(A);
    await waitFor(async () => ((await localData(A)).pauses ?? []).some(p => p.id === `day:${target}`), 'Pause auf A', 10000);
    // 3. „⏸ Pause“ antippen → „Pause aufheben“ → der Tag wird wieder geplant
    await tag.click();
    await pop.getByRole('button', { name: 'Pause aufheben', exact: true }).click();
    await tag.waitFor({ state: 'detached', timeout: 5000 });
    await waitFor(async () => !((await localData(B)).pauses ?? []).length, 'Pause aufgehoben', 5000);
    await settled(B, 'Planer nach „Neu planen“ hochgeladen');
    return `${old.length} offene Blöcke → ${fresh.length} neu verteilt${locked ? ` (${locked} fixierte zurückgesetzt)` : ''}; ${target} pausiert und wieder freigegeben`;
    } catch (e) { await shot(B, 'r-fail-mac'); throw e; }
  });

  await step('Fester Rhythmus (Mac): Schalter am Ziel → feste Plätze; nächste Woche dieselben Zeiten; Block ziehen → „Als festen Platz übernehmen“ → übernächste Woche folgt', async () => {
    try {
    await closeSheet(B);
    // Unabhängig von Wochentag und Uhrzeit: geprüft wird in der nächsten und übernächsten Woche (ganz in der Zukunft),
    // das Ziel ist an allen Tagen erlaubt.
    const add = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    const wdOf = x => (new Date(`${x}T12:00:00Z`).getUTCDay() + 6) % 7;
    const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const cur = add(today0(), -wdOf(today0())), next = add(cur, 7), after = add(cur, 14);
    // 1. Ziel „E2E-Rhythmus“: 2× 45 min abends, Dauer als „0:45“ eingegeben, Schalter „Fester Rhythmus“
    await tab(B, 'Ziele');
    const f = B.locator('.msheet form.form').first();
    await f.getByLabel('Name').fill('E2E-Rhythmus');
    await f.getByLabel('Wie oft').fill('2');
    await f.getByLabel('Dauer (min)', { exact: true }).first().fill('0:45');
    await f.locator('label.field', { has: B.locator(':scope > span', { hasText: /^Tageszeit$/ }) }).locator('select').selectOption('evening');
    await f.getByLabel('Fester Rhythmus').check();
    await f.locator('.rhythm-note', { hasText: 'wählt der Planer beim Speichern' }).waitFor({ timeout: 5000 });
    await f.getByRole('button', { name: 'Hinzufügen' }).click();
    const g = await waitFor(async () => { const x = (await localData(B)).goals.find(y => y.title === 'E2E-Rhythmus'); return x?.rhythm?.slots?.length === 2 && x.rhythm.sig && x; }, 'Plätze gewählt und gespeichert', 15000);
    assert(g.sessionMinutes === 45 && g.rhythm.slots.every(sl => sl.end - sl.start === 45), `Plätze: ${JSON.stringify(g.rhythm)}`);
    assert(new Set(g.rhythm.slots.map(sl => sl.weekday)).size === 2, `zwei Plätze an einem Tag: ${JSON.stringify(g.rhythm.slots)}`);
    // Formular zeigt die Plätze
    await B.locator('.msheet ul.list li', { hasText: 'E2E-Rhythmus' }).first().click();
    await B.locator('.msheet ul.rhythm-slots li').nth(1).waitFor({ timeout: 5000 });
    await shot(B, 'rh-mac-formular');
    await f.getByRole('button', { name: 'Abbrechen' }).click();
    await closeSheet(B);
    // 2. Nächste Woche (angezeigt → wird geplant): je Platz ein Block am selben Wochentag, möglichst zur selben Zeit
    const slotOf = id => g.rhythm.slots.find(sl => sl.id === id);
    const weekBlocks = async (ws, goal = g) => (await localData(B)).blocks.filter(b => b.weekStart === ws && b.source.id === goal.id && b.status === 'planned');
    await B.getByRole('button', { name: 'Woche', exact: true }).click();
    await B.getByRole('button', { name: 'Heute', exact: true }).click();
    await B.getByRole('button', { name: 'Nächste Woche' }).click();
    const nb = await waitFor(async () => { const bs = await weekBlocks(next); return bs.length === 2 && bs; }, 'zwei Rhythmus-Blöcke in der nächsten Woche', 15000);
    for (const b of nb) assert(slotOf(b.slot) && wdOf(b.date) === slotOf(b.slot).weekday, `Block nicht am Wochentag seines Platzes: ${JSON.stringify(b)}`);
    const exact = nb.filter(b => b.start === slotOf(b.slot).start && b.end === slotOf(b.slot).end);
    assert(exact.length >= 1, `kein Block auf seinem Platz: ${JSON.stringify(nb)} / ${JSON.stringify(g.rhythm.slots)}`);
    // Kalender: ↻ am Block
    const blockEl = id => B.locator(`.week-body .car-pane[data-off="0"] .item.block[data-block="${id}"]`);
    await blockEl(exact[0].id).locator('.ei-rhythm').waitFor({ state: 'attached', timeout: 5000 });
    await blockEl(exact[0].id).scrollIntoViewIfNeeded();
    await shot(B, 'rh-mac-woche');
    // 3. Block ziehen (eine Stunde früher bzw. später) → nur diese Woche; Popup → „Als festen Platz übernehmen“
    const b0 = exact[0];
    const dir = b0.start >= 19 * 60 ? -1 : 1;
    const bb = await blockEl(b0.id).boundingBox();
    await mouseDrag(B, bb.x + bb.width / 2, bb.y + 6, bb.x + bb.width / 2, bb.y + 6 + dir * 44);
    const b1 = await waitFor(async () => { const x = (await localData(B)).blocks.find(b => b.id === b0.id); return x && x.locked && x.start !== b0.start && x; }, 'Block verschoben (fixiert)', 5000);
    assert(b1.date === b0.date && b1.end - b1.start === 45 && b1.slot === b0.slot, `verschoben: ${JSON.stringify(b1)}`);
    // ohne Übernehmen bleibt der Platz, wie er war
    assert(JSON.stringify((await localData(B)).goals.find(y => y.id === g.id).rhythm.slots) === JSON.stringify(g.rhythm.slots), 'Platz ohne Übernehmen geändert');
    await blockEl(b0.id).click();
    const adopt = B.getByRole('button', { name: '↻ Als festen Platz übernehmen' });
    await adopt.waitFor({ timeout: 5000 });
    await shot(B, 'rh-mac-popup');
    await adopt.click();
    const g2 = await waitFor(async () => {
      const x = (await localData(B)).goals.find(y => y.id === g.id);
      const sl = x?.rhythm?.slots?.find(y => y.id === b0.slot);
      return sl && sl.start === b1.start && sl.end === b1.end && sl.weekday === wdOf(b1.date) && x;
    }, 'Platz übernommen', 5000);
    assert(g2.rhythm.sig === g.rhythm.sig, 'Plätze wurden neu gewählt statt übernommen');
    // 4. Übernächste Woche folgt der neuen Zeit (der andere Platz bleibt)
    await B.getByRole('button', { name: 'Nächste Woche' }).click();
    const ab = await waitFor(async () => { const bs = await weekBlocks(after); return bs.length === 2 && bs; }, 'zwei Rhythmus-Blöcke in der übernächsten Woche', 15000);
    const moved = ab.find(b => b.slot === b0.slot);
    assert(moved && wdOf(moved.date) === wdOf(b1.date), `übernächste Woche: ${JSON.stringify(ab)}`);
    const follows = moved.start === b1.start && moved.end === b1.end;
    // weicht nur aus, wenn dort ein Termin liegt (z. B. Apple-Termin aus früheren Schritten) – dann am selben Tag
    if (!follows) assert(!moved.locked, `übernächste Woche: ${JSON.stringify(moved)}`);
    await settled(B, 'Rhythmus hochgeladen');
    // 5. zweites Gerät bekommt die Plätze per Sync
    await syncNow(A);
    await waitFor(async () => JSON.stringify((await localData(A)).goals.find(y => y.id === g.id)?.rhythm?.slots) === JSON.stringify(g2.rhythm.slots), 'Plätze auf A', 10000);
    await tab(A, 'Ziele');
    await A.locator('.msheet ul.list li', { hasText: 'E2E-Rhythmus' }).first().click();
    await A.locator('.msheet ul.rhythm-slots li').nth(1).waitFor({ timeout: 5000 });
    await shot(A, 'rh-iphone-formular');
    await closeSheet(A);
    await B.getByRole('button', { name: 'Heute', exact: true }).click();
    const fmt = sl => `${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'][sl.weekday]} ${hm(sl.start)}–${hm(sl.end)}`;
    return `Plätze ${g.rhythm.slots.map(fmt).join(', ')}; nächste Woche ${exact.length}/2 genau; ${fmt(slotOf(b0.slot))} → ${fmt(g2.rhythm.slots.find(y => y.id === b0.slot))}, übernächste Woche ${follows ? 'folgt' : 'weicht am selben Tag aus'}`;
    } catch (e) { await shot(B, 'rh-fail-mac'); throw e; }
  });

  await step('CSP: Content-Security-Policy aktiv, keine Verstöße', async () => {
    const meta = await A.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    assert(meta && meta.includes("script-src 'self'"), 'CSP-meta-Tag fehlt');
    assert(!cspViolations.length, cspViolations.join('\n'));
    const sw = await A.evaluate(async () => !!(await navigator.serviceWorker.getRegistration()));
    return `Service Worker registriert: ${sw}`;
  });

  if (VERBOSE) log('\nAnfragen A:', responses.A.join('\n'), '\nAnfragen B:', responses.B.join('\n'));
  await browser.close();
  log('\n================ Ergebnis ================');
  for (const r of results) log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.note ? `  (${r.note})` : ''}`);
  process.exit(results.every(r => r.ok) ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
