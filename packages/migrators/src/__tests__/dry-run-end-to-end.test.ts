import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MigrationJournal, buildRegistry, parseConfig } from '@clothed-stability/core';
import type { NormalizedConfig } from '@clothed-stability/core';
import { createAdoWorkItemSource, createAdoWorkItemTarget } from '@clothed-stability/ado-client';
import { createLogger } from '@clothed-stability/utils';
import { runMigration } from '../orchestrator.js';
import { renderPreflightText, runPreflight } from '../preflight.js';
import { renderSummaryText, writeRunArtifacts } from '../report-files.js';

/**
 * End to end through the real HTTP layer.
 *
 * The other orchestrator tests inject fake clients, so they never exercise the
 * dry-run write guard against the requests the real Azure DevOps client makes.
 * That gap hid a defect: the guard refused every non-GET, and the source adapter
 * enumerates work items with `POST .../wiql` -- a read -- so a real dry run would
 * have failed on its first extraction request. These tests drive the real
 * adapters and client over a fake network and record every request.
 */

const SOURCE = 'https://dev.azure.com/source-org';
const TARGET = 'https://dev.azure.com/target-org';

const CONFIG = {
  source: {
    organizationUrl: SOURCE,
    project: 'SourceProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
  },
  target: {
    organizationUrl: TARGET,
    project: 'TargetProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_TARGET_PAT' },
  },
  execution: { dryRun: true, logLevel: 'fatal' as const, concurrency: 1 },
};

interface WorkItemSeed {
  readonly id: number;
  readonly type: string;
  readonly state: string;
  readonly comments?: number;
}

const SEED: readonly WorkItemSeed[] = [
  { id: 1, type: 'User Story', state: 'Active', comments: 2 },
  { id: 2, type: 'User Story', state: 'Closed' },
  { id: 3, type: 'Bug', state: 'New' },
  { id: 4, type: 'Task', state: 'Active' },
];

interface Recorded {
  readonly method: string;
  readonly url: string;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** A fake Azure DevOps that records every request it receives. */
function fakeNetwork(seed: readonly WorkItemSeed[] = SEED): {
  readonly fetchFn: typeof fetch;
  readonly requests: Recorded[];
} {
  const requests: Recorded[] = [];
  const fetchFn = ((input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    requests.push({ method, url });

    if (url.includes('/_apis/projects')) return Promise.resolve(json({ count: 0, value: [] }));

    if (method === 'POST' && url.includes('/_apis/wit/wiql')) {
      const { query } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        query: string;
      };
      const after = Number(/\[System\.Id\] > (\d+)/.exec(query)?.[1] ?? '0');
      const top = Number(/\$top=(\d+)/.exec(url)?.[1] ?? '200');
      const ids = seed
        .map((s) => s.id)
        .filter((id) => id > after)
        .slice(0, top);
      return Promise.resolve(json({ workItems: ids.map((id) => ({ id })) }));
    }

    if (method === 'GET' && url.includes('/_apis/wit/workitems?ids=')) {
      const ids = (/ids=([\d,]+)/.exec(url)?.[1] ?? '').split(',').map(Number);
      return Promise.resolve(
        json({
          count: ids.length,
          value: seed
            .filter((s) => ids.includes(s.id))
            .map((s) => ({
              id: s.id,
              rev: 1,
              fields: {
                'System.Id': s.id,
                'System.Title': `Item ${String(s.id)}`,
                'System.WorkItemType': s.type,
                'System.State': s.state,
                'System.CommentCount': s.comments ?? 0,
              },
            })),
        }),
      );
    }

    if (method === 'GET' && url.includes('/comments')) {
      const id = Number(/workItems\/(\d+)\/comments/.exec(url)?.[1] ?? '0');
      const count = seed.find((s) => s.id === id)?.comments ?? 0;
      return Promise.resolve(
        json({
          comments: Array.from({ length: count }, (_, i) => ({
            id: i + 1,
            text: `comment ${String(i + 1)}`,
            createdBy: { displayName: 'Ada' },
            createdDate: '2026-01-01T00:00:00Z',
          })),
        }),
      );
    }

    return Promise.resolve(new Response('unexpected request', { status: 500 }));
  }) as typeof fetch;
  return { fetchFn, requests };
}

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'dry-run-e2e-'));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function config(): NormalizedConfig {
  return parseConfig(CONFIG).config;
}

