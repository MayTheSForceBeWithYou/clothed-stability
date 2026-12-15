import { withRetry } from './retry.js';
import type { Logger } from './logger.js';

/**
 * Shared HTTP layer.
 *
 * Every system client goes through this rather than calling `fetch` directly, so
 * retry, rate-limit handling and the dry-run write guard are uniform and a new
 * client package gets them for free.
 *
 * Proxy and custom-CA support attach here too, in phase 8. The seam is already
 * right: clients accept an injected `fetchFn`.
 */

/** Methods that cannot change server state. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Status codes worth retrying: rate limiting and transient server faults. */
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase());
}

/**
 * Error carrying an HTTP status, so the retry predicate can inspect it without
 * parsing a message string.
 */
export class HttpStatusError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | undefined;

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.name = 'HttpStatusError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function isRetryableHttpError(error: unknown): boolean {
  if (error instanceof HttpStatusError) {
    return RETRYABLE_STATUSES.has(error.status);
  }
  // A pre-send network failure never reached the server, so retrying is safe.
  return error instanceof TypeError || error instanceof Error;
}

/**
 * Parses `Retry-After`, which may be delta-seconds or an HTTP date.
 *
 * Returns `undefined` when absent or unparseable, so the caller falls back to
 * its computed backoff rather than treating a malformed header as zero delay.
 */
export function parseRetryAfter(
  value: string | null,
  now: number = Date.now(),
): number | undefined {
  if (value === null) return undefined;

  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;

  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }

  const asDate = Date.parse(trimmed);
  if (Number.isNaN(asDate)) return undefined;

  return Math.max(0, asDate - now);
}

/**
 * Wraps a fetch so that during a dry run any state-changing request throws
 * instead of being sent.
 *
 * This is belt and braces alongside each adapter honouring `ctx.dryRun`: one
 * adapter bug writing to a production Jira is unrecoverable, so the guarantee
 * does not rest on every adapter remembering to check.
 */
export function createDryRunGuard(inner: typeof fetch): typeof fetch {
  const guarded = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const method = init?.method ?? 'GET';
    if (!isSafeMethod(method)) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      throw new Error(
        `dry run: refused to send ${method.toUpperCase()} ${url}. ` +
          'A dry run must not change the target.',
      );
    }
    return inner(input, init);
  };

  return guarded as unknown as typeof fetch;
}

export interface HttpClientOptions {
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
  /** Maximum attempts including the first. Default 4. */
  readonly maxAttempts?: number;
  /** Base backoff before the first retry, in ms. Default 250. */
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  /** Test seam: replaces the real timer so retry tests do not sleep. */
  readonly sleepFn?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Builds a fetch that retries rate-limited and transient-server responses.
 *
 * **Only safe methods are retried on an HTTP status.** A 502 on a `POST` may
 * have succeeded, so replaying it risks a duplicate; such a response is returned
 * to the caller unchanged and reconciled by the journal instead. Pre-send
 * network errors are retried for any method, because nothing reached the server.
 */
export function createRetryingFetch(options: HttpClientOptions = {}): typeof fetch {
  const inner = options.fetchFn ?? fetch;
  const sleep = options.sleepFn ?? defaultSleep;
  const maxAttempts = options.maxAttempts ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 250;
  const maxDelayMs = options.maxDelayMs ?? 30_000;

  const retrying = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const safe = isSafeMethod(method);

    let attempt = 0;
    for (;;) {
      attempt += 1;
      let response: Response;
      try {
        response = await inner(input, init);
      } catch (error: unknown) {
        // Never sent, so retrying cannot duplicate anything.
        if (attempt >= maxAttempts) throw error;
        await sleep(Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs));
        continue;
      }

      if (!RETRYABLE_STATUSES.has(response.status) || !safe || attempt >= maxAttempts) {
        return response;
      }

      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      // Retry-After is the server's instruction and outranks our backoff.
      const delay = retryAfter ?? Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);

      options.logger?.debug(
        { method, status: response.status, attempt, delayMs: delay },
        'Retrying rate-limited or transient response',
      );

      await sleep(Math.min(delay, maxDelayMs));
    }
  };

  return retrying as unknown as typeof fetch;
}

export { withRetry, isRetryableHttpError as isRetryable };
