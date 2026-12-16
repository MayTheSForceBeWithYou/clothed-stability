import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';

const { info, warn, error, validateConnection, createAdoClient } = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  validateConnection: vi.fn(() => Promise.resolve()),
  createAdoClient: vi.fn(),
}));

vi.mock('@clothed-stability/utils', () => ({
  createLogger: (): {
    info: typeof info;
    warn: typeof warn;
    error: typeof error;
  } => ({ info, warn, error }),
}));

// Only the client factory is replaced: `@clothed-stability/adapters` imports the
// real adapter factories from this package, and the registry must stay real.
vi.mock('@clothed-stability/ado-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clothed-stability/ado-client')>()),
  createAdoClient,
}));

import { registerValidateCommand } from '../commands/validate.js';

const V1_CONFIG = {
  source: {
    organizationUrl: 'https://dev.azure.com/example-source',
    project: 'SourceProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
  },
  target: {
    organizationUrl: 'https://dev.azure.com/example-target',
    project: 'TargetProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_TARGET_PAT' },
  },
};

const V2_CONFIG = {
  version: 2,
  systems: {
    'ADO Source': {
      kind: 'azure-devops-cloud',
      baseUrl: 'https://dev.azure.com/gps-aie-devops',
      project: 'AIE',
      auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
    },
    'ADO Target': {
      kind: 'azure-devops-cloud',
      baseUrl: 'https://dev.azure.com/gps-aie-target',
      project: 'AIE-NEW',
      auth: { type: 'pat', tokenEnvVar: 'ADO_TARGET_PAT' },
    },
  },
  domains: { workItems: { source: 'ADO Source', target: 'ADO Target' } },
};

/** A pairing this build cannot serve: no Jira adapter is registered yet. */
const V2_JIRA_CONFIG = {
  version: 2,
  systems: {
    'Azure DevOps Cloud': {
      baseUrl: 'https://dev.azure.com/gps-aie-devops',
      project: 'AIE',
      auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
    },
    Jira: {
      baseUrl: 'https://jira.example.army.mil',
      deployment: 'datacenter',
      projectKey: 'AIE',
      auth: { type: 'bearer', tokenEnvVar: 'JIRA_TOKEN' },
    },
  },
  domains: { workItems: { source: 'Azure DevOps Cloud', target: 'Jira' } },
};

let dir: string | undefined;

function writeConfig(content: unknown): string {
  dir = mkdtempSync(join(tmpdir(), 'cli-validate-test-'));
  const filePath = join(dir, 'config.json');
  writeFileSync(filePath, JSON.stringify(content), 'utf-8');
  return filePath;
}

function createProgram(): Command {
  const program = new Command();
  program.name('ado-migrate').exitOverride();
  registerValidateCommand(program);
  return program;
}

function run(filePath: string, ...extra: string[]): Promise<Command> {
  return createProgram().parseAsync(
    ['node', 'ado-migrate', 'validate', '--config', filePath, ...extra],
    { from: 'node' },
  );
}

function messages(mock: typeof info): string[] {
  return mock.mock.calls.map((call) => (typeof call[0] === 'string' ? call[0] : String(call[1])));
}

beforeEach(() => {
  info.mockReset();
  warn.mockReset();
  error.mockReset();
  validateConnection.mockReset();
  createAdoClient.mockReset();
  validateConnection.mockResolvedValue(undefined);
  createAdoClient.mockReturnValue({ validateConnection });
  process.env['ADO_SOURCE_PAT'] = 'fake-source-pat';
  process.env['ADO_TARGET_PAT'] = 'fake-target-pat';
  process.env['JIRA_TOKEN'] = 'fake-jira-token';
});

