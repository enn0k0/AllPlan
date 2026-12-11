-- AllPlan: Web-Push-Mitteilungen (Erinnerungen, verpasste Blöcke, Morgen-Briefing, Wochenhinweis).

-- Ein Abonnement je Gerät/Browser (PushSubscription aus dem Browser). Widerrufbar (DELETE), wird bei 404/410 vom
-- Push-Dienst automatisch entfernt.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  -- Zufällige Kennung (für Liste und Widerruf in der App)
  id TEXT PRIMARY KEY,
  -- Adresse beim Push-Dienst (https, bekannter Dienst); eindeutig
  endpoint TEXT NOT NULL UNIQUE,
  -- Schlüssel des Browsers (base64url): P-256-Punkt (65 Bytes) und auth-Geheimnis (16 Bytes)
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  -- Anzeigename (z. B. „iPhone“) und gekürzter User-Agent
  label TEXT,
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  -- Letzte erfolgreiche Zustellung bzw. letzter Fehler (Text), Zahl der Fehler in Folge
  last_success INTEGER,
  last_error TEXT,
  failures INTEGER NOT NULL DEFAULT 0
);

-- Bereits gesendete Mitteilungen (Schlüssel wie „r:<Block>:<min>“), damit jede nur einmal kommt.
-- Einträge älter als einige Tage werden vom Cron entfernt.
CREATE TABLE IF NOT EXISTS push_sent (
  key TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS push_sent_at ON push_sent (at);
