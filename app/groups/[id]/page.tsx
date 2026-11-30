import Link from 'next/link';
import { notFound } from 'next/navigation';
import Shell, { Flash } from '@/components/Shell';
import { requireProfile } from '@/lib/session';
import { fmtInTz } from '@/lib/i18n';
import { INVITE, pendingTeachers } from '@/lib/invites';
import { splitStudentName } from '@/lib/names';
import { addMember, archiveGroup, continueGroup, removeMember, updateGroup } from '../actions';
import GroupLessonCard from '@/components/GroupLessonCard';
import { LESSON_SELECT, teacherPastRule, type LessonDb } from '@/lib/lessons';
import Submit from '@/components/Submit';
import ScheduleLesson from '@/components/ScheduleLesson';

type LessonRowDb = {
  id: string; starts_at: string; status: string; recording_url: string | null; teacher_id: string; note: string | null;
  program_lessons: { n: number; title: string; topic: string | null } | null;
};

export default async function GroupPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ e?: string; l?: string }>;
}) {
  const { supabase, profile, t } = await requireProfile(['owner', 'head_teacher', 'manager', 'teacher']);
  const { id } = await params;
  const sp = await searchParams;
  const staff = profile.role !== 'teacher';
  // the owner and the managers fix any group's lessons; the head teacher only her own groups, like a teacher
  const lessonSchool = profile.role === 'owner' || profile.role === 'manager';

  const { data: g } = await supabase.from('groups')
    .select('id, name, level, teacher_id, pending_teacher, program_id, days, start_time, tz, capacity, zoom_url, active, continued_from')
    .eq('id', id).maybeSingle();
  if (!g) notFound();

  const [program, members, lessons, people, students, invited, pendingName] = await Promise.all([
    g.program_id
      ? supabase.from('programs').select('id, title, next_program_id, lesson_minutes').eq('id', g.program_id).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from('group_members').select('student_id, students(full_name, level, market, contact)').eq('group_id', id)
      .returns<{ student_id: string; students: { full_name: string; level: string | null; market: string; contact: string | null } | null }[]>(),
    supabase.from('lessons').select('id, starts_at, status, recording_url, teacher_id, note, program_lessons(n, title, topic)')
      .eq('group_id', id).order('starts_at').returns<LessonRowDb[]>(),
    supabase.from('profiles').select('id, full_name, role, active'),
    staff ? supabase.from('students').select('id, full_name, level').eq('status', 'active').order('full_name') : Promise.resolve({ data: [] }),
    staff ? pendingTeachers(supabase) : Promise.resolve([]),
    g.pending_teacher ? supabase.rpc('pending_name', { e: g.pending_teacher }) : Promise.resolve({ data: null }),
  ]);
  const teacherLabel = g.pending_teacher
    ? `${(pendingName.data as string | null) ?? g.pending_teacher} · ${t('pending')}`
    : (people.data ?? []).find((p) => p.id === g.teacher_id)?.full_name ?? '—';
  const lessonIds = (lessons.data ?? []).map((l) => l.id);
  const { data: absences } = lessonIds.length
    ? await supabase.from('lesson_absences').select('lesson_id, student_id').in('lesson_id', lessonIds)
    : { data: [] as { lesson_id: string; student_id: string }[] };
  // the lesson opened for marking (?l=<lesson id>)
  const { data: openLesson } = sp.l
    ? await supabase.from('lessons').select(LESSON_SELECT).eq('id', sp.l).eq('group_id', id).maybeSingle<LessonDb>()
    : { data: null };
  const { data: nextProgram } = program.data?.next_program_id
    ? await supabase.from('programs').select('title').eq('id', program.data.next_program_id).maybeSingle()
    : { data: null };

  const nameOf = new Map((people.data ?? []).map((p) => [p.id, p.full_name]));
  const teachers = (people.data ?? []).filter((p) => p.active && ['teacher', 'head_teacher', 'owner'].includes(p.role));
  const memberIds = new Set((members.data ?? []).map((m) => m.student_id));
  const absentCount = (lid: string) => (absences ?? []).filter((a) => a.lesson_id === lid).length;
  const done = (lessons.data ?? []).filter((l) => ['done', 'no_show'].includes(l.status)).length;
  const days = (g.days ?? []).map((d: number) => t(`wd${d}` as never)).join('/');
  const back = staff ? '/school/groups' : '/teacher';

  return (
    <Shell profile={profile} t={t} active={staff ? '/school/groups' : '/teacher'}>
      <p style={{ marginTop: 0 }}><Link href={back}>← {staff ? t('navGroups') : t('navToday')}</Link></p>
      <div className="spread" style={{ alignItems: 'flex-start' }}>
        <h1 style={{ marginBottom: 6 }}>{g.name}</h1>
        <span className="row">
          <Link href={`/chat?g=${g.id}`} className="btn small">💬 {t('chatKindGroup')}</Link>
          {g.program_id && <Link href={`/groups/${g.id}/preview`} className="btn small">{t('c_viewAsStudent')}</Link>}
        </span>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        {(profile.role === 'owner' || profile.role === 'head_teacher')
          ? <Link href={`/teacher?as=${encodeURIComponent(g.pending_teacher ? `${INVITE}${g.pending_teacher}` : g.teacher_id ?? '')}`}>{teacherLabel}</Link>
          : teacherLabel}
        {days ? ` · ${days} ${String(g.start_time ?? '').slice(0, 5)} (${t('groupTime')})` : ''}
        {program.data ? ` · ${program.data.title}` : ''}
        {g.zoom_url ? <> · <a href={g.zoom_url} target="_blank" rel="noreferrer">Zoom</a></> : null}
      </p>
      <Flash error={sp.e} />

      <div className="split">
        <section className="card" aria-labelledby="ls-h">
          <div className="spread" style={{ marginBottom: 8 }}>
            <h2 id="ls-h" style={{ margin: 0 }}>{t('lessonsPlan')}</h2>
            <span className="muted">{done} / {(lessons.data ?? []).length}</span>
          </div>
          <div className="table-wrap">
            <table>
              <tbody>
                {(lessons.data ?? []).map((l, i) => {
                  const counted = ['done', 'no_show'].includes(l.status);
                  const missed = absentCount(l.id);
                  return (
                    <tr key={l.id} className={openLesson?.id === l.id ? 'row-open' : ''}>
                      <td style={{ width: 36, fontWeight: 700, color: 'var(--red)' }}>{l.program_lessons?.n ?? (g.program_id ? '+' : i + 1)}</td>
                      <td>
                        <Link href={`/groups/${g.id}?l=${l.id}#lesson`} style={{ fontWeight: 600, color: 'var(--ink)' }}>
                          {l.program_lessons?.title ?? (g.program_id ? t('extraLesson') : t('c_lesson', { n: i + 1 }))}
                        </Link>
                        <div className="muted" style={{ fontSize: 13 }}>
                          {l.program_lessons?.topic ?? l.note ?? ''}
                          {l.teacher_id !== g.teacher_id ? ` · ${nameOf.get(l.teacher_id) ?? ''}` : ''}
                        </div>
                      </td>
                      <td className="muted" style={{ whiteSpace: 'nowrap' }}>{fmtInTz(l.starts_at, g.tz, profile.locale)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {l.status !== 'scheduled' && <span className={`pill ${counted ? 'ok' : l.status === 'rescheduled' ? 'warn' : ''}`}>{t(`st_${l.status}` as never)}</span>}
                        {missed > 0 && <span className="muted" style={{ fontSize: 13 }}> · {t('absentN', { n: missed })}</span>}
                        {l.recording_url && <> · <a href={l.recording_url} target="_blank" rel="noreferrer">{t('recording')}</a></>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 13, margin: '10px 0 0' }}>
            {t('lessonsWhoEdits')}{' '}
            {(profile.role === 'owner' || profile.role === 'head_teacher') && g.program_id && (
              <Link href={`/school/programs/${g.program_id}`}>{t('openProgram')}</Link>
            )}
          </p>
          {(lessonSchool || g.teacher_id === profile.id) && (g.teacher_id || g.pending_teacher) && (
            <div style={{ marginTop: 12 }}>
              <ScheduleLesson t={t} locale={profile.locale} returnTo={`/groups/${g.id}`} students={[]} align="left" label={t('addLesson')}
                groups={[{ id: g.id, name: g.name, tz: g.tz, days: g.days, time: g.start_time, minutes: program.data?.lesson_minutes ?? 90 }]}
                preselect={`g:${g.id}`}
                teacherId={staff && g.teacher_id && !g.pending_teacher ? g.teacher_id : undefined}
                pending={staff ? g.pending_teacher : null} pastRule={teacherPastRule(profile.role)} />
            </div>
          )}
          {openLesson && (
            <div id="lesson" style={{ marginTop: 14 }}>
              <GroupLessonCard
                lesson={openLesson}
                members={(members.data ?? []).map((m) => ({ student_id: m.student_id, name: m.students?.full_name ?? '' }))
                  .sort((a, b) => a.name.localeCompare(b.name))}
                absent={new Set((absences ?? []).filter((a) => a.lesson_id === openLesson.id).map((a) => a.student_id))}
                t={t} locale={profile.locale} returnTo={`/groups/${g.id}?l=${openLesson.id}`}
                userId={profile.id} school={lessonSchool} readOnly={!lessonSchool && g.teacher_id !== profile.id}
              />
            </div>
          )}
          {staff && program.data?.next_program_id && nextProgram && (
            <form action={continueGroup} className="stack" style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--sand)' }}>
              <input type="hidden" name="id" value={g.id} />
              <p className="muted" style={{ margin: 0 }}>{t('continueHint')}</p>
              <div><Submit className="btn" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>
                {t('continueTo', { program: nextProgram.title })}
              </Submit></div>
            </form>
          )}
        </section>

        <div className="stack">
          <section className="card" aria-labelledby="mem-h">
            <div className="spread" style={{ marginBottom: 6 }}>
              <h2 id="mem-h" style={{ margin: 0 }}>{t('members')}</h2>
              <span className="muted">{(members.data ?? []).length}{g.capacity ? ` / ${g.capacity}` : ''}</span>
            </div>
            {(members.data ?? []).length > 0 && (
              <Link href={`/groups/${g.id}/invite`} className="btn small" style={{ marginBottom: 6 }}>✏️ {t('inviteGroupBtn')}</Link>
            )}
            {(members.data ?? []).length === 0 && <p className="muted">{t('nothingHere')}</p>}
            {(members.data ?? []).map((m) => (
              <div key={m.student_id} className="spread" style={{ padding: '8px 0', borderBottom: '1px solid var(--sand)' }}>
                <span>
                  {staff
                    ? <Link href={`/school/students/${m.student_id}`}>{m.students?.full_name}</Link>
                    : <span>{m.students?.full_name}</span>}
                  {(() => {
                    const n = splitStudentName(m.students?.full_name ?? '', m.students?.contact);
                    return n.handle && !n.nick ? <span className="muted" style={{ fontSize: 13 }}> · @{n.handle}</span> : null;
                  })()}
                </span>
                <span className="row">
                  <span className="muted" style={{ fontSize: 13 }}>{m.students?.level ?? ''}</span>
                  {staff && (
                    <form action={removeMember}>
                      <input type="hidden" name="group_id" value={g.id} />
                      <input type="hidden" name="student_id" value={m.student_id} />
                      <Submit className="small">{t('remove')}</Submit>
                    </form>
                  )}
                </span>
              </div>
            ))}
            {staff && (
              <details style={{ marginTop: 12 }}>
                <summary>+ {t('addMember')}</summary>
                <form action={addMember} className="stack" style={{ marginTop: 10 }}>
                  <input type="hidden" name="group_id" value={g.id} />
                  <label>{t('student')}
                    <select name="student_id" defaultValue="">
                      <option value="">{t('newStudent')} ↓</option>
                      {(students.data ?? []).filter((s) => !memberIds.has(s.id)).map((s) => (
                        <option key={s.id} value={s.id}>{s.full_name}{s.level ? ` · ${s.level}` : ''}</option>
                      ))}
                    </select>
                  </label>
                  <label>{t('name')}<input name="full_name" /></label>
                  <label>{t('level')}<input name="level" placeholder="A2, B1…" /></label>
                  <label>{t('contact')}<input name="contact" /></label>
                  <label>{t('market')}
                    <select name="market" defaultValue="intl">
                      <option value="intl">{t('market_intl')}</option>
                      <option value="ua">{t('market_ua')}</option>
                    </select>
                  </label>
                  <Submit className="primary">{t('add')}</Submit>
                </form>
              </details>
            )}
          </section>

          {staff && (
            <details className="card">
              <summary>{t('groupSettings')}</summary>
              <form action={updateGroup} className="stack" style={{ marginTop: 12 }}>
                <input type="hidden" name="id" value={g.id} />
                <label>{t('name')}<input name="name" defaultValue={g.name} required /></label>
                <label>{t('teacher')}
                  <select name="teacher_id" defaultValue={g.pending_teacher ? `${INVITE}${g.pending_teacher}` : g.teacher_id ?? ''} required>
                    {teachers.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
                    {invited.map((i) => <option key={i.email} value={`${INVITE}${i.email}`}>{i.full_name} · {t('pending')}</option>)}
                  </select>
                </label>
                <label>{t('zoomLink')}<input name="zoom_url" type="url" defaultValue={g.zoom_url ?? ''} /></label>
                <label>{t('capacity')}<input name="capacity" type="number" min={1} defaultValue={g.capacity ?? 10} /></label>
                <p className="muted" style={{ margin: 0 }}>{t('groupSettingsHint')}</p>
                <Submit className="primary">{t('save')}</Submit>
              </form>
              <form action={archiveGroup} style={{ marginTop: 12 }}>
                <input type="hidden" name="id" value={g.id} />
                <Submit className="small">{t('archiveGroup')}</Submit>
              </form>
            </details>
          )}
        </div>
      </div>
    </Shell>
  );
}