afterEach(() => {
  delete process.env['ADO_SOURCE_PAT'];
  delete process.env['ADO_TARGET_PAT'];
  delete process.env['JIRA_TOKEN'];
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe('validate command, v1 config', () => {
  it('validates a connection for each upconverted system', async () => {
    const program = createProgram();
    await expect(
      program.parseAsync(['node', 'ado-migrate', 'validate', '--config', writeConfig(V1_CONFIG)], {
        from: 'node',
      }),
    ).resolves.toBe(program);

    expect(createAdoClient).toHaveBeenCalledTimes(2);
    expect(validateConnection).toHaveBeenCalledTimes(2);
    expect(messages(info)).toContain('All configured system connections are valid');
  });

  it('reports the config version and both systems without leaking a token', async () => {
    await run(writeConfig(V1_CONFIG));

    const payload = info.mock.calls.find((c) => c[1] === 'Config is structurally valid')?.[0] as
      | { configVersion: number; systems: { name: string; credential: string }[] }
      | undefined;

    expect(payload?.configVersion).toBe(1);
    expect(payload?.systems.map((s) => s.name)).toEqual([
      'Azure DevOps (source)',
      'Azure DevOps (target)',
    ]);
    // The credential's source is reported; its value never is.
    expect(payload?.systems.map((s) => s.credential)).toEqual([
      'env:ADO_SOURCE_PAT',
      'env:ADO_TARGET_PAT',
    ]);
    expect(JSON.stringify(payload)).not.toContain('fake-source-pat');
  });
});

describe('validate command, credential preflight', () => {
  it('fails naming the system and the variable, before touching the network', async () => {
    delete process.env['ADO_TARGET_PAT'];

    await expect(run(writeConfig(V1_CONFIG))).rejects.toThrow(
      /systems\."Azure DevOps \(target\)"\.auth\.tokenEnvVar "ADO_TARGET_PAT" is not set/,
    );

    // The cheap check runs first: no client is constructed at all.
    expect(createAdoClient).not.toHaveBeenCalled();
    expect(validateConnection).not.toHaveBeenCalled();
  });

  it('reports every missing credential in one run', async () => {
    delete process.env['ADO_SOURCE_PAT'];
    delete process.env['ADO_TARGET_PAT'];

    await expect(run(writeConfig(V1_CONFIG))).rejects.toThrow(/2 credential problem\(s\)/);
    expect(error).toHaveBeenCalledTimes(2);
  });
});

describe('validate command, --offline', () => {
  it('makes no network calls', async () => {
    await run(writeConfig(V1_CONFIG), '--offline');

    expect(createAdoClient).not.toHaveBeenCalled();
    expect(messages(info)).toContain('Offline validation complete; no network calls were made');
  });

  it('still fails on a missing credential', async () => {
    delete process.env['ADO_SOURCE_PAT'];
    await expect(run(writeConfig(V1_CONFIG), '--offline')).rejects.toThrow(/ADO_SOURCE_PAT/);
  });

  it('still fails on an invalid config', async () => {
    const bad = writeConfig({
      ...V1_CONFIG,
      source: { ...V1_CONFIG.source, organizationUrl: 'x' },
    });
    await expect(run(bad, '--offline')).rejects.toThrow(/source\.organizationUrl/);
  });
});

describe('validate command, v2 config', () => {
  it('accepts a v2 config and resolves both credentials', async () => {
    await run(writeConfig(V2_CONFIG), '--offline');

    const payload = info.mock.calls.find((c) => c[1] === 'Config is structurally valid')?.[0] as
      | { configVersion: number; systems: { name: string; kind: string }[] }
      | undefined;

    expect(payload?.configVersion).toBe(2);
    expect(payload?.systems.map((s) => s.kind)).toEqual([
      'azure-devops-cloud',
      'azure-devops-cloud',
    ]);
    expect(messages(info)).toContain('All referenced credentials resolved');
  });

  // The ADO source extracts comments, links and attachments; neither target
  // writes them yet, so an ADO-to-ADO run is genuinely lossy and must say so.
  it('reports the capability gap for an ADO-to-ADO pairing', async () => {
    await run(writeConfig(V2_CONFIG), '--offline');

    const gapCall = warn.mock.calls.find(
      (c) => c[1] === 'Target cannot represent everything the source provides',
    );
    expect(gapCall).toBeDefined();
    expect((gapCall?.[0] as { gaps: string[] }).gaps).toEqual(
      expect.arrayContaining(['attachments', 'comments', 'links', 'hierarchy']),
    );
  });

  it('checks a connection for each Azure DevOps system', async () => {
    await run(writeConfig(V2_CONFIG));
    expect(createAdoClient).toHaveBeenCalledTimes(2);
  });

  // Jira is registered as a workItems target from phase 5 onward, so this
  // pairing is now valid rather than rejected.
  it('accepts Azure DevOps to Jira for work items', async () => {
    await run(writeConfig(V2_JIRA_CONFIG), '--offline');
    expect(messages(info)).toContain('All referenced credentials resolved');
  });

  // Confluence has no adapter until phase 6, so naming it is still a hard error.
  it('rejects a target whose kind has no adapter in this build', async () => {
    const bad = writeConfig({
      version: 2,
      systems: {
        'Azure DevOps Cloud': {
          baseUrl: 'https://dev.azure.com/gps-aie-devops',
          project: 'AIE',
          auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
        },
        Confluence: {
          baseUrl: 'https://confluence.example.army.mil',
          spaceKey: 'AIE',
          auth: { type: 'bearer', tokenEnvVar: 'CONFLUENCE_TOKEN' },
        },
      },
      domains: { wiki: { source: 'Azure DevOps Cloud', target: 'Confluence' } },
    });
    await expect(run(bad, '--offline')).rejects.toThrow(/no source adapter for domain "wiki"/);
  });

  it('rejects a v2 config whose domain names an undefined system', async () => {
    const bad = writeConfig({
      ...V2_CONFIG,
      domains: { workItems: { source: 'Azure DevOps Cloud', target: 'Jera' } },
    });
    await expect(run(bad, '--offline')).rejects.toThrow(/unknown system "Jera"/);
  });
});
