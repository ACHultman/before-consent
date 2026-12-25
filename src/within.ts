/**
 * A page can stall anything asked of it: a frame that never gets a script
 * context, a main thread stuck in a loop. Nothing this tool asks a page is
 * worth waiting for indefinitely, so every such call gets a deadline and a
 * value to use when it is missed.
 */
export function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => {
      resolve(fallback);
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/**
 * One clock for a whole piece of work. `within` bounds a single question; a
 * page with a thousand frames can still make the tool ask a thousand of them.
 * Work that loops over what the page supplies takes a Deadline and stops when
 * it runs out.
 */
export class Deadline {
  private readonly end: number;

  constructor(ms: number) {
    this.end = Date.now() + ms;
  }

  get left(): number {
    return Math.max(0, this.end - Date.now());
  }

  get over(): boolean {
    return Date.now() >= this.end;
  }

  /** The time to give one question: what was asked for, or what is left if that is less. */
  cap(ms: number): number {
    return Math.max(1, Math.min(ms, this.left));
  }
}

/** The most frames of one page that any loop here will ask. A notice is not in the 41st iframe. */
export const MAX_FRAMES = 40;
