import { describe, expect, it, vi } from 'vitest';
import { runWorkItemTargetContract } from '@clothed-stability/core/testing';
import { createFakeContext, createFakeWorkItem } from '@clothed-stability/core/testing';
import type { AdapterContext, CanonicalWorkItem, LinkPassEntry } from '@clothed-stability/core';
import type { IJiraClient, JiraIssue, JiraTransition } from '../types.js';
import { createJiraWorkItemTarget, toJiraFields } from '../work-item-target.js';

/**
 * The Jira Data Center target against the shared contract suite, plus the
 * behaviour the contract cannot express -- chiefly the transition constraint.
 */

/** Mapping drawn from docs/JIRA_SETUP_GUIDE.md sections 5.2 and 5.3. */
const MAPPING = {
  types: {
    Task: 'Sub-task',
    'User Story': 'Story',
    Bug: 'Bug',
    Feature: 'Epic',
    'Technical Enabler': 'Technical Enabler',
  },
  states: {
    New: 'To Do',
    Active: 'In Progress',
    Development: 'In Progress',
    Closed: 'Closed',
    Removed: 'Closed',
  },
};

interface FakeJira {
  readonly client: IJiraClient;
  writes(): number;
  readonly createIssue: ReturnType<typeof vi.fn>;
  readonly updateIssue: ReturnType<typeof vi.fn>;
  readonly transitionIssue: ReturnType<typeof vi.fn>;
  readonly getTransitions: ReturnType<typeof vi.fn>;
  readonly addComment: ReturnType<typeof vi.fn>;
  readonly addAttachment: ReturnType<typeof vi.fn>;
  readonly createIssueLink: ReturnType<typeof vi.fn>;
}

interface FakeJiraOptions {
  /** Statuses the workflow can reach. An absent one must be reported. */
  readonly reachableStatuses?: readonly string[];
  readonly issueTypes?: readonly string[];
  readonly deploymentType?: string;
  readonly failProject?: boolean;
}

