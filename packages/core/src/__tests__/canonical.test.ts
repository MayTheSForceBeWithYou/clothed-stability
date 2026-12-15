import { describe, expect, it } from 'vitest';
import {
  DOMAIN_NAMES,
  SYSTEM_KINDS,
  inferSystemKind,
  isDomainName,
  isSystemKind,
} from '../canonical/names.js';
import {
  RUN_ITEM_STATUSES,
  emptyStatusCounts,
  isDryRunOnlyStatus,
  isLiveRunOnlyStatus,
  isStatusAllowedForMode,
} from '../canonical/status.js';
import { isArtifactLink, refKey, userMappingKey } from '../canonical/primitives.js';
import type { CanonicalLink, CanonicalUser } from '../canonical/primitives.js';
import { isTestManagementWorkItemType } from '../canonical/entities.js';

describe('domain and system names', () => {
  it('declares the six migration domains', () => {
    expect(DOMAIN_NAMES).toEqual([
      'workItems',
      'wiki',
      'repos',
      'pipelines',
      'artifacts',
      'testPlans',
    ]);
  });

  it('does not treat variable groups as a domain', () => {
    expect(isDomainName('variableGroups')).toBe(false);
  });

  it('recognises known domains and rejects unknown ones', () => {
    expect(isDomainName('workItems')).toBe(true);
    expect(isDomainName('workitems')).toBe(false);
  });

  it('declares Azure DevOps Server as a distinct kind', () => {
    expect(SYSTEM_KINDS).toContain('azure-devops-server');
    expect(isSystemKind('azure-devops-server')).toBe(true);
  });

  it('infers a kind from a canonical system name', () => {
    expect(inferSystemKind('Azure DevOps Cloud')).toBe('azure-devops-cloud');
    expect(inferSystemKind('Jira')).toBe('jira');
    expect(inferSystemKind('GitLab')).toBe('gitlab');
  });

  it('infers nothing for a non-canonical name, so config must declare a kind', () => {
    expect(inferSystemKind('ADO Target')).toBeUndefined();
    expect(inferSystemKind('jira')).toBeUndefined();
  });
});

describe('run item status', () => {
  it('replaces the three previous vocabularies with one', () => {
    expect(RUN_ITEM_STATUSES).toEqual([
      'created',
      'updated',
      'unchanged',
      'would-create',
      'would-update',
      'skipped',
      'failed',
    ]);
  });

  it('separates dry-run-only from live-only statuses', () => {
    expect(isDryRunOnlyStatus('would-create')).toBe(true);
    expect(isDryRunOnlyStatus('created')).toBe(false);
    expect(isLiveRunOnlyStatus('updated')).toBe(true);
    expect(isLiveRunOnlyStatus('would-update')).toBe(false);
  });

  // The invariant the contract suites assert: a dry run can never report a write.
  it('forbids write statuses in a dry run', () => {
    expect(isStatusAllowedForMode('created', true)).toBe(false);
    expect(isStatusAllowedForMode('updated', true)).toBe(false);
    expect(isStatusAllowedForMode('would-create', true)).toBe(true);
  });

  it('forbids would-* statuses in a live run', () => {
    expect(isStatusAllowedForMode('would-create', false)).toBe(false);
    expect(isStatusAllowedForMode('created', false)).toBe(true);
  });

  it('allows the mode-neutral statuses in either mode', () => {
    for (const status of ['unchanged', 'skipped', 'failed'] as const) {
      expect(isStatusAllowedForMode(status, true)).toBe(true);
      expect(isStatusAllowedForMode(status, false)).toBe(true);
    }
  });

  it('starts every tally at zero for all keys', () => {
    const counts = emptyStatusCounts();
    expect(Object.keys(counts).sort()).toEqual([...RUN_ITEM_STATUSES].sort());
    expect(Object.values(counts).every((n) => n === 0)).toBe(true);
  });
});

describe('canonical primitives', () => {
  it('prefers the most stable identifier when mapping a user', () => {
    const full: CanonicalUser = {
      displayName: 'Alice Example',
      uniqueName: 'alice@example.mil',
      email: 'alice.example@example.mil',
      sourceId: 'desc-123',
    };
    expect(userMappingKey(full)).toBe('alice@example.mil');
    expect(userMappingKey({ displayName: 'A', email: 'a@b.mil' })).toBe('a@b.mil');
    expect(userMappingKey({ displayName: 'A', sourceId: 'd' })).toBe('d');
  });

  // A display name alone is not a usable key: callers must see undefined, not a guess.
  it('returns undefined when only a display name is known', () => {
    expect(userMappingKey({ displayName: 'Alice Example' })).toBeUndefined();
  });

  it('classifies artifact links, which have no entity to resolve to', () => {
    const link = (kind: CanonicalLink['kind']): CanonicalLink => ({
      kind,
      target: { system: 'Azure DevOps Cloud', domain: 'workItems', id: '1' },
    });
    expect(isArtifactLink(link('commit'))).toBe(true);
    expect(isArtifactLink(link('pull-request'))).toBe(true);
    expect(isArtifactLink(link('build'))).toBe(true);
    expect(isArtifactLink(link('parent'))).toBe(false);
    expect(isArtifactLink(link('related'))).toBe(false);
  });

  it('builds a stable ref key across systems and domains', () => {
    expect(refKey({ system: 'Azure DevOps Cloud', domain: 'workItems', id: '42' })).toBe(
      'Azure DevOps Cloud workItems 42',
    );
    // Same numeric id in a different domain must not collide.
    expect(refKey({ system: 'Azure DevOps Cloud', domain: 'wiki', id: '42' })).not.toBe(
      refKey({ system: 'Azure DevOps Cloud', domain: 'workItems', id: '42' }),
    );
  });
});

describe('test-management work item types', () => {
  it('identifies the ADO types that belong to the testPlans domain', () => {
    expect(isTestManagementWorkItemType('Test Case')).toBe(true);
    expect(isTestManagementWorkItemType('Shared Steps')).toBe(true);
    expect(isTestManagementWorkItemType('User Story')).toBe(false);
    expect(isTestManagementWorkItemType('Bug')).toBe(false);
  });
});
