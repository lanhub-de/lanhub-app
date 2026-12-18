// The managers' to-do list, worked out from packages, lessons and the
// managers' own marks. Nothing here is stored: a task appears when its moment
// comes and disappears when it is resolved (a new package, a payment, a mark).
import type { SupabaseClient } from '@supabase/supabase-js';

export type TaskKind = 'link' | 'diagnostic' | 'last' | 'feedback' | 'payment' | 'renewal' | 'nopackage';
export const TASK_ORDER: TaskKind[] = ['link', 'diagnostic', 'last', 'feedback', 'payment', 'renewal', 'nopackage'];
export const TASK_COLOR: Record<TaskKind | 'ends', string> = {
  link: '#0b7a5a', diagnostic: '#6b3fa0', last: '#a30000', feedback: '#1f5fa8', payment: '#b06100', renewal: '#8a817a', nopackage: '#1f1a17', ends: '#8a817a',
};

// Why a student does not continue after a package / does not buy after a diagnostic.
export const WHY_RENEWAL = ['price', 'time', 'teacher', 'format', 'goal', 'moved', 'no_reply', 'other'] as const;
export const WHY_DIAGNOSTIC = ['price', 'schedule', 'group', 'no_reply', 'not_taken', 'other'] as const;

// "Wrote to her" hides a task for this many days; if nothing has changed by then it comes back.
export const REMIND_DAYS = 3;

export type Pkg = {
  package_id: string; student_id: string; lessons_total: number; lessons_used: number | string; lessons_left: number | string;
  valid_until: string | null; status: string; paid_lessons: number | null; created_at: string;
  // a pair's shared package (kept on one of the two): the pair's lessons count from it
  group_id?: string | null;
};
export type Stu = {
  id: string; full_name: string; level: string | null; teacher_id: string | null; pending_teacher: string | null;
  status: string; left_reason: string | null; created_at: string;
  // said she is not continuing; stays until her paid lessons are used up
  leaves_after_package?: boolean;
};
export type Les = {
  id: string; student_id: string | null; teacher_id: string; kind: string; status: string; starts_at: string; duration_min: number;
  package_id: string | null; group_id?: string | null;
};
export type Mark = { kind: string; ref: string; remind_at: string | null; created_at?: string; created_by?: string | null };

export type Task = {
  kind: TaskKind; ref: string; student: Stu; teacherId: string | null; pkg?: Pkg;
  used?: number; total?: number; left?: number; paid?: number | null;
  next?: string | null; planned?: number; uncovered?: number; lesson?: Les; ended?: string | null; expired?: boolean;
  // the lesson today that has not happened yet (the task is up from the morning; write after it)
  today?: string | null;
  // the Zoom link to send (the "send the link" task)
  zoom?: string | null;
};
export type CalEvent = { day: string; kind: TaskKind | 'ends'; student: Stu; at: string };