function fakeJira(options: FakeJiraOptions = {}): FakeJira {
  const reachable = options.reachableStatuses ?? ['To Do', 'In Progress', 'Closed'];
  const issueTypes = options.issueTypes ?? [
    'Sub-task',
    'Story',
    'Bug',
    'Epic',
    'Technical Enabler',
  ];

  const store = new Map<string, JiraIssue>();
  let writes = 0;
  let next = 1;

  const createIssue = vi.fn((fields: Record<string, unknown>) => {
    writes += 1;
    const key = `AIE-${String(next++)}`;
    store.set(key, { id: key, key, fields });
    return Promise.resolve({ id: key, key, self: `https://jira.invalid/browse/${key}` });
  });

  const updateIssue = vi.fn((issueKey: string, fields: Record<string, unknown>) => {
    writes += 1;
    const current = store.get(issueKey);
    store.set(issueKey, {
      id: issueKey,
      key: issueKey,
      fields: { ...current?.fields, ...fields },
    });
    return Promise.resolve();
  });

  const transitionIssue = vi.fn(() => {
    writes += 1;
    return Promise.resolve();
  });

  const getTransitions = vi.fn(
    (): Promise<readonly JiraTransition[]> =>
      Promise.resolve(
        reachable.map((name, i) => ({
          id: String(i + 1),
          name: `To ${name}`,
          to: { id: String(i + 1), name },
        })),
      ),
  );

  const addComment = vi.fn(() => {
    writes += 1;
    return Promise.resolve();
  });
  const addAttachment = vi.fn(() => {
    writes += 1;
    return Promise.resolve();
  });
  const createIssueLink = vi.fn(() => {
    writes += 1;
    return Promise.resolve();
  });

  const client = {
    addComment,
    addAttachment,
    createIssueLink,
    getIssueLinkTypes: vi.fn(() =>
      Promise.resolve([
        { id: '1', name: 'Relates', inward: 'relates to', outward: 'relates to' },
        { id: '2', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      ]),
    ),
    serverInfo: vi.fn(() =>
      Promise.resolve({
        version: '9.12.4',
        deploymentType: options.deploymentType ?? 'Server',
      }),
    ),
    getProject: vi.fn(() =>
      options.failProject === true
        ? Promise.reject(new Error('404 Not Found'))
        : Promise.resolve({
            id: '1',
            key: 'AIE',
            name: 'AIE',
            issueTypes: issueTypes.map((name, i) => ({
              id: String(i + 1),
              name,
              subtask: name === 'Sub-task',
            })),
          }),
    ),
    getCreateMeta: vi.fn(() => Promise.resolve({ issueTypeName: 'Story', fields: [] })),
    createIssue,
    updateIssue,
    getIssue: vi.fn((issueKey: string) =>
      Promise.resolve(store.get(issueKey) ?? { id: issueKey, key: issueKey, fields: {} }),
    ),
    getTransitions,
    transitionIssue,
  } as unknown as IJiraClient;

  return {
    client,
    writes: () => writes,
    createIssue,
    updateIssue,
    transitionIssue,
    getTransitions,
    addComment,
    addAttachment,
    createIssueLink,
  };
}

function jiraContext(
  overrides?: Partial<AdapterContext>,
  mapping: Record<string, unknown> = MAPPING,
): AdapterContext {
  const base = createFakeContext({ systemName: 'Jira', kind: 'jira' });
  return {
    ...base,
    connection: {
      ...base.connection,
      deployment: 'datacenter',
      settings: { projectKey: 'AIE' },
    },
    mapping,
    ...overrides,
  };
}

let currentJira = fakeJira();

runWorkItemTargetContract({
  name: 'jira (Data Center)',
  createAdapter: () => {
    currentJira = fakeJira();
    return createJiraWorkItemTarget({ clientFactory: () => currentJira.client });
  },
  createContext: (overrides?: Partial<AdapterContext>) => jiraContext(overrides),
  createItem: (overrides?: Partial<CanonicalWorkItem>) =>
    createFakeWorkItem('Azure DevOps Cloud', '1', overrides),
  mutatingRequestCount: () => currentJira.writes(),
});

describe('the transition constraint', () => {
  // Jira cannot create an issue in an arbitrary status, so every create is
  // followed by a transition to the mapped status.
  it('creates in the initial status and then transitions', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const outcome = await target.upsert(
      jiraContext(),
      createFakeWorkItem('src', '1', { type: 'Bug', state: 'Closed' }),
      undefined,
    );

    expect(outcome.action).toBe('created');
    expect(jira.createIssue).toHaveBeenCalledTimes(1);
    expect(jira.transitionIssue).toHaveBeenCalledTimes(1);
  });

  it('fails with an actionable message when the workflow cannot reach the status', async () => {
    const jira = fakeJira({ reachableStatuses: ['To Do'] });
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await expect(
      target.upsert(
        jiraContext(),
        createFakeWorkItem('src', '1', { type: 'Bug', state: 'Closed' }),
        undefined,
      ),
    ).rejects.toThrow(/cannot transition AIE-1 to "Closed": the workflow offers To Do/);
  });

  it('tells the operator how to fix an unreachable status', async () => {
    const jira = fakeJira({ reachableStatuses: ['To Do'] });
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await expect(
      target.upsert(
        jiraContext(),
        createFakeWorkItem('src', '1', { type: 'Bug', state: 'Closed' }),
        undefined,
      ),
    ).rejects.toThrow(/global transition, or use a migration workflow scheme/);
  });

  // Jira requires a resolution on the transition screen for Done statuses.
  it('sets a resolution when transitioning into a closing status', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await target.upsert(
      jiraContext(),
      createFakeWorkItem('src', '1', { type: 'Bug', state: 'Closed' }),
      undefined,
    );

    const [, , fields] = jira.transitionIssue.mock.calls[0] as [string, string, unknown];
    expect(fields).toEqual({ resolution: { name: 'Done' } });
  });

  // ADO `Removed` is not "Done"; it is rejected work.
  it("uses Won't Do for a removed item rather than Done", async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await target.upsert(
      jiraContext(),
      createFakeWorkItem('src', '1', { type: 'Bug', state: 'Removed' }),
      undefined,
    );

    const [, , fields] = jira.transitionIssue.mock.calls[0] as [string, string, unknown];
    expect(fields).toEqual({ resolution: { name: "Won't Do" } });
  });

  it('sets no resolution for a non-closing status', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await target.upsert(
      jiraContext(),
      createFakeWorkItem('src', '1', { type: 'Task', state: 'Active' }),
      undefined,
    );

    const [, , fields] = jira.transitionIssue.mock.calls[0] as [string, string, unknown];
    expect(fields).toBeUndefined();
  });
});

