/**
 * Probelauf: eine typische Woche im Browser (iPhone 15 und Mac) gegen Worker + nachgebautes iCloud.
 * Prüft, wie sinnvoll Planer und Assistent arbeiten (Überschneidungen, Verteilung von Zielen, Vergangenheit,
 * Ziehen/Länge ändern, Zeitfenster, Fokuszeit mit Fokus-Liste, Projektaufgaben, Apple-Termine, MCP/Push/Erinnerungen).
 *
 * Aufruf (in server/): `npm run trial` (startet alles über run.mjs mit frischen Datenbanken).
 * Die Uhr im Browser ist festgelegt (Playwright clock): Montag 07:00 der Woche mit dem nächsten Mittwoch ab heute,
 * später Montag 15:00 und Mittwoch 10:30 – so ist der Ablauf an jedem Wochentag gleich. Der Server läuft mit der
 * echten Zeit; die simulierte Zeit liegt nie vor dem Server-„heute“ (Apple-Schreibfenster passt).
 * TRIAL_WEEK=YYYY-MM-DD (Montag) legt die Woche fest.
 *
 * Ergebnis: OUT/report.txt (kurzer Textbericht) und Screenshots in OUT/ (Standard trial-out/, nicht eingecheckt).
 * Exit-Code 1, wenn eine Prüfung fehlschlägt.
 */
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const { buildScenario, addDays, h } = require('./trialScenario.cjs');

const APP_URL = process.env.APP_URL || 'http://localhost:4173';
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';
const FAKE = process.env.FAKE_URL || 'http://127.0.0.1:8790';
const PW = process.env.APP_PASSWORD || 'e2e-geheim';
const OUT = process.env.OUT || path.join(__dirname, '..', '..', 'trial-out');
const H = 44; // Pixel pro Stunde im Zeitraster (DayColumn.tsx)

const sleep = ms => new Promise(r => setTimeout(r, ms));
const lines = [];
const log = (...a) => { const s = a.join(' '); lines.push(s); console.log(s); };
const results = [];
/** Eine Prüfung: ok/false plus kurze Begründung (der Probelauf läuft bei Fehlern weiter). */
function check(area, name, ok, detail = '') {
  results.push({ area, name, ok: !!ok, detail });
  log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` – ${detail}` : ''}`);
}
let afterSection = async () => {};
async function section(title, fn) {
  log(`\n## ${title}`);
  try { await fn(); await afterSection(title); } catch (e) {
    results.push({ area: title, name: 'Ablauf', ok: false, detail: e.message.split('\n')[0] });
    log(`  ✗ Ablauf abgebrochen – ${e.stack || e.message}`);
  }
}
async function waitFor(fn, what, timeout = 20000, every = 250) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(every);
  }
  throw new Error(`Zeitüberschreitung: ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}
async function shot(page, name) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${name}.png`) }).catch(() => {});
}

// ------------------------------------------------------------------------------------------ Zeit

const berlinToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const weekdayOf = s => (new Date(`${s}T12:00:00Z`).getUTCDay() + 6) % 7;
/** Wandzeit in Europe/Berlin → Date */
function berlin(date, min) {
  const [y, m, d] = date.split('-').map(Number);
  const want = Date.UTC(y, m - 1, d, Math.floor(min / 60), min % 60);
  let t = want - 3600000;
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x => [x.type, x.value]));
    t += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  return new Date(t);
}
const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

// Woche des Probelaufs: Montag vor dem nächsten Mittwoch ab heute (oder TRIAL_WEEK)
const today0 = berlinToday();
const WS = process.env.TRIAL_WEEK || addDays(today0, ((2 - weekdayOf(today0)) + 7) % 7 - 2);
const day = i => addDays(WS, i);
const dn = d => `${DAYS[weekdayOf(d)]} ${d.slice(8)}.${d.slice(5, 7)}.`;

// ------------------------------------------------------------------------------------------ Server

