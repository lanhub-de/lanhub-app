'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabaseBrowser } from '@/lib/supabase/client';
import type { ResultLabels } from '@/lib/results';
import { EXAM_SUGGESTIONS, RESULT_LEVELS } from '@/lib/results';

const MAX = 20 * 1024 * 1024;
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp' };

// A teacher adds a student's exam result with the certificate (PDF or photo).
// The file goes straight to private storage; only staff can open it.
export default function ResultUpload({
  labels, studentId, students, defaultLevel, open = false,
}: {
  labels: ResultLabels;
  studentId?: string;                                        // on a student's card
  students?: { id: string; name: string; left: boolean }[];  // on the results page: pick one
  defaultLevel?: string | null;
  open?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const level = RESULT_LEVELS.find((l) => (defaultLevel ?? '').toUpperCase().replace(/А/g, 'A').replace(/В/g, 'B').startsWith(l)) ?? '';

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const sid = studentId ?? String(f.get('student_id') || '');
    const file = f.get('file') as File | null;
    if (!sid) { setError(labels.pickStudent); return; }
    if (!file || !file.size) { setError(labels.needFile); return; }
    if (file.size > MAX) { setError(labels.tooBig); return; }
    setBusy(true); setError('');
    const sb = supabaseBrowser();
    const ext = EXT[file.type] ?? (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
    const path = `${sid}/${crypto.randomUUID()}.${ext}`;
    const up = await sb.storage.from('results').upload(path, file, { contentType: file.type || undefined });
    const str = (k: string) => String(f.get(k) ?? '').trim() || null;
    const ins = up.error ? up : await sb.from('student_results').insert({
      student_id: sid, exam: str('exam'), level: str('level'), outcome: str('outcome') ?? 'passed',
      score: str('score'), exam_date: str('exam_date'), note: str('note'),
      file_path: path, file_name: file.name.slice(0, 200), file_type: file.type || null,
    });
    if (ins.error && !up.error) await sb.storage.from('results').remove([path]);
    setBusy(false);
    if (ins.error) { setError(labels.failedUpload); return; }
    form.reset();
    router.refresh();
  }

  return (
    <details className="result-add" open={open}>
      <summary className="btn small">+ {labels.title}</summary>
      <form onSubmit={onSubmit} className="stack" style={{ gap: 8, marginTop: 10 }}>
        {!studentId && (
          <label>{labels.student}
            <select name="student_id" required defaultValue="">
              <option value="" disabled>{labels.pickStudent}</option>
              {(students ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}{s.left ? ` · ${labels.former}` : ''}</option>)}
            </select>
          </label>
        )}
        <label>{labels.exam}
          <input name="exam" required maxLength={120} list="exam-suggestions" placeholder={labels.examHint} />
          <datalist id="exam-suggestions">{EXAM_SUGGESTIONS.map((x) => <option key={x} value={x} />)}</datalist>
        </label>
        <div className="row" style={{ gap: 8 }}>
          <label style={{ flex: 1 }}>{labels.level}
            <select name="level" defaultValue={level}>
              <option value="">—</option>
              {RESULT_LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
          <label style={{ flex: 1 }}>{labels.outcome}
            <select name="outcome" defaultValue="passed">
              <option value="passed">{labels.passed}</option>
              <option value="partial">{labels.partial}</option>
              <option value="failed">{labels.failed}</option>
            </select>
          </label>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <label style={{ flex: 1 }}>{labels.score}<input name="score" maxLength={120} placeholder={labels.scoreHint} /></label>
          <label style={{ flex: 1 }}>{labels.date}<input name="exam_date" type="date" /></label>
        </div>
        <label>{labels.note}<input name="note" maxLength={1000} /></label>
        <label>{labels.file}
          <input name="file" type="file" required accept="application/pdf,image/*" />
          <small className="muted">{labels.fileHint}</small>
        </label>
        <button type="submit" className="primary small" disabled={busy} style={{ alignSelf: 'flex-start' }}>{busy ? labels.saving : labels.save}</button>
        {error && <span className="muted" role="alert" style={{ color: 'var(--red)' }}>{error}</span>}
      </form>
    </details>
  );
}
