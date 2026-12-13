/**
 * Startet alles für den Ende-zu-Ende-Test mit frischen Datenbanken und führt e2e.cjs aus:
 *   1. nachgebautes iCloud (fakeICloudServer.ts) auf 8790/8791
 *   2. Worker mit Apple-Zugang zum Nachbau (und VAPID-Schlüsseln für Web Push) auf 8787, Worker ohne Apple- und
 *      VAPID-Secrets auf 8788
 *      (eigene lokale D1-Datenbanken unter .wrangler/e2e/, Migrationen werden angewendet)
 *   3. App: `npm run build` (außer E2E_SKIP_BUILD=1) und `vite preview` auf 4173
 *   4. Playwright-Ablauf (e2e.cjs); Screenshots nach $SHOTS, falls gesetzt
 * Aufruf (in server/): `npm run e2e`. Alle gestarteten Prozesse werden am Ende beendet.
 * Mit `--trial` (`npm run trial`) statt e2e.cjs der Probelauf trial.cjs (Bericht und Screenshots in trial-out/).
 */
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = join(SERVER, '..');
const STATE = join(SERVER, '.wrangler', 'e2e');
const PW = 'e2e-geheim';
const FAKE_PORT = 8790;
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const procs = [];
const TRIAL = process.argv.includes('--trial');

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} fehlgeschlagen:\n${r.stdout}\n${r.stderr}`);
};

const start = (name, cmd, args, cwd) => {
  const p = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', d => { out += d; });
  p.stderr.on('data', d => { out += d; });
  p.on('exit', c => { if (c && !stopping) console.error(`[${name}] beendet (${c}):\n${out.slice(-3000)}`); });
  procs.push(p);
  return p;
};

let stopping = false;
const stopAll = () => {
  stopping = true;
  for (const p of procs) { try { process.kill(-p.pid, 'SIGTERM'); } catch { /* schon weg */ } }
};
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stopAll(); process.exit(130); });

async function waitHttp(url, what, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { await fetch(url); return; } catch { await new Promise(r => setTimeout(r, 300)); }
  }
  throw new Error(`${what} antwortet nicht (${url})`);
}

const worker = (name, port, inspector, vars) => {
  const persist = join(STATE, name);
  run('npx', ['wrangler', 'd1', 'migrations', 'apply', 'allplan', '--local', '--persist-to', persist], SERVER);
  return start(`worker-${name}`, 'npx', ['wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port),
    '--inspector-port', String(inspector), '--persist-to', persist, ...vars.flatMap(v => ['--var', v])], SERVER);
};

let code = 1;
try {
  rmSync(STATE, { recursive: true, force: true });
  console.log('• Nachbau iCloud …');
  run('npx', ['esbuild', 'test/e2e/fakeICloudServer.ts', '--bundle', '--platform=node', '--format=esm', `--outfile=${join(STATE, 'fake-icloud.mjs')}`, '--log-level=warning'], SERVER);
  start('fake-icloud', 'node', [join(STATE, 'fake-icloud.mjs')], SERVER);
  console.log('• Worker …');
  // Web Push: frisches VAPID-Schlüsselpaar nur für diesen Lauf; Push-Adressen auf 127.0.0.1 (Nachbau in e2e.cjs) erlauben
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const vapidPub = Buffer.from(await webcrypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const vapidPriv = (await webcrypto.subtle.exportKey('jwk', pair.privateKey)).d;
  worker('main', 8787, 9231, [`APP_PASSWORD:${PW}`, 'APPLE_ID:nutzer@icloud.com', 'APPLE_APP_PASSWORD:abcd-efgh-ijkl-mnop',
    `APPLE_CALDAV_URL:http://127.0.0.1:${FAKE_PORT}/`, `VAPID_PUBLIC_KEY:${vapidPub}`, `VAPID_PRIVATE_KEY:${vapidPriv}`,
    'VAPID_SUBJECT:mailto:e2e@example.org', 'PUSH_ALLOW_LOOPBACK:1']);
  worker('noapple', 8788, 9232, [`APP_PASSWORD:${PW}`, 'APPLE_ID:', 'APPLE_APP_PASSWORD:', 'APPLE_CALDAV_URL:']);
  if (!process.env.E2E_SKIP_BUILD) { console.log('• App bauen …'); run('npm', ['run', 'build'], ROOT); }
  start('preview', 'npx', ['vite', 'preview', '--port', '4173', '--strictPort', '--host', 'localhost'], ROOT);
  await waitHttp(`http://127.0.0.1:${FAKE_PORT}/__fake/log`, 'Nachbau');
  await waitHttp('http://127.0.0.1:8787/api/x', 'Worker 8787');
  await waitHttp('http://127.0.0.1:8788/api/x', 'Worker 8788');
  await waitHttp('http://localhost:4173/', 'vite preview');
  if (process.env.E2E_SERVE) {
    // Nur starten (zum Ausprobieren im Browser): App http://localhost:4173, Server-Adresse http://127.0.0.1:8787
    console.log(`• Läuft: App http://localhost:4173 · Worker http://127.0.0.1:8787 (Passwort ${PW}) · ohne Apple http://127.0.0.1:8788 · Nachbau http://127.0.0.1:${FAKE_PORT}/__fake/calendars – Strg+C beendet`);
    await new Promise(() => {});
  }
  console.log(TRIAL ? '• Probelauf …' : '• Playwright …');
  const t = spawnSync('node', [join(SERVER, 'test', 'e2e', TRIAL ? 'trial.cjs' : 'e2e.cjs')], {
    cwd: SERVER, stdio: 'inherit',
    env: { ...env, APP_PASSWORD: PW, ...(TRIAL ? { OUT: process.env.OUT || join(SERVER, 'trial-out') } : {}), WORKER_URL: 'http://127.0.0.1:8787', WORKER2_URL: 'http://127.0.0.1:8788', FAKE_URL: `http://127.0.0.1:${FAKE_PORT}`, APP_URL: 'http://localhost:4173' },
  });
  code = t.status ?? 1;
} catch (e) {
  console.error(e.message);
} finally {
  stopAll();
}
process.exit(code);
