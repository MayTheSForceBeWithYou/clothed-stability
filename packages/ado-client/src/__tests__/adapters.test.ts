import { describe, expect, it, vi } from 'vitest';
import {
  runWorkItemSourceContract,
  runWorkItemTargetContract,
} from '@clothed-stability/core/testing';
import { createFakeContext, createFakeWorkItem } from '@clothed-stability/core/testing';
import type { AdapterContext, CanonicalWorkItem } from '@clothed-stability/core';
import type { AdoWorkItem } from '../work-item.js';
import type { IAdoClient } from '../types.js';
import { createAdoWorkItemSource } from '../adapters/work-item-source.js';
import { createAdoWorkItemTarget } from '../adapters/work-item-target.js';
import { toAdoFields, toCanonicalUser, toCanonicalWorkItem } from '../adapters/mapping.js';

/**
 * The Azure DevOps adapters against the shared contract suites, plus the
 * ADO-specific mapping behaviour the contracts cannot express.
 */

const SOURCE_IDS = ['1', '2', '3'] as const;

function adoItem(id: number, fields: Record<string, unknown> = {}): AdoWorkItem {
  // The raw bag is an open record: ADO returns far more fields than any fixture
  // names, and the whole point of `fields` is to carry them.
  const base: Record<string, unknown> = {
    'System.Id': id,
    'System.Title': `Item ${String(id)}`,
    'System.WorkItemType': 'Task',
    'System.State': 'Active',
    ...fields,
  };
  const text = (key: string): string | undefined => {
    const value = base[key];
    return typeof value === 'string' ? value : undefined;
  };
  const areaPath = text('System.AreaPath');
  const iterationPath = text('System.IterationPath');
  const description = text('System.Description');

  return {
    id,
    title: text('System.Title') ?? '',
    type: text('System.WorkItemType') ?? '',
    state: text('System.State') ?? '',
    ...(areaPath !== undefined ? { areaPath } : {}),
    ...(iterationPath !== undefined ? { iterationPath } : {}),
    ...(description !== undefined ? { description } : {}),
    fields: base,
  };
}

interface FakeClient {
  readonly client: IAdoClient;
  readonly createWorkItem: ReturnType<typeof vi.fn>;
  readonly updateWorkItem: ReturnType<typeof vi.fn>;
  readonly getWorkItemsByIds: ReturnType<typeof vi.fn>;
  readonly queryWorkItems: ReturnType<typeof vi.fn>;
  readonly queryWorkItemIdsAfter: ReturnType<typeof vi.fn>;
  readonly getWorkItemComments: ReturnType<typeof vi.fn>;
  writes(): number;
}

function fakeClient(items: readonly AdoWorkItem[] = []): FakeClient {
  let writes = 0;
  const store = new Map<number, AdoWorkItem>();
  let nextId = 9000;

  // Writes are stored so a re-read sees them; without that, "unchanged" could
  // never be observed and the idempotency contract would pass vacuously.
  const createWorkItem = vi.fn(
    (_project: string, _type: string, fields: Record<string, unknown>) => {
      writes += 1;
      const id = nextId++;
      const created = adoItem(id, fields);
      store.set(id, created);
      return Promise.resolve(created);
    },
  );

  const updateWorkItem = vi.fn((_project: string, id: number, fields: Record<string, unknown>) => {
    writes += 1;
    const updated = adoItem(id, { ...store.get(id)?.fields, ...fields });
    store.set(id, updated);
    return Promise.resolve(updated);
  });

  const getWorkItem = vi.fn((_p: string, id: number) =>
    Promise.resolve(store.get(id) ?? adoItem(id)),
  );
  const getWorkItemsByIds = vi.fn((_p: string, ids: number[]) =>
    Promise.resolve(items.filter((i) => ids.includes(i.id))),
  );
  const queryWorkItems = vi.fn(() => Promise.resolve([...items]));
  const queryWorkItemIdsAfter = vi.fn((_p: string, afterId: number, top: number) =>
    Promise.resolve(
      items
        .map((i) => i.id)
        .filter((id) => id > afterId)
        .slice(0, top),
    ),
  );

  const getWorkItemComments = vi.fn((_p: string, id: number) =>
    Promise.resolve([
      {
        id: id * 10,
        text: `<p>comment on ${String(id)}</p>`,
        createdBy: { displayName: 'Alice', uniqueName: 'alice@example.mil' },
        createdDate: '2026-01-01T00:00:00Z',
      },
    ]),
  );

  const client = {
    validateConnection: vi.fn(() => Promise.resolve()),
    getWorkItemComments,
    listProjects: vi.fn(() => Promise.resolve([])),
    getWorkItem,
    getWorkItemsByIds,
    listWorkItemTypes: vi.fn(() => Promise.resolve([])),
    queryWorkItems,
    queryWorkItemIdsAfter,
    createWorkItem,
    updateWorkItem,
  } as unknown as IAdoClient;

  return {
    client,
    createWorkItem,
    updateWorkItem,
    getWorkItemsByIds,
    queryWorkItems,
    queryWorkItemIdsAfter,
    getWorkItemComments,
    writes: () => writes,
  };
}

