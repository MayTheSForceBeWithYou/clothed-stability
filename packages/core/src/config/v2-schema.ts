import { z } from 'zod';
import { DOMAIN_NAMES, SYSTEM_KINDS } from '../canonical/names.js';

/**
 * Configuration schema, version 2.
 *
 * Stage one of two. This validates *shape*: types, URL format, enums, and the
 * auth exclusivity rule. It deliberately does not validate per-kind required
 * fields -- expressing "projectKey is required when kind is jira" across a
 * record of heterogeneous systems produces an unreadable schema and worse error
 * messages. Those checks are stage two, in `validate.ts`, which also has the
 * registry available. See SPEC.md section 9.5.
 */

const SystemKindSchema = z.enum(SYSTEM_KINDS);
const DomainNameSchema = z.enum(DOMAIN_NAMES);

/**
 * Credential reference.
 *
 * Every variant references a secret rather than carrying one: an environment
 * variable name, or a path to a mounted secret file. There is deliberately no
 * field that accepts a literal token, so a user cannot paste one in and have it
 * work.
 */
const AuthSchema = z
  .discriminatedUnion('type', [
    z.object({
      type: z.literal('pat'),
      tokenEnvVar: z.string().min(1).optional(),
      tokenFile: z.string().min(1).optional(),
    }),
    z.object({
      type: z.literal('bearer'),
      tokenEnvVar: z.string().min(1).optional(),
      tokenFile: z.string().min(1).optional(),
    }),
    z.object({
      type: z.literal('private-token'),
      tokenEnvVar: z.string().min(1).optional(),
      tokenFile: z.string().min(1).optional(),
    }),
    z.object({
      type: z.literal('basic'),
      username: z.string().min(1),
      tokenEnvVar: z.string().min(1).optional(),
      tokenFile: z.string().min(1).optional(),
    }),
  ])
  .refine((a) => (a.tokenEnvVar !== undefined) !== (a.tokenFile !== undefined), {
    message: 'exactly one of tokenEnvVar or tokenFile must be set',
  });

const SystemSchema = z.object({
  /** Omit when the system name is itself canonical; see `inferSystemKind`. */
  kind: SystemKindSchema.optional(),
  baseUrl: z.string().url(),
  deployment: z.enum(['cloud', 'datacenter']).optional(),
  /** Azure DevOps. */
  project: z.string().min(1).optional(),
  /** Jira. */
  projectKey: z.string().min(1).optional(),
  /** Confluence. */
  spaceKey: z.string().min(1).optional(),
  /** GitLab. */
  group: z.string().min(1).optional(),
  apiVersion: z.string().min(1).optional(),
  auth: AuthSchema,
});

const DomainSchema = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
  /**
   * Per-domain mapping options: work item type to issue type, state to status,
   * field routing, user mapping. Shape is refined per domain when the mapping
   * layer lands; held as an opaque record until then so configs written now stay
   * loadable.
   */
  mapping: z.record(z.unknown()).default({}),
});

const ExecutionSchema = z
  .object({
    dryRun: z.boolean().default(false),
    logLevel: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
    concurrency: z.number().int().min(1).max(10).default(1),
    continueOnError: z.boolean().default(true),
    onCapabilityGap: z.enum(['fail', 'warn']).default('warn'),
    journalPath: z.string().min(1).default('./output/migration-journal.jsonl'),
    reportPath: z.string().min(1).default('./output/migration-report.json'),
  })
  .default({});

export const ConfigV2Schema = z.object({
  version: z.literal(2),
  systems: z.record(z.string().min(1), SystemSchema),
  domains: z.record(DomainNameSchema, DomainSchema),
  execution: ExecutionSchema,
});

export type ConfigV2 = z.infer<typeof ConfigV2Schema>;
export type SystemConfigV2 = z.infer<typeof SystemSchema>;
export type DomainConfigV2 = z.infer<typeof DomainSchema>;
export type AuthConfigV2 = z.infer<typeof AuthSchema>;
export type ExecutionConfigV2 = z.infer<typeof ExecutionSchema>;
export type AuthScheme = AuthConfigV2['type'];
