import Link from 'next/link';
import Shell, { Flash } from '@/components/Shell';
import Submit from '@/components/Submit';
import { requireProfile } from '@/lib/session';
import { fmtDate } from '@/lib/i18n';
import { MOCK_ACCOUNTS, MOCK_EVENT_COLUMNS, MOCK_PARTICIPANT_COLUMNS, fmtIn, mockCounts, tzLabel, type MockEvent, type MockParticipant } from '@/lib/mocks';
import { createMockEvent } from './actions';

// Mock exams: each practice exam day with its seats. A teacher sees only the
// days where she has pairs.
export default async function MocksPage({ searchParams }: { searchParams: Promise<{ e?: string }> }) {
  const { supabase, profile, t } = await requireProfile(['owner', 'head_teacher', 'manager', 'teacher']);
  const sp = await searchParams;
  const [evs, ppl] = await Promise.all([
    supabase.from('mock_events').select(MOCK_EVENT_COLUMNS).order('starts_at', { ascending: false }).returns<MockEvent[]>(),
    supabase.from('mock_participants').select(MOCK_PARTICIPANT_COLUMNS).returns<MockParticipant[]>(),
  ]);
  const events = evs.data ?? [];
  const canCreate = profile.role === 'owner' || profile.role === 'manager';

  return (
    <Shell profile={profile} t={t} active="/mocks">
      <h1 style={{ marginBottom: 4 }}>{t('mockTitle')}</h1>
      <p className="muted" style={{ marginTop: 0 }}>{t(profile.role === 'teacher' ? 'mockIntroTeacher' : 'mockIntro')}</p>
      <Flash error={sp.e} />
      <div className="stack">
        {events.length === 0 && <p className="muted">{t('nothingHere')}</p>}
        {events.map((ev) => {
          const mine = (ppl.data ?? []).filter((p) => p.event_id === ev.id);
          const c = mockCounts(ev, mine);
          return (
            <Link key={ev.id} href={`/mocks/${ev.id}`} className="card mock-event-card">
              <div className="spread" style={{ alignItems: 'flex-start' }}>
                <div>
                  <strong>{ev.title}</strong>
                  <div className="muted" style={{ fontSize: 14 }}>
                    {fmtIn(ev.starts_at, ev.tz, profile.locale)} {tzLabel(ev.tz)}{ev.account ? ` · ${ev.account}` : ''}
                  </div>
                </div>
                {profile.role === 'teacher'
                  ? <span className="pill">{t('mockMyPairs', { n: mine.length })}</span>
                  : <span className={`pill ${c.full ? 'warn' : 'ok'}`}>{t('mockSeats', { paid: c.paid, cap: ev.capacity })}</span>}
              </div>
              {profile.role !== 'teacher' && (
                <div className="muted" style={{ fontSize: 14, marginTop: 6 }}>
                  {t('mockCounter', { paid: c.paid, cap: ev.capacity, holds: c.holds, free: c.free })}
                  {ev.signup_until ? ` · ${t('mockSignupUntil', { date: fmtDate(ev.signup_until, profile.locale) })}` : ''}
                </div>
              )}
            </Link>
          );
        })}
      </div>

      {canCreate && (
        <details className="card" style={{ marginTop: 16 }}>
          <summary>+ {t('mockNewEvent')}</summary>
          <form action={createMockEvent} className="form" style={{ marginTop: 12 }}>
            <label>{t('mockEvTitle')}<input name="title" required maxLength={120} placeholder="telc B1 mock" /></label>
            <label>{t('mockEvExam')}<input name="exam" required maxLength={60} placeholder="telc B1" /></label>
            <div className="row" style={{ gap: 8 }}>
              <label style={{ flex: 2 }}>{t('mockEvWhen')}<input name="starts_local" type="datetime-local" required /></label>
              <label style={{ flex: 1 }}>{t('mockEvTz')}
                <select name="tz" defaultValue="Europe/Berlin">
                  <option value="Europe/Berlin">Berlin</option>
                  <option value="Europe/Kyiv">Kyiv</option>
                </select>
              </label>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <label style={{ flex: 1 }}>{t('mockEvCapacity')}<input name="capacity" type="number" min={1} max={500} defaultValue={20} /></label>
              <label style={{ flex: 1 }}>{t('mockEvPrice')}<input name="price" type="number" step="0.01" min={0} /></label>
              <label style={{ flex: 1 }}>{t('mockCurrency')}
                <select name="currency" defaultValue="EUR"><option>EUR</option><option>UAH</option><option>USD</option></select>
              </label>
            </div>
            <label>{t('mockAccount')}
              <select name="account" defaultValue="@lanhub.deutsch">{MOCK_ACCOUNTS.map((a) => <option key={a}>{a}</option>)}</select>
            </label>
            <div className="row" style={{ gap: 8 }}>
              <label style={{ flex: 1 }}>{t('mockEvSignupUntil')}<input name="signup_until" type="date" /></label>
              <label style={{ flex: 1 }}>{t('mockEvRefundUntil')}<input name="refund_until" type="date" /></label>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <label style={{ flex: 1 }}>{t('mockEvWritingMax')}<input name="writing_max" type="number" min={1} /></label>
              <label style={{ flex: 1 }}>{t('mockEvSpeakingMax')}<input name="speaking_max" type="number" min={1} /></label>
            </div>
            <Submit className="primary">{t('add')}</Submit>
          </form>
        </details>
      )}
    </Shell>
  );
}