describe('type and state mapping', () => {
  it('maps an ADO type to the configured Jira issue type', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await target.upsert(
      jiraContext(),
      createFakeWorkItem('src', '1', { type: 'User Story', state: 'New' }),
      undefined,
    );

    const [fields] = jira.createIssue.mock.calls[0] as [Record<string, unknown>];
    expect(fields['issuetype']).toEqual({ name: 'Story' });
  });

  // Inventing a type would land on thousands of issues before anyone noticed.
  it('fails on an unmapped type by default', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await expect(
      target.upsert(
        jiraContext(),
        createFakeWorkItem('src', '4821', { type: 'Situation Report', state: 'New' }),
        undefined,
      ),
    ).rejects.toThrow(
      /no mapping for source work item type "Situation Report" \(seen on source item 4821\)/,
    );
    expect(jira.createIssue).not.toHaveBeenCalled();
  });

  it('warns instead of failing when onUnmappedType is "warn"', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const outcome = await target.upsert(
      jiraContext(undefined, { ...MAPPING, onUnmappedType: 'warn' }),
      createFakeWorkItem('src', '1', { type: 'Risk', state: 'New' }),
      undefined,
    );

    expect(outcome.warnings?.join(' ')).toContain('no mapping for source work item type "Risk"');
    expect(jira.createIssue).not.toHaveBeenCalled();
  });

  it('fails on an unmapped state by default', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await expect(
      target.upsert(
        jiraContext(),
        createFakeWorkItem('src', '99', { type: 'Task', state: 'PO Validation' }),
        undefined,
      ),
    ).rejects.toThrow(/no mapping for source state "PO Validation" \(seen on source item 99\)/);
  });
});

describe('field mapping', () => {
  const mapping = {
    types: MAPPING.types,
    states: MAPPING.states,
    areaPathStrategy: 'component' as const,
    iterationPathStrategy: 'label' as const,
    users: { 'alice@example.mil': 'alice' },
    fields: { 'Custom.ContractLineItem': 'customfield_10042' },
    unmappedUser: 'leave-unassigned' as const,
    onUnmappedType: 'fail' as const,
    onUnmappedState: 'fail' as const,
    doneResolution: 'Done',
    rejectedStates: ['Removed'],
    rejectedResolution: "Won't Do",
  };

  it('maps the area-path leaf to a component', () => {
    const fields = toJiraFields(
      createFakeWorkItem('src', '1', { areaPath: ['AIE', 'Shared Services', 'Data'] }),
      mapping,
      'AIE',
      'Story',
    );
    expect(fields['components']).toEqual([{ name: 'Data' }]);
  });

  it('ignores an area path that is only the project root', () => {
    const fields = toJiraFields(
      createFakeWorkItem('src', '1', { areaPath: ['AIE'] }),
      mapping,
      'AIE',
      'Story',
    );
    expect(fields['components']).toBeUndefined();
  });

  it('maps the iteration leaf to a label, since sprints need board ids', () => {
    const fields = toJiraFields(
      createFakeWorkItem('src', '1', { iterationPath: ['AIE', 'PI-11', 'Sprint 3'] }),
      mapping,
      'AIE',
      'Story',
    );
    expect(fields['labels']).toContain('Sprint-3');
  });

  it('carries tags through as labels and de-duplicates', () => {
    const fields = toJiraFields(
      createFakeWorkItem('src', '1', {
        tags: ['auth', 'high-priority'],
        iterationPath: ['AIE', 'auth'],
      }),
      mapping,
      'AIE',
      'Story',
    );
    expect(fields['labels']).toEqual(['auth', 'high-priority']);
  });

  it('maps a known user to the Data Center account name', () => {
    const fields = toJiraFields(
      createFakeWorkItem('src', '1', {
        assignedTo: { displayName: 'Alice', uniqueName: 'alice@example.mil' },
      }),
      mapping,
      'AIE',
      'Story',
    );
    expect(fields['assignee']).toEqual({ name: 'alice' });
  });

  it('leaves an unmapped user unassigned rather than guessing', () => {
    const fields = toJiraFields(
      createFakeWorkItem('src', '1', {
        assignedTo: { displayName: 'Bob', uniqueName: 'bob@example.mil' },
      }),
      mapping,
      'AIE',
      'Story',
    );
    expect(fields['assignee']).toBeUndefined();
  });

  it('routes a configured custom field by its ADO reference name', () => {
    const fields = toJiraFields(
      createFakeWorkItem('src', '1', {
        extensions: { 'Custom.ContractLineItem': 'CLIN-0003' },
      }),
      mapping,
      'AIE',
      'Story',
    );
    expect(fields['customfield_10042']).toBe('CLIN-0003');
  });

  it('passes description through without inventing a format', () => {
    const fields = toJiraFields(
      createFakeWorkItem('src', '1', {
        description: { format: 'html', value: '<p>details</p>' },
      }),
      mapping,
      'AIE',
      'Story',
    );
    expect(fields['description']).toBe('<p>details</p>');
  });
});

