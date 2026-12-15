import { describe, expect, it } from 'vitest';
import type {
  AdapterContext,
  ExtractOptions,
  SourceAdapter,
  TargetAdapter,
} from '../canonical/adapter.js';
import type { CanonicalWorkItem } from '../canonical/entities.js';
import { isStatusAllowedForMode } from '../canonical/status.js';
import type { RunItemStatus } from '../canonical/status.js';

/**
 * Shared contract suites for the `workItems` domain.
 *
 * Every adapter of a given (domain, role) must pass the same suite. An adapter is
 * not finished until it does -- the suite *is* the definition of the role, which
 * is what keeps Jira, Azure DevOps and anything added later behaving alike.
 *
 * Imported by each adapter package's own test file, so a failure is reported
 * against that package rather than here.
 */

export interface SourceContractHarness {
  /** Appears in test names, e.g. "azure-devops-cloud". */
  readonly name: string;
  createAdapter(): SourceAdapter<CanonicalWorkItem>;
  createContext(overrides?: Partial<AdapterContext>): AdapterContext;
  /**
   * Source ids the harness guarantees `extract` will yield with no options.
   * Used to check paging and `ids` filtering without knowing the fixture.
   */
  readonly expectedIds: readonly string[];
}

export interface TargetContractHarness {
  readonly name: string;
  createAdapter(): TargetAdapter<CanonicalWorkItem>;
  createContext(overrides?: Partial<AdapterContext>): AdapterContext;
  /** A canonical item the target is expected to accept. */
  createItem(overrides?: Partial<CanonicalWorkItem>): CanonicalWorkItem;
  /**
   * Mutating requests the adapter issued since the context was created.
   *
   * The harness is responsible for counting these -- normally by wrapping the
   * injected `fetchFn`. This is how the suite proves a dry run writes nothing
   * without knowing anything about the target's API.
   */
  mutatingRequestCount(): number;
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) {
    out.push(item);
  }
  return out;
}

function actionAsStatus(action: string): RunItemStatus {
  return action as RunItemStatus;
}

/** Contract every `workItems` source adapter must satisfy. */
export function runWorkItemSourceContract(harness: SourceContractHarness): void {
  describe(`workItems source contract: ${harness.name}`, () => {
    it('declares a matching descriptor', () => {
      const adapter = harness.createAdapter();
      expect(adapter.descriptor.domain).toBe('workItems');
      expect(adapter.descriptor.role).toBe('source');
      expect(adapter.descriptor.kind).toBeTruthy();
    });

    it('yields canonical items whose ref identifies the domain and system', async () => {
      const adapter = harness.createAdapter();
      const ctx = harness.createContext();
      const items = await collect(adapter.extract(ctx, {}));

      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        expect(item.ref.domain).toBe('workItems');
        expect(item.ref.system).toBe(ctx.systemName);
        // A string id is the whole point: Jira keys and GitLab paths are not numeric.
        expect(typeof item.ref.id).toBe('string');
        expect(item.ref.id.length).toBeGreaterThan(0);
      }
    });

    it('yields the ids the harness declares', async () => {
      const adapter = harness.createAdapter();
      const items = await collect(adapter.extract(harness.createContext(), {}));
      expect(items.map((i) => i.ref.id).sort()).toEqual([...harness.expectedIds].sort());
    });

    it('always populates the array-valued fields', async () => {
      const adapter = harness.createAdapter();
      const items = await collect(adapter.extract(harness.createContext(), {}));
      for (const item of items) {
        // Never undefined: consumers must not have to null-check these.
        expect(Array.isArray(item.tags)).toBe(true);
        expect(Array.isArray(item.links)).toBe(true);
        expect(Array.isArray(item.comments)).toBe(true);
        expect(Array.isArray(item.attachments)).toBe(true);
        expect(Array.isArray(item.revisions)).toBe(true);
      }
    });

    it('honours an ids filter', async () => {
      const adapter = harness.createAdapter();
      const wanted = harness.expectedIds.slice(0, 1);
      const items = await collect(adapter.extract(harness.createContext(), { ids: wanted }));
      expect(items.map((i) => i.ref.id)).toEqual([...wanted]);
    });

    it('yields nothing for an ids filter that matches nothing', async () => {
      const adapter = harness.createAdapter();
      const items = await collect(
        adapter.extract(harness.createContext(), { ids: ['no-such-id'] }),
      );
      expect(items).toEqual([]);
    });

    it('honours `since` only when it declares the incremental capability', async () => {
      const adapter = harness.createAdapter();
      const future = new Date(Date.now() + 86_400_000);
      const items = await collect(adapter.extract(harness.createContext(), { since: future }));

      if (adapter.capabilities.incremental) {
        // Nothing changed after tomorrow.
        expect(items).toEqual([]);
      } else {
        // An adapter without the capability must ignore `since`, not silently
        // return a wrong subset -- the orchestrator fails the run instead.
        expect(items.length).toBe(harness.expectedIds.length);
      }
    });

    it('reports a preflight problem when the credential is missing', async () => {
      const adapter = harness.createAdapter();
      const ctx = harness.createContext({
        connection: { ...harness.createContext().connection, token: '' },
      });
      const report = await adapter.preflight(ctx);
      expect(report.ok).toBe(false);
      expect(report.problems.length).toBeGreaterThan(0);
      // The message has to name the system, or an operator cannot act on it.
      expect(report.problems.join(' ')).toContain(ctx.systemName);
    });
  });
}

