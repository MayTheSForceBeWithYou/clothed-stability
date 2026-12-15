/**
 * Runs `fn` over every item with at most `concurrency` executions in flight.
 *
 * Items are consumed from a shared cursor by a fixed pool of workers, so a slow
 * item does not stall the others. Rejections propagate to the caller; callers
 * that need per-item error handling must catch inside `fn`.
 *
 * @param items        Items to process.
 * @param concurrency  Maximum number of simultaneous executions (minimum 1).
 * @param fn           Operation to run per item.
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;

  let index = 0;

  async function worker(): Promise<void> {
    while (index < items.length) {
      const item = items[index];
      index += 1;
      if (item === undefined) continue;
      await fn(item);
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}
