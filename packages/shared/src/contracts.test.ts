import { describe, expect, it } from 'vitest';
import { currentLessonPlan, nextAttendanceStatus, portalForRole } from './index';

describe('attendance workflow', () => {
  it('cycles expected children through present and went home', () => {
    expect(nextAttendanceStatus('expected')).toBe('present');
    expect(nextAttendanceStatus('present')).toBe('went_home');
    expect(nextAttendanceStatus('went_home')).toBe('expected');
  });
});

describe('role portals', () => {
  it('maps each role to a distinct portal', () => {
    expect(portalForRole('admin')).toBe('/admin');
    expect(portalForRole('teacher')).toBe('/teacher');
    expect(portalForRole('parent')).toBe('/parent');
  });
});

describe('currentLessonPlan', () => {
  const plans = [
    { id: 'a', classroomId: 'room-1', date: '2027-01-04' },
    { id: 'b', classroomId: 'room-1', date: '2027-01-11' },
    { id: 'c', classroomId: 'room-1', date: '2027-01-18' },
    { id: 'd', classroomId: 'room-2', date: '2027-01-12' },
  ];
  it('picks the latest plan on or before the day, for that classroom only', () => {
    expect(currentLessonPlan(plans, 'room-1', '2027-01-13')?.id).toBe('b');
    expect(currentLessonPlan(plans, 'room-1', '2027-01-18')?.id).toBe('c');
    expect(currentLessonPlan(plans, 'room-2', '2027-01-13')?.id).toBe('d');
  });
  it('picks the plan saved last when two share a day', () => {
    const sameDay = [...plans, { id: 'e', classroomId: 'room-1', date: '2027-01-11', updatedAt: '2027-01-10T09:00:00Z' }];
    expect(currentLessonPlan(sameDay, 'room-1', '2027-01-13')?.id).toBe('e');
  });
  it('falls back to the soonest upcoming plan, then to none', () => {
    expect(currentLessonPlan(plans, 'room-1', '2026-12-28')?.id).toBe('a');
    expect(currentLessonPlan(plans, 'room-3', '2027-01-13')).toBeUndefined();
  });
});
