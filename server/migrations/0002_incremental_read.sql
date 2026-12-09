-- AllPlan: inkrementeller Abgleich (nur Geändertes auswerten)

-- Cache je CalDAV-Ressource (href) der gelesenen Kalender. Einheit ist die Ressource, nicht die UID:
-- eine Serie und ihre geänderten Vorkommen (gleiche UID) liegen bei iCloud in derselben Ressource.
CREATE TABLE IF NOT EXISTS ext_objects (
  calendar_id TEXT NOT NULL,
  -- href wie vom Server geliefert (für calendar-multiget)
  href TEXT NOT NULL,
  -- ETag der ausgewerteten Fassung (occ/ics); NULL = noch nie ausgewertet
  etag TEXT,
  uid TEXT,
  -- Ausgewertete Vorkommen als JSON (ExternalEvent[] ohne calendar/calendarId/color) im Horizont; NULL = noch offen
  occ TEXT,
  -- Erster und letzter ausgewerteter Tag (YYYY-MM-DD)
  horizon_from TEXT,
  horizon_to TEXT,
  -- 1 = es kann Vorkommen nach horizon_to geben (Serie) → bei Bedarf neu auswerten
  open INTEGER NOT NULL DEFAULT 0,
  -- Rechengewicht der letzten Auswertung (≈ Zahl der Vorkommen, mindestens 1)
  weight INTEGER NOT NULL DEFAULT 1,
  -- Gekürzte ICS (nur VEVENTs mit den ausgewerteten Eigenschaften), nur bei offenen Einträgen gespeichert,
  -- damit das Nachrechnen über den Horizont hinaus ohne erneuten Download geht
  ics TEXT,
  -- Bereits geholte, aus Budgetgründen noch nicht ausgewertete neuere Fassung
  next_etag TEXT,
  next_ics TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (calendar_id, href)
);

-- Fingerabdruck der Eingaben eines Blocks (Block, Titel, Zusatzfelder, fremde Zeilen, Zeitzone).
-- Stimmt er, wird für den Block weder ICS erzeugt noch ein Hash berechnet.
ALTER TABLE apple_blocks ADD COLUMN input TEXT;
