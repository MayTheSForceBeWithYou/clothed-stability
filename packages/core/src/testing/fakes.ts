import { createLogger } from '@clothed-stability/utils';
import { noCapabilities } from '../canonical/adapter.js';
import type {
  AdapterContext,
  DomainCapabilities,
  ExtractOptions,
  PreflightReport,
  SourceAdapter,
  SystemConnection,
  TargetAdapter,
  UpsertOutcome,
} from '../canonical/adapter.js';
import type { CanonicalWorkItem } from '../canonical/entities.js';
import type { SystemKind } from '../canonical/names.js';

/**
 * In-memory adapters and context builders.
 *
 * Two uses: proving the contract suites have teeth, and giving the orchestrator
 * something to be tested against with no HTTP at all. They are exported from
 * `@clothed-stability/core/testing`, a separate entry point, so that importing
 * `@clothed-stability/core` from production code never pulls in vitest.
 */

export interface FakeContextOptions {
  readonly systemName?: string;
  readonly kind?: SystemKind;
  readonly dryRun?: boolean;
  readonly token?: string;
}

export function createFakeConnection(options: FakeContextOptions = {}): SystemConnection {
  return {
    systemName: options.systemName ?? 'Fake System',
    kind: options.kind ?? 'jira',
    baseUrl: 'https://fake.invalid',
    token: options.token ?? 'fake-token',
    authScheme: 'bearer',
    settings: {},
  };
}

/**
 * A fetch that fails loudly. Fakes never make requests, so any call is a bug in
 * the fake rather than something to silently tolerate.
 */
function rejectingFetch(): typeof fetch {
  return ((): Promise<Response> => {
    throw new Error('fake adapters must not issue HTTP requests');
  }) as unknown as typeof fetch;
}

export function createFakeContext(options: FakeContextOptions = {}): AdapterContext {
  const connection = createFakeConnection(options);
  return {
    systemName: connection.systemName,
    connection,
    logger: createLogger({ name: 'fake', level: 'fatal' }),
    fetchFn: rejectingFetch(),
    dryRun: options.dryRun ?? false,
    mapping: {},
  };
}

export function createFakeWorkItem(
  system: string,
  id: string,
  overrides: Partial<CanonicalWorkItem> = {},
): CanonicalWorkItem {
  return {
    ref: { system, domain: 'workItems', id },
    title: `Fake item ${id}`,
    type: 'Task',
    state: 'Active',
    tags: [],
    links: [],
    comments: [],
    attachments: [],
    revisions: [],
    ...overrides,
  };
}

export interface FakeSourceOptions {
  readonly kind?: SystemKind;
  readonly systemName?: string;
  readonly ids?: readonly string[];
  readonly capabilities?: Partial<DomainCapabilities>;
  /** Items considered changed at or after this instant, for `since` filtering. */
  readonly changedAt?: Date;
}

export function createFakeWorkItemSource(
  options: FakeSourceOptions = {},
): SourceAdapter<CanonicalWorkItem> {
  const systemName = options.systemName ?? 'Fake Source';
  const ids = options.ids ?? ['1', '2', '3'];
  const changedAt = options.changedAt ?? new Date('2026-01-01T00:00:00Z');
  const capabilities: DomainCapabilities = {
    ...noCapabilities(),
    links: true,
    comments: true,
    ...options.capabilities,
  };

  return {
    descriptor: { kind: options.kind ?? 'azure-devops-cloud', domain: 'workItems', role: 'source' },
    capabilities,

    preflight(ctx: AdapterContext): Promise<PreflightReport> {
      if (ctx.connection.token.length === 0) {
        return Promise.resolve({
          ok: false,
          problems: [`systems."${ctx.systemName}": no credential was resolved`],
          warnings: [],
        });
      }
      return Promise.resolve({ ok: true, problems: [], warnings: [], detectedVersion: 'fake 1.0' });
    },

    extract(ctx: AdapterContext, extractOptions: ExtractOptions): AsyncIterable<CanonicalWorkItem> {
      const wanted =
        extractOptions.ids === undefined
          ? ids
          : ids.filter((id) => extractOptions.ids?.includes(id));

      const skipAll =
        capabilities.incremental &&
        extractOptions.since !== undefined &&
        changedAt < extractOptions.since;

      const selected = skipAll ? [] : wanted;

      return (async function* (): AsyncGenerator<CanonicalWorkItem> {
        for (const id of selected) {
          // A real adapter awaits a page here; yielding across a tick keeps the
          // fake honestly asynchronous.
          await Promise.resolve();
          yield createFakeWorkItem(systemName, id);
        }
      })();
    },

    estimateCount(): Promise<number | undefined> {
      return Promise.resolve(ids.length);
    },
  };
}