function adoContext(
  systemName: string,
  project: string,
  overrides?: Partial<AdapterContext>,
): AdapterContext {
  const base = createFakeContext({ systemName, kind: 'azure-devops-cloud' });
  return {
    ...base,
    connection: { ...base.connection, settings: { project } },
    ...overrides,
  };
}

const FIXTURE_ITEMS = [adoItem(1), adoItem(2), adoItem(3)];

runWorkItemSourceContract({
  name: 'azure-devops-cloud',
  createAdapter: () => {
    const fake = fakeClient(FIXTURE_ITEMS);
    return createAdoWorkItemSource({ clientFactory: () => fake.client });
  },
  createContext: (overrides?: Partial<AdapterContext>) =>
    adoContext('Azure DevOps Cloud', 'AIE', overrides),
  expectedIds: SOURCE_IDS,
});

let currentTargetClient = fakeClient();

runWorkItemTargetContract({
  name: 'azure-devops-cloud',
  createAdapter: () => {
    currentTargetClient = fakeClient();
    return createAdoWorkItemTarget({ clientFactory: () => currentTargetClient.client });
  },
  createContext: (overrides?: Partial<AdapterContext>) =>
    adoContext('Azure DevOps Target', 'TargetProject', overrides),
  createItem: (overrides?: Partial<CanonicalWorkItem>) =>
    createFakeWorkItem('Azure DevOps Cloud', '1', overrides),
  mutatingRequestCount: () => currentTargetClient.writes(),
});

describe('source preflight reads one work item id', () => {
  it('passes with no warning when the project has work items', async () => {
    const source = createAdoWorkItemSource({
      clientFactory: () => fakeClient(FIXTURE_ITEMS).client,
    });
    const report = await source.preflight(adoContext('Azure DevOps Cloud', 'AIE'));
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([]);
  });

  // Reaching the organisation does not prove the project exists or is readable.
  it('fails, naming the project, when connected but the work items cannot be read', async () => {
    const fake = fakeClient(FIXTURE_ITEMS);
    fake.queryWorkItemIdsAfter.mockRejectedValue(new Error('status 404 during POST /wiql'));
    const source = createAdoWorkItemSource({ clientFactory: () => fake.client });
    const report = await source.preflight(adoContext('Azure DevOps Cloud', 'NoSuchProject'));
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toContain('cannot read work items from project');
    expect(report.problems.join(' ')).toContain('NoSuchProject');
  });

  it('warns, without failing, when the project is readable but empty', async () => {
    const source = createAdoWorkItemSource({ clientFactory: () => fakeClient([]).client });
    const report = await source.preflight(adoContext('Azure DevOps Cloud', 'AIE'));
    expect(report.ok).toBe(true);
    expect(report.warnings.join(' ')).toContain('returned no work items');
  });
});

describe('chunked enumeration (L14)', () => {
  it('walks the id space in chunks rather than one project-wide query', async () => {
    const many = Array.from({ length: 7 }, (_, i) => adoItem(i + 1));
    const fake = fakeClient(many);
    const source = createAdoWorkItemSource({ clientFactory: () => fake.client, chunkSize: 3 });

    const yielded: string[] = [];
    for await (const item of source.extract(adoContext('S', 'AIE'), {})) {
      yielded.push(item.ref.id);
    }

    expect(yielded).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    // 7 items at 3 per chunk: three full-ish pages then a short one that ends it.
    expect(fake.queryWorkItemIdsAfter).toHaveBeenCalledTimes(3);
    expect(fake.queryWorkItems).not.toHaveBeenCalled();
  });

  it('advances past the highest id of each chunk', async () => {
    const fake = fakeClient([adoItem(5), adoItem(11), adoItem(40)]);
    const source = createAdoWorkItemSource({ clientFactory: () => fake.client, chunkSize: 2 });

    let drained = 0;
    for await (const item of source.extract(adoContext('S', 'AIE'), {})) {
      drained += item.ref.id.length > 0 ? 1 : 0;
    }
    expect(drained).toBe(3);

    const calls = fake.queryWorkItemIdsAfter.mock.calls as [string, number, number][];
    expect(calls.map((c) => c[1])).toEqual([0, 11]);
  });

  it('stops immediately when the project is empty', async () => {
    const fake = fakeClient([]);
    const source = createAdoWorkItemSource({ clientFactory: () => fake.client });

    const items: CanonicalWorkItem[] = [];
    for await (const item of source.extract(adoContext('S', 'AIE'), {})) {
      items.push(item);
    }

    expect(items).toEqual([]);
    expect(fake.getWorkItemsByIds).not.toHaveBeenCalled();
  });

  it('fetches a targeted id list in batches without enumerating', async () => {
    const fake = fakeClient(FIXTURE_ITEMS);
    const source = createAdoWorkItemSource({ clientFactory: () => fake.client, chunkSize: 2 });

    const items: string[] = [];
    for await (const item of source.extract(adoContext('S', 'AIE'), { ids: ['1', '3'] })) {
      items.push(item.ref.id);
    }

    expect(items).toEqual(['1', '3']);
    expect(fake.queryWorkItemIdsAfter).not.toHaveBeenCalled();
  });
});

