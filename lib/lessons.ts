// Embeds name their foreign key: lesson_absences links lessons and students too,
// so a bare students(...) from lessons is ambiguous for the API (HTTP 300).
import type { SupabaseClient } from '@supabase/supabase-js';
import type { LessonView } from '@/components/LessonRow';

// How many lessons can still be booked for each student: lessons are planned
// only within a package (the lessons left there minus the ones already booked;
// the database enforces it). Students the caller does not work with are left out.
export async function bookingRooms(supabase: SupabaseClient, ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const { data } = await supabase.rpc('booking_room', { p_students: ids });
  return new Map(((data ?? []) as { student_id: string; room: number | string }[]).map((r) => [r.student_id, Number(r.room)]));
}

export const LESSON_SELECT =
  'id, starts_at, duration_min, status, kind, attendance, zoom_url, teacher_id, group_id, student_id, recording_url, homework_url, note, homework_text, students!lessons_student_id_fkey(full_name, level, zoom_url), groups!lessons_group_id_fkey(name, level, tz, zoom_url), profiles!lessons_teacher_id_fkey(full_name), pending_teacher, invites!lessons_pending_teacher_fkey(full_name), program_lessons(n, title, topic, homework_url, vocab_url, slides_url, teacher_note), lesson_pay!lesson_pay_lesson_id_fkey(amount), created_by, created_at, marked_at, lesson_moves(from_at, day_changed, late, moved_at, from_min, to_min)';

export type ProgramLessonInfo = {
  n: number; title: string; topic: string | null; homework_url: string | null; vocab_url: string | null;
  slides_url: string | null; teacher_note: string | null;
};

export type LessonDb = {
  id: string; starts_at: string; duration_min: number; status: string; kind: string; zoom_url: string | null; teacher_id: string;
  group_id?: string | null; student_id?: string | null; recording_url?: string | null; homework_url?: string | null;
  note?: string | null; homework_text?: string | null; attendance?: number | null;
  program_lessons?: ProgramLessonInfo | null;
  students: { full_name: string; level: string | null; zoom_url?: string | null } | null;
  groups: { name: string; level: string | null; tz?: string; zoom_url?: string | null } | null;
  profiles?: { full_name: string } | null;
  pending_teacher?: string | null;
  lesson_pay?: { amount: number } | null;
  invites?: { full_name: string } | null;
  created_by?: string | null;
  created_at?: string;
  marked_at?: string | null;
  lesson_moves?: LessonMove[] | null;
};

export type LessonMove = { from_at: string; day_changed: boolean; late: boolean; moved_at: string; from_min?: number | null; to_min?: number | null };

// The move the school should see: the latest one to another day.
export function lastDayMove(l: Pick<LessonDb, 'lesson_moves'>) {
  const moves = (l.lesson_moves ?? []).filter((m) => m.day_changed).sort((a, b) => a.moved_at.localeCompare(b.moved_at));
  const last = moves.at(-1);
  return last ? { from: last.from_at, late: moves.some((m) => m.late) } : null;
}

// A length change the school should see: the first length booked → the current one.
export function lengthChange(l: Pick<LessonDb, 'lesson_moves' | 'duration_min'>) {
  const changes = (l.lesson_moves ?? []).filter((m) => m.from_min != null && m.to_min != null && m.from_min !== m.to_min)
    .sort((a, b) => a.moved_at.localeCompare(b.moved_at));
  if (!changes.length || changes[0].from_min === l.duration_min) return null;
  return { from: changes[0].from_min as number, to: l.duration_min };
}

// A teacher may delete her own booking before it starts, within a day of booking it.
export function canDeleteBooking(l: Pick<LessonDb, 'status' | 'starts_at' | 'created_by' | 'created_at'>, userId?: string, school = false) {
  if (school) return true; // the owner and the managers clean up any lesson
  if (!userId || l.status !== 'scheduled' || l.created_by !== userId || !l.created_at) return false;
  const now = Date.now();
  return new Date(l.starts_at).getTime() > now && now - new Date(l.created_at).getTime() < 24 * 3600e3;
}

// A lesson is planned first and held afterwards: from this day (Kyiv) a
// teacher books lessons for today and ahead, and an earlier day is entered by
// the school. The database enforces it; the forms only explain and guide.
export const TEACHER_NO_PAST_FROM = '2026-12-01';
export function teacherPastRule(role: string, now = new Date()): 'on' | 'soon' | undefined {
  if (role !== 'teacher' && role !== 'head_teacher') return undefined;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return today >= TEACHER_NO_PAST_FROM ? 'on' : 'soon';
}

