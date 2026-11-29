import Link from 'next/link';
import Shell from '@/components/Shell';
import { requireProfile } from '@/lib/session';
import { currentMonthStart, fmtMoney, fmtMonth, kyivLocalToIso } from '@/lib/i18n';
import { computeFinance, inUah, nbuRates, type FinLesson, type FinPay, type FinPkg, type Money } from '@/lib/finance';
import Submit from '@/components/Submit';

const nextMonth = (m: string) => {
  const d = new Date(`${m}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
};
const fmtN = (n: number) => String(Math.round(n * 100) / 100).replace('.', ',');

// The owner's money view: what the school earned in a month (lessons taught
// from paid packages) and what is paid but not yet taught. Only individual
// packages with a recorded payment count; group courses are paid elsewhere.
export default async function FinancePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { supabase, profile, t } = await requireProfile(['owner']);
  const sp = await searchParams;
  const month = /^\d{4}-\d{2}-01$/.test(sp.month ?? '') ? sp.month! : currentMonthStart();
  const from = kyivLocalToIso(`${month}T00:00`), to = kyivLocalToIso(`${nextMonth(month)}T00:00`);

  const [pkgs, pays, lessons, students, people, rates] = await Promise.all([
    supabase.from('package_usage').select('package_id, student_id, lessons_total, lessons_used, paid_lessons, status, valid_until').returns<FinPkg[]>(),
    supabase.from('student_payments').select('package_id, amount, currency').returns<FinPay[]>(),
    supabase.from('lessons').select('package_id, duration_min').eq('kind', 'individual').in('status', ['done', 'no_show', 'late_cancel'])
      .gte('starts_at', from).lt('starts_at', to).returns<FinLesson[]>(),
    supabase.from('students').select('id, full_name, level, teacher_id'),
    supabase.from('profiles').select('id, full_name'),
    nbuRates(),
  ]);
  const fin = computeFinance(pkgs.data ?? [], pays.data ?? [], lessons.data ?? []);
  const stu = new Map((students.data ?? []).map((s) => [s.id, s]));
  const nameOf = new Map((people.data ?? []).map((p) => [p.id, p.full_name]));
  const months: string[] = [];
  const cur = new Date(currentMonthStart() + 'T00:00:00Z');
  for (let i = 0; i < 12; i++) months.push(new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() - i, 1)).toISOString().slice(0, 10));
  const monthName = fmtMonth(month, profile.locale);

  const MoneyLines = ({ m, big = false }: { m: Money; big?: boolean }) => {
    const entries = Object.entries(m).filter(([, v]) => v > 0);
    if (!entries.length) return <div className={big ? 'big' : ''}>0</div>;
    return (
      <div className="stack" style={{ gap: 2 }}>
        {entries.map(([c, v]) => <div key={c} className={big ? 'big' : ''}>{fmtMoney(v, c)}</div>)}
      </div>
    );
  };
  const uahLine = (m: Money) => {
    const v = inUah(m, rates);
    return v != null && Object.keys(m).some((c) => c !== 'UAH') ? <div className="muted" style={{ fontSize: 14 }}>≈ {fmtMoney(v)} {t('finAtNbu')}</div> : null;
  };

  return (
    <Shell profile={profile} t={t} active="/school/finance">
      <h1>{t('finTitle')}</h1>
      <form className="row" style={{ marginBottom: 16 }}>
        <select name="month" defaultValue={month} aria-label={t('month')}>
          {months.map((m) => <option key={m} value={m}>{fmtMonth(m, profile.locale)}</option>)}
        </select>
        <Submit>OK</Submit>
      </form>

      <div className="grid" style={{ marginBottom: 16 }}>
        <section className="card">
          <div className="muted">{t('finRevenue', { month: monthName })}</div>
          <MoneyLines m={fin.revenue} big />
          {uahLine(fin.revenue)}
          <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>{t('finRevenueHint')}</p>
        </section>
        <section className="card">
          <div className="muted">{t('finUnearned')}</div>
          <MoneyLines m={fin.unearned} big />
          {uahLine(fin.unearned)}
          <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>{t('finUnearnedHint')}</p>
        </section>
        {Object.values(fin.receivable).some((v) => v > 0) && (
          <section className="card">
            <div className="muted">{t('finReceivable')}</div>
            <MoneyLines m={fin.receivable} big />
            <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>{t('finReceivableHint')}</p>
          </section>
        )}
      </div>

      <section className="card attention" style={{ marginBottom: 16 }}>
        <strong>{t('finCoverageTitle')}</strong>
        <span>{t('finCoverage', { month: monthName, all: fmtN(fin.coverage.monthUnitsAll), priced: fmtN(fin.coverage.monthUnitsPriced), paid: fin.rows.length, unpaid: fin.unpaid.length })}</span>
        <span>{t('finGroupsNote')}</span>
      </section>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2>{t('finByPackage')}</h2>
        {fin.rows.length === 0 ? <p className="muted">{t('nothingHere')}</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr>
                <th>{t('student')}</th><th>{t('teacher')}</th><th>{t('finPkg')}</th><th>{t('finPaid')}</th><th>{t('finPerLesson')}</th>
                <th>{t('finInMonth', { month: monthName })}</th><th>{t('finUnearnedShort')}</th>
              </tr></thead>
              <tbody>
                {fin.rows.map((r) => {
                  const s = stu.get(r.pkg.student_id);
                  return (
                    <tr key={r.pkg.package_id}>
                      <td><Link href={`/school/students/${r.pkg.student_id}`}>{s?.full_name ?? '—'}</Link></td>
                      <td>{nameOf.get(s?.teacher_id ?? '') ?? '—'}</td>
                      <td>{fmtN(r.used)} / {r.pkg.lessons_total}{r.pkg.paid_lessons != null ? ` · ${t('paidOf', { paid: r.pkg.paid_lessons, total: r.pkg.lessons_total })}` : ''}</td>
                      <td>{fmtMoney(r.paid, r.currency)}</td>
                      <td>{fmtMoney(r.price, r.currency)}</td>
                      <td>{r.earnedMonth ? `${fmtMoney(r.earnedMonth, r.currency)} · ${fmtN(r.monthUnits)}` : '—'}</td>
                      <td>{r.unearned ? fmtMoney(r.unearned, r.currency) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {fin.unpaid.length > 0 && (
        <details className="card">
          <summary>{t('finUnpaidList', { n: fin.unpaid.length })}</summary>
          <p className="muted" style={{ fontSize: 14 }}>{t('finUnpaidHint')}</p>
          <div className="stack" style={{ gap: 6 }}>
            {fin.unpaid
              .map((p) => ({ p, s: stu.get(p.student_id) }))
              .sort((a, b) => (nameOf.get(a.s?.teacher_id ?? '') ?? '').localeCompare(nameOf.get(b.s?.teacher_id ?? '') ?? ''))
              .map(({ p, s }) => (
                <span key={p.package_id}>
                  <Link href={`/school/students/${p.student_id}`}>{s?.full_name ?? '—'}</Link>
                  <span className="muted"> · {nameOf.get(s?.teacher_id ?? '') ?? '—'} · {fmtN(Number(p.lessons_used))} / {p.lessons_total}</span>
                </span>
              ))}
          </div>
        </details>
      )}
    </Shell>
  );
}
