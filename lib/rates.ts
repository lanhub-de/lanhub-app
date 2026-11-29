import type { T } from './i18n';

export type RateRow = {
  teacher_id: string; kind: string; band: string | null; market: string | null;
  package_lessons: number | null; student_id: string | null; group_id: string | null;
  amount: number | string; valid_from: string; currency?: string;
};

// A short line for the payouts table: "450 / 520" or "400 / 420–460".
// Only the general individual rates count; special ones stay on the Team page.
export function rateSummary(rows: RateRow[], t: T, today = new Date().toISOString().slice(0, 10)) {
  const current = new Map<string, RateRow>();
  for (const r of rows) {
    if (r.valid_from > today) continue;
    const key = [r.kind, r.band, r.market, r.package_lessons, r.student_id, r.group_id].join('|');
    const prev = current.get(key);
    if (!prev || prev.valid_from < r.valid_from) current.set(key, r);
  }
  const general = [...current.values()].filter((r) => r.kind === 'individual' && !r.market && !r.student_id && !r.group_id);
  const a = general.filter((r) => r.band === 'A' || r.band === null).map((r) => Number(r.amount));
  const b = general.filter((r) => r.band === 'B').map((r) => Number(r.amount));
  const span = (xs: number[]) => {
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    return lo === hi ? String(lo) : `${lo}–${hi}`;
  };
  if (a.length && b.length) return `${span(a)} / ${span(b)}`;
  if (a.length) return span(a);
  if (b.length) return span(b);
  if (current.size) return t('groupsClub');
  return '—';
}

// The teacher's hourly rate for an individual lesson, picked the way the
// database picks it when a lesson is held (write_lesson_pay): the most
// specific matching rate wins, then the newest.
export const payBand = (level: string | null | undefined) =>
  level == null ? null : level.toUpperCase().startsWith('A') ? 'A' : 'B';

export function individualRate(
  rows: RateRow[],
  q: { teacherId: string; studentId: string; market: string | null; level: string | null; pkgSize: number | null; date: string },
) {
  const band = payBand(q.level);
  const hits = rows.filter((r) => r.teacher_id === q.teacherId && r.kind === 'individual' && r.valid_from <= q.date
    && (r.band == null || r.band === band) && (r.market == null || r.market === q.market)
    && (r.package_lessons == null || r.package_lessons === q.pkgSize)
    && (r.student_id == null || r.student_id === q.studentId) && r.group_id == null);
  const score = (r: RateRow) => [r.student_id ? 1 : 0, r.market ? 1 : 0, r.package_lessons != null ? 1 : 0, r.band ? 1 : 0];
  hits.sort((a, b) => {
    const sa = score(a), sb = score(b);
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sb[i] - sa[i];
    return b.valid_from.localeCompare(a.valid_from);
  });
  return hits[0] ?? null;
}