function credentials(cfg: NormalizedConfig): Map<string, string> {
  return new Map([...cfg.systems.keys()].map((name) => [name, 'fake-token']));
}

function registry(): ReturnType<typeof buildRegistry> {
  return buildRegistry([createAdoWorkItemSource(), createAdoWorkItemTarget()]);
}

function journal(): MigrationJournal {
  const j = new MigrationJournal(join(workDir, 'journal.jsonl'));
  j.load();
  return j;
}

async function dryRun(
  fetchFn: typeof fetch,
  extra: { limit?: number } = {},
): ReturnType<typeof runMigration> {
  const cfg = config();
  return runMigration({
    config: cfg,
    configPath: 'test.json',
    registry: registry(),
    credentials: credentials(cfg),
    logger: createLogger({ name: 'test', level: 'fatal' }),
    dryRun: true,
    fetchFn,
    journal: journal(),
    ...extra,
  });
}

describe('dry run over the real HTTP layer', () => {
  it('reads the source (including its WIQL POST) and never writes to the target', async () => {
    const net = fakeNetwork();
    const report = await dryRun(net.fetchFn);

    expect(report.summary.failed).toBe(0);
    expect(report.summary.counts['would-create']).toBe(4);

    const writes = net.requests.filter((r) => r.method !== 'GET');
    // The only non-GET traffic is the read-only WIQL query, and only to the source.
    expect(writes.length).toBeGreaterThan(0);
    for (const request of writes) {
      expect(request.method).toBe('POST');
      expect(request.url).toContain(SOURCE);
      expect(request.url).toContain('/_apis/wit/wiql');
    }
    expect(net.requests.filter((r) => r.url.includes('/workitems/$'))).toEqual([]);
  });

  it('reports a per-type inventory with the content each item carries', async () => {
    const report = await dryRun(fakeNetwork().fetchFn);
    const domain = report.domains[0];
    expect(domain?.inventory.totalItems).toBe(4);
    expect(Object.keys(domain?.inventory.byType ?? {})).toEqual(['Bug', 'Task', 'User Story']);
    expect(domain?.inventory.byType['User Story']?.items).toBe(2);
    expect(domain?.inventory.byType['User Story']?.counts['would-create']).toBe(2);
    expect(domain?.inventory.byType['User Story']?.comments).toBe(2);
    expect(domain?.inventory.byState).toEqual({ Active: 2, Closed: 1, New: 1 });
    expect(domain?.inventory.comments).toBe(2);
  });

  it('stops after --limit items and records that the counts are a sample', async () => {
    const report = await dryRun(fakeNetwork().fetchFn, { limit: 2 });
    expect(report.summary.totalItems).toBe(2);
    expect(report.limit).toBe(2);
    expect(renderSummaryText(report)).toContain('capped at 2 item(s) per domain');
  });

  it('refuses --limit on a live run', async () => {
    const cfg = config();
    await expect(
      runMigration({
        config: cfg,
        configPath: 'test.json',
        registry: registry(),
        credentials: credentials(cfg),
        logger: createLogger({ name: 'test', level: 'fatal' }),
        dryRun: false,
        limit: 2,
        fetchFn: fakeNetwork().fetchFn,
        journal: journal(),
      }),
    ).rejects.toThrow(/--limit is only allowed on a dry run/);
  });

  it('writes the journal nowhere, and a summary plus both CSVs beside the JSON report', async () => {
    const report = await dryRun(fakeNetwork().fetchFn);
    const paths = await writeRunArtifacts(report, join(workDir, 'out', 'dry-run-report.json'));

    expect(readFileSync(paths.summary, 'utf-8')).toContain(
      'DRY RUN (nothing was written to any target)',
    );
    const inventory = readFileSync(paths.inventoryCsv, 'utf-8').trim().split('\n');
    expect(inventory[0]).toContain('domain,type,items,created,updated,unchanged,would-create');
    expect(inventory).toHaveLength(4);
    expect(readFileSync(paths.itemsCsv, 'utf-8').trim().split('\n')).toHaveLength(5);
    expect((JSON.parse(readFileSync(paths.json, 'utf-8')) as { dryRun: boolean }).dryRun).toBe(
      true,
    );
    expect(() => readFileSync(join(workDir, 'journal.jsonl'))).toThrow();
  });
});

