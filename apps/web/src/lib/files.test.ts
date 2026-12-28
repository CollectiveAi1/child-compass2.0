import { describe, expect, it } from 'vitest';
import { audienceChoices, categoryLabel, isStaffRecord, sharedWith, staffFileChoices } from './files';

describe('staff file sharing labels', () => {
  it('offers directors and teachers a staff-file choice, and families none', () => {
    expect(audienceChoices('admin').map(choice => choice.value)).toContain('person');
    expect(audienceChoices('teacher').find(choice => choice.value === 'person')?.label).toMatch(/my own staff file/i);
    expect(audienceChoices('parent')).toEqual([]);
  });

  it('lets directors, not teachers, hide a staff-file document from that person', () => {
    expect(staffFileChoices('admin').map(choice => choice.value)).toEqual(['person', 'admins']);
    expect(staffFileChoices('teacher').map(choice => choice.value)).toEqual(['person']);
    expect(isStaffRecord({ audience: 'admins', staffId: 'user-k' })).toBe(true);
    expect(isStaffRecord({ audience: 'admins' })).toBe(false);
    expect(isStaffRecord({ audience: 'staff', staffId: 'user-k' })).toBe(false);
    const data = { classrooms: [], children: [], staff: [{ id: 'user-k', name: 'Keonna Scott' }] } as unknown as Parameters<typeof sharedWith>[1];
    expect(sharedWith({ audience: 'admins', staffId: 'user-k' } as never, data)).toBe('Directors only (Keonna Scott’s staff file)');
    expect(sharedWith({ audience: 'admins' } as never, data)).toBe('Directors only');
  });

  it('names whose staff file a document is in', () => {
    const data = { classrooms: [], children: [], staff: [{ id: 'user-k', name: 'Keonna Scott' }] } as unknown as Parameters<typeof sharedWith>[1];
    expect(sharedWith({ audience: 'person', staffId: 'user-k' } as never, data)).toBe('Keonna Scott’s staff file');
    expect(sharedWith({ audience: 'person', staffId: 'gone' } as never, data)).toBe('One staff member');
    expect(categoryLabel('personnel')).toBe('Staff records');
  });
});
