import { fmtDate, type Locale, type T } from '@/lib/i18n';
import type { ExamResult } from '@/lib/results';
import { deleteResult } from '@/app/results/actions';
import Submit from '@/components/Submit';

// Exam results with their certificates. A photo shows as a thumbnail, a PDF
// as a link; both open the file (one-hour link) in a new tab.
export default function ResultsList({
  results, t, locale, me, isOwner, returnTo, showStudent = false, empty,
}: {
  results: ExamResult[]; t: T; locale: Locale; me: string; isOwner: boolean; returnTo: string;
  showStudent?: boolean; empty?: string;
}) {
  if (!results.length) return empty ? <p className="muted" style={{ margin: 0 }}>{empty}</p> : null;
  return (
    <div className="results">
      {results.map((r) => {
        const image = (r.file_type ?? '').startsWith('image/') && r.file_type !== 'image/heic';
        return (
          <div key={r.id} className="result-row">
            {r.url && (
              <a href={r.url} target="_blank" rel="noreferrer" className="result-file" title={r.file_name ?? ''}>
                {image ? <img src={r.url} alt="" loading="lazy" /> : <span aria-hidden="true">📄</span>}
              </a>
            )}
            <div className="result-body">
              <div className="spread" style={{ alignItems: 'flex-start' }}>
                <strong>{[r.exam, r.level].filter(Boolean).join(' ')}</strong>
                <span className={`pill ${r.outcome === 'passed' ? 'ok' : r.outcome === 'partial' ? 'warn' : ''}`}>{t(`res_${r.outcome}` as never)}</span>
              </div>
              {showStudent && r.students && (
                <div>{r.students.full_name}{r.students.status === 'left' ? <span className="muted"> · {t('resFormer')}</span> : null}</div>
              )}
              <div className="muted" style={{ fontSize: 14 }}>
                {[r.score, r.exam_date ? fmtDate(r.exam_date, locale) : null, r.profiles?.full_name ? t('resBy', { name: r.profiles.full_name }) : null].filter(Boolean).join(' · ')}
              </div>
              {r.note && <div className="muted" style={{ fontSize: 14 }}>{r.note}</div>}
              <div className="row" style={{ gap: 10, marginTop: 4 }}>
                {r.url && <a href={r.url} target="_blank" rel="noreferrer">{t('resOpen')} ↗</a>}
                {(r.uploaded_by === me || isOwner) && (
                  <details className="result-del">
                    <summary className="link-btn">{t('remove')}</summary>
                    <form action={deleteResult} className="row" style={{ gap: 6, marginTop: 6 }}>
                      <input type="hidden" name="id" value={r.id} />
                      <input type="hidden" name="return_to" value={returnTo} />
                      <span className="muted" style={{ fontSize: 13 }}>{t('resRemoveSure')}</span>
                      <Submit className="small">{t('remove')}</Submit>
                    </form>
                  </details>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
