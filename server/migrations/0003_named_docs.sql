-- AllPlan: benannte Dokumente (/api/docs/:name), z. B. „planner“, später „rewards“, „finance“.
-- Ersetzt die Einzeltabelle data_doc; deren Inhalt wird als Dokument „planner“ übernommen.
CREATE TABLE IF NOT EXISTS docs (
  name TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  json TEXT NOT NULL
);

INSERT INTO docs (name, version, updated_at, json)
  SELECT 'planner', version, updated_at, json FROM data_doc WHERE id = 1
  ON CONFLICT(name) DO NOTHING;

DROP TABLE IF EXISTS data_doc;
