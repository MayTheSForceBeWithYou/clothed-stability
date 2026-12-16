import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { describeCredentialSource } from '@clothed-stability/core';
import type {
  AdapterRegistry,
  NormalizedConfig,
  NormalizedDomain,
  NormalizedSystem,
  PreflightReport,
} from '@clothed-stability/core';
import type { Logger } from '@clothed-stability/utils';
import { contextFor } from './orchestrator.js';

/**
 * Connectivity and credential preflight.
 *
 * Answers one question before any data moves: from *this host*, can the tool
 * reach each system, authenticate, and read what it needs? Every check runs
 * through the dry-run write guard, so it is read-only by construction, and every
 * system is checked even when an earlier one fails, so one run lists all the
 * problems (a blocked proxy, an expired token, a wrong project name) together.
 */

export interface PreflightCheck {
  readonly domain: string;
  readonly role: 'source' | 'target';
  readonly system: string;
  readonly kind: string;
  readonly baseUrl: string;
  /** The credential's *source*, e.g. `env:ADO_SOURCE_PAT`. Never its value. */
  readonly credential: string;
  readonly ok: boolean;
  readonly detectedVersion?: string;
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
  readonly durationMs: number;
}

export interface PreflightRunReport {
  readonly configPath: string;
  readonly generatedAt: string;
  readonly ok: boolean;
  readonly checks: readonly PreflightCheck[];
  readonly summary: { readonly passed: number; readonly failed: number };
  /** Facts about this host that explain most network failures. No secrets. */
  readonly environment: Readonly<Record<string, string>>;
}

export interface CredentialIssue {
  readonly systemName: string;
  readonly message: string;
}

export interface RunPreflightOptions {
  readonly config: NormalizedConfig;
  readonly configPath: string;
  readonly registry: AdapterRegistry;
  readonly credentials: ReadonlyMap<string, string>;
  /** Systems whose credential could not be resolved; reported as failed checks. */
  readonly credentialProblems?: readonly CredentialIssue[];
  readonly logger: Logger;
  readonly domains?: readonly string[];
  readonly fetchFn?: typeof fetch;
  /** Injected for tests; defaults to the real process environment. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly nodeVersion?: string;
}

/** Environment facts worth printing. Paths and flags only: never a credential. */
export function describeEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  nodeVersion: string,
): Record<string, string> {
  const set = (name: string): string =>
    env[name] !== undefined && env[name] !== '' ? 'set' : 'not set';
  // Proxy URLs can embed credentials (http://user:pass@host), so only presence is shown.
  return {
    node: nodeVersion,
    NODE_USE_ENV_PROXY: env['NODE_USE_ENV_PROXY'] ?? 'not set',
    HTTPS_PROXY: set('HTTPS_PROXY') === 'set' || set('https_proxy') === 'set' ? 'set' : 'not set',
    HTTP_PROXY: set('HTTP_PROXY') === 'set' || set('http_proxy') === 'set' ? 'set' : 'not set',
    NO_PROXY: set('NO_PROXY') === 'set' || set('no_proxy') === 'set' ? 'set' : 'not set',
    NODE_EXTRA_CA_CERTS: env['NODE_EXTRA_CA_CERTS'] ?? 'not set',
  };
}

function failed(
  base: Omit<PreflightCheck, 'ok' | 'problems' | 'warnings' | 'durationMs'>,
  problem: string,
  durationMs = 0,
): PreflightCheck {
  return { ...base, ok: false, problems: [problem], warnings: [], durationMs };
}

async function checkSystem(
  role: 'source' | 'target',
  system: NormalizedSystem,
  domain: NormalizedDomain,
  options: RunPreflightOptions,
  run: (ctx: ReturnType<typeof contextFor>) => Promise<PreflightReport>,
): Promise<PreflightCheck> {
  const base = {
    domain: domain.domain,
    role,
    system: system.name,
    kind: system.kind,
    baseUrl: system.baseUrl,
    credential: describeCredentialSource(system.auth),
  } as const;

  const credentialProblem = options.credentialProblems?.find((p) => p.systemName === system.name);
  const token = options.credentials.get(system.name);
  if (credentialProblem !== undefined || token === undefined) {
    return failed(
      base,
      credentialProblem?.message ?? `systems."${system.name}": no credential was resolved`,
    );
  }

  const started = Date.now();
  try {
    const ctx = contextFor(system, token, role, domain, options, true);
    const result = await run(ctx);
    return {
      ...base,
      ok: result.ok,
      ...(result.detectedVersion !== undefined ? { detectedVersion: result.detectedVersion } : {}),
      problems: result.problems,
      warnings: result.warnings,
      durationMs: Date.now() - started,
    };
  } catch (error: unknown) {
    return failed(
      base,
      error instanceof Error ? error.message : String(error),
      Date.now() - started,
    );
  }
}

