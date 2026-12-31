/** Colours, short codes and names for each attendance cell: HR's marks and the automatic statuses. */
export type Tone = { code: string; label: string; bg: string; fg: string };

/** What HR can choose on the attendance calendar (same list as the server). */
export const MARK_TONE: Record<string, Tone> = {
  present: { code: 'P', label: 'Present', bg: '#16a34a', fg: '#fff' },
  absent: { code: 'A', label: 'Absent', bg: '#dc2626', fg: '#fff' },
  half_day: { code: 'HD', label: 'Half day', bg: '#f97316', fg: '#fff' },
  early_leave: { code: 'EL', label: 'Left early', bg: '#eab308', fg: '#422006' },
  permission: { code: 'PM', label: 'Permission (short leave)', bg: '#14b8a6', fg: '#fff' },
  on_duty: { code: 'OD', label: 'On duty (outside work)', bg: '#4f46e5', fg: '#fff' },
  wfh: { code: 'WH', label: 'Work from home', bg: '#2563eb', fg: '#fff' },
  paid_holiday: { code: 'PH', label: 'Paid holiday', bg: '#9333ea', fg: '#fff' },
  week_off: { code: 'WO', label: 'Week off', bg: '#64748b', fg: '#fff' },
  paid_leave: { code: 'PL', label: 'Paid leave', bg: '#ca8a04', fg: '#fff' },
  unpaid_leave: { code: 'UL', label: 'Unpaid leave (LOP)', bg: '#be123c', fg: '#fff' },
};

/** Automatic statuses (from check-ins, approved leave, holidays and week offs): lighter, so HR's marks stand out. */
export const AUTO_TONE: Record<string, Tone> = {
  present: { code: 'P', label: 'Present (checked in)', bg: '#dcfce7', fg: '#166534' },
  wfh: { code: 'WH', label: 'Work from home (checked in)', bg: '#dbeafe', fg: '#1e40af' },
  leave: { code: 'L', label: 'Approved leave', bg: '#fef3c7', fg: '#92400e' },
  half_leave: { code: '½L', label: 'Half-day leave', bg: '#fef9c3', fg: '#854d0e' },
  half_day: { code: 'HD', label: 'Half day', bg: '#ffedd5', fg: '#9a3412' },
  holiday: { code: 'H', label: 'Holiday', bg: '#f3e8ff', fg: '#6b21a8' },
  weekoff: { code: 'WO', label: 'Week off', bg: '#f1f5f9', fg: '#475569' },
  absent: { code: 'A', label: 'Absent (no check-in)', bg: '#fee2e2', fg: '#991b1b' },
  untracked: { code: '·', label: 'Before HRMS', bg: '#f8fafc', fg: '#94a3b8' },
  upcoming: { code: '', label: 'Upcoming', bg: '#ffffff', fg: '#94a3b8' },
};

export const toneOf = (d: { status: string; mark?: string | null }): Tone => (d.mark && MARK_TONE[d.mark]) || AUTO_TONE[d.status] || AUTO_TONE.upcoming!;
