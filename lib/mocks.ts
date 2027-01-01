import type { Locale } from './i18n';

// Mock exams (see supabase/migrations/*_mock_exams.sql).
export type MockEvent = {
  id: string; title: string; exam: string; starts_at: string; tz: string; capacity: number;
  price: number | null; currency: string; account: string | null; signup_until: string | null; refund_until: string | null;
  writing_max: number | null; speaking_max: number | null; notes: string | null; active: boolean;
};
export type MockStatus = 'hold' | 'paid' | 'refunded' | 'no_show' | 'dropped';
export type MockParticipant = {
  id: string; event_id: string; full_name: string; status: MockStatus; hold_until: string | null;
  exam: string | null; exam_date: string | null; country: string | null;
  pair_no: number | null; slot_at: string | null; teacher_id: string | null; details_sent_at: string | null;
  came_writing: boolean | null; came_speaking: boolean | null; score_writing: number | null; score_speaking: number | null;
  review_at: string | null; review_done: boolean; gaps: string | null; outcome: 'bought' | 'thinking' | 'no' | null;
  outcome_note: string | null; consent: boolean | null; created_at: string;
};
export type MockContacts = {
  participant_id: string; instagram: string | null; account: string | null; email: string | null;
  source: string | null; kommo_lead: string | null; notes: string | null;
};
export type MockMoney = {
  participant_id: string; amount: number | null; currency: string; paid_at: string | null; method: string | null;
  refund_amount: number | null; refunded_at: string | null;
};

export const MOCK_EVENT_COLUMNS = 'id, title, exam, starts_at, tz, capacity, price, currency, account, signup_until, refund_until, writing_max, speaking_max, notes, active';
export const MOCK_PARTICIPANT_COLUMNS = 'id, event_id, full_name, status, hold_until, exam, exam_date, country, pair_no, slot_at, teacher_id, details_sent_at, came_writing, came_speaking, score_writing, score_speaking, review_at, review_done, gaps, outcome, outcome_note, consent, created_at';

export const MOCK_STATUSES: MockStatus[] = ['hold', 'paid', 'refunded', 'no_show', 'dropped'];
export const MOCK_EXAMS = ['telc B1', 'Goethe B1', 'DTZ', 'ÖIF B1', 'telc B2', 'Goethe B2', 'other'];
export const MOCK_SOURCES = ['comment', 'direct', 'stories', 'plan_funnel', 'ads', 'student', 'other'];
export const MOCK_ACCOUNTS = ['@lanhub.deutsch', '@lanhub.de'];

// A seat is taken by a paid participant (also one who then did not come) and
// by a hold that has not run out yet.
export function mockCounts(event: MockEvent, people: MockParticipant[], now = new Date()) {
  const paid = people.filter((p) => p.status === 'paid' || p.status === 'no_show').length;
  const holds = people.filter((p) => p.status === 'hold' && (!p.hold_until || new Date(p.hold_until) > now)).length;
  const expired = people.filter((p) => isExpiredHold(p, now)).length;
  return { paid, holds, expired, free: Math.max(0, event.capacity - paid - holds), full: paid + holds >= event.capacity };
}

export const isExpiredHold = (p: MockParticipant, now = new Date()) =>
  p.status === 'hold' && !!p.hold_until && new Date(p.hold_until) <= now;

// A time shown in the event's own time zone (Berlin for the international mocks).
export function fmtIn(iso: string, tz: string, locale: Locale, withDate = true) {
  return new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', {
    timeZone: tz, ...(withDate ? { day: 'numeric', month: 'short' } : {}), hour: '2-digit', minute: '2-digit',
  }).format(new Date(iso));
}

export const tzLabel = (tz: string) => (tz === 'Europe/Berlin' ? 'Berlin' : tz === 'Europe/Kyiv' ? 'Kyiv' : tz === 'Europe/Vienna' ? 'Wien' : tz);