export interface FakeTarget extends TargetAdapter<CanonicalWorkItem> {
  /** Writes issued since construction. The dry-run guarantee is checked on this. */
  mutatingRequestCount(): number;
  /** Current stored state, keyed by target id. */
  stored(): ReadonlyMap<string, CanonicalWorkItem>;
}

export interface FakeTargetOptions {
  readonly kind?: SystemKind;
  readonly capabilities?: Partial<DomainCapabilities>;
  /** Prefix for generated target ids, e.g. "AIE-" to mimic a Jira key. */
  readonly idPrefix?: string;
  /**
   * Deliberately break the dry-run guarantee, to prove the contract suite
   * actually catches it rather than passing vacuously.
   */
  readonly writesDuringDryRun?: boolean;
}

export function createFakeWorkItemTarget(options: FakeTargetOptions = {}): FakeTarget {
  const capabilities: DomainCapabilities = {
    ...noCapabilities(),
    links: true,
    hierarchy: true,
    idempotentUpsert: true,
    dryRunPreflight: true,
    ...options.capabilities,
  };
  const prefix = options.idPrefix ?? 'FAKE-';
  const store = new Map<string, CanonicalWorkItem>();
  let writes = 0;
  let nextId = 1;

  function warningsFor(item: CanonicalWorkItem): string[] {
    const warnings: string[] = [];
    if (!capabilities.comments && item.comments.length > 0) {
      warnings.push(`dropped ${String(item.comments.length)} comment(s): target cannot store them`);
    }
    if (!capabilities.attachments && item.attachments.length > 0) {
      warnings.push(`dropped ${String(item.attachments.length)} attachment(s)`);
    }
    if (!capabilities.history && item.revisions.length > 0) {
      warnings.push(`dropped ${String(item.revisions.length)} revision(s)`);
    }
    return warnings;
  }

  function sameContent(a: CanonicalWorkItem, b: CanonicalWorkItem): boolean {
    return a.title === b.title && a.state === b.state && a.type === b.type;
  }

  return {
    descriptor: { kind: options.kind ?? 'jira', domain: 'workItems', role: 'target' },
    capabilities,

    preflight(ctx: AdapterContext): Promise<PreflightReport> {
      if (ctx.connection.token.length === 0) {
        return Promise.resolve({
          ok: false,
          problems: [`systems."${ctx.systemName}": no credential was resolved`],
          warnings: [],
        });
      }
      return Promise.resolve({ ok: true, problems: [], warnings: [] });
    },

    upsert(
      ctx: AdapterContext,
      item: CanonicalWorkItem,
      existingTargetId: string | undefined,
    ): Promise<UpsertOutcome> {
      const warnings = warningsFor(item);

      if (ctx.dryRun) {
        if (options.writesDuringDryRun === true) {
          // The bug the contract suite exists to catch.
          writes += 1;
          store.set(existingTargetId ?? `${prefix}${String(nextId++)}`, item);
        }
        return Promise.resolve({
          action: existingTargetId === undefined ? 'would-create' : 'would-update',
          targetId: existingTargetId ?? `${prefix}<new>`,
          ...(warnings.length > 0 ? { warnings } : {}),
        });
      }

      if (existingTargetId !== undefined) {
        const current = store.get(existingTargetId);
        if (current !== undefined && sameContent(current, item)) {
          return Promise.resolve({
            action: 'unchanged',
            targetId: existingTargetId,
            ...(warnings.length > 0 ? { warnings } : {}),
          });
        }
        writes += 1;
        store.set(existingTargetId, item);
        return Promise.resolve({
          action: 'updated',
          targetId: existingTargetId,
          ...(warnings.length > 0 ? { warnings } : {}),
        });
      }

      const targetId = `${prefix}${String(nextId++)}`;
      writes += 1;
      store.set(targetId, item);
      return Promise.resolve({
        action: 'created',
        targetId,
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    },

    mutatingRequestCount(): number {
      return writes;
    },

    stored(): ReadonlyMap<string, CanonicalWorkItem> {
      return store;
    },
  };
}
