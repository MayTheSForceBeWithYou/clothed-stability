import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MigrationJournal, parseConfig } from '@clothed-stability/core';
import type {
  AdapterContext,
  CanonicalAttachment,
  LinkPassEntry,
  LinkPassResult,
  NormalizedConfig,
  PreflightReport,
  SourceAdapter,
  TargetAdapter,
  TargetIdResolver,
  UpsertOutcome,
} from '@clothed-stability/core';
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
  readonly createWorkItem: ReturnType<typeof vi.fn>;
  readonly getWorkItem: ReturnType<typeof vi.fn>;
}

function capturingClient(items: readonly AdoWorkItem[]): Captured {
  const creates: Captured['creates'] = [];
  let nextId = 9000;

  const getWorkItem = vi.fn((_p: string, id: number) => Promise.resolve(adoItem(id)));
  const createWorkItem = vi.fn((project: string, type: string, fields: Record<string, unknown>) => {
    creates.push({ project, type, fields });
    return Promise.resolve(adoItem(nextId++));
  });

  const client = {
    validateConnection: vi.fn(() => Promise.resolve()),
    listProjects: vi.fn(() => Promise.resolve([])),
    getWorkItem,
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
    createWorkItem,
    updateWorkItem: vi.fn((_p: string, id: number) => Promise.resolve(adoItem(id))),
  } as unknown as IAdoClient;

  return { client, creates, createWorkItem, getWorkItem };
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
  /** Reuse a journal across runs, to exercise idempotency and resume. */
  readonly journal?: MigrationJournal;
}

let journalDir: string;

/** A fresh journal per test: the default path would leak state between them. */
function freshJournal(name = 'journal.jsonl'): MigrationJournal {
  const journal = new MigrationJournal(join(journalDir, name));
  journal.load();
  return journal;
}

beforeEach(() => {
  journalDir = mkdtempSync(join(tmpdir(), 'orchestrator-journal-'));
});

afterEach(() => {
  rmSync(journalDir, { recursive: true, force: true });
});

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
    journal: options.journal ?? freshJournal(),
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
        journal: freshJournal(),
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

describe('idempotency (exit criterion)', () => {
  // The defect this phase exists to close: a second run used to duplicate
  // every work item in the project.
  it('running twice against the same source creates nothing the second time', async () => {
    const journal = freshJournal();

    const firstTarget = capturingClient([]);
    const first = await runOrchestrator(capturingClient(FIXTURE).client, firstTarget.client, {
      journal,
    });
    expect(firstTarget.creates).toHaveLength(3);
    expect(first.domains[0]?.counts.created).toBe(3);

    const secondTarget = capturingClient([]);
    const second = await runOrchestrator(capturingClient(FIXTURE).client, secondTarget.client, {
      journal,
    });

    expect(secondTarget.creates).toHaveLength(0);
    expect(second.domains[0]?.counts.unchanged).toBe(3);
    expect(second.domains[0]?.counts.created).toBe(0);
  });

  it('short-circuits without calling the target at all', async () => {
    const journal = freshJournal();
    await runOrchestrator(capturingClient(FIXTURE).client, capturingClient([]).client, {
      journal,
    });

    const target = capturingClient([]);
    await runOrchestrator(capturingClient(FIXTURE).client, target.client, { journal });

    // Not merely "no writes": no upsert reaches the adapter, so no read either.
    expect(target.createWorkItem).not.toHaveBeenCalled();
    expect(target.getWorkItem).not.toHaveBeenCalled();
  });

  it('survives a reload: the mapping is on disk, not in memory', async () => {
    const path = join(journalDir, 'reload.jsonl');
    const a = new MigrationJournal(path);
    a.load();
    await runOrchestrator(capturingClient(FIXTURE).client, capturingClient([]).client, {
      journal: a,
    });

    const b = new MigrationJournal(path);
    b.load();
    const target = capturingClient([]);
    const report = await runOrchestrator(capturingClient(FIXTURE).client, target.client, {
      journal: b,
    });

    expect(target.creates).toHaveLength(0);
    expect(report.domains[0]?.counts.unchanged).toBe(3);
  });

  it('updates rather than creates when the source content changed', async () => {
    const journal = freshJournal();
    await runOrchestrator(capturingClient(FIXTURE).client, capturingClient([]).client, {
      journal,
    });

    const changed = [
      adoItem(1, { 'System.Title': 'Fix login bug (revised)', 'System.WorkItemType': 'Bug' }),
      ...FIXTURE.slice(1),
    ];
    const target = capturingClient([]);
    const report = await runOrchestrator(capturingClient(changed).client, target.client, {
      journal,
    });

    expect(report.domains[0]?.counts.updated).toBe(1);
    expect(report.domains[0]?.counts.unchanged).toBe(2);
    expect(target.creates).toHaveLength(0);
  });

  it('records the target id so the mapping is usable', async () => {
    const journal = freshJournal();
    await runOrchestrator(capturingClient(FIXTURE).client, capturingClient([]).client, {
      journal,
    });

    const record = journal.get({
      sourceSystem: 'Azure DevOps (source)',
      domain: 'workItems',
      sourceId: '1',
    });
    expect(record?.targetSystem).toBe('Azure DevOps (target)');
    expect(record?.targetId).toBe('9000');
    expect(record?.status).toBe('created');
  });

  // A dry run writing the journal would be a write, and would make the next
  // live run skip everything it only previewed.
  it('a dry run records nothing in the journal', async () => {
    const journal = freshJournal();
    await runOrchestrator(capturingClient(FIXTURE).client, capturingClient([]).client, {
      journal,
      dryRun: true,
    });
    expect(journal.all()).toEqual([]);

    const target = capturingClient([]);
    await runOrchestrator(capturingClient(FIXTURE).client, target.client, { journal });
    expect(target.creates).toHaveLength(3);
  });

  it('reports would-update in a dry run for an already-migrated item', async () => {
    const journal = freshJournal();
    await runOrchestrator(capturingClient(FIXTURE).client, capturingClient([]).client, {
      journal,
    });

    const changed = [adoItem(1, { 'System.Title': 'Revised' }), ...FIXTURE.slice(1)];
    const report = await runOrchestrator(
      capturingClient(changed).client,
      capturingClient([]).client,
      { journal, dryRun: true },
    );

    expect(report.domains[0]?.counts['would-update']).toBe(1);
    expect(report.domains[0]?.counts.unchanged).toBe(2);
  });
});

