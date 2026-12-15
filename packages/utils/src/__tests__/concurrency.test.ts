import { describe, it, expect } from 'vitest';
import { runWithConcurrency } from '../concurrency.js';

describe('runWithConcurrency', () => {
  it('processes every item exactly once', async () => {
    const items = [1, 2, 3, 4, 5];
    const seen: number[] = [];
    await runWithConcurrency(items, 2, async (n) => {
      await Promise.resolve();
      seen.push(n);
    });
    expect(seen.sort((a, b) => a - b)).toEqual(items);
  });

  it('never exceeds the requested concurrency', async () => {
    let active = 0;
    let peak = 0;
    await runWithConcurrency(
      Array.from({ length: 20 }, (_, i) => i),
      3,
      async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active -= 1;
      },
    );
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
  });

  it('is a no-op for an empty list', async () => {
    let calls = 0;
    await runWithConcurrency([], 4, async () => {
      calls += 1;
      await Promise.resolve();
    });
    expect(calls).toBe(0);
  });

  it('treats a concurrency below 1 as 1', async () => {
    const seen: number[] = [];
    await runWithConcurrency([1, 2, 3], 0, async (n) => {
      await Promise.resolve();
      seen.push(n);
    });
    expect(seen).toEqual([1, 2, 3]);
  });

  it('propagates a rejection to the caller', async () => {
    await expect(
      runWithConcurrency([1, 2, 3], 2, async (n) => {
        await Promise.resolve();
        if (n === 2) throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });
});
