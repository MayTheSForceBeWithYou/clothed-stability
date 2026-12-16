import { describe, expect, it, vi } from 'vitest';
import {
  HttpStatusError,
  createDryRunGuard,
  createTimeoutFetch,
  createRetryingFetch,
  describeNetworkError,
  isRetryableHttpError,
  isSafeMethod,
  parseRetryAfter,
} from '../http.js';

function response(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers });
}

describe('isSafeMethod', () => {
  it('treats reads as safe and writes as not', () => {
    expect(isSafeMethod('get')).toBe(true);
    expect(isSafeMethod('HEAD')).toBe(true);
    expect(isSafeMethod('OPTIONS')).toBe(true);
    expect(isSafeMethod('POST')).toBe(false);
    expect(isSafeMethod('patch')).toBe(false);
    expect(isSafeMethod('DELETE')).toBe(false);
  });
});

describe('parseRetryAfter', () => {
  it('reads delta-seconds', () => {
    expect(parseRetryAfter('30')).toBe(30_000);
  });

  it('reads an HTTP date relative to now', () => {
    const now = Date.parse('2026-12-15T00:00:00Z');
    expect(parseRetryAfter('Tue, 15 Dec 2026 00:00:30 GMT', now)).toBe(30_000);
  });

  it('never returns a negative delay for a past date', () => {
    const now = Date.parse('2026-12-15T00:01:00Z');
    expect(parseRetryAfter('Tue, 15 Dec 2026 00:00:00 GMT', now)).toBe(0);
  });

  it('returns undefined when absent or unparseable, so backoff applies instead', () => {
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('   ')).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
});

describe('isRetryableHttpError', () => {
  it('retries rate limiting and transient server faults', () => {
    for (const status of [429, 502, 503, 504]) {
      expect(isRetryableHttpError(new HttpStatusError('x', status))).toBe(true);
    }
  });

  it('does not retry a client error', () => {
    for (const status of [400, 401, 403, 404, 409]) {
      expect(isRetryableHttpError(new HttpStatusError('x', status))).toBe(false);
    }
  });
});

describe('createDryRunGuard', () => {
  it('passes reads through', async () => {
    const inner = vi.fn().mockResolvedValue(response(200));
    const guarded = createDryRunGuard(inner as unknown as typeof fetch);
    await guarded('https://example.invalid/items');
    expect(inner).toHaveBeenCalledTimes(1);
  });

  // The guarantee that does not depend on an adapter remembering to check dryRun.
  it('refuses a write and names the method and URL', async () => {
    const inner = vi.fn().mockResolvedValue(response(200));
    const guarded = createDryRunGuard(inner as unknown as typeof fetch);

    await expect(guarded('https://example.invalid/items', { method: 'POST' })).rejects.toThrow(
      'dry run: refused to send POST https://example.invalid/items',
    );
    expect(inner).not.toHaveBeenCalled();
  });

  it('refuses every mutating method', async () => {
    const inner = vi.fn().mockResolvedValue(response(200));
    const guarded = createDryRunGuard(inner as unknown as typeof fetch);
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      await expect(guarded('https://example.invalid/x', { method })).rejects.toThrow(/dry run/);
    }
    expect(inner).not.toHaveBeenCalled();
  });
});

describe('createDryRunGuard read-only POST allowance', () => {
  const wiql = [/\/_apis\/wit\/wiql(?:[/?]|$)/i];

  it('lets a POST through when its URL matches an allowed read-only pattern', async () => {
    const inner = vi.fn().mockResolvedValue(response(200));
    const guarded = createDryRunGuard(inner as unknown as typeof fetch, {
      readOnlyPostPatterns: wiql,
    });
    await guarded('https://dev.azure.com/o/P/_apis/wit/wiql?$top=200&api-version=7.1', {
      method: 'POST',
    });
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('still refuses every other POST, and every other mutating method on an allowed URL', async () => {
    const inner = vi.fn().mockResolvedValue(response(200));
    const guarded = createDryRunGuard(inner as unknown as typeof fetch, {
      readOnlyPostPatterns: wiql,
    });
    await expect(
      guarded('https://dev.azure.com/o/P/_apis/wit/workitems/$Bug', { method: 'POST' }),
    ).rejects.toThrow(/dry run/);
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
      await expect(guarded('https://dev.azure.com/o/P/_apis/wit/wiql', { method })).rejects.toThrow(
        /dry run/,
      );
    }
    expect(inner).not.toHaveBeenCalled();
  });
});

describe('describeNetworkError', () => {
  it('surfaces the root cause hidden behind "fetch failed"', () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), {
      code: 'ECONNREFUSED',
    });
    const error = new TypeError('fetch failed', { cause });
    expect(describeNetworkError(error)).toBe(
      'fetch failed (ECONNREFUSED: connect ECONNREFUSED 10.0.0.1:443)',
    );
  });

  it('handles an error with no cause and a non-error', () => {
    expect(describeNetworkError(new Error('boom'))).toBe('boom');
    expect(describeNetworkError('plain')).toBe('plain');
  });
});