describe('resume (exit criterion)', () => {
  it('an interrupted run resumes without duplicating what it already wrote', async () => {
    const path = join(journalDir, 'resume.jsonl');
    const journal = new MigrationJournal(path);
    journal.load();

    // Interrupt after the second item: the third never gets written.
    const partialTarget = capturingClient([]);
    let created = 0;
    partialTarget.createWorkItem.mockImplementation(
      (_p: string, _t: string, fields: Record<string, unknown>) => {
        created += 1;
        if (created > 2) return Promise.reject(new Error('killed'));
        partialTarget.creates.push({ project: _p, type: _t, fields });
        return Promise.resolve(adoItem(9000 + created));
      },
    );

    const partial = await runOrchestrator(capturingClient(FIXTURE).client, partialTarget.client, {
      journal,
    });
    expect(partial.domains[0]?.counts.created).toBe(2);
    expect(partial.domains[0]?.counts.failed).toBe(1);

    // Restart from the journal on disk, as a fresh process would.
    const resumed = new MigrationJournal(path);
    resumed.load();
    expect(resumed.all()).toHaveLength(2);

    const resumeTarget = capturingClient([]);
    const report = await runOrchestrator(capturingClient(FIXTURE).client, resumeTarget.client, {
      journal: resumed,
    });

    // Only the item that never landed is written; the first two are untouched.
    expect(resumeTarget.creates).toHaveLength(1);
    expect(report.domains[0]?.counts.created).toBe(1);
    expect(report.domains[0]?.counts.unchanged).toBe(2);
  });

  it('tolerates a journal whose last line was truncated by the kill', async () => {
    const path = join(journalDir, 'truncated.jsonl');
    const journal = new MigrationJournal(path);
    journal.load();
    await runOrchestrator(capturingClient(FIXTURE).client, capturingClient([]).client, {
      journal,
    });

    // Simulate a process killed mid-append.
    const { readFileSync, writeFileSync } = await import('node:fs');
    writeFileSync(path, `${readFileSync(path, 'utf-8')}{"sourceSystem":"Azure Dev`, 'utf-8');

    const resumed = new MigrationJournal(path);
    resumed.load();
    const target = capturingClient([]);
    const report = await runOrchestrator(capturingClient(FIXTURE).client, target.client, {
      journal: resumed,
    });

    expect(target.creates).toHaveLength(0);
    expect(report.domains[0]?.counts.unchanged).toBe(3);
  });
});

