import Link from 'next/link';
import { notFound } from 'next/navigation';
import Shell, { Flash } from '@/components/Shell';
import Submit from '@/components/Submit';
import Insta from '@/components/Insta';
import { requireProfile } from '@/lib/session';
import { fmtDate, fmtMoney, localValueIn, type T } from '@/lib/i18n';
import {
  MOCK_ACCOUNTS, MOCK_EVENT_COLUMNS, MOCK_EXAMS, MOCK_PARTICIPANT_COLUMNS, MOCK_SOURCES, MOCK_STATUSES,
  fmtIn, isExpiredHold, mockCounts, tzLabel,
  type MockContacts, type MockEvent, type MockMoney, type MockParticipant, type MockStatus,
} from '@/lib/mocks';
import { addMockParticipant, deleteMockParticipant, updateMockPair, updateMockResults, updateMockSignup } from '../actions';

const ORDER: MockStatus[] = ['paid', 'hold', 'no_show', 'refunded', 'dropped'];
const yn = (v: boolean | null) => (v === true ? 'yes' : v === false ? 'no' : '');

// One mock exam: seats, the participants and everything about each of them.
// Managers sign people up and keep money and contacts; pairs and slots are
// set before the day; the teacher fills in the results after it.
export default async function MockEventPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ e?: string; status?: string; open?: string }>;
}) {
  const { supabase, profile, t } = await requireProfile(['owner', 'head_teacher', 'manager', 'teacher']);
  const { id } = await params;
  const sp = await searchParams;
  const school = profile.role === 'owner' || profile.role === 'manager';
  const canPair = school || profile.role === 'head_teacher';

  const { data: ev } = await supabase.from('mock_events').select(MOCK_EVENT_COLUMNS).eq('id', id).maybeSingle<MockEvent>();
  if (!ev) notFound();
  const [ppl, contacts, money, staff] = await Promise.all([
    supabase.from('mock_participants').select(MOCK_PARTICIPANT_COLUMNS).eq('event_id', id).returns<MockParticipant[]>(),
    school ? supabase.from('mock_participant_contacts').select('*').returns<MockContacts[]>() : Promise.resolve({ data: [] as MockContacts[] }),
    school ? supabase.from('mock_participant_money').select('*').returns<MockMoney[]>() : Promise.resolve({ data: [] as MockMoney[] }),
    supabase.from('profiles').select('id, full_name, role, active').in('role', ['teacher', 'head_teacher', 'owner']).order('full_name'),
  ]);
  const people = ppl.data ?? [];
  const contactOf = new Map((contacts.data ?? []).map((c) => [c.participant_id, c]));
  const moneyOf = new Map((money.data ?? []).map((m) => [m.participant_id, m]));
  const teachers = (staff.data ?? []).filter((p) => p.active);
  const nameOf = new Map((staff.data ?? []).map((p) => [p.id, p.full_name]));
  const now = new Date();
  const c = mockCounts(ev, people, now);
  const status = MOCK_STATUSES.find((s) => s === sp.status);
  const shown = people
    .filter((p) => !status || p.status === status)
    .sort((a, b) => profile.role === 'teacher'
      ? String(a.slot_at ?? '').localeCompare(String(b.slot_at ?? ''))
      : ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.created_at.localeCompare(b.created_at));
  const tomorrow10 = `${localValueIn(new Date(now.getTime() + 864e5).toISOString(), ev.tz).slice(0, 10)}T10:00`;
  const refundsOver = !!ev.refund_until && localValueIn(now.toISOString(), ev.tz).slice(0, 10) > ev.refund_until;
  const tz = tzLabel(ev.tz);
  const today = localValueIn(now.toISOString(), ev.tz).slice(0, 10);

  return (
    <Shell profile={profile} t={t} active="/mocks">
      <p style={{ margin: 0 }}><Link href="/mocks">← {t('mockTitle')}</Link></p>
      <h1 style={{ marginBottom: 4 }}>{ev.title}</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        {fmtIn(ev.starts_at, ev.tz, profile.locale)} {tz}
        {ev.price != null && school ? ` · ${fmtMoney(ev.price, ev.currency)}` : ''}
        {ev.account ? ` · ${ev.account}` : ''}
        {ev.signup_until ? ` · ${t('mockSignupUntil', { date: fmtDate(ev.signup_until, profile.locale) })}` : ''}
        {ev.refund_until ? ` · ${t('mockRefundUntil', { date: fmtDate(ev.refund_until, profile.locale) })}` : ''}
      </p>
      <Flash error={sp.e} />

      {profile.role !== 'teacher' && (
        <div className="card" style={{ marginBottom: 12 }}>
          <div className="big">{t('mockSeats', { paid: c.paid, cap: ev.capacity })}</div>
          <div className="muted">{t('mockCounter', { paid: c.paid, cap: ev.capacity, holds: c.holds, free: c.free })}</div>
          {c.full && <div className="flash" role="alert" style={{ marginTop: 8 }}>{t('mockFull')}</div>}
          {c.expired > 0 && <div className="muted" style={{ marginTop: 6, color: 'var(--red)' }}>{t('mockExpiredN', { n: c.expired })}</div>}
        </div>
      )}

      {school && (
        <details className="card" style={{ marginBottom: 12 }} open={people.length === 0}>
          <summary>+ {t('mockAddPerson')}</summary>
          <form action={addMockParticipant} className="form" style={{ marginTop: 12 }}>
            <input type="hidden" name="event_id" value={ev.id} />
            <SignupFields t={t} ev={ev} holdDefault={tomorrow10} today={today} />
            <Submit className="primary">{t('add')}</Submit>
          </form>
        </details>
      )}

      {profile.role !== 'teacher' && people.length > 0 && (
        <div className="row" style={{ gap: 6, margin: '4px 0 10px', flexWrap: 'wrap' }}>
          <Link href={`/mocks/${ev.id}`} className={`pill ${!status ? 'ok' : ''}`}>{t('resAll', { n: people.length })}</Link>
          {MOCK_STATUSES.filter((s) => people.some((p) => p.status === s)).map((s) => (
            <Link key={s} href={`/mocks/${ev.id}?status=${s}`} className={`pill ${status === s ? 'ok' : ''}`}>
              {t(`mock_${s}` as never)} · {people.filter((p) => p.status === s).length}
            </Link>
          ))}
        </div>
      )}

      <div className="stack">
        {shown.length === 0 && <p className="muted">{t(profile.role === 'teacher' ? 'mockNoPairs' : 'nothingHere')}</p>}
        {shown.map((p) => {
          const ct = contactOf.get(p.id), m = moneyOf.get(p.id);
          const expired = isExpiredHold(p, now);
          return (
            <details key={p.id} className={`card mock-row ${expired ? 'mock-expired' : ''}`} open={sp.open === p.id}>
              <summary className="spread" style={{ color: 'var(--ink)', alignItems: 'flex-start' }}>
                <span>
                  <strong>{p.full_name}</strong>
                  {school && ct?.instagram && <> · <Insta handle={ct.instagram} /></>}
                  <span className="muted" style={{ display: 'block', fontSize: 14 }}>
                    {[p.exam, p.exam_date ? fmtDate(p.exam_date, profile.locale) : null,
                      p.slot_at ? `${t('mockSlot')} ${fmtIn(p.slot_at, ev.tz, profile.locale, false)} ${tz}` : null,
                      p.pair_no ? `${t('mockPair')} ${p.pair_no}` : null,
                      p.teacher_id && profile.role !== 'teacher' ? nameOf.get(p.teacher_id) : null,
                      school && m?.amount != null ? fmtMoney(m.amount, m.currency) : null,
                      p.score_writing != null || p.score_speaking != null
                        ? `${p.score_writing ?? '—'}${ev.writing_max ? `/${ev.writing_max}` : ''} · ${p.score_speaking ?? '—'}${ev.speaking_max ? `/${ev.speaking_max}` : ''}` : null,
                    ].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {profile.role !== 'teacher' && (
                  <span className={`pill ${p.status === 'paid' ? 'ok' : p.status === 'hold' ? (expired ? '' : 'warn') : ''}`} style={expired ? { color: 'var(--red)' } : undefined}>
                    {t(`mock_${p.status}` as never)}
                    {p.status === 'hold' && p.hold_until ? ` ${t('mockHoldTo', { at: fmtIn(p.hold_until, ev.tz, profile.locale) })}` : ''}
                  </span>
                )}
              </summary>

              {school && (
                <form action={updateMockSignup} className="form mock-section">
                  <h3>{t('mockSignup')}</h3>
                  <input type="hidden" name="event_id" value={ev.id} />
                  <input type="hidden" name="id" value={p.id} />
                  <SignupFields t={t} ev={ev} p={p} ct={ct} m={m} holdDefault={tomorrow10} today={today} edit refundsOver={refundsOver} isOwner={profile.role === 'owner'} />
                  <Submit className="primary small">{t('save')}</Submit>
                </form>
              )}

              {canPair && (
                <form action={updateMockPair} className="form mock-section">
                  <h3>{t('mockBefore')}</h3>
                  <input type="hidden" name="event_id" value={ev.id} />
                  <input type="hidden" name="id" value={p.id} />
                  <div className="row" style={{ gap: 8 }}>
                    <label style={{ flex: 1 }}>{t('mockPair')}<input name="pair_no" type="number" min={1} max={200} defaultValue={p.pair_no ?? ''} /></label>
                    <label style={{ flex: 2 }}>{t('mockSlotAt', { tz })}<input name="slot_local" type="datetime-local" defaultValue={p.slot_at ? localValueIn(p.slot_at, ev.tz) : ''} /></label>
                  </div>
                  <label>{t('teacher')}
                    <select name="teacher_id" defaultValue={p.teacher_id ?? ''}>
                      <option value="">—</option>
                      {teachers.map((x) => <option key={x.id} value={x.id}>{x.full_name}</option>)}
                    </select>
                  </label>
                  <label className="row" style={{ gap: 6 }}>
                    <input type="checkbox" name="details_sent" value="yes" defaultChecked={!!p.details_sent_at} style={{ width: 'auto' }} />
                    {t('mockDetailsSent')}{p.details_sent_at ? ` · ${fmtDate(p.details_sent_at, profile.locale)}` : ''}
                  </label>
                  <Submit className="small">{t('save')}</Submit>
                </form>
              )}

              <form action={updateMockResults} className="form mock-section">
                <h3>{t('mockAfter')}</h3>
                <input type="hidden" name="event_id" value={ev.id} />
                <input type="hidden" name="id" value={p.id} />
                <div className="row" style={{ gap: 8 }}>
                  <label style={{ flex: 1 }}>{t('mockCameWriting')}<YesNo name="came_writing" value={p.came_writing} t={t} /></label>
                  <label style={{ flex: 1 }}>{t('mockCameSpeaking')}<YesNo name="came_speaking" value={p.came_speaking} t={t} /></label>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <label style={{ flex: 1 }}>{t('mockScoreWriting', { max: ev.writing_max ?? '—' })}
                    <input name="score_writing" inputMode="decimal" defaultValue={p.score_writing ?? ''} />
                  </label>
                  <label style={{ flex: 1 }}>{t('mockScoreSpeaking', { max: ev.speaking_max ?? '—' })}
                    <input name="score_speaking" inputMode="decimal" defaultValue={p.score_speaking ?? ''} />
                  </label>
                </div>
                <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
                  <label style={{ flex: 2 }}>{t('mockReviewAt', { tz })}<input name="review_local" type="datetime-local" defaultValue={p.review_at ? localValueIn(p.review_at, ev.tz) : ''} /></label>
                  <label className="row" style={{ gap: 6, flex: 1 }}>
                    <input type="checkbox" name="review_done" value="yes" defaultChecked={p.review_done} style={{ width: 'auto' }} />{t('mockReviewDone')}
                  </label>
                </div>
                <label>{t('mockGaps')}<textarea name="gaps" rows={2} maxLength={2000} defaultValue={p.gaps ?? ''} placeholder={t('mockGapsHint')} /></label>
                <div className="row" style={{ gap: 8 }}>
                  <label style={{ flex: 1 }}>{t('mockOutcome')}
                    <select name="outcome" defaultValue={p.outcome ?? ''}>
                      <option value="">—</option>
                      <option value="bought">{t('mockOutBought')}</option>
                      <option value="thinking">{t('mockOutThinking')}</option>
                      <option value="no">{t('mockOutNo')}</option>
                    </select>
                  </label>
                  <label style={{ flex: 2 }}>{t('mockOutcomeNote')}<input name="outcome_note" maxLength={500} defaultValue={p.outcome_note ?? ''} placeholder={t('mockOutcomeNoteHint')} /></label>
                </div>
                <label>{t('mockConsent')}<YesNo name="consent" value={p.consent} t={t} /></label>
                <Submit className="small">{t('save')}</Submit>
              </form>

              {school && (
                <details className="result-del" style={{ marginTop: 10 }}>
                  <summary className="link-btn">{t('remove')}</summary>
                  <form action={deleteMockParticipant} className="row" style={{ gap: 6, marginTop: 6 }}>
                    <input type="hidden" name="event_id" value={ev.id} />
                    <input type="hidden" name="id" value={p.id} />
                    <span className="muted" style={{ fontSize: 13 }}>{t('mockRemoveSure')}</span>
                    <Submit className="small">{t('remove')}</Submit>
                  </form>
                </details>
              )}
            </details>
          );
        })}
      </div>
    </Shell>
  );
}

function YesNo({ name, value, t }: { name: string; value: boolean | null; t: T }) {
  return (
    <select name={name} defaultValue={yn(value)}>
      <option value="">—</option>
      <option value="yes">{t('yes')}</option>
      <option value="no">{t('no')}</option>
    </select>
  );
}

// Fields 1–10 of a sign-up, and the money (owner and managers only).
function SignupFields({ t, ev, p, ct, m, holdDefault, today, edit = false, refundsOver = false, isOwner = false }: {
  t: T; ev: MockEvent; p?: MockParticipant; ct?: MockContacts; m?: MockMoney; holdDefault: string; today: string;
  edit?: boolean; refundsOver?: boolean; isOwner?: boolean;
}) {
  const statuses: MockStatus[] = edit ? MOCK_STATUSES : ['hold', 'paid'];
  return (
    <>
      <label>{t('mockName')}<input name="full_name" required maxLength={200} defaultValue={p?.full_name ?? ''} /></label>
      <div className="row" style={{ gap: 8 }}>
        <label style={{ flex: 2 }}>{t('mockInstagram')}<input name="instagram" maxLength={100} defaultValue={ct?.instagram ?? ''} placeholder="@nick" /></label>
        <label style={{ flex: 1 }}>{t('mockAccount')}
          <select name="account" defaultValue={ct?.account ?? ev.account ?? ''}>
            <option value="">—</option>
            {MOCK_ACCOUNTS.map((a) => <option key={a}>{a}</option>)}
          </select>
        </label>
      </div>
      <label>Email<input name="email" type="email" maxLength={200} defaultValue={ct?.email ?? ''} /></label>
      <div className="row" style={{ gap: 8 }}>
        <label style={{ flex: 1 }}>{t('mockStatus')}
          <select name="status" defaultValue={p?.status ?? 'hold'}>
            {statuses.map((s) => <option key={s} value={s}>{t(`mock_${s}` as never)}</option>)}
          </select>
        </label>
        <label style={{ flex: 1 }}>{t('mockHoldUntil', { tz: tzLabel(ev.tz) })}
          <input name="hold_until" type="datetime-local" defaultValue={p?.hold_until ? localValueIn(p.hold_until, ev.tz) : holdDefault} />
        </label>
      </div>
      {edit && refundsOver && <small className="muted">{t(isOwner ? 'mockRefundsOverOwner' : 'mockRefundsOver', { date: ev.refund_until ?? '' })}</small>}
      <fieldset className="mock-money">
        <legend>{t('mockPayment')}</legend>
        <div className="row" style={{ gap: 8 }}>
          <label style={{ flex: 1 }}>{t('amount')}<input name="amount" inputMode="decimal" defaultValue={m?.amount ?? (edit ? '' : ev.price ?? '')} /></label>
          <label style={{ flex: 1 }}>{t('mockCurrency')}
            <select name="currency" defaultValue={m?.currency ?? ev.currency}><option>EUR</option><option>UAH</option><option>USD</option></select>
          </label>
          <label style={{ flex: 1 }}>{t('mockPaidAt')}<input name="paid_at" type="date" defaultValue={m?.paid_at ?? (edit ? '' : today)} /></label>
        </div>
        <label>{t('mockMethod')}<input name="method" maxLength={60} defaultValue={m?.method ?? 'WayForPay'} /></label>
        {edit && (
          <div className="row" style={{ gap: 8 }}>
            <label style={{ flex: 1 }}>{t('mockRefundAmount')}<input name="refund_amount" inputMode="decimal" defaultValue={m?.refund_amount ?? ''} /></label>
            <label style={{ flex: 1 }}>{t('mockRefundedAt')}<input name="refunded_at" type="date" defaultValue={m?.refunded_at ?? ''} /></label>
          </div>
        )}
        {!edit && <small className="muted">{t('mockPaymentHint')}</small>}
      </fieldset>
      <div className="row" style={{ gap: 8 }}>
        <label style={{ flex: 1 }}>{t('mockExam')}
          <select name="exam" defaultValue={p?.exam ?? ''}>
            <option value="">—</option>
            {MOCK_EXAMS.map((x) => <option key={x} value={x}>{x === 'other' ? t('mockExamOther') : x}</option>)}
          </select>
        </label>
        <label style={{ flex: 1 }}>{t('mockExamDate')}<input name="exam_date" type="date" defaultValue={p?.exam_date ?? ''} /></label>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <label style={{ flex: 1 }}>{t('mockCountry')}<input name="country" maxLength={80} defaultValue={p?.country ?? ''} /></label>
        <label style={{ flex: 1 }}>{t('mockSource')}
          <select name="source" defaultValue={ct?.source ?? ''}>
            <option value="">—</option>
            {MOCK_SOURCES.map((s) => <option key={s} value={s}>{t(`mockSrc_${s}` as never)}</option>)}
          </select>
        </label>
        <label style={{ flex: 1 }}>{t('mockKommo')}<input name="kommo_lead" maxLength={40} defaultValue={ct?.kommo_lead ?? ''} /></label>
      </div>
      <label>{t('mockNotes')}<textarea name="notes" rows={2} maxLength={2000} defaultValue={ct?.notes ?? ''} /></label>
    </>
  );
}