describe('createTimeoutFetch', () => {
  it('passes a prompt response through', async () => {
    const inner = vi.fn().mockResolvedValue(response(200));
    const f = createTimeoutFetch(inner as unknown as typeof fetch, 1000);
    const result = await f('https://example.invalid/x');
    expect(result.status).toBe(200);
  });

  it('fails a request that never answers, naming the method and URL', async () => {
    const inner = vi.fn(
      (_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const f = createTimeoutFetch(inner as unknown as typeof fetch, 20);
    await expect(f('https://example.invalid/slow', { method: 'POST' })).rejects.toThrow(
      /request timed out after 0s: POST https:\/\/example\.invalid\/slow/,
    );
  });

  it('rethrows an unrelated network error unchanged', async () => {
    const inner = vi.fn().mockRejectedValue(new Error('ECONNRESET'));
    const f = createTimeoutFetch(inner as unknown as typeof fetch, 1000);
    await expect(f('https://example.invalid/x')).rejects.toThrow('ECONNRESET');
  });
});

describe('createRetryingFetch', () => {
  const noSleep = (): Promise<void> => Promise.resolve();

  it('returns a success without retrying', async () => {
    const inner = vi.fn().mockResolvedValue(response(200));
    const f = createRetryingFetch({ fetchFn: inner as unknown as typeof fetch, sleepFn: noSleep });
    const result = await f('https://example.invalid/x');
    expect(result.status).toBe(200);
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('retries a 429 on a safe method and then succeeds', async () => {
    const inner = vi.fn().mockResolvedValueOnce(response(429)).mockResolvedValueOnce(response(200));
    const f = createRetryingFetch({ fetchFn: inner as unknown as typeof fetch, sleepFn: noSleep });

    const result = await f('https://example.invalid/x');
    expect(result.status).toBe(200);
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('honours Retry-After in preference to the computed backoff', async () => {
    const slept: number[] = [];
    const inner = vi
      .fn()
      .mockResolvedValueOnce(response(429, { 'retry-after': '7' }))
      .mockResolvedValueOnce(response(200));
    const f = createRetryingFetch({
      fetchFn: inner as unknown as typeof fetch,
      sleepFn: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
      baseDelayMs: 250,
    });

    await f('https://example.invalid/x');
    expect(slept).toEqual([7000]);
  });

  it('gives up after maxAttempts and returns the last response', async () => {
    const inner = vi.fn().mockResolvedValue(response(503));
    const f = createRetryingFetch({
      fetchFn: inner as unknown as typeof fetch,
      sleepFn: noSleep,
      maxAttempts: 3,
    });

    const result = await f('https://example.invalid/x');
    expect(result.status).toBe(503);
    expect(inner).toHaveBeenCalledTimes(3);
  });

  // A 502 on a POST may already have been applied; replaying risks a duplicate.
  it('does NOT retry a retryable status on a mutating method', async () => {
    const inner = vi.fn().mockResolvedValue(response(502));
    const f = createRetryingFetch({ fetchFn: inner as unknown as typeof fetch, sleepFn: noSleep });

    const result = await f('https://example.invalid/x', { method: 'POST' });
    expect(result.status).toBe(502);
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('does not retry a client error', async () => {
    const inner = vi.fn().mockResolvedValue(response(404));
    const f = createRetryingFetch({ fetchFn: inner as unknown as typeof fetch, sleepFn: noSleep });
    await f('https://example.invalid/x');
    expect(inner).toHaveBeenCalledTimes(1);
  });

  // Nothing reached the server, so a replay cannot duplicate anything.
  it('retries a pre-send network error even on a mutating method', async () => {
    const inner = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(response(201));
    const f = createRetryingFetch({ fetchFn: inner as unknown as typeof fetch, sleepFn: noSleep });

    const result = await f('https://example.invalid/x', { method: 'POST' });
    expect(result.status).toBe(201);
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('rethrows a network error once attempts are exhausted', async () => {
    const inner = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const f = createRetryingFetch({
      fetchFn: inner as unknown as typeof fetch,
      sleepFn: noSleep,
      maxAttempts: 2,
    });
    await expect(f('https://example.invalid/x')).rejects.toThrow('fetch failed');
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('caps the delay at maxDelayMs', async () => {
    const slept: number[] = [];
    const inner = vi.fn().mockResolvedValue(response(429, { 'retry-after': '9999' }));
    const f = createRetryingFetch({
      fetchFn: inner as unknown as typeof fetch,
      sleepFn: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
      maxAttempts: 2,
      maxDelayMs: 5000,
    });
    await f('https://example.invalid/x');
    expect(slept).toEqual([5000]);
  });

  it('composes with the dry-run guard', async () => {
    const inner = vi.fn().mockResolvedValue(response(200));
    const f = createDryRunGuard(
      createRetryingFetch({ fetchFn: inner as unknown as typeof fetch, sleepFn: noSleep }),
    );
    await expect(f('https://example.invalid/x', { method: 'POST' })).rejects.toThrow(/dry run/);
    expect(inner).not.toHaveBeenCalled();
  });
});
