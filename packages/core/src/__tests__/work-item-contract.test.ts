import { describe, expect, it } from 'vitest';
import {
  runWorkItemSourceContract,
  runWorkItemTargetContract,
} from '../testing/work-item-contract.js';
import {
  createFakeContext,
  createFakeWorkItem,
  createFakeWorkItemSource,
  createFakeWorkItemTarget,
} from '../testing/fakes.js';
import type { AdapterContext } from '../canonical/adapter.js';
import type { CanonicalWorkItem } from '../canonical/entities.js';

/**
 * Phase 1 exit criterion: the contract suite runs against a fake adapter.
 *
 * Running it here, against the reference fakes, is also what keeps the suite
 * honest -- a change that makes the contract unsatisfiable fails in `core`
 * rather than in whichever adapter package next imports it.
 */

const SOURCE_IDS = ['1', '2', '3'] as const;

runWorkItemSourceContract({
  name: 'reference fake (non-incremental)',
  createAdapter: () => createFakeWorkItemSource({ systemName: 'Fake Source', ids: SOURCE_IDS }),
  createContext: (overrides?: Partial<AdapterContext>) => ({
    ...createFakeContext({ systemName: 'Fake Source', kind: 'azure-devops-cloud' }),
    ...overrides,
  }),
  expectedIds: SOURCE_IDS,
});

runWorkItemSourceContract({
  name: 'reference fake (incremental)',
  createAdapter: () =>
    createFakeWorkItemSource({
      systemName: 'Fake Source',
      ids: SOURCE_IDS,
      capabilities: { incremental: true },
    }),
  createContext: (overrides?: Partial<AdapterContext>) => ({
    ...createFakeContext({ systemName: 'Fake Source', kind: 'azure-devops-cloud' }),
    ...overrides,
  }),
  expectedIds: SOURCE_IDS,
});

function targetHarness(
  name: string,
  makeTarget: () => ReturnType<typeof createFakeWorkItemTarget>,
): void {
  let current = makeTarget();
  runWorkItemTargetContract({
    name,
    createAdapter: () => {
      current = makeTarget();
      return current;
    },
    createContext: (overrides?: Partial<AdapterContext>) => ({
      ...createFakeContext({ systemName: 'Fake Target', kind: 'jira' }),
      ...overrides,
    }),
    createItem: (overrides?: Partial<CanonicalWorkItem>) =>
      createFakeWorkItem('Fake Source', '1', overrides),
    mutatingRequestCount: () => current.mutatingRequestCount(),
  });
}

targetHarness('reference fake (full fidelity)', () =>
  createFakeWorkItemTarget({
    idPrefix: 'AIE-',
    capabilities: { comments: true, attachments: true, history: true },
  }),
);

targetHarness('reference fake (lossy: no comments)', () =>
  createFakeWorkItemTarget({ idPrefix: 'AIE-' }),
);

/**
 * The suite is only worth running if it fails on a broken adapter. vitest cannot
 * nest a suite run and capture its failures, so these assert the same invariants
 * directly against a fake built to violate them.
 */
describe('contract invariants have teeth', () => {
  it('detects a target that writes during a dry run', async () => {
    const broken = createFakeWorkItemTarget({ writesDuringDryRun: true });
    const ctx = createFakeContext({ dryRun: true });

    const outcome = await broken.upsert(ctx, createFakeWorkItem('Fake Source', '1'), undefined);

    // It still reports the right action, which is exactly why reporting alone is
    // not enough: the suite also counts writes.
    expect(outcome.action).toBe('would-create');
    expect(broken.mutatingRequestCount()).toBe(1);
  });

  it('a correct target writes nothing during a dry run', async () => {
    const good = createFakeWorkItemTarget();
    const ctx = createFakeContext({ dryRun: true });

    await good.upsert(ctx, createFakeWorkItem('Fake Source', '1'), undefined);

    expect(good.mutatingRequestCount()).toBe(0);
    expect(good.stored().size).toBe(0);
  });

  it('detects a non-idempotent re-upsert by counting writes', async () => {
    const target = createFakeWorkItemTarget();
    const ctx = createFakeContext();
    const item = createFakeWorkItem('Fake Source', '1');

    const created = await target.upsert(ctx, item, undefined);
    expect(target.mutatingRequestCount()).toBe(1);

    const again = await target.upsert(ctx, item, created.targetId);
    expect(again.action).toBe('unchanged');
    // The invariant: a no-change re-upsert must not issue a second write.
    expect(target.mutatingRequestCount()).toBe(1);

    const changed = await target.upsert(
      ctx,
      createFakeWorkItem('Fake Source', '1', { title: 'Changed' }),
      created.targetId,
    );
    expect(changed.action).toBe('updated');
    expect(target.mutatingRequestCount()).toBe(2);
  });

  it('surfaces dropped content as warnings when a capability is absent', async () => {
    const lossy = createFakeWorkItemTarget(); // comments: false
    const ctx = createFakeContext();
    const item = createFakeWorkItem('Fake Source', '1', {
      comments: [
        {
          sourceId: 'c1',
          author: { displayName: 'Alice', uniqueName: 'alice@example.mil' },
          createdAt: new Date('2026-01-01T00:00:00Z'),
          body: { format: 'html', value: '<p>hello</p>' },
        },
      ],
    });

    const outcome = await lossy.upsert(ctx, item, undefined);

    expect(outcome.warnings ?? []).toEqual(['dropped 1 comment(s): target cannot store them']);
  });

  it('a target that can store comments reports no warning', async () => {
    const full = createFakeWorkItemTarget({ capabilities: { comments: true } });
    const outcome = await full.upsert(
      createFakeContext(),
      createFakeWorkItem('Fake Source', '1', {
        comments: [
          {
            sourceId: 'c1',
            author: { displayName: 'Alice' },
            createdAt: new Date('2026-01-01T00:00:00Z'),
            body: { format: 'plain', value: 'hello' },
          },
        ],
      }),
      undefined,
    );
    expect(outcome.warnings).toBeUndefined();
  });

  it('a source without the incremental capability ignores `since`', async () => {
    const source = createFakeWorkItemSource({ ids: ['1', '2'] });
    expect(source.capabilities.incremental).toBe(false);

    const items: CanonicalWorkItem[] = [];
    for await (const item of source.extract(createFakeContext(), {
      since: new Date('2099-01-01T00:00:00Z'),
    })) {
      items.push(item);
    }
    // Returning a wrong subset would be worse than ignoring the option: the
    // orchestrator fails the run instead when --since needs a capability absent here.
    expect(items).toHaveLength(2);
  });
});