describe('attachment content and the link pass', () => {
  interface Recorded {
    readonly linkCalls: { targetId: string; resolved: (string | undefined)[] }[];
    readonly fetched: string[];
  }

  interface Pair {
    readonly source: SourceAdapter<unknown>;
    readonly target: TargetAdapter<unknown>;
  }

  function adapterPair(recorded: Recorded, items: readonly AdoWorkItem[]): Pair {
    const captured = capturingClient(items);
    const base = createAdoWorkItemSource({ clientFactory: () => captured.client });

    const source: SourceAdapter<unknown> = {
      ...(base as unknown as SourceAdapter<unknown>),
      // Only the source can authenticate for its own content.
      openAttachment: (_ctx: AdapterContext, attachment: CanonicalAttachment) => {
        recorded.fetched.push(attachment.name);
        return Promise.resolve({ name: attachment.name, bytes: new Uint8Array([1]) });
      },
    };

    const target: TargetAdapter<unknown> = {
      descriptor: { kind: 'jira', domain: 'workItems', role: 'target' },
      capabilities: {
        ...createAdoWorkItemTarget().capabilities,
        links: true,
        attachments: true,
        comments: true,
      },
      preflight: (): Promise<PreflightReport> =>
        Promise.resolve({ ok: true, problems: [], warnings: [] }),
      upsert: (ctx: AdapterContext, item: unknown): Promise<UpsertOutcome> => {
        const ref = (item as { ref: { id: string } }).ref;
        // Proves the orchestrator bound the source's opener into this context.
        if (ctx.fetchAttachment !== undefined) recorded.fetched.push(`bound:${ref.id}`);
        return Promise.resolve({ action: 'created', targetId: `AIE-${ref.id}` });
      },
      linkPass: (
        _ctx: AdapterContext,
        entries: readonly LinkPassEntry[],
        resolve: TargetIdResolver,
      ): Promise<LinkPassResult> => {
        for (const entry of entries) {
          recorded.linkCalls.push({
            targetId: entry.targetId,
            resolved: entry.links.map((link) => resolve(link.target)),
          });
        }
        return Promise.resolve({ created: entries.length, skipped: 0, warnings: [] });
      },
    };

    return { source, target };
  }

  function linked(id: number, relatedTo: number): AdoWorkItem {
    return {
      ...adoItem(id),
      relations: [
        {
          rel: 'System.LinkTypes.Related',
          url: `https://dev.azure.com/org/_apis/wit/workItems/${String(relatedTo)}`,
        },
        {
          rel: 'ArtifactLink',
          url: 'vstfs:///Git/Commit/abc',
          attributes: { name: 'Fixed in Commit' },
        },
      ],
    };
  }

  async function runWith(recorded: Recorded, items: readonly AdoWorkItem[]): Promise<void> {
    const config = v1Config();
    const pair = adapterPair(recorded, items);
    await runMigration({
      config,
      configPath: 'c.json',
      registry: buildRegistry([]),
      credentials: credentials(config),
      logger: quietLogger(),
      journal: freshJournal(),
      createAdapters: () => pair,
    });
  }

  it('binds the source attachment opener into the target context', async () => {
    const recorded: Recorded = { linkCalls: [], fetched: [] };
    await runWith(recorded, [adoItem(1)]);
    expect(recorded.fetched).toContain('bound:1');
  });

  // A link's target may not exist when its source is migrated, so the pass has
  // to run after everything is created.
  it('runs the link pass after the main pass, resolving through the journal', async () => {
    const recorded: Recorded = { linkCalls: [], fetched: [] };
    await runWith(recorded, [linked(1, 2), adoItem(2)]);

    expect(recorded.linkCalls).toHaveLength(1);
    // Item 2 was migrated during the same run, so its target id resolves.
    expect(recorded.linkCalls[0]).toEqual({ targetId: 'AIE-1', resolved: ['AIE-2'] });
  });

  // About 9 per item in the measured project, and never creatable in a target.
  it('does not queue source-control links, which cannot be created anywhere', async () => {
    const recorded: Recorded = { linkCalls: [], fetched: [] };
    await runWith(recorded, [linked(1, 2), adoItem(2)]);
    // The item had a Related link and an ArtifactLink; only the former is queued.
    expect(recorded.linkCalls[0]?.resolved).toHaveLength(1);
  });

  it('skips the link pass entirely when nothing has links', async () => {
    const recorded: Recorded = { linkCalls: [], fetched: [] };
    await runWith(recorded, [adoItem(1)]);
    expect(recorded.linkCalls).toEqual([]);
  });
});