describe('preflight over the real HTTP layer', () => {
  it('passes when every system answers, and issues only reads', async () => {
    const net = fakeNetwork();
    const cfg = config();
    const report = await runPreflight({
      config: cfg,
      configPath: 'test.json',
      registry: registry(),
      credentials: credentials(cfg),
      logger: createLogger({ name: 'test', level: 'fatal' }),
      fetchFn: net.fetchFn,
      env: { HTTPS_PROXY: 'http://user:secret@proxy.example:3128' },
      nodeVersion: 'v24.0.0',
    });

    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => `${c.role}:${String(c.ok)}`)).toEqual([
      'source:true',
      'target:true',
    ]);
    expect(net.requests.every((r) => r.method === 'GET' || r.url.includes('/wiql'))).toBe(true);

    const text = renderPreflightText(report);
    expect(text).toContain('Preflight: PASS (2 passed, 0 failed)');
    // Proxy URLs can embed credentials: presence only, never the value.
    expect(text).toContain('HTTPS_PROXY: set');
    expect(text).not.toContain('secret');
  });

  it('fails the check for an unreachable system but still checks the other', async () => {
    const net = fakeNetwork();
    const blocking = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(TARGET)) return Promise.reject(new TypeError('fetch failed'));
      return net.fetchFn(input, init);
    }) as typeof fetch;
    const cfg = config();
    const report = await runPreflight({
      config: cfg,
      configPath: 'test.json',
      registry: registry(),
      credentials: credentials(cfg),
      logger: createLogger({ name: 'test', level: 'fatal' }),
      fetchFn: blocking,
    });

    expect(report.ok).toBe(false);
    expect(report.summary).toEqual({ passed: 1, failed: 1 });
    const target = report.checks.find((c) => c.role === 'target');
    expect(target?.problems.join(' ')).toContain('fetch failed');
    expect(renderPreflightText(report)).toContain('Preflight: FAIL (1 passed, 1 failed)');
  });

  it('reports a credential problem as a failed check without touching the network', async () => {
    const net = fakeNetwork();
    const cfg = config();
    const report = await runPreflight({
      config: cfg,
      configPath: 'test.json',
      registry: registry(),
      credentials: new Map(),
      credentialProblems: [
        { systemName: 'Azure DevOps (target)', message: 'ADO_TARGET_PAT is not set' },
      ],
      logger: createLogger({ name: 'test', level: 'fatal' }),
      fetchFn: net.fetchFn,
    });
    expect(report.ok).toBe(false);
    expect(report.checks.every((c) => !c.ok)).toBe(true);
    expect(net.requests).toEqual([]);
  });

  it('warns when the source project returns no work items', async () => {
    const cfg = config();
    const report = await runPreflight({
      config: cfg,
      configPath: 'test.json',
      registry: registry(),
      credentials: credentials(cfg),
      logger: createLogger({ name: 'test', level: 'fatal' }),
      fetchFn: fakeNetwork([]).fetchFn,
    });
    expect(report.ok).toBe(true);
    const source = report.checks.find((c) => c.role === 'source');
    expect(source?.warnings.join(' ')).toContain('returned no work items');
  });
});
