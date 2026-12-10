import type { T } from '@/lib/i18n';
import { deleteLesson, moveLesson } from '@/app/teacher/actions';
import Submit from '@/components/Submit';

export function kyivLocal(iso: string) {
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).reduce<Record<string, string>>((a, x) => ({ ...a, [x.type]: x.value }), {});
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// The school's "Change" for one lesson: another day, time or length, or delete
// a wrong one. A diagnostic or trial that has not happened yet can also be
// handed to another teacher (one marked "rescheduled" comes back as booked).
export default function LessonMoveForm({ lesson, t, returnTo, teachers }: {
  lesson: { id: string; starts_at: string; duration_min?: number; kind: string; status: string; teacher_id?: string | null };
  t: T; returnTo: string; teachers?: { id: string; full_name: string }[];
}) {
  const reassign = !!teachers?.length && ['diagnostic', 'trial'].includes(lesson.kind) && ['scheduled', 'rescheduled'].includes(lesson.status);
  return (
    <details className="move">
      <summary className="btn small">{t('btnMove')}</summary>
      <div className="move-form">
        <form action={moveLesson} className="stack" style={{ gap: 8 }}>
          <strong style={{ fontSize: 15 }}>{reassign ? t('moveTitleTeacher') : t('moveTitle')}</strong>
          <input type="hidden" name="id" value={lesson.id} />
          <input type="hidden" name="return_to" value={returnTo} />
          {reassign && (
            <label>
              {t('teacher')}
              <select name="teacher_id" defaultValue={lesson.teacher_id ?? ''}>
                {!teachers!.some((p) => p.id === lesson.teacher_id) && <option value="" disabled>…</option>}
                {teachers!.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
              </select>
            </label>
          )}
          <label>{t('newTime')}<input type="datetime-local" name="starts_at" required defaultValue={kyivLocal(lesson.starts_at)} /></label>
          <label>
            {t('duration')}
            <select name="duration_min" defaultValue={String(lesson.duration_min ?? 60)}>
              {[45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} {t('minShort')}</option>)}
            </select>
          </label>
          <Submit className="primary small">{t('save')}</Submit>
        </form>
        <details className="delete-booking">
          <summary className="link-btn">{t('deleteLesson')}</summary>
          <form action={deleteLesson} className="stack" style={{ gap: 6 }}>
            <input type="hidden" name="id" value={lesson.id} />
            <input type="hidden" name="return_to" value={returnTo} />
            <small className="muted">{t('deleteLessonHint')}</small>
            <Submit className="small danger">{t('deleteConfirm')}</Submit>
          </form>
        </details>
      </div>
    </details>
  );
}
