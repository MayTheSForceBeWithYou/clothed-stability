/* eslint-disable @typescript-eslint/no-deprecated --
 * This file deliberately exercises WorkItemMigrator alongside the orchestrator
 * to prove they behave identically. Both go away together when the migrator is
 * deleted.
 */
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@clothed-stability/core';
import type { NormalizedConfig } from '@clothed-stability/core';
import { createAdoWorkItemSource, createAdoWorkItemTarget } from '@clothed-stability/ado-client';
import type { AdoWorkItem, IAdoClient } from '@clothed-stability/ado-client';
import { buildRegistry } from '@clothed-stability/core';
import { createLogger } from '@clothed-stability/utils';
import type { Logger } from '@clothed-stability/utils';
import { WorkItemMigrator } from '../work-item-migrator.js';
import { MigrationAbortedError, runMigration } from '../orchestrator.js';

/**
 * Phase 3 exit criteria.
 *
 * 1. A v1 config produces byte-comparable per-item outcomes to the previous
 *    `WorkItemMigrator`. Proven by running both against the same fake client and
 *    comparing the captured writes field for field, rather than by inspection.
 * 2. A dry run issues zero mutating requests, proven through the write-guard
 *    `fetchFn` rather than by trusting the adapter.
 */

const V1_CONFIG = {
  source: {
    organizationUrl: 'https://dev.azure.com/source-org',
    project: 'SourceProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
  },
  target: {
    organizationUrl: 'https://dev.azure.com/target-org',
    project: 'TargetProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_TARGET_PAT' },
  },
  execution: { dryRun: false, logLevel: 'fatal' as const, concurrency: 1 },
};