describe('comment extraction', () => {
  // 120,587 comments across 64,455 items: fetching unconditionally would add one
  // request per item, most of them returning nothing.
  it('skips the comments request when System.CommentCount is 0', async () => {
    const fake = fakeClient([adoItem(1)]);
    const source = createAdoWorkItemSource({ clientFactory: () => fake.client });

    for await (const item of source.extract(adoContext('S', 'AIE'), {})) {
      expect(item.comments).toEqual([]);
    }
    expect(fake.getWorkItemComments).not.toHaveBeenCalled();
  });

  it('fetches comments when the item reports having some', async () => {
    const fake = fakeClient([adoItem(1, { 'System.CommentCount': 2 })]);
    const source = createAdoWorkItemSource({ clientFactory: () => fake.client });

    const collected: string[] = [];
    for await (const item of source.extract(adoContext('S', 'AIE'), {})) {
      collected.push(...item.comments.map((c) => c.body.value));
    }

    expect(fake.getWorkItemComments).toHaveBeenCalledTimes(1);
    expect(collected).toEqual(['<p>comment on 1</p>']);
  });
});

describe('relation extraction', () => {
  // Relations arrive with the work item because every read uses $expand=all.
  it('extracts links and attachments without any extra request', async () => {
    const item: AdoWorkItem = {
      ...adoItem(1),
      relations: [
        {
          rel: 'System.LinkTypes.Hierarchy-Reverse',
          url: 'https://dev.azure.com/org/_apis/wit/workItems/99',
        },
        {
          rel: 'AttachedFile',
          url: 'https://dev.azure.com/org/_apis/wit/attachments/g',
          attributes: { name: 'spec.pdf', resourceSize: 1024 },
        },
        {
          rel: 'ArtifactLink',
          url: 'vstfs:///Git/Commit/abc',
          attributes: { name: 'Fixed in Commit' },
        },
      ],
    };

    const fake = fakeClient([item]);
    const source = createAdoWorkItemSource({ clientFactory: () => fake.client });

    const [canonical] = await (async (): Promise<CanonicalWorkItem[]> => {
      const out: CanonicalWorkItem[] = [];
      for await (const c of source.extract(adoContext('S', 'AIE'), {})) out.push(c);
      return out;
    })();

    expect(canonical?.parent?.id).toBe('99');
    expect(canonical?.attachments.map((a) => a.name)).toEqual(['spec.pdf']);
    expect(canonical?.links.map((l) => l.kind)).toEqual(['parent', 'commit']);
    // getWorkItemsByIds is the only read; relations came along with it.
    expect(fake.getWorkItemComments).not.toHaveBeenCalled();
  });

  it('declares the capabilities it now actually has', () => {
    const source = createAdoWorkItemSource();
    expect(source.capabilities.links).toBe(true);
    expect(source.capabilities.attachments).toBe(true);
    expect(source.capabilities.comments).toBe(true);
    expect(source.capabilities.hierarchy).toBe(true);
    // Still not claimed: no target can recreate a changelog.
    expect(source.capabilities.history).toBe(false);
  });
});

describe('identity mapping (L12)', () => {
  it('keeps uniqueName, which is the only usable cross-system key', () => {
    const user = toCanonicalUser({
      displayName: 'Alice Example',
      uniqueName: 'alice@example.mil',
      id: 'desc-1',
    });
    expect(user).toEqual({
      displayName: 'Alice Example',
      uniqueName: 'alice@example.mil',
      email: 'alice@example.mil',
      sourceId: 'desc-1',
    });
  });

  it('falls back to a bare display-name string', () => {
    expect(toCanonicalUser('Alice')).toEqual({ displayName: 'Alice' });
  });

  it('is undefined for an absent identity', () => {
    expect(toCanonicalUser(undefined)).toBeUndefined();
    expect(toCanonicalUser(null)).toBeUndefined();
    expect(toCanonicalUser('')).toBeUndefined();
  });

  it('writes uniqueName back, because ADO resolves identities by it', () => {
    const item = createFakeWorkItem('src', '1', {
      assignedTo: { displayName: 'Alice Example', uniqueName: 'alice@example.mil' },
    });
    expect(toAdoFields(item, 'P')['System.AssignedTo']).toBe('alice@example.mil');
  });

  it('writes the display name when that is all there is, as before', () => {
    const item = createFakeWorkItem('src', '1', { assignedTo: { displayName: 'Alice' } });
    expect(toAdoFields(item, 'P')['System.AssignedTo']).toBe('Alice');
  });
});