async function api(method, p, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(`${WORKER}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* kein JSON */ }
  return { status: r.status, json };
}
let TOKEN;
const fake = async (method, p, body) => (await fetch(`${FAKE}${p}`, { method, body })).json();

// ------------------------------------------------------------------------------------------ App

const localData = page => page.evaluate(() => JSON.parse(localStorage.getItem('allplan:v1') || 'null'));
const syncDocState = page => page.evaluate(() => JSON.parse(localStorage.getItem('allplan:sync:planner') || 'null'));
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
async function closePopup(page) {
  for (let i = 0; i < 3 && await page.locator('.dialog.popup').count(); i++) { await page.keyboard.press('Escape'); await sleep(150); }
}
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
async function login(page) {
  await tab(page, '⚙');
  await page.getByLabel('Server-Adresse').fill(WORKER);
  await page.getByLabel('Passwort', { exact: true }).fill(PW);
  await page.getByRole('button', { name: 'Anmelden' }).click();
}
async function badgeState(page) {
  const b = page.locator('.sync-badge');
  if (!(await b.count())) return 'none';
  const cls = (await b.getAttribute('class')) || '';
  return cls.includes(' ok') ? 'ok' : cls.includes(' busy') ? 'busy' : cls.includes(' off') ? 'off' : cls.includes(' err') ? 'err' : cls;
}
async function settled(page) {
  await waitFor(async () => { const st = await syncDocState(page); return st && !st.dirty && (await badgeState(page)) === 'ok'; }, 'Sync abgeschlossen', 30000);
}
async function syncNow(page) {
  await tab(page, '⚙');
  await page.getByRole('button', { name: 'Jetzt synchronisieren' }).click();
  await sleep(300);
  await settled(page);
  await closeSheet(page);
}
/** Hinweise des Assistenten (Text je Zeile mit Stufe) */
async function assistantIssues(page) {
  await tab(page, 'Assistent');
  await page.locator('.panel h3', { hasText: 'Hinweise' }).waitFor({ timeout: 5000 });
  const out = await page.locator('ul.issues li').evaluateAll(els => els.map(e => ({ level: e.className, text: e.textContent })));
  await closeSheet(page);
  return out;
}

// ------------------------------------------------------------------------------------------ Auswertung (Node)

/** Termine, die an Tag d Zeit belegen (wie activeEvents in src/scheduler.ts, vereinfacht): mit Fahrtzeit. */
function busyOn(d, date) {
  const away = (d.absences || []).some(a => a.from <= date && date <= a.to && a.skipRecurring !== false);
  const out = [];
  for (const e of d.events) {
    if (e.kind === 'window') continue;
    let seg = null;
    if (e.date) {
      const last = e.endDate || e.date;
      if (date < e.date || date > last) continue;
      seg = { start: date === e.date ? e.start : 0, end: date === last ? e.end : 1440 };
    } else {
      if (away || !e.weekdays.includes(weekdayOf(date)) || (e.skipDates || []).includes(date)) continue;
      const o = e.overrides?.[date];
      seg = o ? { start: o.start, end: o.end } : { start: e.start, end: e.end };
    }
    out.push({ title: e.title, start: seg.start - (e.travelBefore || 0), end: seg.end + (e.travelAfter || 0) });
  }
  if (!(d.absences || []).some(a => a.from <= date && date <= a.to))
    for (const x of d.external || []) if (x.date === date && !x.allDay) out.push({ title: `🍎 ${x.title}`, start: x.start, end: x.end });
  return out;
}
const windowsOn = (d, date, placeId) => d.events.filter(e => e.kind === 'window' && e.placeId === placeId
  && (e.date ? e.date === date : e.weekdays.includes(weekdayOf(date)) && !(d.absences || []).some(a => a.from <= date && date <= a.to)));
const ov = (a, b) => a.start < b.end && b.start < a.end;
const planned = (d, srcId) => d.blocks.filter(b => b.status === 'planned' && (!srcId || b.source.id === srcId));
const counting = (d, srcId) => d.blocks.filter(b => (b.status === 'planned' || b.status === 'done') && b.source.id === srcId && b.weekStart === WS);
const sum = bs => bs.reduce((n, b) => n + b.end - b.start, 0);
const fmtB = b => `${dn(b.date)} ${hm(b.start)}–${hm(b.end)}`;
/** Geplante Blöcke, die einen belegten Termin oder einander überlappen */
function clashes(d) {
  const out = [];
  const pl = planned(d).filter(b => !b.locked);
  for (const b of pl) for (const e of busyOn(d, b.date)) if (ov(b, e)) out.push(`${fmtB(b)} × ${e.title}`);
  const all = d.blocks.filter(b => b.status === 'planned' || b.status === 'done');
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++)
    if (all[i].date === all[j].date && ov(all[i], all[j])) out.push(`${fmtB(all[i])} × Block ${fmtB(all[j])}`);
  return out;
}
/** Doppelte Blöcke: gleiche Quelle und gleiche Zeit, oder gleiche id */
function duplicates(d) {
  const seen = new Map(), out = [];
  for (const b of d.blocks) {
    if (b.status === 'skipped') continue;
    const k = `${b.source.id}|${b.date}|${b.start}`;
    if (seen.has(k)) out.push(`${fmtB(b)} ${b.source.id} (${seen.get(k)} / ${b.id} ${b.status})`);
    else seen.set(k, `${b.id} ${b.status}`);
  }
  const ids = d.blocks.map(b => b.id);
  for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) out.push(`id doppelt: ${id}`);
  return out;
}
const title = (d, b) => (d.goals.find(g => g.id === b.source.id) || d.tasks.find(t => t.id === b.source.id) || (d.projectTasks || []).find(t => t.id === b.source.id) || { title: '?' }).title;
function dumpPlan(d, label) {
  log(`  Plan (${label}):`);
  const bs = d.blocks.filter(b => b.weekStart === WS || b.date >= WS).sort((a, b) => (a.date + hm(a.start)).localeCompare(b.date + hm(b.start)));
  let cur = '';
  for (const b of bs) {
    if (b.date !== cur) { cur = b.date; log(`    ${dn(b.date)}`); }
    log(`      ${hm(b.start)}–${hm(b.end)} ${b.status.padEnd(7)} ${title(d, b)}${b.placeId ? ` 📍${b.placeId.replace('pl-', '')}` : ''}${b.locked ? ' 📌' : ''}`);
  }
}

// ------------------------------------------------------------------------------------------ Gesten

/** Zeitraster so scrollen, dass Minute `min` oben steht. */
async function scrollGrid(page, min) {
  await page.evaluate(m => { const el = document.querySelector('.cal-scroll'); if (el) el.scrollTop = Math.max(0, (m / 60) * 44 - 30); }, min);
  await sleep(150);
}
const col = (page, date) => page.locator(`.car-pane[data-off="0"] .day[data-date="${date}"]`);
const blockEl = (page, b) => page.locator(`.car-pane[data-off="0"] .day[data-date="${b.date}"] .item.block[title$="${hm(b.start)}–${hm(b.end)}"]`).first();
/** Maus (Mac): Block bzw. Griff greifen und an Tag/Minute ziehen. */
async function mouseDrag(page, b, toDate, toStart, mode = 'move') {
  await scrollGrid(page, Math.min(b.start, toStart) - 60);
  const el = blockEl(page, b);
  const box = await el.boundingBox();
  if (!box) throw new Error(`Block ${fmtB(b)} nicht sichtbar`);
  const from = mode === 'resize' ? { x: box.x + box.width / 2, y: box.y + box.height - 3 } : { x: box.x + box.width / 2, y: box.y + 8 };
  const target = await col(page, toDate).boundingBox();
  const grabOffset = mode === 'resize' ? 0 : ((from.y - box.y) / H) * 60;
  const ty = target.y + ((toStart + (mode === 'resize' ? 0 : grabOffset)) / 60) * H;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 3, from.y + 8, { steps: 2 });
  await page.mouse.move(target.x + target.width / 2, ty, { steps: 10 });
  await sleep(100);
  await page.mouse.up();
  await sleep(400);
}
/** Finger (iPhone): lange drücken (Halten 300 ms), dann ziehen – echte Touch-Ereignisse über CDP. */
async function touchDrag(page, b, toStart) {
  await scrollGrid(page, Math.min(b.start, toStart) - 60);
  const box = await blockEl(page, b).boundingBox();
  if (!box) throw new Error(`Block ${fmtB(b)} nicht sichtbar`);
  const x = box.x + box.width / 2, y0 = box.y + 8;
  const hit = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName}.${e.className} ${e.closest('.item')?.getAttribute('title') ?? ''}` : '–'; }, [x, y0]);
  if (!/item block|B\./.test(hit) || !hit.includes(hm(b.start))) log(`    (Fingerziehen: an der Stelle liegt ${hit})`);
  const cdp = await page.context().newCDPSession(page);
  const y1 = y0 + ((toStart - b.start) / 60) * H;
  const tp = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await tp('touchStart', y0);
  await sleep(450);
  for (let i = 1; i <= 10; i++) { await tp('touchMove', y0 + ((y1 - y0) * i) / 10); await sleep(30); }
  await tp('touchEnd', y1);
  await cdp.detach();
  await sleep(500);
}
/** Freie Fläche aufziehen (Mac, Wochenansicht): von (date, start) bis (endDate, end) → Dialog „Neuer Eintrag“. */
async function mouseCreate(page, date, start, endDate, end) {
  await scrollGrid(page, Math.min(start, end) - 60);
  const a = await col(page, date).boundingBox(), b = await col(page, endDate).boundingBox();
  await page.mouse.move(a.x + 6, a.y + (start / 60) * H + 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 12, a.y + (start / 60) * H + 20, { steps: 3 });
  await page.mouse.move(b.x + 6, b.y + (end / 60) * H - 2, { steps: 12 });
  await page.mouse.up();
}
/** Block antippen bzw. anklicken → Popup */
async function openBlock(page, b) {
  await closeSheet(page);
  await scrollGrid(page, b.start - 60);
  await blockEl(page, b).click();
  await page.locator('[aria-label="Block"]').first().waitFor({ timeout: 5000 });
}

