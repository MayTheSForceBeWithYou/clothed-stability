import { describe, it, expect } from 'vitest';
import type { AdoWorkItem } from '@clothed-stability/ado-client';
import { buildFieldsFromChange, mergeTags } from '../field-builder.js';
import type { UpdatePlan } from '../types.js';

function makePlan(workItem: Partial<AdoWorkItem>, change: UpdatePlan['change']): UpdatePlan {
  const base = { id: 1, title: 'Test', type: 'Task', state: 'Active', ...workItem };
  return {
    workItem: {
      ...base,
      fields: {
        'System.Id': base.id,
        'System.Title': base.title,
        'System.WorkItemType': base.type,
        'System.State': base.state,
        ...(base.tags !== undefined ? { 'System.Tags': base.tags.join('; ') } : {}),
        ...base.fields,
      },
    },
    status: 'planned',
    change,
  };
}

function tagsOf(fields: Record<string, string | number | boolean | null>): string[] {
  const value = fields['System.Tags'];
  expect(typeof value).toBe('string');
  return (value as string).split('; ');
}

describe('buildFieldsFromChange', () => {
  it('setFields are passed through unchanged', () => {
    const fields = buildFieldsFromChange(makePlan({}, { setFields: { 'System.Priority': 2 } }));
    expect(fields).toEqual({ 'System.Priority': 2 });
  });

  it('clearFields become null', () => {
    const fields = buildFieldsFromChange(makePlan({}, { clearFields: ['System.Description'] }));
    expect(fields['System.Description']).toBeNull();
  });

  it('addTags merges with existing tags and de-duplicates', () => {
    const fields = buildFieldsFromChange(
      makePlan({ tags: ['alpha', 'beta'] }, { tagsToAdd: ['gamma', 'alpha'] }),
    );
    const tags = tagsOf(fields);
    expect(tags).toContain('alpha');
    expect(tags).toContain('beta');
    expect(tags).toContain('gamma');
    expect(tags.filter((t) => t === 'alpha')).toHaveLength(1);
  });

  it('removeTags removes from existing tags case-insensitively', () => {
    const fields = buildFieldsFromChange(
      makePlan({ tags: ['Alpha', 'Beta', 'Gamma'] }, { tagsToRemove: ['beta'] }),
    );
    const tags = tagsOf(fields);
    expect(tags).toContain('Alpha');
    expect(tags).toContain('Gamma');
    expect(tags).not.toContain('Beta');
    expect(tags).not.toContain('beta');
  });

  it('mixed add/remove produces the correct merged tag string', () => {
    const fields = buildFieldsFromChange(
      makePlan(
        { tags: ['keep', 'remove-me'] },
        { tagsToAdd: ['new-tag'], tagsToRemove: ['remove-me'] },
      ),
    );
    const tags = tagsOf(fields);
    expect(tags).toContain('keep');
    expect(tags).toContain('new-tag');
    expect(tags).not.toContain('remove-me');
  });

  it('no tag changes emits no tags field', () => {
    const fields = buildFieldsFromChange(makePlan({}, { setFields: { 'System.Priority': 1 } }));
    expect(fields['System.Tags']).toBeUndefined();
  });

  it('handles empty existing tags when adding', () => {
    const fields = buildFieldsFromChange(makePlan({ tags: [] }, { tagsToAdd: ['new'] }));
    expect(fields['System.Tags']).toBe('new');
  });

  it('handles undefined existing tags when adding', () => {
    const fields = buildFieldsFromChange(makePlan({}, { tagsToAdd: ['new'] }));
    expect(fields['System.Tags']).toBe('new');
  });
});

describe('mergeTags', () => {
  it('trims and drops blank tags', () => {
    expect(mergeTags(['  spaced  ', '', '  '], ['  added '])).toEqual(['spaced', 'added']);
  });

  it('returns an empty array when everything is removed', () => {
    expect(mergeTags(['gone'], [], ['GONE'])).toEqual([]);
  });
});
