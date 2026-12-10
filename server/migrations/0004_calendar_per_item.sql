-- AllPlan: Kalender je Ziel/Aufgabe/Termin („Apple-Kalender“) und feste Termine in Apple Kalender.
--
-- apple_blocks.block_id ist ab jetzt allgemein der Schlüssel eines geschriebenen Eintrags:
--   Block-ID (wie bisher) oder „event:<Termin-ID>@<YYYY-MM-DD>“ für ein Vorkommen eines festen Termins.
-- calendar: URL des Kalenders, in dem das Objekt liegt; NULL = Kalender „AllPlan“ (alle bisherigen Zeilen).
ALTER TABLE apple_blocks ADD COLUMN calendar TEXT;
