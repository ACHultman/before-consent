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
