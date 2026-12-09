import { describe, expect, it } from 'vitest';
import { getProp, NS, parseMultistatus, parseXml, textContent } from '../src/caldav/xml';
import { calendarsFromMultistatus, objectsFromMultistatus } from '../src/caldav/client';

describe('XML-Parser', () => {
  it('löst Präfixe, Standard-Namespaces, Entities und CDATA auf', () => {
    const doc = parseXml(
      '<?xml version="1.0"?><!-- Kommentar --><D:root xmlns:D="DAV:" xmlns="urn:x"><D:a attr=\'1 &amp; 2\'>x &lt; y &#x41;&#66;</D:a>' +
        '<b><![CDATA[<roh> & ungefiltert]]></b><c xmlns="urn:y"/></D:root>',
    );
    expect(doc.ns).toBe('DAV:');
    expect(doc.children.map(c => `${c.ns}|${c.local}`)).toEqual(['DAV:|a', 'urn:x|b', 'urn:y|c']);
    expect(doc.children[0].attrs.attr).toBe('1 & 2');
    expect(doc.children[0].text).toBe('x < y AB');
    expect(doc.children[1].text).toBe('<roh> & ungefiltert');
  });

  it('versteht iCloud-Stil (Standard-Namespace ohne Präfix, Namespaces an einzelnen Elementen)', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:">
  <response>
    <href>/123/calendars/</href>
    <propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat>
    <propstat><prop><displayname/></prop><status>HTTP/1.1 404 Not Found</status></propstat>
  </response>
  <response>
    <href>/123/calendars/home/</href>
    <propstat>
      <prop>
        <displayname>Zu Hause &amp; Familie</displayname>
        <resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>
        <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VEVENT"/></supported-calendar-component-set>
        <getctag xmlns="http://calendarserver.org/ns/">HwoQEgwAAA</getctag>
        <calendar-color xmlns="http://apple.com/ns/ical/" symbolic-color="blue">#1BADF8FF</calendar-color>
      </prop>
      <status>HTTP/1.1 200 OK</status>
    </propstat>
  </response>
  <response>
    <href>/123/calendars/tasks/</href>
    <propstat><prop>
      <displayname>Erinnerungen</displayname>
      <resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>
      <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VTODO"/></supported-calendar-component-set>
    </prop><status>HTTP/1.1 200 OK</status></propstat>
  </response>
</multistatus>`;
    const rs = parseMultistatus(xml);
    expect(rs).toHaveLength(3);
    expect(getProp(rs[0], NS.DAV, 'displayname')).toBeUndefined();
    const cals = calendarsFromMultistatus(rs, 'https://p42-caldav.icloud.com:443/123/calendars/');
    expect(cals).toEqual([
      { url: 'https://p42-caldav.icloud.com/123/calendars/home/', name: 'Zu Hause & Familie', color: '#1BADF8', ctag: 'HwoQEgwAAA', components: ['VEVENT'] },
      { url: 'https://p42-caldav.icloud.com/123/calendars/tasks/', name: 'Erinnerungen', components: ['VTODO'] },
    ]);
  });

  it('versteht Präfix-Varianten (D:/C:, d:/cal:) und 404 in calendar-multiget', () => {
    const variants = [
      ['D', 'C'],
      ['d', 'cal'],
      ['dav', 'caldav'],
    ];
    for (const [d, c] of variants) {
      const xml = `<${d}:multistatus xmlns:${d}="DAV:" xmlns:${c}="urn:ietf:params:xml:ns:caldav">` +
        `<${d}:response><${d}:href>/123/calendars/home/a.ics</${d}:href><${d}:propstat><${d}:prop>` +
        `<${d}:getetag>"abc"</${d}:getetag><${c}:calendar-data>BEGIN:VCALENDAR&#13;\nEND:VCALENDAR</${c}:calendar-data>` +
        `</${d}:prop><${d}:status>HTTP/1.1 200 OK</${d}:status></${d}:propstat></${d}:response>` +
        `<${d}:response><${d}:href>/123/calendars/home/weg.ics</${d}:href><${d}:status>HTTP/1.1 404 Not Found</${d}:status></${d}:response>` +
        `</${d}:multistatus>`;
      const objs = objectsFromMultistatus(parseMultistatus(xml), 'https://p42-caldav.icloud.com/123/calendars/home/');
      expect(objs).toEqual([
        { href: '/123/calendars/home/a.ics', url: 'https://p42-caldav.icloud.com/123/calendars/home/a.ics', etag: '"abc"', data: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR', status: 200 },
        { href: '/123/calendars/home/weg.ics', url: 'https://p42-caldav.icloud.com/123/calendars/home/weg.ics', etag: undefined, data: undefined, status: 404 },
      ]);
    }
  });

  it('principal und calendar-home-set mit absoluter URL', () => {
    const xml = '<multistatus xmlns="DAV:"><response><href>/123/principal/</href><propstat><prop>' +
      '<calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">https://p42-caldav.icloud.com:443/123/calendars/</href></calendar-home-set>' +
      '</prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>';
    const [r] = parseMultistatus(xml);
    expect(textContent(getProp(r, NS.CALDAV, 'calendar-home-set')).trim()).toBe('https://p42-caldav.icloud.com:443/123/calendars/');
  });
});