describe('preflight', () => {
  it('records the detected version', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });
    const report = await target.preflight(jiraContext());

    expect(report.ok).toBe(true);
    expect(report.detectedVersion).toBe('Jira 9.12.4 (Server)');
  });

  // Q2 is answered as Data Center; Cloud needs REST v3, ADF and accountId.
  it('refuses a Cloud deployment with a clear reason', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const report = await target.preflight(
      jiraContext({
        connection: {
          ...jiraContext().connection,
          deployment: 'cloud',
        },
      }),
    );

    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toContain('Jira Cloud is not implemented in this build');
    expect(report.problems.join(' ')).toContain('Atlassian Document Format');
  });

  // A wrong declaration silently selects the wrong API, so probe and compare.
  it('fails when the server reports Cloud but config declared Data Center', async () => {
    const jira = fakeJira({ deploymentType: 'Cloud' });
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });
    const report = await target.preflight(jiraContext());

    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toContain('the server reports Cloud');
  });

  // Catching this here beats failing on the first item of that type.
  it('reports a mapped issue type that does not exist in the project', async () => {
    const jira = fakeJira({ issueTypes: ['Story', 'Bug'] });
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });
    const report = await target.preflight(jiraContext());

    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toContain('issue type "Sub-task" does not exist');
    expect(report.problems.join(' ')).toContain('Available: Story, Bug.');
  });

  it('warns when the type map is empty, which would stop the run immediately', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });
    const report = await target.preflight(jiraContext(undefined, {}));

    expect(report.ok).toBe(true);
    expect(report.warnings.join(' ')).toContain('mapping.types is empty');
    expect(report.warnings.join(' ')).toContain('mapping.states is empty');
  });

  it('fails when projectKey is missing', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });
    const base = jiraContext();
    const report = await target.preflight({
      ...base,
      connection: { ...base.connection, settings: {} },
    });

    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toContain('"projectKey" is required');
  });

  it('fails when the project cannot be read', async () => {
    const jira = fakeJira({ failProject: true });
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });
    const report = await target.preflight(jiraContext());

    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toContain('cannot read project "AIE"');
  });
});

describe('dropped content', () => {
  it('reports revisions as unrecreatable rather than dropping them silently', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const outcome = await target.upsert(
      jiraContext(),
      createFakeWorkItem('src', '1', {
        type: 'Task',
        state: 'Active',
        revisions: [
          {
            revision: 1,
            changedBy: { displayName: 'Alice' },
            changedAt: new Date('2026-01-01T00:00:00Z'),
            changes: {},
          },
        ],
      }),
      undefined,
    );

    expect(outcome.warnings?.join(' ')).toContain(
      "Jira's changelog is system-generated and cannot be recreated",
    );
  });
});