function adoItem(id: number, fields: Record<string, unknown> = {}): AdoWorkItem {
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
  const tagsRaw = text('System.Tags');

  const identity = base['System.AssignedTo'];
  const assignedTo =
    typeof identity === 'object' && identity !== null
      ? (identity as { displayName?: string }).displayName
      : typeof identity === 'string'
        ? identity
        : undefined;

  return {
    id,
    title: text('System.Title') ?? '',
    type: text('System.WorkItemType') ?? '',
    state: text('System.State') ?? '',
    ...(areaPath !== undefined ? { areaPath } : {}),
    ...(iterationPath !== undefined ? { iterationPath } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(assignedTo !== undefined ? { assignedTo } : {}),
    ...(tagsRaw !== undefined
      ? {
          tags: tagsRaw
            .split(';')
            .map((t) => t.trim())
            .filter(Boolean),
        }
      : {}),
    fields: base,
  };
}

interface Captured {
  readonly client: IAdoClient;
  readonly creates: { project: string; type: string; fields: Record<string, unknown> }[];
}

function capturingClient(items: readonly AdoWorkItem[]): Captured {
  const creates: Captured['creates'] = [];
  let nextId = 9000;

  const client = {
    validateConnection: vi.fn(() => Promise.resolve()),
    listProjects: vi.fn(() => Promise.resolve([])),
    getWorkItem: vi.fn((_p: string, id: number) => Promise.resolve(adoItem(id))),
    getWorkItemsByIds: vi.fn((_p: string, ids: number[]) =>
      Promise.resolve(items.filter((i) => ids.includes(i.id))),
    ),
    listWorkItemTypes: vi.fn(() => Promise.resolve([])),
    queryWorkItems: vi.fn(() => Promise.resolve([...items])),
    queryWorkItemIdsAfter: vi.fn((_p: string, afterId: number, top: number) =>
      Promise.resolve(
        items
          .map((i) => i.id)
          .filter((id) => id > afterId)
          .slice(0, top),
      ),
    ),
    createWorkItem: vi.fn((project: string, type: string, fields: Record<string, unknown>) => {
      creates.push({ project, type, fields });
      return Promise.resolve(adoItem(nextId++));
    }),
    updateWorkItem: vi.fn((_p: string, id: number) => Promise.resolve(adoItem(id))),
  } as unknown as IAdoClient;

  return { client, creates };
}

function quietLogger(): Logger {
  return createLogger({ name: 'test', level: 'fatal' });
}

function v1Config(): NormalizedConfig {
  return parseConfig(V1_CONFIG).config;
}

function credentials(config: NormalizedConfig): Map<string, string> {
  return new Map([...config.systems.keys()].map((name) => [name, 'fake-token']));
}

interface RunOptions {
  readonly dryRun?: boolean;
  readonly fetchFn?: typeof fetch;
  readonly domains?: readonly string[];
  readonly config?: NormalizedConfig;
}

async function runOrchestrator(
  sourceClient: IAdoClient,
  targetClient: IAdoClient,
  options: RunOptions = {},
): ReturnType<typeof runMigration> {
  const config = options.config ?? v1Config();
  return runMigration({
    config,
    configPath: 'test-config.json',
    registry: buildRegistry([]),
    credentials: credentials(config),
    logger: quietLogger(),
    ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
    ...(options.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
    ...(options.domains !== undefined ? { domains: options.domains } : {}),
    createAdapters: () => ({
      source: createAdoWorkItemSource({ clientFactory: () => sourceClient }),
      target: createAdoWorkItemTarget({ clientFactory: () => targetClient }),
    }),
  });
}

const FIXTURE = [
  adoItem(1, {
    'System.Title': 'Fix login bug',
    'System.WorkItemType': 'Bug',
    'System.State': 'Active',
    'System.Description': '<p>details</p>',
    'System.Tags': 'auth; high-priority',
    'System.AssignedTo': { displayName: 'Alice' },
    'System.AreaPath': 'SourceProject\\Team',
    'System.IterationPath': 'SourceProject\\Sprint 1',
  }),
  adoItem(2, { 'System.Title': 'Implement profile page', 'System.WorkItemType': 'User Story' }),
  adoItem(3, { 'System.Title': 'Write tests', 'System.State': 'New' }),
];

describe('parity with WorkItemMigrator (exit criterion)', () => {
  it('writes exactly the same fields, for the same items, in the same order', async () => {
    const legacyTarget = capturingClient([]);
    const legacySource = capturingClient(FIXTURE);
    await new WorkItemMigrator(
      legacySource.client,
      'SourceProject',
      legacyTarget.client,
      'TargetProject',
      quietLogger(),
      1,
    ).run(false);

    const newTarget = capturingClient([]);
    const newSource = capturingClient(FIXTURE);
    await runOrchestrator(newSource.client, newTarget.client);

    expect(newTarget.creates).toHaveLength(legacyTarget.creates.length);
    expect(newTarget.creates).toEqual(legacyTarget.creates);
  });

  it('writes one item per source item', async () => {
    const target = capturingClient([]);
    await runOrchestrator(capturingClient(FIXTURE).client, target.client);
    expect(target.creates).toHaveLength(FIXTURE.length);
  });

  it('reports created for every item, replacing the old `completed`', async () => {
    const report = await runOrchestrator(
      capturingClient(FIXTURE).client,
      capturingClient([]).client,
    );
    const [domain] = report.domains;
    expect(domain?.counts.created).toBe(3);
    expect(domain?.counts.failed).toBe(0);
    expect(domain?.items.map((i) => i.sourceId)).toEqual(['1', '2', '3']);
  });

  it('isolates a per-item failure and keeps going', async () => {
    const target = capturingClient([]);
    (target.client.createWorkItem as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => Promise.reject(new Error('rejected by target')),
    );

    const report = await runOrchestrator(capturingClient(FIXTURE).client, target.client);
    const [domain] = report.domains;

    expect(domain?.counts.failed).toBe(1);
    expect(domain?.counts.created).toBe(2);
    expect(domain?.items.find((i) => i.status === 'failed')?.error).toBe('rejected by target');
  });

  it('rewrites only the leading project node of classification paths', async () => {
    const target = capturingClient([]);
    await runOrchestrator(capturingClient(FIXTURE).client, target.client);

    const first = target.creates[0];
    expect(first?.fields['System.AreaPath']).toBe('TargetProject\\Team');
    expect(first?.fields['System.IterationPath']).toBe('TargetProject\\Sprint 1');
  });

  it('does not rewrite a child node that repeats the project name', async () => {
    const items = [adoItem(1, { 'System.AreaPath': 'SourceProject\\SourceProject-Platform' })];
    const target = capturingClient([]);
    await runOrchestrator(capturingClient(items).client, target.client);

    expect(target.creates[0]?.fields['System.AreaPath']).toBe(
      'TargetProject\\SourceProject-Platform',
    );
  });
});

describe('dry run (exit criterion)', () => {
  it('issues zero mutating requests, enforced by the write guard', async () => {
    const seen: string[] = [];
    // The base fetch records every method the orchestrator lets through. The
    // guard should reject writes before they ever reach it.
    const recordingFetch = vi.fn((_input: unknown, init?: { method?: string }) => {
      seen.push((init?.method ?? 'GET').toUpperCase());
      return Promise.resolve(new Response('{}', { status: 200 }));
    }) as unknown as typeof fetch;

    const target = capturingClient([]);
    const report = await runOrchestrator(capturingClient(FIXTURE).client, target.client, {
      dryRun: true,
      fetchFn: recordingFetch,
    });

    expect(target.creates).toHaveLength(0);
    expect(seen.filter((m) => m !== 'GET' && m !== 'HEAD')).toEqual([]);
    expect(report.dryRun).toBe(true);
  });

  it('reports would-create and never created', async () => {
    const report = await runOrchestrator(
      capturingClient(FIXTURE).client,
      capturingClient([]).client,
      { dryRun: true },
    );
    const [domain] = report.domains;

    expect(domain?.counts['would-create']).toBe(3);
    expect(domain?.counts.created).toBe(0);
    expect(domain?.counts.skipped).toBe(0);
  });

  // The ambiguity this phase removes: dry-run items used to come back `skipped`.
  it('does not conflate a preview with a skip', async () => {
    const report = await runOrchestrator(
      capturingClient(FIXTURE).client,
      capturingClient([]).client,
      { dryRun: true },
    );
    for (const item of report.domains[0]?.items ?? []) {
      expect(item.status).toBe('would-create');
      expect(item.skipReason).toBeUndefined();
    }
  });
});

describe('orchestration', () => {
  it('writes a report naming the config version and both systems', async () => {
    const report = await runOrchestrator(
      capturingClient(FIXTURE).client,
      capturingClient([]).client,
    );

    expect(report.configVersion).toBe(1);
    expect(report.systems.map((s) => s.name).sort()).toEqual([
      'Azure DevOps (source)',
      'Azure DevOps (target)',
    ]);
    // Only the credential's source is recorded, never its value.
    expect(report.systems.map((s) => s.authSource)).toEqual(
      expect.arrayContaining(['env:ADO_SOURCE_PAT', 'env:ADO_TARGET_PAT']),
    );
    expect(JSON.stringify(report)).not.toContain('fake-token');
  });

  it('summarises across domains', async () => {
    const report = await runOrchestrator(
      capturingClient(FIXTURE).client,
      capturingClient([]).client,
    );
    expect(report.summary.totalItems).toBe(3);
    expect(report.summary.domainsRun).toBe(1);
    expect(report.summary.failed).toBe(0);
  });

  it('rejects a domain selection that matches nothing', async () => {
    await expect(
      runOrchestrator(capturingClient(FIXTURE).client, capturingClient([]).client, {
        domains: ['wiki'],
      }),
    ).rejects.toThrow(MigrationAbortedError);
  });

  it('aborts before any write when preflight fails', async () => {
    const source = capturingClient(FIXTURE);
    (source.client.validateConnection as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      () => Promise.reject(new Error('401 Unauthorized')),
    );
    const target = capturingClient([]);

    await expect(runOrchestrator(source.client, target.client)).rejects.toThrow(
      /Preflight failed for domain "workItems"/,
    );
    expect(target.creates).toHaveLength(0);
  });

  it('aborts when --since is requested but the source is not incremental', async () => {
    const config = v1Config();
    await expect(
      runMigration({
        config,
        configPath: 'test-config.json',
        registry: buildRegistry([]),
        credentials: credentials(config),
        logger: quietLogger(),
        since: new Date('2026-01-01T00:00:00Z'),
        createAdapters: () => ({
          source: createAdoWorkItemSource({
            clientFactory: () => capturingClient(FIXTURE).client,
          }),
          target: createAdoWorkItemTarget({ clientFactory: () => capturingClient([]).client }),
        }),
      }),
    ).rejects.toThrow(/does not support incremental extraction/);
  });
});