// pendingLabel marks a lesson that waits for an invited teacher.
export function toView(l: LessonDb, withTeacher = false, pendingLabel = ''): LessonView {
  return {
    id: l.id, starts_at: l.starts_at, duration_min: l.duration_min, status: l.status, kind: l.kind, zoom_url: l.zoom_url,
    teacher_id: l.pending_teacher ? null : l.teacher_id,
    who: l.students?.full_name ?? l.groups?.name ?? '',
    level: l.students?.level ?? l.groups?.level ?? null,
    teacher_name: !withTeacher ? undefined
      : l.pending_teacher ? `${l.invites?.full_name ?? l.pending_teacher}${pendingLabel ? ` · ${pendingLabel}` : ''}`
        : l.profiles?.full_name,
    moved: lastDayMove(l),
    lengthChanged: lengthChange(l),
  };
}

// The Zoom link a lesson actually uses: its own, else the student's regular
// link, else the group's, else the teacher's own room (same order as lesson_zoom).
export function zoomOf(l: LessonDb, teacherZoom?: string | null) {
  return l.zoom_url ?? l.students?.zoom_url ?? l.groups?.zoom_url ?? teacherZoom ?? null;
}

// The package a student's next lesson takes its hour from: one valid now
// first, otherwise one whose month is over but still has lessons left
// (students stretch packages; the platform only notes it).
export function packageNow<T extends { status: string }>(rows: T[] | null | undefined): T | null {
  const list = rows ?? [];
  return list.find((p) => p.status === 'active') ?? list.find((p) => p.status === 'expired') ?? null;
}

export function packagesByStudent<T extends { student_id: string; status: string }>(rows: T[] | null | undefined): Map<string, T> {
  const by = new Map<string, T[]>();
  for (const p of rows ?? []) by.set(p.student_id, [...(by.get(p.student_id) ?? []), p]);
  return new Map([...by].map(([id, list]) => [id, packageNow(list)!]));
}

// A teacher may change a lesson's mark within 24 hours after setting it; later
// only the school changes it (the database checks the same rule).
export const MARK_EDIT_HOURS = 24;
export function markEditable(l: { status: string; marked_at?: string | null; created_at?: string | null }): boolean {
  if (l.status === 'scheduled' || l.status === 'rescheduled') return true;
  const at = l.marked_at ?? l.created_at;
  return !!at && Date.now() - new Date(at).getTime() < MARK_EDIT_HOURS * 3600e3;
}

// How many hours a lesson takes from a package (the database's lesson_units).
export const lessonUnits = (min: number | null | undefined) => Math.round(((min || 60) / 60) * 100) / 100;

// When a student's paid lessons are used up and there is no new package yet,
// the managers are waiting for a decision on renewing, so the teacher holds
// lessons with her for now. `onHold`: students in that state (only students
// who have had a package; a brand-new student without one is left alone).
// `held`: booked individual lessons that no longer fit in what is paid,
// counted in order from the earliest. `finishing`: students who are not
// continuing: the school decided they take the rest of the package and nobody
// waits on them, so they count from the whole package, not from what is paid.
export type PkgLeft = { student_id: string; status: string; lessons_total: number; lessons_used: number | string; paid_lessons?: number | null };
export function holdPlan(
  pkgs: PkgLeft[] | null | undefined,
  lessons: { id: string; student_id?: string | null; group_id?: string | null; status: string; starts_at: string; duration_min?: number | null; kind?: string }[] = [],
  finishing: Set<string> = new Set(),
): { onHold: Set<string>; held: Set<string> } {
  const had = new Set<string>();
  const left = new Map<string, number>();
  for (const p of pkgs ?? []) {
    if (p.status === 'cancelled') continue;
    had.add(p.student_id);
    if (p.status === 'active' || p.status === 'expired') {
      const cap = finishing.has(p.student_id) ? p.lessons_total : (p.paid_lessons ?? p.lessons_total);
      left.set(p.student_id, (left.get(p.student_id) ?? 0) + Math.max(0, cap - Number(p.lessons_used)));
    }
  }
  const onHold = new Set([...had].filter((id) => (left.get(id) ?? 0) <= 0));
  const held = new Set<string>();
  const taken = new Map<string, number>();
  const booked = lessons
    .filter((l) => l.student_id && !l.group_id && l.status === 'scheduled' && (!l.kind || l.kind === 'individual') && had.has(l.student_id))
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  for (const l of booked) {
    const sid = l.student_id!;
    const sum = (taken.get(sid) ?? 0) + lessonUnits(l.duration_min);
    taken.set(sid, sum);
    if (sum > (left.get(sid) ?? 0) + 1e-9) held.add(l.id);
  }
  return { onHold, held };
}