describe('comments', () => {
  const withComment = (): CanonicalWorkItem =>
    createFakeWorkItem('src', '1', {
      type: 'Task',
      state: 'Active',
      comments: [
        {
          sourceId: 'c1',
          author: { displayName: 'Alice Example', uniqueName: 'alice@example.mil' },
          createdAt: new Date('2026-02-03T04:05:06Z'),
          body: { format: 'html', value: '<p>Looks good</p>' },
        },
      ],
    });

  it('writes each comment', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await target.upsert(jiraContext(), withComment(), undefined);
    expect(jira.addComment).toHaveBeenCalledTimes(1);
  });

  // Jira attributes every comment to the authenticating account, so the original
  // author and date have to survive in the body itself.
  it('prefixes the original author and date, since Jira cannot attribute it', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await target.upsert(jiraContext(), withComment(), undefined);

    const [, body] = jira.addComment.mock.calls[0] as [string, string];
    expect(body).toContain('alice@example.mil');
    expect(body).toContain('2026-02-03');
    expect(body).toContain('<p>Looks good</p>');
  });

  it('records a comment failure as a warning without failing the item', async () => {
    const jira = fakeJira();
    jira.addComment.mockRejectedValueOnce(new Error('comment rejected'));
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const outcome = await target.upsert(jiraContext(), withComment(), undefined);

    expect(outcome.action).toBe('created');
    expect(outcome.warnings?.join(' ')).toContain('comment c1 could not be added');
  });

  it('no longer reports comments as dropped', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });
    const outcome = await target.upsert(jiraContext(), withComment(), undefined);
    expect(outcome.warnings ?? []).not.toContain(expect.stringContaining('dropped 1 comment(s)'));
  });
});

describe('attachments', () => {
  function withAttachment(sizeBytes?: number): CanonicalWorkItem {
    return createFakeWorkItem('src', '1', {
      type: 'Task',
      state: 'Active',
      attachments: [
        {
          name: 'spec.pdf',
          sourceUrl: 'https://dev.azure.com/org/_apis/wit/attachments/g',
          ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        },
      ],
    });
  }

  function contextWithContent(bytes = new Uint8Array([1, 2, 3])): AdapterContext {
    return jiraContext({
      fetchAttachment: () =>
        Promise.resolve({ name: 'spec.pdf', contentType: 'application/pdf', bytes }),
    });
  }

  it('fetches content from the source and uploads it', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await target.upsert(contextWithContent(), withAttachment(), undefined);

    expect(jira.addAttachment).toHaveBeenCalledTimes(1);
    const [, name, bytes, contentType] = jira.addAttachment.mock.calls[0] as [
      string,
      string,
      Uint8Array,
      string,
    ];
    expect(name).toBe('spec.pdf');
    expect(bytes.byteLength).toBe(3);
    expect(contentType).toBe('application/pdf');
  });

  // A target adapter holds only its own credentials.
  it('reports attachments as dropped when the source cannot supply content', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const outcome = await target.upsert(jiraContext(), withAttachment(), undefined);

    expect(jira.addAttachment).not.toHaveBeenCalled();
    expect(outcome.warnings?.join(' ')).toContain('the source cannot supply attachment content');
  });

  // One 60 MB video must not stop a 49,063-item migration.
  it('skips an oversized attachment by its declared size, without downloading it', async () => {
    const jira = fakeJira();
    const fetchAttachment = vi.fn();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const outcome = await target.upsert(
      jiraContext({ fetchAttachment: fetchAttachment as never }),
      withAttachment(60 * 1024 * 1024),
      undefined,
    );

    expect(fetchAttachment).not.toHaveBeenCalled();
    expect(jira.addAttachment).not.toHaveBeenCalled();
    expect(outcome.warnings?.join(' ')).toContain('over the');
  });

  it('skips an attachment that turns out oversized only after download', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const outcome = await target.upsert(
      contextWithContent(new Uint8Array(11 * 1024 * 1024)),
      withAttachment(),
      undefined,
    );

    expect(jira.addAttachment).not.toHaveBeenCalled();
    expect(outcome.warnings?.join(' ')).toContain('over the limit');
  });

  it('records an upload failure without failing the item', async () => {
    const jira = fakeJira();
    jira.addAttachment.mockRejectedValueOnce(new Error('413 Payload Too Large'));
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const outcome = await target.upsert(contextWithContent(), withAttachment(), undefined);

    expect(outcome.action).toBe('created');
    expect(outcome.warnings?.join(' ')).toContain('spec.pdf" could not be migrated');
  });
});