export async function runPreflight(options: RunPreflightOptions): Promise<PreflightRunReport> {
  const { config, registry } = options;
  const selected =
    options.domains === undefined
      ? config.domains
      : config.domains.filter((d) => options.domains?.includes(d.domain));

  const checks: PreflightCheck[] = [];
  for (const domain of selected) {
    const sourceSystem = config.systems.get(domain.source);
    const targetSystem = config.systems.get(domain.target);
    if (sourceSystem === undefined || targetSystem === undefined) continue;

    const source = registry.getSource<unknown>(sourceSystem.kind, domain.domain);
    const target = registry.getTarget<unknown>(targetSystem.kind, domain.domain);

    const [sourceCheck, targetCheck] = await Promise.all([
      source === undefined
        ? Promise.resolve(
            failed(
              {
                domain: domain.domain,
                role: 'source',
                system: sourceSystem.name,
                kind: sourceSystem.kind,
                baseUrl: sourceSystem.baseUrl,
                credential: describeCredentialSource(sourceSystem.auth),
              },
              `no source adapter for kind "${sourceSystem.kind}" and domain "${domain.domain}" in this build`,
            ),
          )
        : checkSystem('source', sourceSystem, domain, options, (ctx) => source.preflight(ctx)),
      target === undefined
        ? Promise.resolve(
            failed(
              {
                domain: domain.domain,
                role: 'target',
                system: targetSystem.name,
                kind: targetSystem.kind,
                baseUrl: targetSystem.baseUrl,
                credential: describeCredentialSource(targetSystem.auth),
              },
              `no target adapter for kind "${targetSystem.kind}" and domain "${domain.domain}" in this build`,
            ),
          )
        : checkSystem('target', targetSystem, domain, options, (ctx) => target.preflight(ctx)),
    ]);
    checks.push(sourceCheck, targetCheck);
  }

  const passed = checks.filter((c) => c.ok).length;
  return {
    configPath: options.configPath,
    generatedAt: new Date().toISOString(),
    ok: checks.length > 0 && passed === checks.length,
    checks,
    summary: { passed, failed: checks.length - passed },
    environment: describeEnvironment(options.env ?? {}, options.nodeVersion ?? 'unknown'),
  };
}

/** Plain-text pass/fail table for the operator. */
export function renderPreflightText(report: PreflightRunReport): string {
  const out: string[] = [];
  out.push(
    `Preflight: ${report.ok ? 'PASS' : 'FAIL'} (${String(report.summary.passed)} passed, ` +
      `${String(report.summary.failed)} failed)`,
  );
  out.push('All checks are read-only; nothing was written to any system.');
  out.push('');

  for (const check of report.checks) {
    out.push(
      `[${check.ok ? 'PASS' : 'FAIL'}] ${check.domain} ${check.role}: ${check.system} ` +
        `(${check.kind}) ${check.baseUrl}`,
    );
    out.push(
      `       credential ${check.credential}` +
        (check.detectedVersion !== undefined ? `, ${check.detectedVersion}` : '') +
        `, ${String(check.durationMs)} ms`,
    );
    for (const problem of check.problems) out.push(`       - ${problem}`);
    for (const warning of check.warnings) out.push(`       ! ${warning}`);
  }

  if (report.checks.length === 0) {
    out.push('No checks ran: the selected domains matched nothing in the config.');
  }

  out.push('');
  out.push('Host environment');
  for (const [key, value] of Object.entries(report.environment)) {
    out.push(`  ${key}: ${value}`);
  }
  if (!report.ok) {
    out.push('');
    out.push('See docs/RUNNING.md, "Troubleshooting connectivity", for what each failure means.');
  }
  return `${out.join('\n')}\n`;
}

export async function writePreflightReport(
  report: PreflightRunReport,
  jsonPath: string,
  text: string,
): Promise<{ readonly json: string; readonly text: string }> {
  const textPath = jsonPath.replace(/\.json$/i, '') + '.txt';
  await mkdir(dirname(jsonPath), { recursive: true });
  await Promise.all([
    writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf-8'),
    writeFile(textPath, text, 'utf-8'),
  ]);
  return { json: jsonPath, text: textPath };
}
