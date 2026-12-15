import { describe, it, expect, vi } from 'vitest';
import type { IAdoClient } from '@clothed-stability/ado-client';
import type { Logger } from '@clothed-stability/utils';
import type { AdoWorkItem } from '@clothed-stability/ado-client';
import { WorkItemMigrator } from '../work-item-migrator.js';

function makeLogger(): Logger {
  return {
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
  } as unknown as Logger;
}

function makeItem(overrides: Partial<AdoWorkItem> = {}): AdoWorkItem {
  const { fields: fieldOverrides, ...rest } = overrides;
  const base = { id: 1, title: 'Item', type: 'Task', state: 'Active', ...rest };
  return {
    ...base,
    fields: {
      'System.Id': base.id,
      'System.Title': base.title,
      'System.WorkItemType': base.type,
      'System.State': base.state,
      ...fieldOverrides,
    },
  };
}

interface Clients {
  source: IAdoClient;
  target: IAdoClient;
  createWorkItem: ReturnType<typeof vi.fn>;
}

function makeClients(sourceItems: AdoWorkItem[]): Clients {
  const createWorkItem = vi
    .fn()
    .mockImplementation((_project: string, _type: string, fields: Record<string, unknown>) =>
      Promise.resolve(makeItem({ id: 9000, title: String(fields['System.Title']) })),
    );

  const source = {
    queryWorkItems: vi.fn().mockResolvedValue(sourceItems),
  } as unknown as IAdoClient;

  const target = { createWorkItem } as unknown as IAdoClient;

  return { source, target, createWorkItem };
}

function makeMigrator(clients: Clients, concurrency = 2): WorkItemMigrator {
  return new WorkItemMigrator(
    clients.source,
    'SourceProject',
    clients.target,
    'TargetProject',
    makeLogger(),
    concurrency,
  );
}

describe('WorkItemMigrator', () => {
  it('returns an empty result set when the source has no work items', async () => {
    const clients = makeClients([]);
    const results = await makeMigrator(clients).run(false);
    expect(results).toEqual([]);
    expect(clients.createWorkItem).not.toHaveBeenCalled();
  });

  it('creates one target work item per source item', async () => {
    const clients = makeClients([makeItem({ id: 1 }), makeItem({ id: 2 })]);
    const results = await makeMigrator(clients).run(false);

    expect(clients.createWorkItem).toHaveBeenCalledTimes(2);
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.status === 'completed')).toBe(true);
    expect(results.map((r) => r.sourceId).sort((a, b) => a - b)).toEqual([1, 2]);
  });

  it('writes no data on a dry run', async () => {
    const clients = makeClients([makeItem({ id: 1 })]);
    const results = await makeMigrator(clients).run(true);
    expect(clients.createWorkItem).not.toHaveBeenCalled();
    expect(results).toHaveLength(1);
  });

  it('records a failure without aborting the remaining items', async () => {
    const clients = makeClients([makeItem({ id: 1 }), makeItem({ id: 2 })]);
    clients.createWorkItem.mockRejectedValueOnce(new Error('rejected by target'));

    const results = await makeMigrator(clients, 1).run(false);

    expect(results).toHaveLength(2);
    expect(results.filter((r) => r.status === 'failed')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'completed')).toHaveLength(1);
    expect(results.find((r) => r.status === 'failed')?.error).toBe('rejected by target');
  });

  it('maps the supported fields onto ADO reference names', async () => {
    const clients = makeClients([
      makeItem({
        id: 1,
        state: 'Active',
        description: '<p>details</p>',
        tags: ['alpha', 'beta'],
        assignedTo: 'Alice',
      }),
    ]);
    await makeMigrator(clients).run(false);

    const fields = clients.createWorkItem.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(fields['System.Title']).toBe('Item');
    expect(fields['System.State']).toBe('Active');
    expect(fields['System.Description']).toBe('<p>details</p>');
    expect(fields['System.Tags']).toBe('alpha; beta');
    expect(fields['System.AssignedTo']).toBe('Alice');
  });

  it('rewrites only the leading project node of classification paths', async () => {
    const clients = makeClients([
      makeItem({
        id: 1,
        areaPath: 'SourceProject\\Team',
        iterationPath: 'SourceProject\\Sprint 1',
      }),
    ]);
    await makeMigrator(clients).run(false);

    const fields = clients.createWorkItem.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(fields['System.AreaPath']).toBe('TargetProject\\Team');
    expect(fields['System.IterationPath']).toBe('TargetProject\\Sprint 1');
  });

  it('does not rewrite a child node that repeats the project name', async () => {
    const clients = makeClients([
      makeItem({ id: 1, areaPath: 'SourceProject\\SourceProject-Platform' }),
    ]);
    await makeMigrator(clients).run(false);

    const fields = clients.createWorkItem.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(fields['System.AreaPath']).toBe('TargetProject\\SourceProject-Platform');
  });

  it('leaves a path alone when it does not start with the source project', async () => {
    const clients = makeClients([makeItem({ id: 1, areaPath: 'OtherProject\\Team' })]);
    await makeMigrator(clients).run(false);

    const fields = clients.createWorkItem.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(fields['System.AreaPath']).toBe('OtherProject\\Team');
  });
});