/** Contract every `workItems` target adapter must satisfy. */
export function runWorkItemTargetContract(harness: TargetContractHarness): void {
  describe(`workItems target contract: ${harness.name}`, () => {
    it('declares a matching descriptor', () => {
      const adapter = harness.createAdapter();
      expect(adapter.descriptor.domain).toBe('workItems');
      expect(adapter.descriptor.role).toBe('target');
      expect(adapter.descriptor.kind).toBeTruthy();
    });

    it('creates and returns a non-empty string target id', async () => {
      const adapter = harness.createAdapter();
      const outcome = await adapter.upsert(
        harness.createContext(),
        harness.createItem(),
        undefined,
      );
      expect(outcome.action).toBe('created');
      expect(typeof outcome.targetId).toBe('string');
      expect(outcome.targetId.length).toBeGreaterThan(0);
    });

    it('updates rather than creates when given an existing target id', async () => {
      const adapter = harness.createAdapter();
      const ctx = harness.createContext();
      const created = await adapter.upsert(ctx, harness.createItem(), undefined);

      const changed = harness.createItem({ title: 'A different title' });
      const updated = await adapter.upsert(ctx, changed, created.targetId);

      expect(updated.action).toBe('updated');
      expect(updated.targetId).toBe(created.targetId);
    });

    // Without this, a re-run duplicates data. It is why the orchestrator fails a
    // run whose target lacks `idempotentUpsert`.
    it('is idempotent: upserting the same item twice issues no second write', async () => {
      const adapter = harness.createAdapter();
      if (!adapter.capabilities.idempotentUpsert) return;

      const ctx = harness.createContext();
      const item = harness.createItem();
      const created = await adapter.upsert(ctx, item, undefined);
      const before = harness.mutatingRequestCount();

      const again = await adapter.upsert(ctx, item, created.targetId);

      expect(again.action).toBe('unchanged');
      expect(again.targetId).toBe(created.targetId);
      expect(harness.mutatingRequestCount()).toBe(before);
    });

    // The core dry-run guarantee.
    it('writes nothing during a dry run and reports a would-* action', async () => {
      const adapter = harness.createAdapter();
      const ctx = harness.createContext({ dryRun: true });

      const outcome = await adapter.upsert(ctx, harness.createItem(), undefined);

      expect(outcome.action).toBe('would-create');
      expect(harness.mutatingRequestCount()).toBe(0);
      expect(isStatusAllowedForMode(actionAsStatus(outcome.action), true)).toBe(true);
    });

    it('reports would-update during a dry run against an existing target id', async () => {
      const adapter = harness.createAdapter();
      const ctx = harness.createContext({ dryRun: true });

      const outcome = await adapter.upsert(ctx, harness.createItem(), 'EXISTING-1');

      expect(outcome.action).toBe('would-update');
      expect(harness.mutatingRequestCount()).toBe(0);
    });

    it('never reports a live action during a dry run', async () => {
      const adapter = harness.createAdapter();
      const ctx = harness.createContext({ dryRun: true });
      for (const existing of [undefined, 'EXISTING-1']) {
        const outcome = await adapter.upsert(ctx, harness.createItem(), existing);
        expect(isStatusAllowedForMode(actionAsStatus(outcome.action), true)).toBe(true);
      }
    });

    it('reports dropped content rather than discarding it silently', async () => {
      const adapter = harness.createAdapter();
      const ctx = harness.createContext();
      const item = harness.createItem({
        comments: [
          {
            sourceId: 'c1',
            author: { displayName: 'Alice', uniqueName: 'alice@example.mil' },
            createdAt: new Date('2026-01-01T00:00:00Z'),
            body: { format: 'html', value: '<p>hello</p>' },
          },
        ],
      });

      const outcome = await adapter.upsert(ctx, item, undefined);

      if (!adapter.capabilities.comments) {
        // A target that cannot take comments must say so on the outcome.
        expect(outcome.warnings ?? []).not.toEqual([]);
      }
    });

    it('reports a preflight problem when the credential is missing', async () => {
      const adapter = harness.createAdapter();
      const base = harness.createContext();
      const ctx = harness.createContext({ connection: { ...base.connection, token: '' } });
      const report = await adapter.preflight(ctx);
      expect(report.ok).toBe(false);
      expect(report.problems.join(' ')).toContain(ctx.systemName);
    });
  });
}

export type { ExtractOptions };
