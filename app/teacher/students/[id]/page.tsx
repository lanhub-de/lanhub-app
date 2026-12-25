import { bookingRooms, holdPlan, markEditable, packageNow, teacherPastRule } from '@/lib/lessons';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Shell from '@/components/Shell';
import HomeworkView from '@/components/HomeworkView';
import { requireProfile, TEACHING } from '@/lib/session';
import { fmtDate, fmtDateTime } from '@/lib/i18n';
import { HOMEWORK_COLUMNS, withFileLinks, type Homework } from '@/lib/homework';
import { asParam, whoseCabinet } from '@/lib/cabinet';
import { openChat } from '@/app/chat/actions';
import { saveStudentInfo, setLessonStatus } from '@/app/teacher/actions';
import { Flash } from '@/components/Shell';
import Submit from '@/components/Submit';
import ScheduleLesson from '@/components/ScheduleLesson';
import InviteStudent from '@/components/InviteStudent';
import ResultUpload from '@/components/ResultUpload';
import ResultsList from '@/components/ResultsList';
import { RESULT_COLUMNS, resultLabels, withResultLinks, type ExamResult } from '@/lib/results';

type L = {
  id: string; starts_at: string; status: string; recording_url: string | null; homework_url: string | null; note: string | null; homework_text: string | null;
  marked_at: string | null; created_at: string;
};

// the marks a teacher can switch between in the folder (within 24 hours of marking)
const MARKS = ['done', 'no_show', 'cancelled', 'force_majeure'];