describe('classification paths', () => {
  it('splits an ADO path into root-first segments', () => {
    const canonical = toCanonicalWorkItem(
      adoItem(1, { 'System.AreaPath': 'AIE\\Shared Services\\Data' }),
      { systemName: 'S' },
    );
    expect(canonical.areaPath).toEqual(['AIE', 'Shared Services', 'Data']);
  });

  it('rewrites only the leading project node', () => {
    const item = createFakeWorkItem('src', '1', { areaPath: ['AIE', 'AIE-Platform'] });
    expect(toAdoFields(item, 'TargetProject')['System.AreaPath']).toBe(
      'TargetProject\\AIE-Platform',
    );
  });

  it('round-trips a single-segment path to the target project', () => {
    const item = createFakeWorkItem('src', '1', { areaPath: ['AIE'] });
    expect(toAdoFields(item, 'TargetProject')['System.AreaPath']).toBe('TargetProject');
  });
});

describe('canonical mapping', () => {
  it('declares description as HTML rather than leaving the format to a guess', () => {
    const canonical = toCanonicalWorkItem(adoItem(1, { 'System.Description': '<p>details</p>' }), {
      systemName: 'S',
    });
    expect(canonical.description).toEqual({ format: 'html', value: '<p>details</p>' });
  });

  it('stringifies the numeric ADO id', () => {
    const canonical = toCanonicalWorkItem(adoItem(42), { systemName: 'S' });
    expect(canonical.ref.id).toBe('42');
    expect(canonical.ref.system).toBe('S');
    expect(canonical.ref.domain).toBe('workItems');
  });

  it('preserves unmapped fields in extensions rather than dropping them', () => {
    const canonical = toCanonicalWorkItem(
      adoItem(1, { 'Custom.ContractLineItem': 'CLIN-0003', 'Custom.Workaround': null }),
      { systemName: 'S' },
    );
    expect(canonical.extensions?.['Custom.ContractLineItem']).toBe('CLIN-0003');
    // A null field carries no information; it is not an "extension".
    expect(canonical.extensions).not.toHaveProperty('Custom.Workaround');
  });

  it('does not duplicate consumed fields into extensions', () => {
    const canonical = toCanonicalWorkItem(adoItem(1), { systemName: 'S' });
    expect(canonical.extensions).toBeUndefined();
  });

  it('builds a navigable source URL when the org and project are known', () => {
    const canonical = toCanonicalWorkItem(adoItem(7), {
      systemName: 'S',
      baseUrl: 'https://dev.azure.com/gps-aie-devops/',
      project: 'AIE',
    });
    expect(canonical.ref.url).toBe('https://dev.azure.com/gps-aie-devops/AIE/_workitems/edit/7');
  });

  it('parses ADO timestamps', () => {
    const canonical = toCanonicalWorkItem(
      adoItem(1, { 'System.CreatedDate': '2026-01-02T03:04:05Z' }),
      { systemName: 'S' },
    );
    expect(canonical.createdAt?.toISOString()).toBe('2026-01-02T03:04:05.000Z');
  });

  it('ignores an unparseable timestamp instead of producing an Invalid Date', () => {
    const canonical = toCanonicalWorkItem(adoItem(1, { 'System.CreatedDate': 'never' }), {
      systemName: 'S',
    });
    expect(canonical.createdAt).toBeUndefined();
  });
});

describe('target upsert', () => {
  it('rejects a non-numeric existing target id with an actionable message', async () => {
    const fake = fakeClient();
    const target = createAdoWorkItemTarget({ clientFactory: () => fake.client });

    await expect(
      target.upsert(adoContext('T', 'P'), createFakeWorkItem('src', '1'), 'AIE-123'),
    ).rejects.toThrow(/is not a work item id/);
  });

  it('reports content it cannot yet write as warnings', async () => {
    const fake = fakeClient();
    const target = createAdoWorkItemTarget({ clientFactory: () => fake.client });

    const outcome = await target.upsert(
      adoContext('T', 'P'),
      createFakeWorkItem('src', '1', {
        comments: [
          {
            sourceId: 'c1',
            author: { displayName: 'A' },
            createdAt: new Date('2026-01-01T00:00:00Z'),
            body: { format: 'html', value: '<p>x</p>' },
          },
        ],
      }),
      undefined,
    );

    expect(outcome.warnings).toEqual(['dropped 1 comment(s): not yet implemented']);
  });
});
