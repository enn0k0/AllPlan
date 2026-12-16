import { describe, expect, it } from 'vitest';
import { parseDuration, parseIcs, parseLine, unescapeText, unfold, findComponents, textOf } from '../src/ics/parse';
import { eventsFromIcs, parseRRule, resolveTzid } from '../src/ics/events';

const TZ = 'Europe/Berlin';
const cal = (...events: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Apple Inc.//iPhone OS 18.0//EN', ...events, 'END:VCALENDAR'].join('\r\n');
const ev = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const opts = (from: string, to: string) => ({ tz: TZ, from, to, calendar: 'Privat', calendarId: 'https://x/cal/' });
const brief = (list: ReturnType<typeof eventsFromIcs>) => list.map(e => `${e.date} ${e.start}-${e.end}${e.allDay ? ' G' : ''} ${e.title}`);

describe('Grundlagen', () => {
  it('entfaltet Zeilen (CRLF und LF, Leerzeichen und Tab)', () => {
    expect(unfold('SUMMARY:Lan\r\n g\r\n\tes Meeting\nDESCRIPTION:x')).toEqual(['SUMMARY:Langes Meeting', 'DESCRIPTION:x']);
  });

  it('zerlegt Parameter inkl. Anführungszeichen und Doppelpunkt im Wert', () => {
    const p = parseLine('ATTENDEE;CN="Müller, Hans";ROLE=REQ-PARTICIPANT:mailto:h@example.com');
    expect(p.name).toBe('ATTENDEE');
    expect(p.params).toEqual({ CN: 'Müller, Hans', ROLE: 'REQ-PARTICIPANT' });
    expect(p.value).toBe('mailto:h@example.com');
    const d = parseLine('dtstart;tzid=Europe/Berlin:20261210T090000');
    expect(d.name).toBe('DTSTART');
    expect(d.params.TZID).toBe('Europe/Berlin');
  });

  it('hebt TEXT-Escapes auf', () => {
    expect(unescapeText('a\\, b\\; c\\\\d\\ne\\Nf')).toBe('a, b; c\\d\ne\nf');
  });

  it('parst Dauern', () => {
    expect(parseDuration('PT1H30M')).toBe(5400);
    expect(parseDuration('-PT15M')).toBe(-900);
    expect(parseDuration('P1D')).toBe(86400);
    expect(parseDuration('P2W')).toBe(1209600);
    expect(parseDuration('quatsch')).toBeNull();
  });

  it('baut den Komponentenbaum inkl. VALARM', () => {
    const roots = parseIcs(cal(ev('UID:1', 'SUMMARY:Test\\, mit Komma', 'BEGIN:VALARM', 'TRIGGER:-PT10M', 'END:VALARM')));
    const [e] = findComponents(roots, 'VEVENT');
    expect(textOf(e, 'SUMMARY')).toBe('Test, mit Komma');
    expect(e.components[0].name).toBe('VALARM');
  });

  it('löst TZIDs auf', () => {
    expect(resolveTzid('Europe/Berlin', 'UTC')).toBe('Europe/Berlin');
    expect(resolveTzid('/freeassociation.sourceforge.net/Tzfile/America/New_York', 'UTC')).toBe('America/New_York');
    expect(resolveTzid('W. Europe Standard Time', 'UTC')).toBe('Europe/Berlin');
    expect(resolveTzid('Unbekannt', 'Europe/Berlin')).toBe('Europe/Berlin');
  });
});

describe('Zeiten und Zeitzonen', () => {
  it('TZID: Termin in New York wird nach Berlin umgerechnet', () => {
    const ics = cal(ev('UID:ny', 'SUMMARY:Call', 'DTSTART;TZID=America/New_York:20261210T100000', 'DTEND;TZID=America/New_York:20261210T110000'));
    expect(brief(eventsFromIcs([ics], opts('2026-12-01', '2026-12-31')))).toEqual(['2026-12-10 960-1020 Call']);
  });

  it('UTC (Z) und floating', () => {
    const ics = cal(
      ev('UID:u', 'SUMMARY:UTC', 'DTSTART:20260710T080000Z', 'DTEND:20260710T090000Z'),
      ev('UID:f', 'SUMMARY:Floating', 'DTSTART:20260710T080000', 'DURATION:PT45M'),
    );
    expect(brief(eventsFromIcs([ics], opts('2026-07-01', '2026-07-31')))).toEqual(['2026-07-10 480-525 Floating', '2026-07-10 600-660 UTC']);
  });

  it('ganztägige Termine (VALUE=DATE), mehrtägig, Ende exklusiv', () => {
    const ics = cal(ev('UID:urlaub', 'SUMMARY:Urlaub', 'DTSTART;VALUE=DATE:20261223', 'DTEND;VALUE=DATE:20261226'));
    const r = eventsFromIcs([ics], opts('2026-12-01', '2026-12-31'));
    expect(brief(r)).toEqual(['2026-12-23 0-1440 G Urlaub', '2026-12-24 0-1440 G Urlaub', '2026-12-25 0-1440 G Urlaub']);
    expect(r.every(e => e.allDay)).toBe(true);
    // Ganztag ohne DTEND = ein Tag
    const one = cal(ev('UID:g', 'SUMMARY:Geburtstag', 'DTSTART;VALUE=DATE:20261212'));
    expect(brief(eventsFromIcs([one], opts('2026-12-01', '2026-12-31')))).toEqual(['2026-12-12 0-1440 G Geburtstag']);
  });

  it('ganztägig: Beginn vor dem Fenster, Geburtstag (jährlich, EXDATE), mehrtägige Serie', () => {
    const ics = cal(
      ev('UID:vor', 'SUMMARY:Reise', 'DTSTART;VALUE=DATE:20261128', 'DTEND;VALUE=DATE:20261204'),
      ev('UID:bd', 'SUMMARY:Geburtstag Oma', 'DTSTART;VALUE=DATE:19501215', 'DTEND;VALUE=DATE:19501216', 'RRULE:FREQ=YEARLY', 'EXDATE;VALUE=DATE:20251215'),
      ev('UID:wk', 'SUMMARY:Messe', 'DTSTART;VALUE=DATE:20261207', 'DTEND;VALUE=DATE:20261209', 'RRULE:FREQ=WEEKLY;COUNT=2'),
    );
    expect(brief(eventsFromIcs([ics], opts('2026-12-02', '2026-12-31')))).toEqual([
      '2026-12-02 0-1440 G Reise', '2026-12-03 0-1440 G Reise',
      '2026-12-07 0-1440 G Messe', '2026-12-08 0-1440 G Messe',
      '2026-12-14 0-1440 G Messe', '2026-12-15 0-1440 G Geburtstag Oma', '2026-12-15 0-1440 G Messe',
    ]);
  });

  it('ganztägig nach Outlook/Exchange-Art (Mitternacht bis Mitternacht mit X-MICROSOFT-CDO-ALLDAYEVENT)', () => {
    const ics = cal(
      ev('UID:ms1', 'SUMMARY:Betriebsausflug', 'DTSTART;TZID=W. Europe Standard Time:20261218T000000',
        'DTEND;TZID=W. Europe Standard Time:20261219T000000', 'X-MICROSOFT-CDO-ALLDAYEVENT:TRUE'),
      ev('UID:ms3', 'SUMMARY:Konferenz', 'DTSTART;TZID=America/New_York:20261221T000000',
        'DTEND;TZID=America/New_York:20261224T000000', 'X-MICROSOFT-CDO-ALLDAYEVENT:TRUE'),
      // Serie mit abgesagtem Vorkommen (EXDATE als Uhrzeit, wie Outlook es schreibt)
      ev('UID:ms-s', 'SUMMARY:Homeoffice', 'DTSTART;TZID=Europe/Berlin:20261201T000000', 'DTEND;TZID=Europe/Berlin:20261202T000000',
        'RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE;TZID=Europe/Berlin:20261208T000000', 'X-MICROSOFT-CDO-ALLDAYEVENT:TRUE'),
      // ohne Kennzeichen bleibt ein Termin über 24 h ein Termin mit Uhrzeit (blockiert die Planung)
      ev('UID:block', 'SUMMARY:Blocker', 'DTSTART;TZID=Europe/Berlin:20261229T000000', 'DTEND;TZID=Europe/Berlin:20261230T000000'),
    );
    const r = eventsFromIcs([ics], opts('2026-12-01', '2026-12-31'));
    expect(brief(r)).toEqual([
      '2026-12-01 0-1440 G Homeoffice', '2026-12-15 0-1440 G Homeoffice',
      '2026-12-18 0-1440 G Betriebsausflug',
      '2026-12-21 0-1440 G Konferenz', '2026-12-22 0-1440 G Konferenz', '2026-12-23 0-1440 G Konferenz',
      '2026-12-29 0-1440 Blocker',
    ]);
  });

  it('teilt Termine über Mitternacht auf und schneidet am Fenster ab', () => {
    const ics = cal(ev('UID:n', 'SUMMARY:Nachtschicht', 'DTSTART;TZID=Europe/Berlin:20261210T220000', 'DTEND;TZID=Europe/Berlin:20261211T060000'));
    expect(brief(eventsFromIcs([ics], opts('2026-12-01', '2026-12-31')))).toEqual(['2026-12-10 1320-1440 Nachtschicht', '2026-12-11 0-360 Nachtschicht']);
    expect(brief(eventsFromIcs([ics], opts('2026-12-11', '2026-12-31')))).toEqual(['2026-12-11 0-360 Nachtschicht']);
  });

  it('Zeitumstellung (Europe/Berlin): Nacht über die Umstellung wird nach Wanduhr je Tag geteilt', () => {
    // 29.3.2026: 02:00 → 03:00 (Sommerzeit), 25.10.2026: 03:00 → 02:00 (Winterzeit)
    const spring = cal(ev('UID:s', 'SUMMARY:Nacht', 'DTSTART;TZID=Europe/Berlin:20260328T220000', 'DTEND;TZID=Europe/Berlin:20260329T040000'));
    expect(brief(eventsFromIcs([spring], opts('2026-03-23', '2026-04-05')))).toEqual(['2026-03-28 1320-1440 Nacht', '2026-03-29 0-240 Nacht']);
    const autumn = cal(ev('UID:a', 'SUMMARY:Nacht', 'DTSTART;TZID=Europe/Berlin:20261024T220000', 'DTEND;TZID=Europe/Berlin:20261025T040000'));
    expect(brief(eventsFromIcs([autumn], opts('2026-10-19', '2026-11-01')))).toEqual(['2026-10-24 1320-1440 Nacht', '2026-10-25 0-240 Nacht']);
    // Termin am Umstellungstag selbst (nach der Umstellung) und als UTC-Zeit geschrieben
    const day = cal(ev('UID:d', 'SUMMARY:Brunch', 'DTSTART:20260329T090000Z', 'DTEND:20260329T110000Z'));
    expect(brief(eventsFromIcs([day], opts('2026-03-23', '2026-04-05')))).toEqual(['2026-03-29 660-780 Brunch']);
    // ganztägig am Umstellungstag: genau ein Tag, Wochenserie über die Umstellung bleibt auf derselben Wanduhrzeit
    const allday = cal(ev('UID:g', 'SUMMARY:Frei', 'DTSTART;VALUE=DATE:20261025', 'DTEND;VALUE=DATE:20261026'));
    expect(brief(eventsFromIcs([allday], opts('2026-10-19', '2026-11-01')))).toEqual(['2026-10-25 0-1440 G Frei']);
    const weekly = cal(ev('UID:w', 'SUMMARY:Chor', 'DTSTART;TZID=Europe/Berlin:20261019T190000', 'DTEND;TZID=Europe/Berlin:20261019T210000', 'RRULE:FREQ=WEEKLY;COUNT=2'));
    expect(brief(eventsFromIcs([weekly], opts('2026-10-19', '2026-11-01')))).toEqual(['2026-10-19 1140-1260 Chor', '2026-10-26 1140-1260 Chor']);
  });

  it('Tagesränder: Beginn 0:00, Ende genau Mitternacht (kein leerer Folgetag), mehrtägig mit Mitteltag', () => {
    const a = cal(ev('UID:m', 'SUMMARY:Tag', 'DTSTART;TZID=Europe/Berlin:20261210T000000', 'DTEND;TZID=Europe/Berlin:20261211T000000'));
    expect(brief(eventsFromIcs([a], opts('2026-12-01', '2026-12-31')))).toEqual(['2026-12-10 0-1440 Tag']);
    const b = cal(ev('UID:x', 'SUMMARY:Messe', 'DTSTART;TZID=Europe/Berlin:20261210T140000', 'DTEND;TZID=Europe/Berlin:20261212T100000'));
    const list = eventsFromIcs([b], opts('2026-12-01', '2026-12-31'));
    expect(brief(list)).toEqual(['2026-12-10 840-1440 Messe', '2026-12-11 0-1440 Messe', '2026-12-12 0-600 Messe']);
    // gleicher Vorkommen-Schlüssel an allen Teilen (die App fügt sie zu einem Balken zusammen)
    expect(new Set(list.map(e => e.id.split('|').slice(0, -1).join('|'))).size).toBe(1);
  });

  it('übernimmt Ort, Notizen, URL und relative Erinnerungen', () => {
    const ics = cal(ev(
      'UID:x', 'SUMMARY:Zahnarzt', 'DTSTART;TZID=Europe/Berlin:20261210T090000', 'DTEND;TZID=Europe/Berlin:20261210T100000',
      'LOCATION:Hauptstr. 1\\, Berlin', 'DESCRIPTION:Karte mitbringen\\nund Termin bestätigen', 'URL:https://example.com/a',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT30M', 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:AUDIO', 'TRIGGER;RELATED=START:-P1D', 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER;VALUE=DATE-TIME:20261209T080000Z', 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER;RELATED=END:-PT5M', 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT5M', 'END:VALARM',
    ));
    const [e] = eventsFromIcs([ics], opts('2026-12-01', '2026-12-31'));
    expect(e.location).toBe('Hauptstr. 1, Berlin');
    expect(e.notes).toBe('Karte mitbringen\nund Termin bestätigen');
    expect(e.url).toBe('https://example.com/a');
    expect(e.alarms).toEqual([30, 1440]);
  });

  it('überspringt abgesagte Termine', () => {
    const ics = cal(ev('UID:c', 'SUMMARY:Abgesagt', 'STATUS:CANCELLED', 'DTSTART:20261210T080000Z', 'DTEND:20261210T090000Z'));
    expect(eventsFromIcs([ics], opts('2026-12-01', '2026-12-31'))).toEqual([]);
  });
});

describe('RRULE', () => {
  it('parst Regeln', () => {
    const r = parseRRule('FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR,2MO;COUNT=5', TZ)!;
    expect(r.freq).toBe('MONTHLY');
    expect(r.interval).toBe(2);
    expect(r.byDay).toEqual([{ n: -1, wd: 4 }, { n: 2, wd: 0 }]);
    expect(r.count).toBe(5);
  });

  it('WEEKLY mit BYDAY und COUNT (COUNT zählt ab Beginn, nicht ab Fenster)', () => {
    const ics = cal(ev('UID:w', 'SUMMARY:Sport', 'DTSTART;TZID=Europe/Berlin:20261130T180000', 'DTEND;TZID=Europe/Berlin:20261130T190000',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=5'));
    expect(brief(eventsFromIcs([ics], opts('2026-12-03', '2026-12-31')))).toEqual([
      '2026-12-07 1080-1140 Sport', '2026-12-09 1080-1140 Sport', '2026-12-14 1080-1140 Sport',
    ]);
  });

  it('WEEKLY behält die Wanduhrzeit über die Zeitumstellung', () => {
    const ics = cal(ev('UID:dst', 'SUMMARY:Chor', 'DTSTART;TZID=Europe/Berlin:20270322T190000', 'DTEND;TZID=Europe/Berlin:20270322T200000', 'RRULE:FREQ=WEEKLY'));
    expect(brief(eventsFromIcs([ics], opts('2027-03-20', '2027-04-06')))).toEqual([
      '2027-03-22 1140-1200 Chor', '2027-03-29 1140-1200 Chor', '2027-04-05 1140-1200 Chor',
    ]);
  });

  it('DAILY mit INTERVAL und UNTIL (inklusive)', () => {
    const ics = cal(ev('UID:d', 'SUMMARY:Pille', 'DTSTART:20261201T070000Z', 'DTEND:20261201T071500Z', 'RRULE:FREQ=DAILY;INTERVAL=3;UNTIL=20261213T070000Z'));
    expect(eventsFromIcs([ics], opts('2026-12-01', '2026-12-31')).map(e => e.date)).toEqual(['2026-12-01', '2026-12-04', '2026-12-07', '2026-12-10', '2026-12-13']);
  });

  it('DAILY seit Jahren ohne COUNT springt direkt ins Fenster', () => {
    const ics = cal(ev('UID:old', 'SUMMARY:Alt', 'DTSTART;TZID=Europe/Berlin:20100101T120000', 'DTEND;TZID=Europe/Berlin:20100101T121500', 'RRULE:FREQ=DAILY;INTERVAL=2'));
    const r = eventsFromIcs([ics], opts('2026-12-01', '2026-12-07'));
    // 2010-01-01 + 2n Tage: 2026-12-01 liegt 6178 Tage später (gerade)
    expect(r.map(e => e.date)).toEqual(['2026-12-01', '2026-12-03', '2026-12-05', '2026-12-07']);
  });

  it('MONTHLY mit BYDAY=-1FR (letzter Freitag)', () => {
    const ics = cal(ev('UID:m', 'SUMMARY:Stammtisch', 'DTSTART;TZID=Europe/Berlin:20261030T200000', 'DTEND;TZID=Europe/Berlin:20261030T230000', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR'));
    expect(eventsFromIcs([ics], opts('2026-11-01', '2027-02-28')).map(e => e.date)).toEqual(['2026-11-27', '2026-12-25', '2027-01-29', '2027-02-26']);
  });

  it('MONTHLY mit BYMONTHDAY=31 überspringt kurze Monate, -1 = letzter Tag', () => {
    const a = cal(ev('UID:a', 'SUMMARY:Monatsende', 'DTSTART;VALUE=DATE:20261031', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=31'));
    expect(eventsFromIcs([a], opts('2026-11-01', '2027-03-31')).map(e => e.date)).toEqual(['2026-12-31', '2027-01-31', '2027-03-31']);
    const b = cal(ev('UID:b', 'SUMMARY:Letzter', 'DTSTART;VALUE=DATE:20261130', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=4'));
    expect(eventsFromIcs([b], opts('2026-11-01', '2027-06-30')).map(e => e.date)).toEqual(['2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28']);
  });

  it('YEARLY ganztägig (Geburtstag) und mit BYMONTH/BYDAY', () => {
    const a = cal(ev('UID:bd', 'SUMMARY:Geburtstag', 'DTSTART;VALUE=DATE:19900105', 'DTEND;VALUE=DATE:19900106', 'RRULE:FREQ=YEARLY'));
    expect(brief(eventsFromIcs([a], opts('2026-12-01', '2027-01-31')))).toEqual(['2027-01-05 0-1440 G Geburtstag']);
    const b = cal(ev('UID:td', 'SUMMARY:Erntedank', 'DTSTART;VALUE=DATE:20201004', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU'));
    expect(eventsFromIcs([b], opts('2026-01-01', '2027-12-31')).map(e => e.date)).toEqual(['2026-10-04', '2027-10-03']);
  });

  it('EXDATE (TZID und mehrere Werte) entfernt Vorkommen', () => {
    const ics = cal(ev('UID:ex', 'SUMMARY:Jour fixe', 'DTSTART;TZID=Europe/Berlin:20261201T100000', 'DTEND;TZID=Europe/Berlin:20261201T110000',
      'RRULE:FREQ=WEEKLY;BYDAY=TU', 'EXDATE;TZID=Europe/Berlin:20261208T100000,20261222T100000'));
    expect(eventsFromIcs([ics], opts('2026-12-01', '2026-12-31')).map(e => e.date)).toEqual(['2026-12-01', '2026-12-15', '2026-12-29']);
  });

  it('EXDATE in UTC trifft TZID-Vorkommen', () => {
    const ics = cal(ev('UID:exu', 'SUMMARY:X', 'DTSTART;TZID=Europe/Berlin:20261201T100000', 'DTEND;TZID=Europe/Berlin:20261201T110000',
      'RRULE:FREQ=DAILY;COUNT=3', 'EXDATE:20261202T090000Z'));
    expect(eventsFromIcs([ics], opts('2026-12-01', '2026-12-31')).map(e => e.date)).toEqual(['2026-12-01', '2026-12-03']);
  });

  it('RECURRENCE-ID-Override verschiebt ein Vorkommen, abgesagter Override entfernt eines', () => {
    const master = ev('UID:ser', 'SUMMARY:Team', 'DTSTART;TZID=Europe/Berlin:20261201T100000', 'DTEND;TZID=Europe/Berlin:20261201T110000', 'RRULE:FREQ=WEEKLY;COUNT=4');
    const moved = ev('UID:ser', 'RECURRENCE-ID;TZID=Europe/Berlin:20261208T100000', 'SUMMARY:Team (verschoben)',
      'DTSTART;TZID=Europe/Berlin:20261209T140000', 'DTEND;TZID=Europe/Berlin:20261209T150000', 'LOCATION:Raum 2');
    const cancelled = ev('UID:ser', 'RECURRENCE-ID;TZID=Europe/Berlin:20261215T100000', 'STATUS:CANCELLED',
      'DTSTART;TZID=Europe/Berlin:20261215T100000', 'DTEND;TZID=Europe/Berlin:20261215T110000');
    // Overrides können auch in eigenen Kalenderobjekten stehen
    const r = eventsFromIcs([cal(master, moved), cal(cancelled)], opts('2026-12-01', '2026-12-31'));
    expect(brief(r)).toEqual(['2026-12-01 600-660 Team', '2026-12-09 840-900 Team (verschoben)', '2026-12-22 600-660 Team']);
    expect(r[1].location).toBe('Raum 2');
    expect(new Set(r.map(e => e.id)).size).toBe(3);
  });

  it('Override, das ins Fenster verschoben wurde, obwohl das Original davor lag', () => {
    const master = ev('UID:s2', 'SUMMARY:A', 'DTSTART:20261120T100000Z', 'DTEND:20261120T110000Z', 'RRULE:FREQ=DAILY;COUNT=2');
    const moved = ev('UID:s2', 'RECURRENCE-ID:20261121T100000Z', 'SUMMARY:A neu', 'DTSTART:20261205T100000Z', 'DTEND:20261205T110000Z');
    expect(brief(eventsFromIcs([cal(master, moved)], opts('2026-12-01', '2026-12-31')))).toEqual(['2026-12-05 660-720 A neu']);
  });

  it('BYSETPOS: letzter Werktag im Monat', () => {
    const ics = cal(ev('UID:sp', 'SUMMARY:Abrechnung', 'DTSTART;VALUE=DATE:20261130', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1'));
    expect(eventsFromIcs([ics], opts('2026-12-01', '2027-01-31')).map(e => e.date)).toEqual(['2026-12-31', '2027-01-29']);
  });
});
