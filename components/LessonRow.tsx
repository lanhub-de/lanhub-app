import type { Locale, T } from '@/lib/i18n';
import { fmtDateTime } from '@/lib/i18n';
import { setLessonStatus } from '@/app/teacher/actions';
import Submit from '@/components/Submit';
import LessonMoveForm from '@/components/LessonMoveForm';

export type LessonView = {
  id: string;
  starts_at: string;
  duration_min?: number;
  status: string;
  kind: string;
  zoom_url: string | null;
  teacher_name?: string;
  teacher_id?: string | null;
  who: string;
  level?: string | null;
  moved?: { from: string; late: boolean } | null;
  lengthChanged?: { from: number; to: number } | null;
};

const OTHER = ['no_show', 'cancelled', 'force_majeure', 'rescheduled'];

// One lesson with the buttons to mark how it went. In the school's journal
// (canEdit) also: change the day, time or length, or delete a wrong lesson;
// a diagnostic or trial can go to another teacher (teachers given).
export default function LessonRow({
  lesson, t, locale, returnTo, canMark, canEdit = false, teachers,
}: { lesson: LessonView; t: T; locale: Locale; returnTo: string; canMark: boolean; canEdit?: boolean; teachers?: { id: string; full_name: string }[] }) {
  // green only for a lesson actually held: the only one a teacher is paid for
  const counted = lesson.status === 'done';
  return (
    <div className="card spread">
      <div>
        <div style={{ fontWeight: 700, color: 'var(--red)' }}>{fmtDateTime(lesson.starts_at, locale)}</div>
        <div style={{ fontWeight: 600 }}>
          {lesson.who}{lesson.level ? ` · ${lesson.level}` : ''}
        </div>
        <div className="muted">
          {t(`kind_${lesson.kind}` as never)}
          {lesson.teacher_name ? ` · ${lesson.teacher_name}` : ''}
          {lesson.zoom_url ? <> · <a href={lesson.zoom_url} target="_blank" rel="noreferrer">Zoom</a></> : null}
        </div>
        {lesson.moved && (
          <div className="moved-note">
            ↪ {t('movedFrom', { when: fmtDateTime(lesson.moved.from, locale) })}
            {lesson.moved.late && <span className="pill warn">{t('movedLate')}</span>}
          </div>
        )}
        {lesson.lengthChanged && (
          <div className="moved-note">⏱ {lesson.lengthChanged.from} → {lesson.lengthChanged.to} {t('minShort')}</div>
        )}
      </div>
      <div className="row">
        {lesson.status !== 'scheduled' && (
          <span className={`pill ${counted ? 'ok' : ''}`}>{t(`st_${lesson.status}` as never)}</span>
        )}
        {canMark && (
          <>
            {lesson.status !== 'done' && (
              <form action={setLessonStatus}>
                <input type="hidden" name="id" value={lesson.id} />
                <input type="hidden" name="status" value="done" />
                <input type="hidden" name="return_to" value={returnTo} />
                <Submit className="primary small">{t('markDone')}</Submit>
              </form>
            )}
            <form action={setLessonStatus} className="row">
              <input type="hidden" name="id" value={lesson.id} />
              <input type="hidden" name="return_to" value={returnTo} />
              <select name="status" aria-label={t('status')} defaultValue="" required>
                <option value="" disabled>{t('markOther')}</option>
                {OTHER.concat(lesson.status !== 'scheduled' ? ['scheduled'] : []).map((s) => (
                  <option key={s} value={s}>{t(`st_${s}` as never)}</option>
                ))}
              </select>
              <Submit className="small">OK</Submit>
            </form>
          </>
        )}
        {canEdit && <LessonMoveForm lesson={lesson} t={t} returnTo={returnTo} teachers={teachers} />}
      </div>
    </div>
  );
}
