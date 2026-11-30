import type { Locale, T } from '@/lib/i18n';
import { SCHOOL_TZ } from '@/lib/i18n';
import { canDeleteBooking, lastDayMove, lengthChange, markEditable, zoomOf, type LessonDb } from '@/lib/lessons';
import { fmtMoney } from '@/lib/i18n';
import { deleteLesson, moveLesson, repeatLesson, saveLessonPlan, setLessonStatus } from '@/app/teacher/actions';
import { fmtDateTime } from '@/lib/i18n';
import LessonMaterials, { type FileRef } from '@/components/LessonMaterials';
import Submit from '@/components/Submit';

export type { FileRef };

// a cancellation never counts, however late, so there is no separate late one
const OTHER = ['cancelled', 'force_majeure'];

function timeIn(iso: string, tz: string, locale: Locale) {
  return new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}
function dayIn(iso: string, tz: string, locale: Locale) {
  return new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
}
// the value for <input type="datetime-local"> in Kyiv time
function localValue(iso: string) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: SCHOOL_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(iso));
  const g = (k: string) => p.find((x) => x.type === k)?.value;
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;
}

// An individual lesson in the teacher's day, as in the mockup: the time, who,
// and three buttons. Anything else (cancelled in time, force majeure) under "…".
export default function TodayLessonCard({
  lesson, t, locale, returnTo, showDay, materials = [], library = [], userId, teacherZoom, school = false, hold = false, readOnly = false,
}: {
  lesson: LessonDb; t: T; locale: Locale; returnTo: string; showDay?: boolean;
  materials?: FileRef[]; library?: FileRef[]; userId?: string; teacherZoom?: string | null; school?: boolean;
  // the student's package is used up and there is no new one yet: no lessons for now
  hold?: boolean;
  // the head teacher looking at another teacher's cabinet: everything shown, nothing to change
  readOnly?: boolean;
}) {
  const zoom = zoomOf(lesson, teacherZoom);
  const paid = lesson.lesson_pay?.amount != null && Number(lesson.lesson_pay.amount) > 0 ? Number(lesson.lesson_pay.amount) : null;
  const held = ['done', 'no_show'].includes(lesson.status);
  const who = lesson.students?.full_name ?? lesson.groups?.name ?? '';
  const moved = lastDayMove(lesson);
  const lengthChanged = lengthChange(lesson);
  const level = lesson.students?.level ?? lesson.groups?.level;
  const status = (s: string, label: string, cls = '') => (
    <form action={setLessonStatus}>
      <input type="hidden" name="id" value={lesson.id} />
      <input type="hidden" name="status" value={s} />
      <input type="hidden" name="return_to" value={returnTo} />
      <Submit className={cls}>{label}</Submit>
    </form>
  );
  return (
    <article className="card today-card">
      <div className="today-top">
        <div className="today-when">
          <span className="today-time">{timeIn(lesson.starts_at, SCHOOL_TZ, locale)}</span>
          <span className="muted" style={{ fontSize: 13 }}>{lesson.duration_min} {t('minShort')}</span>
          {showDay && <span className="muted" style={{ fontSize: 13 }}>{dayIn(lesson.starts_at, SCHOOL_TZ, locale)}</span>}
        </div>
        <div className="today-who">
          <strong>{who}{level ? ` · ${level}` : ''}</strong>
          <span className="muted">{t(`kind_${lesson.kind}` as never)}</span>
          {moved && (
            <span className="moved-note">
              ↪ {t('movedFrom', { when: fmtDateTime(moved.from, locale) })}
              {moved.late && <span className="pill warn">{t('movedLate')}</span>}
            </span>
          )}
          {lengthChanged && (
            <span className="moved-note">⏱ {lengthChanged.from} → {lengthChanged.to} {t('minShort')}</span>
          )}
        </div>
        <div className="today-actions">
          {readOnly ? (
            lesson.status !== 'scheduled' && <span className={`pill ${held ? 'ok' : ''}`}>{t(`st_${lesson.status}` as never)}</span>
          ) : lesson.status === 'scheduled' ? (
            <>
              {status('no_show', t('btnNoShow'))}
              <details className="move">
                <summary className="btn">{t('btnMove')}</summary>
                <div className="move-form">
                  <form action={moveLesson} className="stack" style={{ gap: 8 }}>
                    <strong style={{ fontSize: 15 }}>{t('moveTitle')}</strong>
                    <input type="hidden" name="id" value={lesson.id} />
                    <input type="hidden" name="return_to" value={returnTo} />
                    <label>{t('newTime')}<input type="datetime-local" name="starts_at" required defaultValue={localValue(lesson.starts_at)} /></label>
                    <label>
                      {t('duration')}
                      <select name="duration_min" defaultValue={String(lesson.duration_min ?? 60)}>
                        {[45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} {t('minShort')}</option>)}
                      </select>
                    </label>
                    <Submit className="primary small">{t('save')}</Submit>
                    <small className="muted">{t('moveHint')}</small>
                  </form>
                  <form action={repeatLesson} className="stack" style={{ gap: 6, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                    <input type="hidden" name="id" value={lesson.id} />
                    <input type="hidden" name="return_to" value={returnTo} />
                    <Submit className="small">↻ {t('repeatNextWeek')}</Submit>
                    <small className="muted">{t('repeatNextWeekHint')}</small>
                  </form>
                  {canDeleteBooking(lesson, userId, school) && (
                    <details className="delete-booking">
                      <summary className="link-btn">{t('deleteBooking')}</summary>
                      <form action={deleteLesson} className="stack" style={{ gap: 6 }}>
                        <input type="hidden" name="id" value={lesson.id} />
                        <input type="hidden" name="return_to" value={returnTo} />
                        <small className="muted">{t('deleteBookingHint')}</small>
                        <Submit className="small danger">{t('deleteConfirm')}</Submit>
                      </form>
                    </details>
                  )}
                </div>
              </details>
              {status('done', t('markDone'), 'primary')}
            </>
          ) : (
            <>
              <span className={`pill ${held ? 'ok' : ''}`}>{t(`st_${lesson.status}` as never)}{held && paid ? ` · +${fmtMoney(paid)}` : ''}</span>
              {school || markEditable(lesson)
                ? status('scheduled', t('undo'), 'small')
                : <span className="muted" style={{ fontSize: 12 }}>{t('markLocked')}</span>}
            </>
          )}
        </div>
      </div>
      {hold && lesson.status === 'scheduled' && <div className="attention hold-note">{t('holdLesson')}</div>}
      <div className="today-bottom">
        <span className="row" style={{ gap: 14 }}>
          {zoom
            ? <a href={zoom} target="_blank" rel="noreferrer" className="zoom-link">🎥 {t('joinZoom')}</a>
            : <span className="muted">{t('noZoom')}</span>}
        </span>
        <span className="row" style={{ gap: 12 }}>
          {!readOnly && lesson.status === 'scheduled' && (
            <details className="more">
              <summary>…</summary>
              <div className="row" style={{ gap: 6, marginTop: 6 }}>
                {OTHER.map((s) => <span key={s}>{status(s, t(`st_${s}` as never), 'small')}</span>)}
              </div>
            </details>
          )}
        </span>
      </div>
      {(!readOnly || lesson.note || lesson.homework_text || lesson.recording_url) && <details className="plan">
        <summary>
          {lesson.note || lesson.homework_text || lesson.recording_url ? (
            <span className="plan-sum">
              {lesson.note && <span><span className="muted">{t('lessonTopic')}:</span> {lesson.note}</span>}
              {lesson.homework_text && <span><span className="muted">{t('hwTask')}:</span> {lesson.homework_text}</span>}
              {lesson.recording_url && <span><span className="muted">{t('recordingWord')}:</span> ▶ {t('recordingAdded')}</span>}
            </span>
          ) : <span className="link-btn">+ {t('topicHomeworkRecording')}</span>}
        </summary>
        {!readOnly && <form action={saveLessonPlan} className="plan-form">
          <input type="hidden" name="id" value={lesson.id} />
          <input type="hidden" name="return_to" value={returnTo} />
          <label>{t('lessonTopic')}<input name="note" defaultValue={lesson.note ?? ''} placeholder="worauf / darauf" maxLength={300} /></label>
          <label>{t('hwTask')}<textarea name="homework_text" rows={2} defaultValue={lesson.homework_text ?? ''} maxLength={4000} /></label>
          <label>{t('recordingLink')}<input type="url" name="recording_url" defaultValue={lesson.recording_url ?? ''} placeholder="https://…" /></label>
          <Submit className="primary small">{t('save')}</Submit>
        </form>}
      </details>}
      <LessonMaterials lessonId={lesson.id} t={t} returnTo={returnTo} materials={materials} library={library} userId={userId} readOnly={readOnly} />
    </article>
  );
}