// A student's folder for the teacher: everything from their lessons in one
// place: materials, the lessons with recordings, homework and the package.
export default async function StudentFolder({
  params, searchParams,
}: { params: Promise<{ id: string }>; searchParams: Promise<{ as?: string; e?: string }> }) {
  const { supabase, profile, t } = await requireProfile(TEACHING);
  const { id } = await params;
  const sp = await searchParams;
  const who = await whoseCabinet(supabase, profile, sp.as);
  const q = asParam(who);

  const { data: s } = await supabase.from('students')
    .select('id, full_name, level, market, zoom_url, goodnotes_url, quizlet_url, schedule_note, email, locale, invited_at, profile_id, contact, leaves_after_package').eq('id', id).maybeSingle();
  if (!s) notFound();
  const here = `/teacher/students/${id}${q ? `?${q}` : ''}`;
  const from = new Date(Date.now() - 120 * 864e5).toISOString();
  const lessonsQ = supabase.from('lessons').select('id, starts_at, status, recording_url, homework_url, note, homework_text, marked_at, created_at')
    .eq('student_id', id).gte('starts_at', from).order('starts_at', { ascending: false }).limit(60);
  const [lessonsRes, notesRes, pkg, resultsRes] = await Promise.all([
    who.pending ? lessonsQ.eq('pending_teacher', who.pending) : lessonsQ.eq('teacher_id', who.id),
    supabase.from('student_notes').select('notes').eq('student_id', id).maybeSingle(),
    supabase.from('package_usage').select('student_id, lessons_total, lessons_used, lessons_left, valid_until, status, paid_lessons').eq('student_id', id).neq('status', 'cancelled'),
    supabase.from('student_results').select(RESULT_COLUMNS).eq('student_id', id).order('created_at', { ascending: false }),
  ]);
  const results = await withResultLinks(supabase, (resultsRes.data ?? []) as unknown as ExamResult[]);
  const lessons = (lessonsRes.data ?? []) as L[];
  const ids = lessons.map((l) => l.id);
  const [files, hwRes] = await Promise.all([
    ids.length
      ? supabase.from('lesson_files').select('lesson_id, files(id, title, level)').in('lesson_id', ids)
        .returns<{ lesson_id: string; files: { id: string; title: string; level: string | null } | null }[]>()
      : Promise.resolve({ data: [] as { lesson_id: string; files: { id: string; title: string; level: string | null } | null }[] }),
    ids.length ? supabase.from('homework').select(HOMEWORK_COLUMNS).in('lesson_id', ids) : Promise.resolve({ data: [] }),
  ]);
  const homework = await withFileLinks(supabase, (hwRes.data ?? []) as Homework[]);
  const hwBy = new Map(homework.map((h) => [h.lesson_id, h]));
  const lessonOf = new Map(lessons.map((l) => [l.id, l]));
  const materials = new Map<string, { id: string; title: string; level: string | null; on: string }>();
  for (const f of files.data ?? []) {
    if (f.files && !materials.has(f.files.id)) materials.set(f.files.id, { ...f.files, on: lessonOf.get(f.lesson_id)?.starts_at ?? '' });
  }
  const notes = (notesRes.data as { notes: string } | null)?.notes ?? '';
  const isSchool = ['owner', 'manager'].includes(profile.role);
  // the head teacher looks at another teacher's folder but changes no lessons there
  const readOnly = who.viewing && profile.role === 'head_teacher';
  type Pkg = { student_id: string; lessons_total: number; lessons_used: number; lessons_left: number; valid_until: string | null; status: string; paid_lessons: number | null };
  const pkgs = (pkg.data ?? []) as Pkg[];
  const p = packageNow(pkgs.filter((x) => x.status === 'active' || x.status === 'expired'));
  const onHold = holdPlan(pkgs, [], new Set(s.leaves_after_package ? [id] : [])).onHold.has(id);
  const room = readOnly ? undefined : (await bookingRooms(supabase, [id])).get(id);

  return (
    <Shell profile={profile} t={t} active="/teacher">
      <p style={{ marginTop: 0 }}><Link href={`/teacher${q ? `?${q}` : ''}`}>← {t('todayHeading')}</Link></p>
      <div className="spread" style={{ alignItems: 'flex-start' }}>
        <div>
          <h1 style={{ marginBottom: 4 }}>{t('folderTitle', { name: s.full_name })}</h1>
          <p className="muted" style={{ marginTop: 0 }}>{[s.level, s.market === 'intl' ? t('market_intl') : t('market_ua'), s.schedule_note].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="row">
          {!readOnly && <ScheduleLesson t={t} locale={profile.locale} returnTo={here} students={[{ id: s.id, name: s.full_name, level: s.level, left: room ?? null }]} preselect={`s:${s.id}`}
            teacherId={who.viewing && !who.pending ? who.id : undefined} pending={who.pending} pastRule={teacherPastRule(profile.role)}
            school={profile.role === 'owner'} />}
          <Link href={`/students/${s.id}/preview`} className="btn">👁 {t('viewAsStudent')}</Link>
          {s.zoom_url && <a href={s.zoom_url} target="_blank" rel="noreferrer" className="btn">🎥 Zoom</a>}
          {who.pending ? (
            <button className="primary" type="button" disabled title={t('chatAfterSignIn', { name: who.name })}>💬 {t('write')}</button>
          ) : (
            <form action={openChat}>
              <input type="hidden" name="kind" value="direct" />
              <input type="hidden" name="student_id" value={s.id} />
              <input type="hidden" name="teacher_id" value={who.id} />
              <Submit className="primary">💬 {t('write')}</Submit>
            </form>
          )}
        </div>
      </div>
      {who.pending && <p className="muted" style={{ marginTop: 0 }}>{t('chatAfterSignIn', { name: who.name })}</p>}
      <Flash error={sp.e} />

      <div className="cabinet">
        <section className="stack cabinet-main">
          <div className="card">
            <h2 style={{ marginTop: 0 }}>{t('folderMaterials')}</h2>
            {materials.size === 0 && <p className="muted" style={{ margin: 0 }}>{t('folderNoMaterials')}</p>}
            <div className="materials">
              {[...materials.values()].map((f) => (
                <span key={f.id} className="file-chip" style={{ paddingRight: 10 }}>
                  <Link href={`/library/${f.id}`}>📄 {f.title}</Link>
                  {f.on && <span className="muted" style={{ fontSize: 12 }}>· {fmtDate(f.on, profile.locale)}</span>}
                </span>
              ))}
            </div>
          </div>

          <div className="card">
            <h2 style={{ marginTop: 0 }}>{t('folderLessons')}</h2>
            {lessons.length === 0 && <p className="muted" style={{ margin: 0 }}>{t('nothingHere')}</p>}
            {lessons.map((l) => {
              const h = hwBy.get(l.id);
              return (
                <div key={l.id} className="folder-row">
                  <div className="spread">
                    <strong>{fmtDateTime(l.starts_at, profile.locale)}</strong>
                    <span className="row">
                      {l.recording_url && <a href={l.recording_url} target="_blank" rel="noreferrer">{t('c_watch')}</a>}
                      {l.status !== 'scheduled' && (
                        <span className={`pill ${['done', 'no_show'].includes(l.status) ? 'ok' : ''}`}>{t(`st_${l.status}` as never)}</span>
                      )}
                      {h && <span className={`pill ${h.status === 'checked' ? 'ok' : 'warn'}`}>{h.status === 'checked' ? t('hwChecked') : t('hwToCheck')}</span>}
                    </span>
                  </div>
                  {!readOnly && MARKS.includes(l.status) && (isSchool || markEditable(l)) && (
                    <details className="mark-change">
                      <summary>{t('markChange')}</summary>
                      <div className="row" style={{ gap: 6, marginTop: 8 }}>
                        {MARKS.filter((m) => m !== l.status).map((m) => (
                          <form key={m} action={setLessonStatus}>
                            <input type="hidden" name="id" value={l.id} />
                            <input type="hidden" name="status" value={m} />
                            <input type="hidden" name="return_to" value={here} />
                            <Submit className="small">{t(`st_${m}` as never)}</Submit>
                          </form>
                        ))}
                      </div>
                      <p className="muted mark-change-hint">{t('markChangeHint')}</p>
                    </details>
                  )}
                  {(l.note || l.homework_text) && (
                    <div className="muted" style={{ fontSize: 14 }}>
                      {l.note && <div>{t('lessonTopic')}: {l.note}</div>}
                      {l.homework_text && <div>{t('hwTask')}: {l.homework_text}</div>}
                    </div>
                  )}
                  {h && (
                    <details>
                      <summary>{t('folderHomework')}</summary>
                      <div className="stack" style={{ gap: 8, marginTop: 8 }}>
                        <HomeworkView body={h.body} url={h.file_url} kind={h.file_kind} name={h.file_name} removed={h.files_removed_at ? t('hwFileRemoved') : undefined} />
                        {h.status === 'checked'
                          ? (h.feedback || h.feedback_url) && (
                            <div className="hw-feedback">
                              <strong>{t('hwTeacherSays')}</strong>
                              <HomeworkView body={h.feedback} url={h.feedback_url} kind={h.feedback_file_kind} name={h.feedback_file_name} removed={h.files_removed_at ? t('hwFileRemoved') : undefined} />
                            </div>
                          )
                          : <Link href={`/teacher/homework${q ? `?${q}` : ''}`} className="btn small" style={{ alignSelf: 'flex-start' }}>{t('hwOpen')}</Link>}
                      </div>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <aside className="stack cabinet-side">
          <InviteStudent t={t} locale={profile.locale} returnTo={here} s={s} />
          <form action={saveStudentInfo} className="card stack info-form">
            <h2 style={{ margin: 0 }}>{t('studentInfo')}</h2>
            <input type="hidden" name="student_id" value={s.id} />
            <input type="hidden" name="return_to" value={here} />
            <label>{t('scheduleNote')}<input name="schedule_note" defaultValue={s.schedule_note ?? ''} placeholder={t('scheduleNoteHint')} /></label>
            <label>{t('studentZoom')}<input type="url" name="zoom_url" defaultValue={s.zoom_url ?? ''} placeholder="https://zoom.us/j/…" /></label>
            <label>
              <span className="spread">GoodNotes {s.goodnotes_url && <a href={s.goodnotes_url} target="_blank" rel="noreferrer">{t('open')} ↗</a>}</span>
              <input type="url" name="goodnotes_url" defaultValue={s.goodnotes_url ?? ''} />
            </label>
            <label>
              <span className="spread">Quizlet {s.quizlet_url && <a href={s.quizlet_url} target="_blank" rel="noreferrer">{t('open')} ↗</a>}</span>
              <input type="url" name="quizlet_url" defaultValue={s.quizlet_url ?? ''} />
            </label>
            <label>{t('teacherNotes')}<textarea name="notes" rows={7} defaultValue={notes} /></label>
            <small className="muted">{t('teacherNotesHint')}</small>
            <Submit className="primary small">{t('save')}</Submit>
          </form>
          <div className="card stack" style={{ gap: 10 }}>
            <h2 style={{ margin: 0 }}>{t('resCardTitle')}</h2>
            <ResultsList results={results} t={t} locale={profile.locale} me={profile.id} isOwner={profile.role === 'owner'} returnTo={here} />
            {!who.pending && <ResultUpload labels={resultLabels(t)} studentId={s.id} defaultLevel={s.level} />}
            <small className="muted">{t('resCardHint')}</small>
          </div>
          <div className="card">
            <h2 style={{ marginTop: 0 }}>{t('mePackage')}</h2>
            {onHold && <div className="attention hold-note" style={{ marginBottom: 8 }}>{t('holdLong')}</div>}
            {p ? (
              <>
                <div className="big" style={{ color: 'var(--red)' }}>{t('lessonsLeft', { n: p.lessons_left })}</div>
                <div className="muted">{t('mePackageUsed', { n: p.lessons_used, m: p.lessons_total })}</div>
                {p.valid_until && <div className="muted">{t(p.status === 'expired' ? 'pkgMonthOver' : 'validUntil', { date: fmtDate(p.valid_until, profile.locale) })}</div>}
                {p.status === 'expired' && <div className="attention" style={{ marginTop: 8 }}>{t('pkgSpeedUp')}</div>}
              </>
            ) : !onHold && <p className="muted" style={{ margin: 0 }}>{t('noPackage')}</p>}
          </div>
        </aside>
      </div>
    </Shell>
  );
}
