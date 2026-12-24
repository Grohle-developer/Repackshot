// G18: the app's graphics card, kept. It is opened the first time something may render on it; when it is lost (a driver reset or update, the
// computer slept) it is opened again; and when there was none it is asked for again later (the driver was being installed, the browser's graphics
// process was starting). There is no failure after which it is given up for the session: only longer waits.

import { gpuLog } from './log';

/** What the keeper needs of a card. */
export interface KeptCard {
  readonly lost: boolean;
  onLost: ((message: string) => void) | null;
  dispose(): void;
}

/** The wait before asking again when there was no card, ms: one after another, then the last. */
export const NONE_AGAIN_MS = [2_000, 10_000, 60_000, 300_000] as const;
/** The wait before a card that was lost is opened again, ms. */
export const LOST_AGAIN_MS = 1_000;
/** A card lost more than this many times within LOSSES_MS (a scene its driver cannot take) is left alone until the first of them is that old. */
export const MOST_LOSSES = 3;
export const LOSSES_MS = 600_000;
/** An opening that has not answered by then, ms, counts as no card (one that comes later is taken, if there is no other). */
export const OPEN_MOST_MS = 30_000;

export interface KeeperOptions<T extends KeptCard> {
  /** Opens the card; null: there is none. Must not reject. */
  open(): Promise<T | null>;
  /** Whether this browser could ever have one (WebGPU): without it nothing is asked again. */
  possible(): boolean;
  /** Whether the card is wanted (the CPU was not chosen): asking again waits for `card()` otherwise. */
  wanted(): boolean;
  /** There is a card now, another one, or none. */
  changed(card: T | null): void;
  now?(): number;
  later?(fn: () => void, ms: number): unknown;
}

export class CardKeeper<T extends KeptCard> {
  private held: T | null = null;
  private opening: Promise<T | null> | null = null;
  /** The openings in a row that gave no card. */
  private nones = 0;
  private losses: number[] = [];
  /** A new opening is set for later. */
  private waiting = false;
  /** Told when there is a card again: `back`. */
  private readonly watchers = new Set<(card: T) => void>();
  private readonly now: () => number;
  private readonly later: (fn: () => void, ms: number) => unknown;

  constructor(private readonly opts: KeeperOptions<T>) {
    this.now = opts.now ?? (() => Date.now());
    this.later = opts.later ?? ((fn, ms) => setTimeout(fn, ms));
  }

  /** The card that is there now. */
  get current(): T | null {
    return this.held && !this.held.lost ? this.held : null;
  }

  /** The card, opened if it is not: null without one, or when it takes longer than `limit` ms to open (`changed` tells when it does). */
  card(limit = Infinity): Promise<T | null> {
    const there = this.current;
    if (there) return Promise.resolve(there);
    // One that is lost again and again waits for its time.
    if (this.waiting && this.losses.length > MOST_LOSSES) return Promise.resolve(null);
    return this.within(this.open(), limit);
  }

  /** Waits for a card that was lost to be there again, at most `limit` ms. */
  back(limit: number): Promise<T | null> {
    const there = this.current;
    if (there || this.losses.length > MOST_LOSSES) return Promise.resolve(there);
    let tell: ((card: T) => void) | null = null;
    const next = new Promise<T | null>((done) => this.watchers.add((tell = done)));
    return this.within(next, limit).finally(() => this.watchers.delete(tell!));
  }

  private within(p: Promise<T | null>, limit: number): Promise<T | null> {
    if (limit === Infinity) return p;
    return Promise.race([p, new Promise<null>((done) => void this.later(() => done(null), limit))]);
  }

  private open(): Promise<T | null> {
    if (this.opening) return this.opening;
    const asked = this.opts.open();
    const opening = this.within(asked, OPEN_MOST_MS).then((card) => {
      this.opening = null;
      return this.take(card);
    });
    this.opening = opening;
    // One that came after its time.
    void asked.then((card) => {
      if (!card || this.held === card || this.opening === opening) return;
      if (this.current) card.dispose();
      else this.take(card);
    });
    return opening;
  }

  private take(card: T | null): T | null {
    this.held = card;
    if (card) {
      this.nones = 0;
      card.onLost = (message) => this.lost(card, message);
    } else if (this.opts.possible()) this.again(NONE_AGAIN_MS[Math.min(this.nones++, NONE_AGAIN_MS.length - 1)]!);
    this.opts.changed(card);
    // (Who waits for it goes on waiting when there is none: a browser refuses the card for some seconds after its graphics process stopped.)
    if (card) for (const tell of [...this.watchers]) tell(card);
    return card;
  }

  private lost(card: T, message: string): void {
    if (this.held !== card) return;
    const now = this.now();
    this.losses = [...this.losses.filter((t) => now - t < LOSSES_MS), now];
    const wait = this.losses.length > MOST_LOSSES ? LOSSES_MS - (now - this.losses[0]!) : LOST_AGAIN_MS;
    gpuLog(`the card was lost (${message || 'its driver does not say why'}); it is opened again in ${Math.round(wait / 1000)} s`, true);
    this.again(wait);
    this.opts.changed(null);
  }

  private again(ms: number): void {
    if (this.waiting) return;
    this.waiting = true;
    this.later(() => {
      this.waiting = false;
      if (!this.current && this.opts.wanted()) void this.open();
    }, ms);
  }
}
