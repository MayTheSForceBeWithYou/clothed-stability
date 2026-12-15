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

/**
 * Runs `fn` over an async iterable with at most `concurrency` in flight.
 *
 * Unlike the array form this never materialises the sequence: workers pull from
 * one shared iterator, so memory stays bounded no matter how many items the
 * source yields. That is the difference between migrating a 64,455-item project
 * and running out of heap trying to.
 *
 * Async iterators serialise concurrent `next()` calls, so a shared iterator is
 * safe to pull from several workers.
 */
export async function runOverAsyncIterable<T>(
  iterable: AsyncIterable<T>,
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const iterator = iterable[Symbol.asyncIterator]();
  const workerCount = Math.max(1, concurrency);

  async function worker(): Promise<void> {
    for (;;) {
      const next = await iterator.next();
      if (next.done === true) return;
      await fn(next.value);
    }
  }

  try {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } finally {
    // Let a generator run its cleanup even when a worker threw.
    await iterator.return?.(undefined);
  }
}
