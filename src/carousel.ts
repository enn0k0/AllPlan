/**
 * Reine Logik des Wisch-Karussells (ohne DOM, testbar): Seitenanordnung, Entscheidung nach dem Loslassen,
 * Animationsdauer und die Auswertung von Trackpad-Wischgesten (Wheel-Ereignisse mit deltaX).
 *
 * Das Karussell zeigt immer drei Seiten: die aktuelle (Versatz 0) und links/rechts daneben die vorige (-1)
 * und die nächste (+1). Beim Wischen verschiebt sich nur die „Schiene“ (transform), nach dem Einrasten wird
 * die Nachbarseite zur aktuellen – dieselben DOM-Knoten, kein Neuaufbau, kein leeres Bild.
 */
export type Dir = -1 | 1;
export type Offset = -1 | 0 | 1;

export interface Pane<K> { key: K; off: Offset }

/**
 * Die drei Seiten in DOM-Reihenfolge: aktuelle zuerst (Bildschirmleser, Tab-Reihenfolge, „erstes Element“),
 * dann vorige und nächste. Die Lage auf dem Bildschirm ergibt sich allein aus `off`.
 */
export function panes<K>(cur: K, prev: K, next: K): Pane<K>[] {
  return [{ key: cur, off: 0 }, { key: prev, off: -1 }, { key: next, off: 1 }];
}

/** Ab dieser Strecke (px) wechselt ein losgelassener Wisch die Seite: 22 % der Breite, höchstens 90 px. */
export const commitDistance = (width: number) => Math.min(90, width * 0.22);

/**
 * Nach dem Loslassen: 1 = zur nächsten Seite (nach links gewischt), -1 = zur vorigen, 0 = zurückfedern.
 * `dx` = Verschiebung in px, `v` = Geschwindigkeit zuletzt (px/ms). Weit genug gezogen oder kurz und
 * schnell in Zugrichtung geschnippt.
 */
export function settle(dx: number, v: number, width: number): Offset {
  const far = Math.abs(dx) > commitDistance(width);
  const flick = Math.abs(v) > 0.45 && Math.sign(v) === Math.sign(dx) && Math.abs(dx) > 30;
  if (!far && !flick) return 0;
  return dx < 0 ? 1 : -1;
}

/** Zielverschiebung der Schiene für einen Seitenwechsel in Richtung `dir` (nächste Seite liegt rechts). */
export const targetOffset = (dir: Dir, width: number) => -dir * width;

/**
 * Dauer (ms) der Restbewegung von `from` nach `to`: anteilig zur Strecke, schneller, wenn der Finger
 * schnell war; immer zwischen 120 und 280 ms.
 */
export function snapMs(from: number, to: number, width: number, v = 0) {
  const rest = Math.abs(to - from);
  if (!width || !rest) return 0;
  const byDistance = (rest / width) * 300;
  const byVelocity = Math.abs(v) > 0.3 ? rest / Math.abs(v) : Infinity;
  return Math.round(Math.max(120, Math.min(280, byDistance, byVelocity)));
}

/** Ist der neue Seitenschlüssel die vorige (-1) oder nächste (+1) Seite des alten Stands? Sonst 0 (Sprung). */
export function neighbourDir<K>(key: K, before: { prev: K; next: K }): Offset {
  return key === before.next ? 1 : key === before.prev ? -1 : 0;
}

/** Art des Übergangs bei einem Wechsel per Knopf: keiner, Einblenden (andere Ansicht), Hereinschieben (Nachbar), Sprung. */
export type NavAnim = 'none' | 'fade' | 'slide' | 'jump';

/**
 * Übergang vom alten Stand `before` zum neuen (`navKey`, `group`). Unveränderter Stand (z. B. „Heute“, wenn
 * heute schon angezeigt wird) = 'none': nichts schiebt oder blendet.
 */
export function navAnim<K>(before: { navKey: K; prev: K; next: K; group?: string }, navKey: K, group?: string): NavAnim {
  if (before.group !== group) return 'fade';
  if (before.navKey === navKey) return 'none';
  return neighbourDir(navKey, before) ? 'slide' : 'jump';
}

/** Wheel-Deltas in Pixel (deltaMode 1 = Zeilen, 2 = Seiten). */
export const wheelPx = (delta: number, mode: number, page: number) => (mode === 1 ? delta * 16 : mode === 2 ? delta * page : delta);

export type WheelAction =
  /** nicht unsere Geste: Browser scrollt normal */
  | { type: 'pass' }
  /** gehört zu einer schon ausgelösten Geste (oder deren Nachlauf): schlucken, nichts tun */
  | { type: 'swallow' }
  /** Schiene folgt der Geste */
  | { type: 'move'; offset: number }
  /** Schwelle erreicht: Seite wechseln (einmal je Geste) */
  | { type: 'commit'; dir: Dir; offset: number };

