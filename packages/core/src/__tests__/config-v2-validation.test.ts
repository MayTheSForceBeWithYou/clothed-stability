import { describe, expect, it } from 'vitest';
import { buildRegistry } from '../registry.js';
import type { AdapterRegistry, RegistrableAdapter } from '../registry.js';
import { parseConfig } from '../config/load.js';
import { ConfigV2Schema } from '../config/v2-schema.js';
import { validateConfigV2 } from '../config/validate.js';
import { createFakeWorkItemSource, createFakeWorkItemTarget } from '../testing/fakes.js';

/**
 * One test per validation row in SPEC.md section 9.6, asserting the **message
 * text**, not merely that something threw. A validation error that does not say
 * what to type instead is only half an error, so the wording is the contract.
 */

function registryWith(): AdapterRegistry {
  return buildRegistry([
    createFakeWorkItemSource({ kind: 'azure-devops-cloud' }),
    createFakeWorkItemTarget({ kind: 'azure-devops-cloud' }),
    createFakeWorkItemTarget({ kind: 'jira' }),
    // Confluence serves wiki as a target only -- used for the "wrong role" row.
    {
      ...createFakeWorkItemTarget({ kind: 'confluence' }),
      descriptor: { kind: 'confluence', domain: 'wiki', role: 'target' },
    },
    {
      ...createFakeWorkItemTarget({ kind: 'gitlab' }),
      descriptor: { kind: 'gitlab', domain: 'repos', role: 'target' },
    },
  ] as readonly RegistrableAdapter[]);
}

const ADO = {
  baseUrl: 'https://dev.azure.com/gps-aie-devops',
  project: 'AIE',
  auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
};
const JIRA = {
  baseUrl: 'https://jira.example.army.mil',
  deployment: 'datacenter',
  projectKey: 'AIE',
  auth: { type: 'bearer', tokenEnvVar: 'JIRA_TOKEN' },
};

function baseConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    systems: { 'Azure DevOps Cloud': ADO, Jira: JIRA },
    domains: { workItems: { source: 'Azure DevOps Cloud', target: 'Jira' } },
    ...overrides,
  };
}

function problemsFor(raw: Record<string, unknown>): string {
  const parsed = ConfigV2Schema.safeParse(raw);
  if (!parsed.success) {
    return parsed.error.issues.map((i) => `config.${i.path.join('.')}: ${i.message}`).join('\n');
  }
  return validateConfigV2(parsed.data, registryWith())
    .problems.map((p) => `${p.path}: ${p.message}`)
    .join('\n');
}

