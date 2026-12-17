import { describe, expect, it } from 'vitest';
import { deviceLabel, isIos, normalizeNotify, parseDeepLink, sameKey, stripDeepLink, urlBase64ToBytes, reminderChannel } from './notify';
import { normalize } from './store';

describe('Benachrichtigungen: Einstellungen', () => {
  it('behält nur gültige Werte', () => {
    expect(normalizeNotify(undefined)).toBeUndefined();
    expect(normalizeNotify([])).toBeUndefined();
    // früheres „Erinnerungen über“ (channel) entfällt: der Kanal ergibt sich aus dem Apple-Abgleich
    expect(normalizeNotify({ channel: 'push', missed: false, briefing: true, briefingAt: 390, weekly: true, quietFrom: 1320, quietTo: 420 }))
      .toEqual({ missed: false, briefing: true, briefingAt: 390, weekly: true, quietFrom: 1320, quietTo: 420 });
    expect(normalizeNotify({ channel: 'mail', missed: 'ja', briefingAt: 1440, quietFrom: 60 })).toEqual({});
    expect(reminderChannel(true)).toBe('apple');
    expect(reminderChannel(false)).toBe('push');
  });

  it('normalize() übernimmt settings.notify geprüft', () => {
    expect(normalize({ settings: { notify: { channel: 'push', briefing: true, briefingAt: -5 } } } as never).settings.notify).toEqual({ briefing: true });
    expect('notify' in normalize({}).settings).toBe(false);
  });
});

describe('Benachrichtigungen: Deep Links', () => {
  it('liest Tag und Eintrag aus der Adresse oder der Nachricht des Service Workers', () => {
    expect(parseDeepLink(new URLSearchParams('day=2026-12-11&block=abc_1'))).toEqual({ date: '2026-12-11', block: 'abc_1' });
    expect(parseDeepLink(new URLSearchParams('day=2026-12-11&event=e1'))).toEqual({ date: '2026-12-11', event: 'e1' });
    expect(parseDeepLink({ type: 'allplan-open', date: '2026-12-11', block: '', event: 'e1' })).toEqual({ date: '2026-12-11', event: 'e1' });
    expect(parseDeepLink(new URLSearchParams('day=2026-13-99'))).toBeNull();
    expect(parseDeepLink(new URLSearchParams('day=2026-12-11&block=<script>'))).toEqual({ date: '2026-12-11' });
    expect(parseDeepLink(new URLSearchParams(''))).toBeNull();
    expect(parseDeepLink(null)).toBeNull();
  });

  it('entfernt die Parameter aus der Adresse', () => {
    expect(stripDeepLink('https://x.github.io/AllPlan/?day=2026-12-11&block=b1')).toBe('/AllPlan/');
    expect(stripDeepLink('https://x.github.io/AllPlan/?a=1&day=2026-12-11#h')).toBe('/AllPlan/?a=1#h');
  });
});

describe('Benachrichtigungen: Hilfen', () => {
  it('Schlüssel und Gerät', () => {
    const k = urlBase64ToBytes('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
    expect(k.length).toBe(65);
    expect(sameKey(k.slice().buffer, k)).toBe(true);
    expect(sameKey(new Uint8Array(65).buffer, k)).toBe(false);
    expect(sameKey(null, k)).toBe(false);
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
    expect(isIos(iphone)).toBe(true);
    expect(isIos(mac)).toBe(false);
    expect(isIos(mac, 5)).toBe(true);
    expect(deviceLabel(iphone)).toBe('iPhone');
    expect(deviceLabel(mac)).toBe('Safari (Mac)');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36')).toBe('Chrome (Windows)');
  });
});