/**
 * Trackpad-Wischen (MacBook: zwei Finger waagerecht) aus Wheel-Ereignissen:
 * - Eine Geste beginnt nach einer Pause > `idleMs` (oder einer erkannten neuen Fingerbewegung, s. u.).
 * - Die Richtung wird zu Beginn aus den ersten Pixeln bestimmt: überwiegend senkrecht → die ganze Geste bleibt
 *   normales Scrollen. Kann ein Bereich unter dem Zeiger waagerecht scrollen (`blocked`), ebenso.
 * - Waagerecht: deltaX wird aufsummiert (die Seite folgt), ab der Schwelle wird genau einmal gewechselt.
 *   Endet die Geste vor der Schwelle, federt die Seite zurück.
 * - Nach dem Wechsel ist die Geste gesperrt: der Rest samt Schwung-Nachlauf (macOS: bis 1–2 s lang alle ~16 ms
 *   Ereignisse mit abklingendem deltaX, also nie eine Pause) wird geschluckt. Eine neue Fingerbewegung mitten im
 *   Nachlauf wird trotzdem erkannt – ohne Pause und ohne Mausbewegung:
 *   - Umkehr der Richtung (der Nachlauf kehrt nie um),
 *   - steigende Flanke nach dem Abklingen: |deltaX| steigt zweimal in Folge und deutlich über das bisherige
 *     Minimum (der Nachlauf fällt nur; ein einzelner Sprung beim Übergang Finger → Nachlauf zählt nicht),
 *   - nach `lockMs` genügt ein schwächerer Anstieg.
 */
export class WheelSwipe {
  phase: 'idle' | 'track' | 'ignore' | 'locked' = 'idle';
  acc = 0;
  private ax = 0;
  private ay = 0;
  private last = -Infinity;
  /** Sperre (nach dem Wechsel): Zeitpunkt, Vorzeichen von deltaX der Geste, Spitze/Minimum von |deltaX|, Anstieg */
  private lockT = 0;
  private sign = 0;
  private peak = 0;
  private floor = 0;
  private prev = 0;
  private run = 0;
  constructor(readonly idleMs = 120, readonly ratio = 1.2, readonly lockMs = 700) {}

  /** Schwelle (px) für den Seitenwechsel */
  static threshold(width: number) { return Math.max(40, Math.min(110, width * 0.2)); }

  push(dx: number, dy: number, t: number, width: number, blocked?: () => boolean): WheelAction {
    if (t - this.last > this.idleMs) this.reset();
    this.last = t;
    if (this.phase === 'locked') {
      if (!this.newGesture(dx, dy, t)) return { type: 'swallow' };
      this.reset();
    }
    if (this.phase === 'idle') {
      this.ax += dx; this.ay += dy;
      // erst entscheiden, wenn sich genug bewegt hat (einzelne Pixel sind Rauschen)
      if (Math.abs(this.ax) + Math.abs(this.ay) < 4) return { type: 'pass' };
      if (Math.abs(this.ax) <= Math.abs(this.ay) * this.ratio || blocked?.()) { this.phase = 'ignore'; return { type: 'pass' }; }
      this.phase = 'track';
      dx = this.ax;
    }
    if (this.phase === 'ignore') return { type: 'pass' };
    const w = Math.max(1, width);
    this.acc = Math.max(-w, Math.min(w, this.acc - dx));
    if (Math.abs(this.acc) >= WheelSwipe.threshold(w)) {
      this.phase = 'locked';
      this.lockT = t; this.sign = -Math.sign(this.acc);
      this.peak = this.floor = this.prev = Math.abs(dx); this.run = 0;
      return { type: 'commit', dir: this.acc < 0 ? 1 : -1, offset: this.acc };
    }
    return { type: 'move', offset: this.acc };
  }

  /** Während der Sperre: beginnt mit diesem Ereignis eine neue Fingerbewegung (statt Nachlauf der alten)? */
  private newGesture(dx: number, dy: number, t: number) {
    const mag = Math.abs(dx);
    if (mag < 0.5) return false; // Leerereignisse (Safari am Phasenwechsel) ändern nichts
    if (Math.sign(dx) !== this.sign) return mag >= 4 && mag > Math.abs(dy);
    this.run = mag >= this.prev ? this.run + 1 : 0;
    this.prev = mag;
    if (mag > this.peak) { this.peak = this.floor = mag; return false; }
    const decayed = this.floor <= this.peak * 0.5;
    const late = t - this.lockT >= this.lockMs;
    const rising = this.run >= 2 && (late ? mag >= 6 && mag >= this.floor * 1.5 + 3 : mag >= 8 && mag >= this.floor * 2 + 4);
    if (decayed && rising) return true;
    this.floor = Math.min(this.floor, mag);
    return false;
  }

  /** Keine Ereignisse mehr (Pause): Geste zu Ende. Liefert die Verschiebung zum Zurückfedern, sonst null. */
  end(): number | null {
    const back = this.phase === 'track' && this.acc !== 0 ? this.acc : null;
    this.reset();
    return back;
  }

  reset() {
    this.phase = 'idle';
    this.acc = 0; this.ax = 0; this.ay = 0;
  }
}