describe('a valid v2 config', () => {
  it('parses the SPEC section 9.1 example shape', () => {
    const result = parseConfig(
      baseConfig({
        domains: {
          workItems: { source: 'Azure DevOps Cloud', target: 'Jira' },
        },
        execution: { dryRun: true, logLevel: 'info', concurrency: 2 },
      }),
      { registry: registryWith() },
    );
    expect(result.config.sourceVersion).toBe(2);
    expect([...result.config.systems.keys()]).toEqual(['Azure DevOps Cloud', 'Jira']);
    expect(result.config.domains).toEqual([
      { domain: 'workItems', source: 'Azure DevOps Cloud', target: 'Jira', mapping: {} },
    ]);
    expect(result.config.execution.dryRun).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('infers each system kind from a canonical name', () => {
    const { config } = parseConfig(baseConfig(), { registry: registryWith() });
    expect(config.systems.get('Azure DevOps Cloud')?.kind).toBe('azure-devops-cloud');
    expect(config.systems.get('Jira')?.kind).toBe('jira');
  });

  it('accepts two instances of the same kind under different names', () => {
    const { config } = parseConfig(
      {
        version: 2,
        systems: {
          'ADO Source': { kind: 'azure-devops-cloud', ...ADO },
          'ADO Target': { kind: 'azure-devops-cloud', ...ADO, project: 'AIE-NEW' },
        },
        domains: { workItems: { source: 'ADO Source', target: 'ADO Target' } },
      },
      { registry: registryWith() },
    );
    expect(config.systems.size).toBe(2);
    expect(config.systems.get('ADO Target')?.settings['project']).toBe('AIE-NEW');
  });

  it('orders domains canonically regardless of config key order', () => {
    const { config } = parseConfig(
      {
        version: 2,
        systems: {
          'Azure DevOps Cloud': ADO,
          Jira: JIRA,
          Confluence: {
            baseUrl: 'https://confluence.example.army.mil',
            spaceKey: 'AIE',
            auth: { type: 'bearer', tokenEnvVar: 'CONFLUENCE_TOKEN' },
          },
        },
        // Written wiki-first on purpose.
        domains: {
          wiki: { source: 'Azure DevOps Cloud', target: 'Confluence' },
          workItems: { source: 'Azure DevOps Cloud', target: 'Jira' },
        },
      },
      { registry: registryWith(), tolerateMissingAdapters: true },
    );
    expect(config.domains.map((d) => d.domain)).toEqual(['workItems', 'wiki']);
  });
});

describe('validation messages (SPEC section 9.6)', () => {
  it('domain references an undefined system', () => {
    const out = problemsFor(
      baseConfig({ domains: { workItems: { source: 'Azure DevOps Cloud', target: 'Jera' } } }),
    );
    expect(out).toContain(
      'config.domains.workItems.target: unknown system "Jera". ' +
        'Defined systems: "Azure DevOps Cloud", "Jira".',
    );
  });

  it('system name is not canonical and has no kind', () => {
    const out = problemsFor({
      version: 2,
      systems: {
        'ADO Target': { baseUrl: 'https://dev.azure.com/x', project: 'P', auth: ADO.auth },
      },
      domains: {},
    });
    expect(out).toContain(
      'config.systems."ADO Target": "kind" is required because "ADO Target" is not a ' +
        'known system name. Known names: "Azure DevOps Cloud", "Azure DevOps Server", ' +
        '"Confluence", "GitLab", "Jira". Valid kinds: "azure-devops-cloud", ' +
        '"azure-devops-server", "confluence", "gitlab", "jira".',
    );
  });

  it('kind has no adapter for the domain in that role', () => {
    const out = problemsFor({
      version: 2,
      systems: {
        Jira: JIRA,
        GitLab: {
          baseUrl: 'https://gitlab.example.army.mil',
          group: 'aie',
          auth: { type: 'private-token', tokenEnvVar: 'GITLAB_TOKEN' },
        },
      },
      domains: { repos: { source: 'GitLab', target: 'Jira' } },
    });
    expect(out).toContain(
      'config.domains.repos.target: system "Jira" (kind "jira") has no target adapter ' +
        'for domain "repos". Systems configured with a kind that supports "repos" as ' +
        'target: "GitLab".',
    );
  });

  it('kind serves the domain but not in that role', () => {
    const out = problemsFor({
      version: 2,
      systems: {
        Confluence: {
          baseUrl: 'https://confluence.example.army.mil',
          spaceKey: 'AIE',
          auth: { type: 'bearer', tokenEnvVar: 'CONFLUENCE_TOKEN' },
        },
        'Azure DevOps Cloud': ADO,
      },
      domains: { wiki: { source: 'Confluence', target: 'Azure DevOps Cloud' } },
    });
    expect(out).toContain(
      'config.domains.wiki.source: system "Confluence" (kind "confluence") has no source ' +
        'adapter for domain "wiki". It supports domain "wiki" as: target.',
    );
  });

  it('kind is declared but not registered in this build', () => {
    const out = problemsFor({
      version: 2,
      systems: {
        'Azure DevOps Server': {
          baseUrl: 'https://tfs.example.army.mil/tfs/DefaultCollection',
          project: 'AIE',
          auth: ADO.auth,
        },
      },
      domains: {},
    });
    expect(out).toContain(
      'config.systems."Azure DevOps Server": kind "azure-devops-server" is defined but ' +
        'not implemented in this build. Run "ado-migrate plugins list" to see available ' +
        'adapters.',
    );
  });

  it('required per-kind connection field is missing', () => {
    const out = problemsFor({
      version: 2,
      systems: { Jira: { baseUrl: JIRA.baseUrl, auth: JIRA.auth } },
      domains: {},
    });
    expect(out).toContain('config.systems."Jira": "projectKey" is required for kind "jira".');
  });

  it('source and target are the same system for a domain', () => {
    const out = problemsFor(
      baseConfig({
        domains: { workItems: { source: 'Azure DevOps Cloud', target: 'Azure DevOps Cloud' } },
      }),
    );
    expect(out).toContain(
      'config.domains.workItems: source and target are both "Azure DevOps Cloud". ' +
        'A domain must move data between two different system instances; define a second ' +
        'system entry if both ends are the same kind.',
    );
  });

  it('version is neither 1 nor 2', () => {
    expect(() => parseConfig({ version: 3, systems: {}, domains: {} })).toThrow(
      'config.version: unsupported config version 3. This build supports versions 1 and 2.',
    );
  });

  it('both tokenEnvVar and tokenFile are set', () => {
    const out = problemsFor({
      version: 2,
      systems: {
        Jira: {
          ...JIRA,
          auth: { type: 'bearer', tokenEnvVar: 'JIRA_TOKEN', tokenFile: '/run/secrets/jira' },
        },
      },
      domains: {},
    });
    expect(out).toContain('exactly one of tokenEnvVar or tokenFile must be set');
  });

  it('neither tokenEnvVar nor tokenFile is set', () => {
    const out = problemsFor({
      version: 2,
      systems: { Jira: { ...JIRA, auth: { type: 'bearer' } } },
      domains: {},
    });
    expect(out).toContain('exactly one of tokenEnvVar or tokenFile must be set');
  });

  it('auth scheme is wrong for the kind', () => {
    const out = problemsFor({
      version: 2,
      systems: {
        GitLab: {
          baseUrl: 'https://gitlab.example.army.mil',
          group: 'aie',
          auth: { type: 'pat', tokenEnvVar: 'GITLAB_TOKEN' },
        },
      },
      domains: {},
    });
    expect(out).toContain(
      'config.systems."GitLab".auth: auth type "pat" is not valid for kind "gitlab". ' +
        'Allowed: "private-token".',
    );
  });

  it('no systems are defined', () => {
    const out = problemsFor({ version: 2, systems: {}, domains: {} });
    expect(out).toContain('config.systems: at least one system must be defined.');
  });

  it('no domains are configured', () => {
    const out = problemsFor(baseConfig({ domains: {} }));
    expect(out).toContain('config.domains: at least one domain must be configured.');
  });

  it('baseUrl is not a URL', () => {
    const out = problemsFor({
      version: 2,
      systems: { Jira: { ...JIRA, baseUrl: 'not-a-url' } },
      domains: {},
    });
    expect(out).toContain('config.systems.Jira.baseUrl');
  });

  it('reports several problems at once rather than stopping at the first', () => {
    const out = problemsFor({
      version: 2,
      systems: { Jira: { baseUrl: JIRA.baseUrl, auth: JIRA.auth } },
      domains: { workItems: { source: 'Nope', target: 'Jira' } },
    });
    expect(out).toContain('"projectKey" is required');
    expect(out).toContain('unknown system "Nope"');
  });
});

describe('tolerateMissingAdapters', () => {
  const emptyRegistry = buildRegistry([]);

  it('turns availability problems into warnings, keeping the config usable', () => {
    const result = parseConfig(baseConfig(), {
      registry: emptyRegistry,
      tolerateMissingAdapters: true,
    });
    expect(result.config.domains).toHaveLength(1);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.every((w) => w.kind === 'adapter-availability')).toBe(true);
  });

  it('still rejects real config errors', () => {
    expect(() =>
      parseConfig(baseConfig({ domains: { workItems: { source: 'Nope', target: 'Jira' } } }), {
        registry: emptyRegistry,
        tolerateMissingAdapters: true,
      }),
    ).toThrow(/unknown system "Nope"/);
  });

  it('fails without the flag when adapters are missing', () => {
    expect(() => parseConfig(baseConfig(), { registry: emptyRegistry })).toThrow(
      /not implemented in this build/,
    );
  });

  it('skips availability checks entirely when no registry is supplied', () => {
    const result = parseConfig(baseConfig());
    expect(result.warnings).toEqual([]);
    expect(result.config.domains).toHaveLength(1);
  });
});
