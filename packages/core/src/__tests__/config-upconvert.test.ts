import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../config/load.js';
import {
  V1_SOURCE_SYSTEM_NAME,
  V1_TARGET_SYSTEM_NAME,
  detectConfigVersion,
  toV2Document,
} from '../config/upconvert.js';

/**
 * Phase 2 exit criterion: both v1 fixtures in the repo upconvert to the asserted
 * v2 object.
 *
 * These read the real files rather than inline copies, so the test fails if
 * someone edits a fixture into a shape the loader no longer accepts -- which is
 * exactly the regression "existing v1 configs keep working" is meant to prevent.
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function readFixture(relative: string): unknown {
  return JSON.parse(readFileSync(join(repoRoot, relative), 'utf-8'));
}

describe('detectConfigVersion', () => {
  it('treats a document with no version key as v1', () => {
    expect(detectConfigVersion({ source: {}, target: {} })).toBe(1);
  });

  it('accepts an explicit version 1, so a v1 file can be made unambiguous', () => {
    expect(detectConfigVersion({ version: 1, source: {}, target: {} })).toBe(1);
  });

  it('detects version 2', () => {
    expect(detectConfigVersion({ version: 2, systems: {}, domains: {} })).toBe(2);
  });

  it('returns undefined for an unsupported version, so the caller can name it', () => {
    expect(detectConfigVersion({ version: 3 })).toBeUndefined();
    expect(detectConfigVersion({ version: '2' })).toBeUndefined();
  });
});

describe('v1 fixtures in the repo', () => {
  it('migration-config.json.example upconverts to the documented v2 shape', () => {
    const { config, warnings } = parseConfig(readFixture('migration-config.json.example'));
    expect(warnings).toEqual([]);

    expect(toV2Document(config)).toEqual({
      version: 2,
      systems: {
        [V1_SOURCE_SYSTEM_NAME]: {
          kind: 'azure-devops-cloud',
          baseUrl: 'https://dev.azure.com/YOUR_ORGNAME_HERE',
          project: 'YOUR_SOURCE_PROJECTNAME_HERE',
          auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
        },
        [V1_TARGET_SYSTEM_NAME]: {
          kind: 'azure-devops-cloud',
          baseUrl: 'https://dev.azure.com/YOUR_ORGNAME_HERE',
          project: 'YOUR_TARGET_PROJECTNAME_HERE',
          auth: { type: 'pat', tokenEnvVar: 'ADO_TARGET_PAT' },
        },
      },
      domains: {
        workItems: { source: V1_SOURCE_SYSTEM_NAME, target: V1_TARGET_SYSTEM_NAME },
      },
      execution: {
        dryRun: false,
        logLevel: 'info',
        concurrency: 2,
        continueOnError: true,
        onCapabilityGap: 'warn',
        journalPath: './output/migration-journal.jsonl',
        reportPath: './output/migration-report.json',
      },
    });
  });

  it('test-fixtures/sample-config.json upconverts to the documented v2 shape', () => {
    const { config } = parseConfig(readFixture('test-fixtures/sample-config.json'));

    expect(toV2Document(config)).toEqual({
      version: 2,
      systems: {
        [V1_SOURCE_SYSTEM_NAME]: {
          kind: 'azure-devops-cloud',
          baseUrl: 'https://dev.azure.com/my-source-org',
          project: 'SourceProject',
          auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
        },
        [V1_TARGET_SYSTEM_NAME]: {
          kind: 'azure-devops-cloud',
          baseUrl: 'https://dev.azure.com/my-target-org',
          project: 'TargetProject',
          auth: { type: 'pat', tokenEnvVar: 'ADO_TARGET_PAT' },
        },
      },
      domains: {
        workItems: { source: V1_SOURCE_SYSTEM_NAME, target: V1_TARGET_SYSTEM_NAME },
      },
      execution: {
        dryRun: false,
        logLevel: 'info',
        concurrency: 2,
        continueOnError: true,
        onCapabilityGap: 'warn',
        journalPath: './output/migration-journal.jsonl',
        reportPath: './output/migration-report.json',
      },
    });
  });
});

describe('v1 upconversion behaviour', () => {
  const v1 = {
    source: {
      organizationUrl: 'https://dev.azure.com/src',
      project: 'A',
      auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
    },
    target: {
      organizationUrl: 'https://dev.azure.com/tgt',
      project: 'B',
      auth: { type: 'pat', tokenEnvVar: 'ADO_TARGET_PAT' },
    },
    execution: { dryRun: false, logLevel: 'info' as const, concurrency: 2 },
  };

  // This is what preserves existing behaviour when no selection is given.
  it('produces exactly one domain, workItems', () => {
    const { config } = parseConfig(v1);
    expect(config.domains).toEqual([
      {
        domain: 'workItems',
        source: V1_SOURCE_SYSTEM_NAME,
        target: V1_TARGET_SYSTEM_NAME,
        mapping: {},
      },
    ]);
  });

  it('produces two azure-devops-cloud systems with stable names', () => {
    const { config } = parseConfig(v1);
    expect([...config.systems.keys()]).toEqual([V1_SOURCE_SYSTEM_NAME, V1_TARGET_SYSTEM_NAME]);
    for (const system of config.systems.values()) {
      expect(system.kind).toBe('azure-devops-cloud');
    }
  });

  it('records the authored version, so the run report can show it', () => {
    expect(parseConfig(v1).config.sourceVersion).toBe(1);
  });

  it('carries execution settings over and defaults the new ones', () => {
    const { config } = parseConfig({
      ...v1,
      execution: { dryRun: true, logLevel: 'debug', concurrency: 5 },
    });
    expect(config.execution).toEqual({
      dryRun: true,
      logLevel: 'debug',
      concurrency: 5,
      continueOnError: true,
      onCapabilityGap: 'warn',
      journalPath: './output/migration-journal.jsonl',
      reportPath: './output/migration-report.json',
    });
  });

  it('maps organizationUrl to baseUrl and project into settings', () => {
    const { config } = parseConfig(v1);
    const source = config.systems.get(V1_SOURCE_SYSTEM_NAME);
    expect(source?.baseUrl).toBe('https://dev.azure.com/src');
    expect(source?.settings['project']).toBe('A');
  });

  it('keeps auth as a reference, never a value', () => {
    const { config } = parseConfig(v1);
    const auth = config.systems.get(V1_SOURCE_SYSTEM_NAME)?.auth;
    expect(auth).toEqual({ type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' });
    expect(JSON.stringify(config)).not.toContain('ADO_SOURCE_PAT_VALUE');
  });

  // v1 error text is frozen: config-loader.test.ts asserts it and compatibility
  // means not changing it.
  it('preserves v1 schema error text, unprefixed', () => {
    expect(() =>
      parseConfig({ ...v1, source: { ...v1.source, organizationUrl: 'not-a-url' } }),
    ).toThrow(/ {2}- source\.organizationUrl: Invalid url/);
  });

  it('does not use the config.-prefixed v2 paths for a v1 document', () => {
    let message = '';
    try {
      parseConfig({ ...v1, source: { ...v1.source, organizationUrl: 'not-a-url' } });
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toContain('config.source.organizationUrl');
  });
});