const units = (min: number) => Math.round(((min || 60) / 60) * 100) / 100;
const num = (v: number | string | null | undefined) => Number(v ?? 0);
export const kyivDay = (iso: string | Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

// The Zoom link a lesson runs on (its own, the student's, or the teacher's room).
async function zoomFor(supabase: SupabaseClient, ids: string[]) {
  const pairs = await Promise.all(ids.map(async (id) => [id, (await supabase.rpc('lesson_zoom', { lid: id })).data as string | null] as const));
  return new Map(pairs.filter(([, z]) => !!z) as [string, string][]);
}

// Everything the to-do list needs, in one go. Pay is never read here.
export async function loadManagerData(supabase: SupabaseClient) {
  const since = new Date(Date.now() - 60 * 864e5).toISOString();
  const until = new Date(Date.now() + 45 * 864e5).toISOString();
  const [students, packages, upcoming, uncovered, diagnostics, marks, people, groups, members, insta] = await Promise.all([
    supabase.from('students').select('id, full_name, level, teacher_id, pending_teacher, status, left_reason, created_at, leaves_after_package').order('full_name').returns<Stu[]>(),
    supabase.from('package_usage').select('package_id, student_id, lessons_total, lessons_used, lessons_left, valid_until, status, paid_lessons, created_at, group_id')
      .order('created_at').returns<Pkg[]>(),
    supabase.from('lessons').select('id, student_id, teacher_id, kind, status, starts_at, duration_min, package_id, group_id')
      // planned lessons ahead, and the past week's ones a teacher has not marked yet (a pair's too)
      .or('student_id.not.is.null,kind.eq.pair').eq('status', 'scheduled').gte('starts_at', new Date(Date.now() - 7 * 864e5).toISOString()).lte('starts_at', until)
      .order('starts_at').returns<Les[]>(),
    supabase.from('lessons').select('id, student_id, teacher_id, kind, status, starts_at, duration_min, package_id')
      .eq('kind', 'individual').is('package_id', null).in('status', ['done', 'no_show']).not('student_id', 'is', null).returns<Les[]>(),
    supabase.from('lessons').select('id, student_id, teacher_id, kind, status, starts_at, duration_min, package_id')
      .eq('kind', 'diagnostic').gte('starts_at', since).order('starts_at').returns<Les[]>(),
    supabase.from('manager_marks').select('kind, ref, remind_at, created_at, created_by').returns<Mark[]>(),
    supabase.from('profiles').select('id, full_name, role, active').order('full_name'),
    supabase.from('groups').select('id, name, level, kind, teacher_id, active').eq('active', true).order('name'),
    supabase.from('group_members').select('group_id, student_id'),
    // Instagram nicknames: the owner and managers only (others get none)
    supabase.from('student_instagram').select('student_id, handle'),
  ]);
  return {
    students: students.data ?? [], packages: packages.data ?? [], upcoming: upcoming.data ?? [],
    uncovered: uncovered.data ?? [], diagnostics: diagnostics.data ?? [], marks: marks.data ?? [],
    people: (people.data ?? []) as { id: string; full_name: string; role: string; active: boolean }[],
    groups: (groups.data ?? []) as { id: string; name: string; level: string | null; kind: string; teacher_id: string | null }[],
    members: (members.data ?? []) as { group_id: string; student_id: string }[],
    insta: new Map(((insta.data ?? []) as { student_id: string; handle: string }[]).map((x) => [x.student_id, x.handle])),
    zoom: await zoomFor(supabase, (diagnostics.data ?? []).filter((l) => l.status === 'scheduled'
      && new Date(l.starts_at).getTime() > Date.now() && new Date(l.starts_at).getTime() < Date.now() + 2 * 864e5).map((l) => l.id)),
  };
}
export type ManagerData = Awaited<ReturnType<typeof loadManagerData>>;

// The package the next lesson counts from: valid now first, else one past its month with lessons left.
function packagesOf(all: Pkg[]) {
  const by = new Map<string, Pkg[]>();
  for (const p of all) if (p.status !== 'cancelled') by.set(p.student_id, [...(by.get(p.student_id) ?? []), p]);
  return by;
}

export function buildTasks(d: ManagerData, now = new Date()) {
  // a task the manager marked: 'done' is gone for good, 'wrote' waits until its reminder
  // "last lesson" and "not renewed" ask the student the same thing: a mark on one covers the other
  const sameAsk = (a: string, b: string) => a === b || (['last', 'renewal'].includes(a) && ['last', 'renewal'].includes(b));
  const markOf = (kind: TaskKind, ref: string) => d.marks.find((m) => sameAsk(m.kind, kind) && m.ref === ref
    && (m.remind_at === null || new Date(m.remind_at) > now));
  const waiting: (Task & { mark: Mark })[] = [];
  const push = (task: Task) => {
    const m = markOf(task.kind, task.ref);
    if (!m) tasks.push(task);
    else if (m.remind_at) waiting.push({ ...task, mark: m });
  };
  const pk = packagesOf(d.packages);
  const nextBy = new Map<string, Les[]>();
  for (const l of d.upcoming) if (l.kind === 'individual' && l.student_id) nextBy.set(l.student_id, [...(nextBy.get(l.student_id) ?? []), l]);
  const nextByPair = new Map<string, Les[]>();
  for (const l of d.upcoming) if (l.kind === 'pair' && l.group_id) nextByPair.set(l.group_id, [...(nextByPair.get(l.group_id) ?? []), l]);
  // a pair's package shows under the pair's name ("Антон і Ірина"), not the card it is kept on
  const pairName = (p?: Pkg | null) => (p?.group_id ? (d.groups.find((g) => g.id === p.group_id)?.name ?? '').split(' · ')[0] || null : null);
  const uncoveredBy = new Map<string, number>();
  for (const l of d.uncovered) if (l.student_id) uncoveredBy.set(l.student_id, (uncoveredBy.get(l.student_id) ?? 0) + 1);
  const stuById = new Map(d.students.map((s) => [s.id, s]));

  const tasks: Task[] = [];
  const events: CalEvent[] = [];
  // The to-do list counts a lesson as held from the morning of its day (Kyiv): the managers see
  // the day's asks when they start, the task shows the lesson's time, and they write after it.
  // The calendar keeps the real clock.
  const today = kyivDay(now);
  const tomorrow = kyivDay(new Date(now.getTime() + 864e5));
  const due = (iso: string) => kyivDay(iso) <= today;

  for (const s of d.students) {
    // not continuing: she takes the rest of her package, nobody writes to her
    // any more (no payment, last-lesson or feedback asks); she moves to "left"
    // by herself when the package is used up
    if (s.status !== 'active' || s.leaves_after_package) continue;
    const list = pk.get(s.id) ?? [];
    const open = list.filter((p) => (p.status === 'active' || p.status === 'expired') && num(p.lessons_left) > 0);
    const cur = open.find((p) => p.status === 'active') ?? open[0] ?? null;
    const hasNext = cur ? open.some((p) => p !== cur) : false;
    // a lesson counts as held even before the teacher marks it (she has 24 h); for the
    // to-do list already from the morning of its day
    const all = cur?.group_id ? (nextByPair.get(cur.group_id) ?? []) : (nextBy.get(s.id) ?? []);
    const over = (l: Les) => new Date(l.starts_at).getTime() + (l.duration_min || 60) * 60e3 <= now.getTime();
    const held = all.filter((l) => due(l.starts_at));
    const planned = all.filter((l) => !due(l.starts_at));
    const comingNow = all.filter((l) => !over(l));
    const laterToday = comingNow.find((l) => due(l.starts_at))?.starts_at ?? null;
    const next = planned[0]?.starts_at ?? null;
    const shownAs = pairName(cur ?? list[list.length - 1]);
    const base = { student: shownAs ? { ...s, full_name: shownAs } : s, teacherId: s.teacher_id, next, planned: comingNow.length, today: laterToday };

    if (cur) {
      const used = num(cur.lessons_used) + held.reduce((sum, l) => sum + units(l.duration_min), 0);
      const total = cur.lessons_total, left = Math.round((total - used) * 100) / 100;
      const info = { ...base, pkg: cur, used, total, left, paid: cur.paid_lessons };
      // after the second-to-last lesson: the next one is the last (a 90- or 120-minute lesson counts as
      // 1.5 or 2). Two lessons on the same day count together, so a double lesson that ends the package
      // shows up after the lesson before that day, not an hour before the end.
      const firstDay = planned[0] ? kyivDay(planned[0].starts_at) : null;
      const lastSize = Math.max(1, planned.filter((l) => kyivDay(l.starts_at) === firstDay).reduce((sum, l) => sum + units(l.duration_min), 0));
      // asked after the second-to-last lesson, also when the package month is already over: a month
      // that ran out with lessons left is not a reason to ask about renewing (the lessons still count)
      if (!hasNext && left <= lastSize) push({ kind: 'last', ref: cur.package_id, ...info });
      if (total >= 4 && used >= total / 2 && used < total / 2 + 2 && left > 1) push({ kind: 'feedback', ref: cur.package_id, ...info });
      if (cur.paid_lessons != null && cur.paid_lessons < total && used >= cur.paid_lessons - 1) push({ kind: 'payment', ref: cur.package_id, ...info });
      // the calendar (real clock): which coming lesson is the half, the last paid one, the last one
      let cum = num(cur.lessons_used) + all.filter(over).reduce((sum, l) => sum + units(l.duration_min), 0);
      for (const l of comingNow) {
        const before = cum;
        cum += units(l.duration_min);
        const day = kyivDay(l.starts_at);
        if (cur.paid_lessons != null && cur.paid_lessons < total && before < cur.paid_lessons && cum >= cur.paid_lessons) events.push({ day, kind: 'payment', student: s, at: l.starts_at });
        if (total >= 4 && before < total / 2 && cum >= total / 2) events.push({ day, kind: 'feedback', student: s, at: l.starts_at });
        if (!hasNext && before < total && cum >= total) { events.push({ day, kind: 'last', student: s, at: l.starts_at }); break; }
      }
      if (cur.status === 'active' && cur.valid_until) events.push({ day: kyivDay(cur.valid_until), kind: 'ends', student: s, at: cur.valid_until });
    }

    // package used up, nothing new bought (a package whose month ran out with lessons left is not "over")
    const anyActive = list.some((p) => p.status === 'active');
    if (list.length > 0 && !cur && !anyActive) {
      const latest = list[list.length - 1];
      const ended = list.map((p) => p.valid_until).filter(Boolean).sort().at(-1) ?? null;
      push({ kind: 'renewal', ref: latest.package_id, ...base, pkg: latest, ended, expired: false, uncovered: uncoveredBy.get(s.id) ?? 0, left: 0 });
    } else if (!cur && (s.teacher_id || s.pending_teacher) && ((uncoveredBy.get(s.id) ?? 0) > 0 || comingNow.length > 0)) {
      // lessons with no package to count from
      push({ kind: 'nopackage', ref: s.id, ...base, uncovered: uncoveredBy.get(s.id) ?? 0 });
    }
  }

  // after a diagnostic: offer a package (until one is bought or she says no)
  for (const l of d.diagnostics) {
    const s = l.student_id ? stuById.get(l.student_id) : undefined;
    if (!s) continue;
    const ahead = l.status === 'scheduled' && new Date(l.starts_at) > now;
    if (ahead) events.push({ day: kyivDay(l.starts_at), kind: 'diagnostic', student: s, at: l.starts_at });
    // the link goes out the day before (or right away for one booked for today), until it starts
    if (ahead && (kyivDay(l.starts_at) === tomorrow || kyivDay(l.starts_at) === today)) {
      push({ kind: 'link', ref: l.id, student: s, teacherId: l.teacher_id, lesson: l, next: l.starts_at, zoom: d.zoom?.get(l.id) ?? null });
    }
    // a task from the morning of its day; one not marked yet still counts for a week
    const unmarked = l.status === 'scheduled' && due(l.starts_at) && new Date(l.starts_at).getTime() > now.getTime() - 7 * 864e5;
    if ((l.status !== 'done' && !unmarked) || s.status !== 'active') continue;
    const bought = (pk.get(s.id) ?? []).some((p) => new Date(p.created_at).getTime() > new Date(l.starts_at).getTime() - 864e5);
    if (bought) continue;
    push({ kind: 'diagnostic', ref: l.id, student: s, teacherId: l.teacher_id, lesson: l, next: null, today: ahead ? l.starts_at : null });
  }

  tasks.sort((a, b) => TASK_ORDER.indexOf(a.kind) - TASK_ORDER.indexOf(b.kind)
    || String(a.next ?? '9').localeCompare(String(b.next ?? '9')) || a.student.full_name.localeCompare(b.student.full_name));
  waiting.sort((a, b) => String(a.mark.remind_at).localeCompare(String(b.mark.remind_at)));
  return { tasks, events, waiting };
}

// What a teacher's student needs now, for the folder table (the first open task).
export function taskFor(tasks: Task[], studentId: string) {
  return tasks.find((t) => t.student.id === studentId) ?? null;
}

// Monday of this week (Kyiv) and the 14 days from it, as YYYY-MM-DD.
export function twoWeeks(now = new Date()) {
  const today = kyivDay(now);
  const d = new Date(`${today}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return {
    today,
    days: Array.from({ length: 14 }, (_, i) => {
      const x = new Date(d); x.setUTCDate(d.getUTCDate() + i);
      return x.toISOString().slice(0, 10);
    }),
  };
}