describe('link pass', () => {
  const ref = (id: string): CanonicalWorkItem['ref'] => ({
    system: 'Azure DevOps Cloud',
    domain: 'workItems',
    id,
  });

  function entry(targetId: string, links: CanonicalWorkItem['links']): LinkPassEntry {
    return { source: ref('1'), targetId, links };
  }

  const relatedLink = (toId: string): CanonicalWorkItem['links'][number] => ({
    kind: 'related',
    target: ref(toId),
  });

  it('creates a link once both ends exist', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const result = await target.linkPass?.(
      jiraContext(),
      [entry('AIE-1', [relatedLink('2')])],
      () => 'AIE-2',
    );

    expect(result?.created).toBe(1);
    expect(jira.createIssueLink).toHaveBeenCalledWith('Relates', 'AIE-1', 'AIE-2', undefined);
  });

  // The reason a second pass exists at all.
  it('reports a link whose target was never migrated rather than dropping it', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const result = await target.linkPass?.(
      jiraContext(),
      [entry('AIE-1', [relatedLink('99999')])],
      () => undefined,
    );

    expect(result?.created).toBe(0);
    expect(result?.skipped).toBe(1);
    expect(result?.warnings.join(' ')).toContain('point outside the scope of this run');
    expect(jira.createIssueLink).not.toHaveBeenCalled();
  });

  // Parent/child is a field in Jira, not a link.
  it('reports hierarchy links as having no Jira link equivalent', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const result = await target.linkPass?.(
      jiraContext(),
      [entry('AIE-1', [{ kind: 'parent', target: ref('2') }])],
      () => 'AIE-2',
    );

    expect(result?.created).toBe(0);
    expect(result?.warnings.join(' ')).toContain('Parent/child is a field in Jira, not a link');
  });

  it('reverses direction for the kinds where Jira expects the opposite', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    await target.linkPass?.(
      jiraContext(),
      [entry('AIE-1', [{ kind: 'blocked-by', target: ref('2') }])],
      () => 'AIE-2',
    );

    // "AIE-2 blocks AIE-1", not the other way round.
    expect(jira.createIssueLink).toHaveBeenCalledWith('Blocks', 'AIE-2', 'AIE-1', undefined);
  });

  it('writes nothing during a dry run but still counts the plan', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const result = await target.linkPass?.(
      jiraContext({ dryRun: true }),
      [entry('AIE-1', [relatedLink('2')])],
      () => 'AIE-2',
    );

    expect(result?.created).toBe(1);
    expect(jira.createIssueLink).not.toHaveBeenCalled();
  });

  it('records a failed link without aborting the pass', async () => {
    const jira = fakeJira();
    jira.createIssueLink.mockRejectedValueOnce(new Error('link type not found'));
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const result = await target.linkPass?.(
      jiraContext(),
      [entry('AIE-1', [relatedLink('2')]), entry('AIE-3', [relatedLink('4')])],
      () => 'AIE-2',
    );

    expect(result?.created).toBe(1);
    expect(result?.skipped).toBe(1);
    expect(result?.warnings.join(' ')).toContain('link type not found');
  });
});

describe('capabilities after the write side', () => {
  it('claims comments, attachments and links, but never history', () => {
    const target = createJiraWorkItemTarget();
    expect(target.capabilities.comments).toBe(true);
    expect(target.capabilities.attachments).toBe(true);
    expect(target.capabilities.links).toBe(true);
    // Jira's changelog is system-generated; claiming it would be a lie.
    expect(target.capabilities.history).toBe(false);
  });

  it('still reports source-control links as dropped', async () => {
    const jira = fakeJira();
    const target = createJiraWorkItemTarget({ clientFactory: () => jira.client });

    const outcome = await target.upsert(
      jiraContext(),
      createFakeWorkItem('src', '1', {
        type: 'Task',
        state: 'Active',
        links: [
          {
            kind: 'commit',
            target: { system: 'src', domain: 'workItems', id: 'vstfs:///Git/Commit/abc' },
          },
        ],
      }),
      undefined,
    );

    expect(outcome.warnings?.join(' ')).toContain('source-control link(s)');
  });
});
