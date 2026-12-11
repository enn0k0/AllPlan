-- AllPlan: Projekte (Kanban-Spalten, Aufgaben mit Unteraufgaben), Änderungsprotokoll, API-Tokens (inkl. OAuth für
-- Claude/MCP) und Apple-Erinnerungen-Abgleich (Kurzbefehle).
--
-- Schreibkosten (D1 Free: 100k geschriebene Zeilen/Tag) bewusst klein gehalten:
--   * je geänderter Zeile 1 Zeilen-Schreibvorgang + Index items_version/projects_version + 1 Protokollzeile,
--   * die globale Änderungsnummer (counters.seq) wird je Anfrage einmal um die Zahl der Zeilen erhöht,
--   * Rate-Limit-Zähler stehen direkt in api_tokens (1 Schreibvorgang je Token-Anfrage, ohne Indexänderung).

-- Globale, streng steigende Änderungsnummer (version jeder Zeile = Wert beim Schreiben) und weitere Zähler.
CREATE TABLE IF NOT EXISTS counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO counters (name, value) VALUES ('seq', 0) ON CONFLICT(name) DO NOTHING;
-- Bis zu dieser Änderungsnummer wurden Grabsteine (deleted = 1) endgültig entfernt; ältere Delta-Stände → reset.
INSERT INTO counters (name, value) VALUES ('purged', 0) ON CONFLICT(name) DO NOTHING;

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  -- JSON: [{"id":"todo","name":"To do","done":false}, …] – genau eine Spalte hat done = true
  columns TEXT NOT NULL,
  -- optionale Verknüpfung mit einem Ziel des Planers (Ziel-ID aus dem Dokument „planner“)
  goal_id TEXT,
  -- optionales Wochenziel in Minuten
  weekly_minutes INTEGER,
  -- verknüpfte Liste in Apple Erinnerungen (Name), eindeutig unter nicht gelöschten Projekten
  reminders_list TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  sort REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  -- JSON: {"feld": [änderungsnummer, zeitpunkt_ms]} – Grundlage für das feldweise Zusammenführen
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS projects_version ON projects (version);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  -- Unteraufgabe: ID der übergeordneten Aufgabe (nur eine Ebene)
  parent_id TEXT,
  title TEXT NOT NULL,
  -- ID der Spalte (projects.columns[].id)
  status TEXT NOT NULL,
  -- 0 keine, 1 niedrig, 2 mittel, 3 hoch
  priority INTEGER NOT NULL DEFAULT 0,
  -- YYYY-MM-DD und optional Minuten ab Mitternacht (Server-Zeitzone)
  due TEXT,
  due_time INTEGER,
  -- geschätzte Dauer in Minuten
  estimate INTEGER,
  -- 1 = nicht automatisch einplanen
  no_schedule INTEGER NOT NULL DEFAULT 0,
  tags TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  checklist TEXT NOT NULL DEFAULT '[]',
  -- JSON {"preferred":[ort-id…],"excluded":[ort-id…]} – Orte gehören dem Client
  places TEXT NOT NULL DEFAULT '{"preferred":[],"excluded":[]}',
  sort REAL NOT NULL DEFAULT 0,
  -- Apple Erinnerungen: ID der Erinnerung, ihre Liste und der zuletzt abgeglichene Stand (JSON)
  reminder_id TEXT,
  reminder_list TEXT,
  reminder_sync TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS items_version ON items (version);
CREATE INDEX IF NOT EXISTS items_project ON items (project_id);
CREATE UNIQUE INDEX IF NOT EXISTS items_reminder ON items (reminder_id) WHERE reminder_id IS NOT NULL;

-- Änderungsprotokoll (Prüfung/Rückgängig). seq = version der geschriebenen Zeile.
CREATE TABLE IF NOT EXISTS changes (
  seq INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,          -- 'project' | 'item'
  entity_id TEXT NOT NULL,
  source TEXT NOT NULL,          -- 'app' | 'claude' | 'shortcut'
  actor TEXT,                    -- Token-ID (bei claude/shortcut), sonst NULL
  at INTEGER NOT NULL,
  diff TEXT NOT NULL             -- JSON {"op":"create|update|delete","fields":{"feld":[alt,neu]}}
);

-- API-Tokens (Kurzbefehle, Claude Code …) und OAuth-Verbindungen (claude.ai). Nur SHA-256-Hashes.
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,            -- 'api' | 'oauth'
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,          -- die ersten Zeichen zum Wiedererkennen (kein Geheimnis)
  scopes TEXT NOT NULL,          -- JSON-Liste, z. B. ["projects:read","projects:write"]
  client_id TEXT,                -- OAuth: registrierter Client
  refresh_hash TEXT UNIQUE,      -- OAuth: aktuelles Refresh-Token (rotiert)
  access_expires_at INTEGER,     -- OAuth: Ablauf des Access-Tokens (API-Tokens: NULL = kein Ablauf)
  refresh_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  -- Rate-Limit: Zähler je Minute und je Tag (Fensternummern)
  min_window INTEGER NOT NULL DEFAULT 0,
  min_count INTEGER NOT NULL DEFAULT 0,
  day_window INTEGER NOT NULL DEFAULT 0,
  day_count INTEGER NOT NULL DEFAULT 0
);

-- OAuth 2.1: dynamisch registrierte Clients (RFC 7591) und kurzlebige Autorisierungscodes.
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,   -- JSON-Liste, exakter Vergleich
  auth_method TEXT NOT NULL,     -- 'none' | 'client_secret_post' | 'client_secret_basic'
  secret_hash TEXT,
  created_at INTEGER NOT NULL,
  ip TEXT
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,       -- PKCE S256
  scopes TEXT NOT NULL,
  resource TEXT,
  expires_at INTEGER NOT NULL
);
