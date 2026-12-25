import Shell, { Flash } from '@/components/Shell';
import ResultUpload from '@/components/ResultUpload';
import ResultsList from '@/components/ResultsList';
import { requireProfile } from '@/lib/session';
import { RESULT_COLUMNS, RESULT_LEVELS, resultLabels, withResultLinks, type ExamResult } from '@/lib/results';

// Students' exam certificates. A teacher adds them for the students she teaches
// or taught (also after they left) and sees those; the school sees all.
export default async function ResultsPage({ searchParams }: { searchParams: Promise<{ e?: string; level?: string }> }) {
  const { supabase, profile, t } = await requireProfile(['owner', 'head_teacher', 'manager', 'teacher']);
  const sp = await searchParams;
  const teacher = profile.role === 'teacher';
  const [res, studs] = await Promise.all([
    supabase.from('student_results').select(RESULT_COLUMNS).order('exam_date', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(500),
    // a teacher sees only her own and former students here (the database decides)
    supabase.from('students').select('id, full_name, status').in('status', ['active', 'paused', 'left']).order('full_name').limit(2000),
  ]);
  const all = await withResultLinks(supabase, (res.data ?? []) as unknown as ExamResult[]);
  const level = RESULT_LEVELS.find((l) => l === sp.level);
  const shown = level ? all.filter((r) => r.level === level) : all;
  const count = new Map<string, number>();
  for (const r of all) if (r.level) count.set(r.level, (count.get(r.level) ?? 0) + 1);
  const students = (studs.data ?? [])
    .map((s) => ({ id: s.id as string, name: s.full_name as string, left: s.status === 'left' }))
    .sort((a, b) => Number(a.left) - Number(b.left) || a.name.localeCompare(b.name, 'uk'));

  return (
    <Shell profile={profile} t={t} active="/results">
      <h1 style={{ marginBottom: 4 }}>{t('resTitle')}</h1>
      <p className="muted" style={{ marginTop: 0 }}>{t(teacher ? 'resIntroTeacher' : 'resIntroSchool')}</p>
      <Flash error={sp.e} />
      <div className="card stack">
        <ResultUpload labels={resultLabels(t)} students={students} open={teacher && all.length === 0} />
      </div>
      {count.size > 0 && (
        <div className="row" style={{ gap: 6, margin: '14px 0 6px', flexWrap: 'wrap' }}>
          <a href="/results" className={`pill ${!level ? 'ok' : ''}`}>{t('resAll', { n: all.length })}</a>
          {RESULT_LEVELS.filter((l) => count.has(l)).map((l) => (
            <a key={l} href={`/results?level=${l}`} className={`pill ${level === l ? 'ok' : ''}`}>{l} · {count.get(l)}</a>
          ))}
        </div>
      )}
      <div className="card">
        <ResultsList results={shown} t={t} locale={profile.locale} me={profile.id} isOwner={profile.role === 'owner'}
          returnTo={level ? `/results?level=${level}` : '/results'} showStudent empty={t('resNone')} />
      </div>
    </Shell>
  );
}
