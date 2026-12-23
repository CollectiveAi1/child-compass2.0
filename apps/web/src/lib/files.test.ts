import { describe, expect, it } from 'vitest';
import { audienceChoices, categoryLabel, sharedWith } from './files';

describe('staff file sharing labels', () => {
  it('offers directors and teachers a staff-file choice, and families none', () => {
    expect(audienceChoices('admin').map(choice => choice.value)).toContain('person');
    expect(audienceChoices('teacher').find(choice => choice.value === 'person')?.label).toMatch(/my own staff file/i);
    expect(audienceChoices('parent')).toEqual([]);
  });

  it('names whose staff file a document is in', () => {
    const data = { classrooms: [], children: [], staff: [{ id: 'user-k', name: 'Keonna Scott' }] } as unknown as Parameters<typeof sharedWith>[1];
    expect(sharedWith({ audience: 'person', staffId: 'user-k' } as never, data)).toBe('Keonna Scott’s staff file');
    expect(sharedWith({ audience: 'person', staffId: 'gone' } as never, data)).toBe('One staff member');
    expect(categoryLabel('personnel')).toBe('Staff records');
  });
});
