-- AllPlan: Grundschema

-- Das gesamte Datendokument der App (genau eine Zeile, id = 1).
CREATE TABLE IF NOT EXISTS data_doc (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  json TEXT NOT NULL
);

-- Sitzungen: nur der SHA-256 des Tokens wird gespeichert.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions (expires_at);

-- Fehlgeschlagene Anmeldungen (für das Rate-Limit).
CREATE TABLE IF NOT EXISTS login_failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_failures_ip_at ON login_failures (ip, at);

-- Einfache Schlüssel/Wert-Ablage für den Apple-Zustand (Kalenderliste, Auswahl, letzter Abgleich …).
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Zuordnung Block → Kalenderobjekt im iCloud-Kalender „AllPlan“.
CREATE TABLE IF NOT EXISTS apple_blocks (
  block_id TEXT PRIMARY KEY,
  href TEXT NOT NULL,
  etag TEXT,
  hash TEXT NOT NULL,
  -- JSON-Array mit Rohzeilen fremder Eigenschaften/Komponenten, die beim Schreiben erhalten bleiben
  extras TEXT,
  updated_at INTEGER NOT NULL
);
