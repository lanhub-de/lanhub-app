import Link from 'next/link';
import Shell from '@/components/Shell';
import { requireProfile } from '@/lib/session';
import { currentMonthStart, fmtMoney, fmtMonth, kyivLocalToIso } from '@/lib/i18n';
import { computeFinance, costsFor, netIncome, nbuRates, toUah, COMMISSION_RATE, DIAGNOSTIC_UAH, GROUP_FLOW_EUR, TAX_RATE, type FinLesson, type FinPay, type FinPkg, type FinStudent, type Split } from '@/lib/finance';
import { saveMonthlyCosts } from '../actions';
import type { RateRow } from '@/lib/rates';
import Submit from '@/components/Submit';

const nextMonth = (m: string) => {
  const d = new Date(`${m}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
};
const fmtN = (n: number) => String(Math.round(n * 100) / 100).replace('.', ',');
const eur = (n: number, digits = 2) => `${new Intl.NumberFormat('uk-UA', { maximumFractionDigits: digits }).format(n)} €`;

// The owner's money view, all in euros: what the school earned in a month
// (individual lessons taught) and what is paid but not yet taught. Recorded
// payments are used where they exist; other packages are priced at the
// standard price and marked as such.
export default async function FinancePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { supabase, profile, t } = await requireProfile(['owner']);
  const sp = await searchParams;
  const month = /^\d{4}-\d{2}-01$/.test(sp.month ?? '') ? sp.month! : currentMonthStart();
  const from = kyivLocalToIso(`${month}T00:00`), to = kyivLocalToIso(`${nextMonth(month)}T00:00`);

  const [pkgs, pays, lessons, students, people, teacherRates, owed, groupLessons, members, diags, payouts, settings, nbu] = await Promise.all([
    supabase.from('package_usage').select('package_id, student_id, lessons_total, lessons_used, paid_lessons, status, valid_until').returns<FinPkg[]>(),
    supabase.from('student_payments').select('package_id, amount, currency').returns<FinPay[]>(),
    // individual lessons, and a pair's lessons once they count from the pair's package
    supabase.from('lessons').select('package_id, duration_min').or('kind.eq.individual,and(kind.eq.pair,package_id.not.is.null)').in('status', ['done', 'no_show'])
      .gte('starts_at', from).lt('starts_at', to).returns<FinLesson[]>(),
    supabase.from('students').select('id, full_name, level, market, teacher_id'),
    supabase.from('profiles').select('id, full_name'),
    supabase.from('teacher_rates').select('teacher_id, kind, band, market, package_lessons, student_id, group_id, amount, currency, valid_from').returns<RateRow[]>(),
    // teachers' pay for lessons already held that is not marked paid yet
    supabase.from('monthly_payouts').select('month, total, currency, review_status').neq('review_status', 'paid')
      .returns<{ month: string; total: number | string; currency: string; review_status: string }[]>(),
    supabase.from('lessons').select('group_id').eq('kind', 'group').eq('status', 'done').gte('starts_at', from).lt('starts_at', to),
    supabase.from('group_members').select('group_id'),
    supabase.from('lessons').select('id', { count: 'exact', head: true }).eq('kind', 'diagnostic').eq('status', 'done').gte('starts_at', from).lt('starts_at', to),
    // the month's teacher cost is what they earned in it, also the part already paid out
    supabase.from('monthly_payouts').select('earned, currency').eq('month', month).returns<{ earned: number | string; currency: string }[]>(),
    supabase.from('school_settings').select('key, value').like('key', 'costs:%'),
    nbuRates(),
  ]);
  const fin = computeFinance(pkgs.data ?? [], pays.data ?? [], lessons.data ?? [], nbu.rates,
    (students.data ?? []) as FinStudent[], teacherRates.data ?? []);
  const owedByMonth = new Map<string, number>();
  for (const o of owed.data ?? []) owedByMonth.set(o.month, (owedByMonth.get(o.month) ?? 0) + toUah(Number(o.total), o.currency, nbu.rates));
  const owedUah = [...owedByMonth.values()].reduce((a, b) => a + b, 0);
  const setAsideUah = owedUah + fin.reserve.uah;
  const ownFromUnearned = Math.max(0, fin.unearned.total - fin.reserve.eur);

  // net income for the month
  const membersOf = new Map<string, number>();
  for (const m of members.data ?? []) membersOf.set(m.group_id, (membersOf.get(m.group_id) ?? 0) + 1);
  const groupStudentLessons = (groupLessons.data ?? []).reduce((sum, l) => sum + (membersOf.get(l.group_id ?? '') ?? 0), 0);
  const teachersUah = (payouts.data ?? []).reduce((sum, p) => sum + toUah(Number(p.earned), p.currency, nbu.rates), 0);
  const { costs, from: costsFrom } = costsFor(month, settings.data ?? []);
  const net = netIncome({
    individualEur: fin.revenue.total, noPackageEur: fin.coverage.noPackageEur, groupStudentLessons,
    diagnostics: diags.count ?? 0, teachersUah, costs, rates: nbu.rates,
  });
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const stu = new Map((students.data ?? []).map((s) => [s.id, s]));
  const nameOf = new Map((people.data ?? []).map((p) => [p.id, p.full_name]));
  const months: string[] = [];
  const cur = new Date(currentMonthStart() + 'T00:00:00Z');
  for (let i = 0; i < 12; i++) months.push(new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() - i, 1)).toISOString().slice(0, 10));
  const monthName = fmtMonth(month, profile.locale);
  const rate = fmtN(nbu.rates.EUR);
  const recordedCount = fin.rows.filter((r) => !r.estimate).length;

  // the package table, grouped by teacher (alphabetically), students alphabetically inside
  const noTeacher = t('finNoTeacher');
  const groupsMap = new Map<string, typeof fin.rows>();
  // finished packages stay in the totals but not in the table
  const finishedCount = fin.rows.filter((r) => r.pkg.status === 'finished').length;
  for (const r of fin.rows) {
    if (r.pkg.status === 'finished') continue;
    const name = nameOf.get(stu.get(r.pkg.student_id)?.teacher_id ?? '') ?? noTeacher;
    groupsMap.set(name, [...(groupsMap.get(name) ?? []), r]);
  }
  const byTeacher = [...groupsMap.entries()]
    .sort(([a], [b]) => (a === noTeacher ? 1 : b === noTeacher ? -1 : a.localeCompare(b, 'uk')))
    .map(([name, rows]) => ({
      name,
      rows: rows.sort((a, b) => (stu.get(a.pkg.student_id)?.full_name ?? '').localeCompare(stu.get(b.pkg.student_id)?.full_name ?? '', 'uk')),
      month: rows.reduce((x, r) => x + r.earnedMonth, 0),
      unearned: rows.reduce((x, r) => x + r.unearned, 0),
      reserve: rows.reduce((x, r) => x + (r.reserveUah ?? 0), 0),
    }));

  const Big = ({ s }: { s: Split }) => (
    <>
      <div className="big">{eur(s.total, 0)}</div>
      <div className="muted" style={{ fontSize: 14 }}>≈ {fmtMoney(Math.round(s.total * nbu.rates.EUR))} {t(nbu.live ? 'finAtNbu' : 'finAtFallback', { rate })}</div>
      <div style={{ fontSize: 14, marginTop: 6 }}>{t('finSplit', { rec: eur(s.recorded, 0), est: eur(s.estimate, 0) })}</div>
    </>
  );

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
          <div className="muted">{t('finNet', { month: monthName })}</div>
          <div className="big">{eur(net.net, 0)}</div>
          <div className="muted" style={{ fontSize: 14 }}>≈ {fmtMoney(Math.round(net.net * nbu.rates.EUR))} {t(nbu.live ? 'finAtNbu' : 'finAtFallback', { rate })}</div>
          <table className="fin-break">
            <tbody>
              <tr className="strong"><td>{t('finRevenueAll')}</td><td>{eur(net.revenue, 0)}</td></tr>
              <tr className="sub"><td>{t('finRevIndividual')}</td><td>{eur(net.individual, 0)}</td></tr>
              {net.noPackage > 0 && <tr className="sub"><td>{t('finRevNoPackage')}</td><td>{eur(net.noPackage, 0)}</td></tr>}
              <tr className="sub"><td>{t('finRevGroups', { price: GROUP_FLOW_EUR, n: groupStudentLessons })}</td><td>{eur(net.groups, 0)}</td></tr>
              {net.diagnostics > 0 && <tr className="sub"><td>{t('finRevDiag', { n: diags.count ?? 0, price: DIAGNOSTIC_UAH })}</td><td>{eur(net.diagnostics, 0)}</td></tr>}
              <tr><td>{t('finCostTeachers')}</td><td>− {eur(net.teachers, 0)}</td></tr>
              {net.costs.map((c) => <tr key={c.label}><td>{c.label}</td><td>− {eur(c.eur, 0)}</td></tr>)}
              <tr><td>{t('finCostTax', { p: pct(TAX_RATE) })}</td><td>− {eur(net.tax, 0)}</td></tr>
              <tr><td>{t('finCostCommission', { p: pct(COMMISSION_RATE) })}</td><td>− {eur(net.commission, 0)}</td></tr>
              <tr className="strong"><td>{t('finNetShort')}</td><td>{eur(net.net, 0)}</td></tr>
            </tbody>
          </table>
          <details style={{ marginTop: 8 }}>
            <summary className="link-btn">{t('finEditCosts')}</summary>
            <form action={saveMonthlyCosts} className="stack" style={{ gap: 6, marginTop: 8 }}>
              <input type="hidden" name="month" value={month} />
              {[...costs, { label: '', uah: 0 }, { label: '', uah: 0 }].map((c, i) => (
                <div key={i} className="row" style={{ gap: 6 }}>
                  <input name="label" defaultValue={c.label} placeholder={t('finCostName')} style={{ flex: 2 }} />
                  <input name="amount" type="number" min={0} step="1" defaultValue={c.uah || ''} placeholder="грн" style={{ flex: 1 }} />
                </div>
              ))}
              <Submit className="small primary">{t('save')}</Submit>
              {costsFrom && costsFrom !== month && <span className="muted" style={{ fontSize: 13 }}>{t('finCostsFrom', { month: fmtMonth(costsFrom, profile.locale) })}</span>}
            </form>
          </details>
          <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>{t('finNetHint')}</p>
        </section>
        <section className="card">
          <div className="muted">{t('finUnearned')}</div>
          <Big s={fin.unearned} />
          <div style={{ fontSize: 14, marginTop: 6 }}>{t('finOwnPart', { own: eur(ownFromUnearned, 0), teachers: eur(fin.reserve.eur, 0) })}</div>
          <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>{t('finUnearnedHint')}</p>
        </section>
        <section className="card">
          <div className="muted">{t('finSetAside')}</div>
          <div className="big">{fmtMoney(Math.round(setAsideUah))}</div>
          <div className="muted" style={{ fontSize: 14 }}>≈ {eur(setAsideUah / nbu.rates.EUR, 0)}</div>
          <div className="stack" style={{ gap: 2, fontSize: 14, marginTop: 6 }}>
            {[...owedByMonth.entries()].sort().map(([m, v]) => (
              <span key={m}>{t('finOwed', { month: fmtMonth(m, profile.locale), sum: fmtMoney(Math.round(v)) })}</span>
            ))}
            <span>{t('finAhead', { sum: fmtMoney(Math.round(fin.reserve.uah)) })}</span>
          </div>
          <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
            {t('finSetAsideHint')}{fin.reserve.noRate ? ` ${t('finNoRate', { n: fin.reserve.noRate })}` : ''}
          </p>
        </section>
        {fin.toPay > 0 && (
          <section className="card">
            <div className="muted">{t('finToPay')}</div>
            <div className="big">{eur(fin.toPay, 0)}</div>
            {fin.receivable > 0 && <div style={{ fontSize: 14 }}>{t('finReceivableLine', { sum: eur(fin.receivable, 0) })}</div>}
            <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>{t('finToPayHint')}</p>
          </section>
        )}
      </div>

      <section className="card attention" style={{ marginBottom: 16 }}>
        <strong>{t('finCoverageTitle')}</strong>
        <span>{t('finCoverage', { paid: recordedCount, est: fin.rows.length - recordedCount })}</span>
        {fin.coverage.noPackageUnits > 0 && (
          <span>{t('finNoPackage', { units: fmtN(fin.coverage.noPackageUnits), month: monthName, eur: eur(fin.coverage.noPackageEur, 0) })}</span>
        )}
        <span>{t('finGroupsNote')}</span>
      </section>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2>{t('finByPackage')}</h2>
        {finishedCount > 0 && <p className="muted" style={{ marginTop: -6, fontSize: 13 }}>{t('finFinishedHidden', { n: finishedCount })}</p>}
        {byTeacher.length === 0 ? <p className="muted">{t('nothingHere')}</p> : (
          <>
            <div className="fin-jump">
              {byTeacher.map((g, i) => <a key={g.name} href={`#fin-t${i}`} className="pill">{g.name} · {g.rows.length}</a>)}
            </div>
            <div className="table-wrap">
              <table className="fin-table">
                <thead><tr>
                  <th>{t('student')}</th><th>{t('finPkg')}</th><th>{t('finPaid')}</th><th>{t('finPerLesson')}</th>
                  <th>{t('finInMonth', { month: monthName })}</th><th>{t('finUnearnedShort')}</th><th>{t('finTeachersShort')}</th>
                </tr></thead>
                {byTeacher.map((g, i) => (
                  <tbody key={g.name}>
                    <tr className="fin-group" id={`fin-t${i}`}>
                      <td colSpan={4}>{g.name} <span className="muted">· {g.rows.length}</span></td>
                      <td>{g.month ? eur(g.month, 0) : '—'}</td>
                      <td>{g.unearned ? eur(g.unearned, 0) : '—'}</td>
                      <td>{g.reserve ? fmtMoney(Math.round(g.reserve)) : '—'}</td>
                    </tr>
                    {g.rows.map((r) => {
                      const s = stu.get(r.pkg.student_id);
                      return (
                        <tr key={r.pkg.package_id}>
                          <td><Link href={`/school/students/${r.pkg.student_id}`}>{s?.full_name ?? '—'}</Link></td>
                          <td>{fmtN(r.used)} / {r.pkg.lessons_total}{r.pkg.paid_lessons != null ? ` · ${t('paidOf', { paid: r.pkg.paid_lessons, total: r.pkg.lessons_total })}` : ''}</td>
                          <td>
                            {r.estimate ? <span className="muted">{eur(r.paid)} · {t('finEstimate')}</span> : eur(r.paid)}
                          </td>
                          <td>{eur(r.price)}</td>
                          <td>{r.earnedMonth ? `${eur(r.earnedMonth)} · ${fmtN(r.monthUnits)}` : '—'}</td>
                          <td>{r.unearned ? eur(r.unearned) : '—'}</td>
                          <td>{r.reserveUah == null ? '?' : r.reserveUah ? fmtMoney(r.reserveUah) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                ))}
              </table>
            </div>
          </>
        )}
      </section>
    </Shell>
  );
}
