-- Projektaufgaben einem Wochenziel des Planers zuordnen: items.goal_id = Ziel-ID aus dem Dokument „planner“
-- (NULL = wie Hauptaufgabe bzw. Standard-Ziel des Projekts, '' = ausdrücklich kein Ziel). Der Server prüft die
-- Ziel-ID nicht (die App ignoriert unbekannte). projects.goal_id (seit 0006) ist das Standard-Ziel der Aufgaben.
ALTER TABLE items ADD COLUMN goal_id TEXT;