// ------------------------------------------------------------------------------------------ Ablauf

(async () => {
  log(`# Probelauf AllPlan – Woche ab ${dn(WS)} (Server-Datum ${today0})`);
  const browser = await chromium.launch();
  const ctxA = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  const setClock = async (date, min) => { for (const c of [ctxA, ctxB]) await c.clock.setSystemTime(berlin(date, min)); };
  for (const c of [ctxA, ctxB]) await c.clock.install({ time: berlin(WS, h(7)) });
  const A = await ctxA.newPage(); // iPhone 15
  const B = await ctxB.newPage(); // Mac
  const errors = [];
  for (const [n, p] of [['iPhone', A], ['Mac', B]]) p.on('pageerror', e => errors.push(`${n}: ${e.message}`));
  /** Uhr stellen und beide Seiten neu laden (der Planer läuft beim Start und alle 30 s) */
  const travel = async (date, min, label) => {
    log(`\n⏱  ${label}: ${dn(date)} ${hm(min)}`);
    await setClock(date, min);
    for (const p of [A, B]) { await p.reload(); await p.locator('header.top').waitFor(); }
    await settled(A); await settled(B);
  };
  TOKEN = (await api('POST', '/api/login', { password: PW })).json.token;
  // Nach jedem Abschnitt: keine doppelten Blöcke auf beiden Geräten
  afterSection = async t => {
    for (const [n, p] of [['iPhone', A], ['Mac', B]]) {
      const dd = await localData(p).catch(() => null);
      if (!dd) continue;
      const dup = duplicates(dd);
      if (dup.length) check('Sync', `${n}: keine doppelten Blöcke (nach ${t.slice(0, 2)})`, false, dup.join('; '));
    }
  };
  const S = { places: { uni: 'pl-uni', cowork: 'pl-cowork' } };

  await section('1) Woche anlegen (Mo 07:00): Serien, Termine, Ziele, Aufgaben, Urlaub, Orte & Zeitfenster', async () => {
    await A.goto(APP_URL);
    await A.evaluate(d => localStorage.setItem('allplan:v1', JSON.stringify(d)), buildScenario(WS));
    await A.reload();
    // Schnelleingabe wie im Alltag: ein weiterer Termin
    await tab(A, 'Assistent');
    await A.getByLabel('Schnelleingabe').fill('Physio Sa 11 Uhr 1h');
    await A.getByRole('button', { name: 'Übernehmen' }).click();
    await closeSheet(A);
    await login(A);
    await settled(A);
    await B.goto(APP_URL);
    await login(B);
    await settled(B);
    await closeSheet(A); await closeSheet(B);
    const d = await localData(B);
    check('Grundlagen', 'Mac übernimmt den Stand vom iPhone', d.events.some(e => e.title === 'Physio') && d.goals.length === 6, `${d.events.length} Termine, ${d.goals.length} Ziele (inkl. Fokuszeit)`);
    const fg = d.goals.find(g => g.focusTime);
    check('Fokuszeit', 'Migration (Datenversion 3 → 4): Fokuszeit angelegt, Aufgaben ohne feste Blöcke', d.version === 4 && fg && !d.blocks.some(b => b.source.type === 'task'),
      fg ? `${fg.title} ${fg.target} h pro Woche` : 'keine Fokuszeit');
    const fbs = fg ? counting(d, fg.id) : [];
    check('Fokuszeit', 'Fokusblöcke (ohne Aufgabe) in freier Zeit, nicht am Urlaubstag', fbs.length > 0 && !fbs.some(b => b.date === day(4) || b.projectTask), fbs.map(fmtB).join(', '));
    dumpPlan(d, 'Montag früh');
    const cl = clashes(d);
    check('Überschneidungen', 'Keine Blöcke über festen Terminen (inkl. Fahrtzeit) oder anderen Blöcken', !cl.length, cl.join('; '));
    check('Urlaub', 'Am Urlaubstag (Fr) nichts geplant', !d.blocks.some(b => b.date === day(4)), '');
    const thesis = counting(d, 'g-thesis');
    const tMin = sum(thesis);
    check('Ziele', 'Thesis: Wochenziel um den Urlaubstag gekürzt (4 h × 6/7 → 3,5 h) und ganz eingeplant', tMin === 210, `${tMin} min in ${thesis.length} Blöcken`);
    check('Ziele', 'Thesis: längere Blöcke (≥ 60 min, Mindestblock 30) und höchstens ein Block pro Tag',
      thesis.every(b => b.end - b.start >= 60) && new Set(thesis.map(b => b.date)).size === thesis.length, thesis.map(fmtB).join(', '));
    check('Orte', 'Thesis (bevorzugt Uni) liegt in den Uni-Zeitfenstern', thesis.every(b => b.placeId === S.places.uni), thesis.map(b => b.placeId || '–').join(','));
    const span = counting(d, 'g-spanisch');
    const inUni = span.filter(b => windowsOn(d, b.date, S.places.uni).some(w => ov(b, w)));
    check('Orte', 'Spanisch (Uni ausgeschlossen) nie in einem Uni-Zeitfenster', !inUni.length, span.map(fmtB).join(', '));
    check('Ziele', 'Spanisch: 1,5 h als wenige lange Blöcke (kein 30-min-Rest)', sum(span) === 90 && span.every(b => b.end - b.start >= 60), span.map(fmtB).join(', '));
    await closeSheet(B);
    await B.getByRole('button', { name: 'Fokus', exact: true }).click();
    const q1 = await B.locator('ol.focus-queue .fq-title').allInnerTexts().catch(() => []);
    await shot(B, '1-mac-fokus-liste');
    await closeSheet(B);
    check('Fokuszeit', 'Fokus-Liste: Aufgaben statt fester Blöcke, Steuererklärung (Frist Do, hohe Priorität) zuerst', q1[0] === 'Steuererklärung' && q1.includes('Einkaufen'), q1.join(' › '));
    const sport = counting(d, 'g-sport');
    const consec = sport.some(a => sport.some(b => b.date === addDays(a.date, 1)));
    check('Ziele', 'Sport 3× abends, nie an zwei Tagen hintereinander', sport.length === 3 && !consec && sport.every(b => b.start >= h(17)), sport.map(fmtB).join(', '));
    const med = counting(d, 'g-medit');
    check('Ziele', 'Meditieren täglich (außer Urlaub) morgens', med.length === 6 && med.every(b => b.start < h(12)), `${med.length} Tage`);
    const cw = windowsOn(d, day(3), S.places.cowork)[0];
    const cwUsed = d.blocks.filter(b => b.date === day(3) && b.status === 'planned' && ov(b, cw));
    log(`  Coworking-Fenster Do ${hm(cw.start)}–${hm(cw.end)}: ${cwUsed.map(b => `${title(d, b)} ${hm(b.start)}–${hm(b.end)}`).join(', ') || 'leer'}`);
    const iss = await assistantIssues(B);
    log(`  Hinweise: ${iss.map(i => `[${i.level}] ${i.text}`).join('\n             ')}`);
    check('Überschneidungen', 'Assistent meldet die Überschneidung zweier fester Termine (Elternabend × Teamessen) als Fehler',
      iss.some(i => i.level === 'error' && i.text.includes('Elternabend') && i.text.includes('Teamessen')));
    await B.getByRole('button', { name: 'Woche', exact: true }).click().catch(() => {});
    await scrollGrid(B, h(7)); await shot(B, '1-mac-woche-montag');
    await scrollGrid(A, h(7)); await shot(A, '1-iphone-tag-montag');
  });

  await section('2) Montag: Erledigt markieren (Popup), Ziehen auf dem iPhone', async () => {
    let d = await localData(A);
    const med = d.blocks.find(b => b.source.id === 'g-medit' && b.date === day(0));
    await openBlock(A, med);
    await A.getByRole('button', { name: '✓ Erledigt' }).click();
    await waitFor(async () => (await localData(A)).blocks.find(b => b.id === med.id)?.status === 'done', 'Meditieren erledigt');
    check('Popup', 'iPhone: Block antippen → „✓ Erledigt“', true, fmtB(med));
    // iPhone: Lesen-Block (heute oder später) per Finger 1 h später legen
    d = await localData(A);
    const les = planned(d, 'g-lesen').find(b => b.date === day(1)) || planned(d, 'g-lesen')[0];
    // Tagesansicht auf den Tag des Blocks stellen
    await A.goto(`${APP_URL}/?day=${les.date}`);
    await A.locator('header.top').waitFor();
    await sleep(500);
    await touchDrag(A, les, les.start + 60);
    const moved = await waitFor(async () => { const x = (await localData(A)).blocks.find(b => b.id === les.id); return x && x.start !== les.start && x; }, 'Block per Finger verschoben', 5000).catch(() => null);
    check('Ziehen', 'iPhone: Block lange drücken und ziehen → neue Zeit, fixiert (📌)', moved && moved.start === les.start + 60 && moved.locked, moved ? fmtB(moved) : `nicht verschoben (${fmtB(les)})`);
    await shot(A, '2-iphone-gezogen');
    await settled(A);
    await travel(day(0), h(15), 'Montagnachmittag');
    d = await localData(B);
    const th = d.blocks.find(b => b.source.id === 'g-thesis' && b.date === day(0) && b.status === 'planned');
    if (th) {
      await openBlock(B, th);
      await B.getByRole('button', { name: '✓ Erledigt' }).click();
      await settled(B);
      check('Popup', 'Mac: laufenden Thesis-Block als erledigt markieren', true, fmtB(th));
    } else check('Popup', 'Mac: laufenden Thesis-Block als erledigt markieren', false, 'kein Thesis-Block am Montag');
  });

  await section('3) Mittwoch 10:30: verpasste Blöcke, Rest der Woche ab heute', async () => {
    await travel(day(2), h(10, 30), 'Zeitsprung');
    const d = await localData(B);
    dumpPlan(d, 'Mittwoch 10:30');
    const now = { date: day(2), min: h(10, 30) };
    const stale = planned(d).filter(b => b.date < now.date || (b.date === now.date && b.end <= now.min));
    check('Vergangenheit', 'Kein geplanter Block mehr in der Vergangenheit (vergangene → „verpasst“)', !stale.length, stale.map(fmtB).join(', '));
    const missed = d.blocks.filter(b => b.status === 'missed');
    check('Vergangenheit', 'Mo/Di nicht erledigte Blöcke sind „verpasst“', missed.length > 3, `${missed.length} verpasst`);
    const thesis = counting(d, 'g-thesis');
    const done = sum(thesis.filter(b => b.status === 'done'));
    check('Ziele', 'Thesis: erledigt + geplant = 3,5 h, Rest ab heute', sum(thesis) === 210 && thesis.filter(b => b.status === 'planned').every(b => b.date >= now.date),
      `${done} min erledigt, geplant: ${thesis.filter(b => b.status === 'planned').map(fmtB).join(', ')}`);
    const fg = d.goals.find(g => g.focusTime);
    const fpast = d.blocks.filter(b => b.source.id === fg?.id && b.weekStart === WS && (b.date < now.date || (b.date === now.date && b.end <= now.min)));
    check('Fokuszeit', 'Vergangene Fokusblöcke ohne Fokus-Einheit sind „verpasst“, die übrigen liegen ab jetzt',
      fpast.every(b => b.status === 'missed' || b.status === 'skipped') && planned(d, fg?.id).filter(b => b.weekStart === WS).every(b => b.date > now.date || b.end > now.min), fpast.map(b => `${fmtB(b)} ${b.status}`).join(', '));
    const cl = clashes(d);
    check('Überschneidungen', 'Weiterhin keine Überschneidungen', !cl.length, cl.join('; '));
    const iss = await assistantIssues(B);
    const miss = iss.filter(i => i.text.startsWith('Verpasst'));
    log(`  Hinweise: ${iss.map(i => `[${i.level}] ${i.text}`).join('\n             ')}`);
    check('Assistent', 'Verpasstes je Ziel/Aufgabe zusammengefasst, mit Ergebnis (neu eingeplant / passt nicht mehr)',
      miss.length && new Set(miss.map(i => i.text.split('“')[0])).size === miss.length && miss.every(i => / – /.test(i.text)), `${miss.length} Zeilen`);
    check('Assistent', 'Tägliche Routine: keine Warnung für vergangene Tage', !iss.some(i => i.text.startsWith('„Meditieren“') && i.level === 'warn'));
    await closeSheet(B);
    await scrollGrid(B, h(7)); await shot(B, '3-mac-mittwoch');
  });

  await section('4) Ziehen & Länge ändern (Mac): über Termin, über Tage, in die Vergangenheit und zurück', async () => {
    await closeSheet(B);
    await B.getByRole('button', { name: 'Woche', exact: true }).click();
    let d = await localData(B);
    const zahn = d.events.find(e => e.id === 'ev-zahnarzt');
    // a) Block auf den Zahnarzt-Termin ziehen
    const les = planned(d, 'g-lesen').filter(b => !b.locked && b.date >= day(2)).sort((a, b) => a.date.localeCompare(b.date))[0];
    await mouseDrag(B, les, day(3), zahn.start);
    d = await waitFor(async () => { const x = await localData(B); const b = x.blocks.find(y => y.id === les.id); return b && b.date === day(3) && b.start === zahn.start && x; }, 'Block über dem Zahnarzt-Termin', 5000);
    let b = d.blocks.find(y => y.id === les.id);
    check('Ziehen', 'Mac: Block über Tage auf einen festen Termin ziehen → bleibt dort (fixiert), Nutzer entscheidet', b.locked && b.status === 'planned', fmtB(b));
    let iss = await assistantIssues(B);
    check('Überschneidungen', 'Assistent warnt: fixierter Block kollidiert mit Termin', iss.some(i => i.level === 'warn' && i.text.includes('Lesen') && i.text.includes('kollidiert')),
      iss.filter(i => i.text.includes('kollidiert')).map(i => i.text).join(' | '));
    await shot(B, '4a-mac-ueber-termin');
    // Lösen im Popup → Planer legt ihn wieder in freie Zeit
    await openBlock(B, b);
    await B.getByRole('button', { name: 'Lösen' }).click();
    d = await waitFor(async () => { const x = await localData(B); return !planned(x).some(y => y.id === les.id && y.start === zahn.start && y.date === day(3)) && x; }, 'Block nach Lösen neu verteilt', 5000);
    check('Überschneidungen', '„Lösen“ → Planer legt den Block aus dem Termin heraus', !clashes(d).length && sum(counting(d, 'g-lesen').filter(x => x.status === 'planned')) >= 30, clashes(d).join('; '));
    // b) In die Vergangenheit ziehen (Mo) und zurück
    d = await localData(B);
    const sp = planned(d, 'g-spanisch').filter(x => !x.locked)[0];
    await mouseDrag(B, sp, day(0), h(18));
    d = await waitFor(async () => { const x = await localData(B); const y = x.blocks.find(z => z.id === sp.id); return y && y.date === day(0) && x; }, 'Block in der Vergangenheit', 5000);
    b = d.blocks.find(y => y.id === sp.id);
    const spPlanned = sum(planned(d, 'g-spanisch'));
    check('Vergangenheit', 'In die Vergangenheit gezogener Block wird „verpasst“, Ersatz wird geplant', b.status === 'missed' && spPlanned === 90, `${fmtB(b)} ${b.status}, geplant ${spPlanned} min`);
    await mouseDrag(B, b, day(5), h(15));
    d = await waitFor(async () => { const x = await localData(B); const y = x.blocks.find(z => z.id === sp.id); return y && y.date === day(5) && x; }, 'Block zurück in der Zukunft', 5000);
    b = d.blocks.find(y => y.id === sp.id);
    const spAll = counting(d, 'g-spanisch');
    check('Vergangenheit', 'Zurück in die Zukunft gezogen → wieder „geplant“, Ersatz entfällt (kein Doppel)', b.status === 'planned' && sum(spAll) === 90, `${spAll.map(fmtB).join(', ')}`);
    await shot(B, '4b-mac-zurueck');
    // c) Länge ändern: Thesis-Block heute kürzer ziehen → Rest wird anderswo geplant
    d = await localData(B);
    const th = planned(d, 'g-thesis').find(x => x.date >= day(2));
    if (th) {
      const newEnd = th.start + 60;
      await mouseDrag(B, th, th.date, newEnd, 'resize');
      d = await waitFor(async () => { const x = await localData(B); const y = x.blocks.find(z => z.id === th.id); return y && y.end === newEnd && x; }, 'Länge geändert', 5000);
      const tAll = counting(d, 'g-thesis');
      check('Länge ändern', 'Thesis-Block kürzer gezogen → fixiert, Rest wird neu verteilt (Summe bleibt 3,5 h)', sum(tAll) === 210 && d.blocks.find(z => z.id === th.id).locked,
        tAll.map(x => `${fmtB(x)}${x.status === 'done' ? ' ✓' : ''}`).join(', '));
    } else check('Länge ändern', 'Thesis-Block kürzer ziehen', false, 'kein Thesis-Block ab heute');
    // d) Popup: Notiz am Block speichern
    d = await localData(B);
    const any = planned(d).find(x => x.date >= day(3) && x.source.type === 'goal');
    await openBlock(B, any);
    await B.locator('[aria-label="Block"] details.extras summary').click();
    const notiz = B.locator('[aria-label="Block"]').getByLabel(/^Notiz/);
    if (await notiz.count()) {
      await notiz.fill('Probelauf-Notiz');
      await B.getByRole('button', { name: 'Details speichern' }).click();
      d = await waitFor(async () => { const x = await localData(B); return x.blocks.find(z => z.id === any.id)?.notes === 'Probelauf-Notiz' && x; }, 'Notiz gespeichert', 5000);
      check('Popup', 'Mac: Notiz im Block-Popup speichern', true, fmtB(any));
    } else check('Popup', 'Mac: Notiz im Block-Popup speichern', false, 'Feld „Notiz“ nicht gefunden');
    await closePopup(B);
    await settled(B);
  });

  await section('5) Mehrtägiger Termin über geplanten Blöcken (Sa 10:00 – So 14:00)', async () => {
    let d = await localData(B);
    const before = planned(d).filter(b => (b.date === day(5) && b.end > h(10)) || (b.date === day(6) && b.start < h(14)));
    log(`  vorher im Zeitraum: ${before.map(b => `${title(d, b)} ${fmtB(b)}`).join(', ') || '–'}`);
    await closeSheet(B);
    await mouseCreate(B, day(5), h(10), day(6), h(14));
    const dlg = B.locator('.dialog.popup[aria-label="Neuer Eintrag"]');
    await dlg.waitFor({ timeout: 5000 });
    await dlg.getByLabel('Titel').fill('Workshop');
    await dlg.getByRole('button', { name: 'Anlegen' }).click();
    d = await waitFor(async () => { const x = await localData(B); return x.events.some(e => e.title === 'Workshop') && x; }, 'Workshop angelegt', 5000);
    const ws = d.events.find(e => e.title === 'Workshop');
    check('Mehrtägig', 'Aufziehen über zwei Tage legt einen mehrtägigen Termin an', ws.date === day(5) && ws.endDate === day(6), `${ws.date} ${hm(ws.start)} – ${ws.endDate} ${hm(ws.end)}`);
    const cl = clashes(d);
    check('Mehrtägig', 'Ungefixte Blöcke weichen dem mehrtägigen Termin aus', !cl.length, cl.join('; '));
    await settled(B);
    await scrollGrid(B, h(7)); await shot(B, '5-mac-mehrtaegig');
  });

  await section('6) Apple: neuer Apple-Termin über einem geplanten Block', async () => {
    await tab(A, '⚙');
    await A.getByLabel('Mit Apple Kalender abgleichen').check();
    await openAdvanced(A, 'settings-apple');
    await A.getByLabel('Nur auf Knopfdruck').check();
    await waitFor(async () => { const s = (await api('GET', '/api/apple/status', undefined, TOKEN)).json; return s.enabled && s.mode === 'manual'; }, 'Apple eingeschaltet');
    await A.getByRole('button', { name: 'Jetzt mit Apple abgleichen' }).click();
    await waitFor(async () => /Abgleich fertig/.test(await A.locator('.apple .acc-msg').first().innerText().catch(() => '')), 'erster Abgleich', 30000);
    await settled(A);
    let d = await localData(A);
    const target = planned(d, 'g-sport').filter(b => !b.locked && b.date >= day(3)).sort((a, b) => a.date.localeCompare(b.date))[0];
    const ymd = target.date.replace(/-/g, '');
    const t = m => `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}00`;
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Probelauf//DE', 'BEGIN:VEVENT', 'UID:trial-kino', 'SUMMARY:Kino',
      `DTSTART;TZID=Europe/Berlin:${ymd}T${t(target.start - 15)}`, `DTEND;TZID=Europe/Berlin:${ymd}T${t(target.end + 30)}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    await fake('PUT', '/__fake/object?cal=Privat&name=kino.ics', ics);
    await A.locator('.apple ul.acc-cals li', { hasText: 'Privat' }).getByRole('checkbox').check();
    await waitFor(async () => (await api('GET', '/api/apple/status', undefined, TOKEN)).json.calendars.find(c => c.name === 'Privat').read, 'Privat lesen');
    await A.getByRole('button', { name: 'Jetzt mit Apple abgleichen' }).click();
    d = await waitFor(async () => { const x = await localData(A); return x.external?.some(e => e.title === 'Kino') && x; }, 'Apple-Termin in der App', 30000);
    await settled(A);
    d = await localData(A);
    const now = d.blocks.find(b => b.id === target.id);
    check('Apple', 'Neuer Apple-Termin über einem Sport-Block → Block weicht aus', !clashes(d).length && (!now || !ov(now, { start: target.start - 15, end: target.end + 30 }) || now.date !== target.date),
      `${fmtB(target)} → ${now ? fmtB(now) : 'neu verteilt'}`);
    check('Apple', 'Sport bleibt bei 3× (bzw. meldet, was nicht passt)', counting(d, 'g-sport').length === 3 || (await assistantIssues(A)).some(i => i.text.startsWith('„Sport“')), `${counting(d, 'g-sport').length}×`);
    // Abgleich schreibt die geänderte Planung nach Apple (Blöcke ab heute im Kalender „AllPlan“)
    await tab(A, '⚙');
    for (let i = 0; i < 4; i++) {
      await A.getByRole('button', { name: 'Jetzt mit Apple abgleichen' }).click();
      await sleep(800);
      await waitFor(async () => !(await A.getByRole('button', { name: 'Gleiche ab …' }).count()), 'Abgleich beendet', 30000);
    }
    await settled(A);
    d = await localData(A);
    const cal = (await fake('GET', '/__fake/calendars')).find(c => c.name === 'AllPlan');
    const names = new Set(cal.objects.map(o => o.name));
    const want = planned(d).filter(b => b.date >= today0);
    const miss = want.filter(b => !names.has(`allplan-${b.id}.ics`));
    check('Apple', 'Alle geplanten Blöcke ab Server-„heute“ stehen in Apple Kalender', !miss.length, `${want.length - miss.length}/${want.length}`);
    const ev = cal.objects.find(o => o.data.includes('Probelauf-Notiz'));
    check('Apple', 'Notiz aus dem Block-Popup kommt als DESCRIPTION in Apple an', !!ev);
    await closeSheet(A);
  });

  await section('7) Projekte in der Fokuszeit: Aufgaben (App-API + Claude/MCP) → Fokus-Liste, Fristen zuerst, Einheit, Erledigt → nächster', async () => {
    const b = await api('POST', '/api/projects/batch', { ops: [
      { type: 'project', id: 'tp-umzug', base: 0, set: { name: 'Umzug', remindersList: 'Umzug' } },
      { type: 'item', id: 'ti-kartons', base: 0, set: { projectId: 'tp-umzug', title: 'Kartons packen', estimate: 120, due: day(5) } },
      { type: 'item', id: 'ti-ummelden', base: 0, set: { projectId: 'tp-umzug', title: 'Ummelden', estimate: 30, due: day(3) } },
      { type: 'item', id: 'ti-ideen', base: 0, set: { projectId: 'tp-umzug', title: 'Ideen sammeln' } },
    ] }, TOKEN);
    check('Projekte', 'Projekt + Aufgaben per API angelegt', b.status === 200 && b.json.results.every(r => r.ok));
    const tok = (await api('POST', '/api/tokens', { name: 'Probelauf MCP', scopes: ['projects:read', 'projects:write'] }, TOKEN)).json.token;
    let id = 0;
    const mcp = async (method, params) => {
      const r = await fetch(`${WORKER}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${tok}`, 'MCP-Protocol-Version': '2025-11-25' },
        body: JSON.stringify(method.startsWith('notifications/') ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', id: ++id, method, params }) });
      const text = await r.text();
      return text ? JSON.parse(text) : null;
    };
    const init = await mcp('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'probelauf', version: '1' } });
    await mcp('notifications/initialized');
    const tools = await mcp('tools/list', {});
    const cr = await mcp('tools/call', { name: 'create_task', arguments: { project: 'Umzug', title: 'Angebote vergleichen', estimateMinutes: 45, due: day(6), priority: 'high' } });
    check('MCP', 'initialize / tools/list / create_task', init?.result?.protocolVersion && tools?.result?.tools?.length > 0 && cr?.result?.isError === false,
      `${tools?.result?.tools?.length} Werkzeuge`);
    // App: Abgleich → Spiegel (Fokus-Liste), keine Projektblöcke
    await syncNow(A);
    const d = await waitFor(async () => { const x = await localData(A); return ['ti-kartons', 'ti-ummelden', 'ti-ideen'].every(t => (x.projectTasks || []).some(p => p.id === t)) && (x.projectTasks || []).some(t => t.title === 'Angebote vergleichen') && x; }, 'Projektaufgaben im Planer', 20000)
      .catch(async () => localData(A));
    check('Projekte', 'Projektaufgaben (auch ohne Schätzung) stehen in der Fokus-Liste, ohne feste Blöcke',
      ['ti-kartons', 'ti-ummelden', 'ti-ideen'].every(t => (d.projectTasks || []).some(p => p.id === t && !p.done)) && !d.blocks.some(x => x.source.type === 'project'),
      (d.projectTasks || []).map(t => t.title).join(', '));
    // Mac: Fokus-Ansicht – dringende Fristen (Do) zuerst
    await B.bringToFront();
    await syncNow(B);
    await B.getByRole('button', { name: 'Fokus', exact: true }).click();
    const sheet = B.locator('.msheet[aria-label="Fokuszeit"]');
    await sheet.locator('ol.focus-queue li', { hasText: 'Ummelden' }).waitFor({ timeout: 10000 });
    const q = await sheet.locator('ol.focus-queue .fq-title').allInnerTexts();
    check('Fokuszeit', 'Fokus-Liste: Fristen bis morgen zuerst (Steuererklärung, Ummelden), dann der Rest', q[0] === 'Steuererklärung' && q[1] === 'Ummelden' && q.includes('Kartons packen'), q.join(' › '));
    await shot(B, '7-mac-fokus-liste');
    // „Andere wählen“ → Ummelden, 30 min, Start; 20 min arbeiten; Erledigt
    await sheet.getByRole('button', { name: 'Andere wählen' }).click();
    await sheet.getByRole('option', { name: /Ummelden/ }).click();
    await sheet.getByRole('radio', { name: '30', exact: true }).click();
    await sheet.getByRole('button', { name: /^▶ Start/ }).click();
    await sheet.getByRole('region', { name: 'Laufende Fokus-Einheit' }).waitFor({ timeout: 5000 });
    await ctxB.clock.fastForward(20 * 60 * 1000);
    await sleep(300);
    await shot(B, '7-mac-einheit-laeuft');
    await sheet.getByRole('button', { name: '✓ Erledigt' }).click();
    const s = await waitFor(async () => (await localData(B)).focusSessions?.find(x => x.ref?.id === 'ti-ummelden' && x.done && x.end !== undefined), 'Einheit erledigt', 5000).catch(() => null);
    check('Fokuszeit', 'Einheit „Ummelden“: Zeit gespeichert, als erledigt markiert', s && s.end - s.start >= 15, s ? `${hm(s.start)}–${hm(s.end)}` : 'keine Einheit');
    const done = await waitFor(async () => (await api('GET', '/api/projects/changes?since=0', undefined, TOKEN)).json.items.find(i => i.id === 'ti-ummelden' && i.status === 'done'), 'Ummelden erledigt', 10000).catch(() => null);
    const q2 = await sheet.locator('ol.focus-queue .fq-title').allInnerTexts();
    const next = await sheet.locator('.fr-title b').innerText().catch(() => '');
    check('Fokuszeit', 'Erledigt → Aufgabe im Projekt erledigt, nicht mehr in der Liste, der nächste Punkt erscheint', !!done && !q2.includes('Ummelden') && !!next && next !== 'Ummelden', `nächster: ${next}`);
    await shot(B, '7-mac-naechster');
    await closeSheet(B);
    await settled(B);
    // Fortschritt im Projekt: Zeit aus der Fokuszeit
    const d2 = await localData(B);
    check('Projekte', 'Zeit der Einheit zählt für die Aufgabe (Spiegel bleibt als erledigt erhalten)', (d2.projectTasks || []).some(t => t.id === 'ti-ummelden' && t.done), '');
    const cl = clashes(d2);
    check('Überschneidungen', 'Weiterhin keine Überschneidungen', !cl.length, cl.join('; '));
    const iss = await assistantIssues(B);
    log(`  Hinweise: ${iss.map(i => `[${i.level}] ${i.text}`).join('\n             ')}`);
  });

  await section('8) Server-Schnittstellen: Push-Test, Erinnerungen-Kurzbefehl, Konsistenz mit dem Planer', async () => {
    const push = await api('POST', '/api/push/test', {}, TOKEN);
    check('Push', 'Testnachricht-Endpunkt antwortet (ohne Gerät: 0 gesendet)', push.status === 200 && push.json.sent === 0, JSON.stringify(push.json));
    const remTok = (await api('POST', '/api/tokens', { name: 'Probelauf Kurzbefehl', scopes: ['reminders'] }, TOKEN)).json.token;
    const s1 = await api('POST', '/api/reminders/sync', { reminders: [{ id: 'trial-rem-1', title: 'Schlüssel übergeben', list: 'Umzug', due: `${day(4)}T10:00:00+01:00`, priority: 1, completed: false }] }, remTok);
    check('Erinnerungen', 'Kurzbefehl-Abgleich importiert eine Erinnerung ins Projekt „Umzug“', s1.status === 200 && s1.json.counts.imported === 1, JSON.stringify(s1.json.counts));
    await syncNow(A);
    const d = await localData(A);
    check('Erinnerungen', 'Erinnerung (ohne Dauer) steht in der Fokus-Liste, ohne Block', (d.projectTasks || []).some(t => t.title === 'Schlüssel übergeben' && !t.done) && !d.blocks.some(b => b.source.type === 'project'));
    const doc = (await api('GET', '/api/docs/planner', undefined, TOKEN)).json;
    check('Sync', 'Server-Dokument = Stand auf dem iPhone (Blöcke)', doc.data.blocks.length === d.blocks.length, `Server ${doc.data.blocks.length}, iPhone ${d.blocks.length}`);
    await syncNow(B);
    const dB = await localData(B);
    const sig = x => x.blocks.map(b => `${b.id}|${b.date}|${b.start}|${b.status}`).sort().join(',');
    check('Sync', 'iPhone und Mac planen identisch', sig(dB) === sig(d));
  });

  await section('9) Sonntagabend: nächste Woche ist schon geplant', async () => {
    await travel(day(6), h(21), 'Zeitsprung');
    const d = await localData(B);
    const next = planned(d).filter(b => b.weekStart === addDays(WS, 7));
    check('Woche', 'Sonntagabend: Blöcke für die kommende Woche stehen schon (Apple, Erinnerungen am Montag)', next.length > 5, `${next.length} Blöcke ab ${dn(addDays(WS, 7))}`);
    const iss = await assistantIssues(B);
    log(`  Hinweise: ${iss.map(i => `[${i.level}] ${i.text}`).join('\n             ')}`);
    await B.getByRole('button', { name: 'Nächste Woche' }).click();
    await scrollGrid(B, h(7)); await shot(B, '9-mac-naechste-woche');
  });

  check('Allgemein', 'Keine JavaScript-Fehler in der App', !errors.length, errors.slice(0, 3).join(' | '));
  await browser.close();

  const failed = results.filter(r => !r.ok);
  log('\n================ Ergebnis Probelauf ================');
  for (const r of results) log(`${r.ok ? 'OK  ' : 'FAIL'}  [${r.area}] ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
  log(`\n${results.length - failed.length}/${results.length} Prüfungen ok. Screenshots: ${OUT}`);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'report.txt'), lines.join('\n') + '\n');
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
