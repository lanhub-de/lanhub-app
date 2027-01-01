'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { supabaseServer } from '@/lib/supabase/server';
import { localToIso } from '@/lib/i18n';
import { cleanInstagram } from '@/lib/instagram';
import { MOCK_SOURCES, MOCK_STATUSES } from '@/lib/mocks';

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const opt = (f: FormData, k: string) => str(f, k) || null;
const num = (f: FormData, k: string) => {
  const v = str(f, k).replace(',', '.');
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const yesNo = (f: FormData, k: string) => (str(f, k) === 'yes' ? true : str(f, k) === 'no' ? false : null);
const when = (f: FormData, k: string, tz: string) => (str(f, k) ? localToIso(str(f, k), tz) : null);
const emailOk = (v: string | null) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

function back(eventId: string, error?: string | null, open?: string): never {
  const path = `/mocks/${eventId}`;
  revalidatePath(path);
  const q = [error ? `e=${encodeURIComponent(error)}` : '', open ? `open=${open}` : ''].filter(Boolean).join('&');
  redirect(q ? `${path}?${q}` : path);
}

async function eventTz(supabase: Awaited<ReturnType<typeof supabaseServer>>, eventId: string) {
  const { data } = await supabase.from('mock_events').select('tz').eq('id', eventId).maybeSingle();
  return data?.tz ?? 'Europe/Berlin';
}

export async function createMockEvent(f: FormData) {
  const supabase = await supabaseServer();
  const tz = str(f, 'tz') || 'Europe/Berlin';
  if (!str(f, 'starts_local')) redirect('/mocks?e=' + encodeURIComponent('Date and time?'));
  const { data, error } = await supabase.from('mock_events').insert({
    title: str(f, 'title'), exam: str(f, 'exam'), starts_at: localToIso(str(f, 'starts_local'), tz), tz,
    capacity: num(f, 'capacity') ?? 20, price: num(f, 'price'), currency: str(f, 'currency') || 'EUR',
    account: opt(f, 'account'), signup_until: opt(f, 'signup_until'), refund_until: opt(f, 'refund_until'),
    writing_max: num(f, 'writing_max'), speaking_max: num(f, 'speaking_max'), notes: opt(f, 'notes'),
  }).select('id').single();
  revalidatePath('/mocks');
  if (error) redirect('/mocks?e=' + encodeURIComponent(error.message));
  redirect(`/mocks/${data!.id}`);
}

// Money and contacts are kept apart from the participant (owner and managers only).
function contactRow(f: FormData, id: string) {
  const source = str(f, 'source');
  return {
    participant_id: id, instagram: str(f, 'instagram') ? cleanInstagram(str(f, 'instagram')) : null,
    account: opt(f, 'account'), email: opt(f, 'email')?.toLowerCase() ?? null,
    source: MOCK_SOURCES.includes(source) ? source : null, kommo_lead: opt(f, 'kommo_lead'), notes: opt(f, 'notes'),
  };
}
function moneyRow(f: FormData, id: string) {
  return {
    participant_id: id, amount: num(f, 'amount'), currency: str(f, 'currency') || 'EUR', paid_at: opt(f, 'paid_at'),
    method: opt(f, 'method'), refund_amount: num(f, 'refund_amount'), refunded_at: opt(f, 'refunded_at'),
    updated_at: new Date().toISOString(),
  };
}

export async function addMockParticipant(f: FormData) {
  const eventId = str(f, 'event_id');
  const supabase = await supabaseServer();
  const tz = await eventTz(supabase, eventId);
  const status = str(f, 'status') === 'paid' ? 'paid' : 'hold';
  if (!emailOk(opt(f, 'email'))) back(eventId, 'Check the email');
  if (status === 'hold' && !str(f, 'hold_until')) back(eventId, 'Until when is the seat held?');
  if (status === 'paid' && num(f, 'amount') == null) back(eventId, 'How much was paid?');
  const { data, error } = await supabase.from('mock_participants').insert({
    event_id: eventId, full_name: str(f, 'full_name'), status,
    hold_until: status === 'hold' ? when(f, 'hold_until', tz) : null,
    exam: opt(f, 'exam'), exam_date: opt(f, 'exam_date'), country: opt(f, 'country'),
  }).select('id').single();
  if (error) back(eventId, error.message);
  const id = data!.id as string;
  const c = await supabase.from('mock_participant_contacts').insert(contactRow(f, id));
  const m = num(f, 'amount') != null ? await supabase.from('mock_participant_money').insert(moneyRow(f, id)) : { error: null };
  back(eventId, c.error?.message ?? m.error?.message);
}

// The sign-up: name, status, hold, exam, contacts and money (owner and managers).
export async function updateMockSignup(f: FormData) {
  const eventId = str(f, 'event_id'), id = str(f, 'id');
  const supabase = await supabaseServer();
  const tz = await eventTz(supabase, eventId);
  const status = str(f, 'status');
  if (!MOCK_STATUSES.includes(status as never)) back(eventId, 'Status?', id);
  if (!emailOk(opt(f, 'email'))) back(eventId, 'Check the email', id);
  if (status === 'hold' && !str(f, 'hold_until')) back(eventId, 'Until when is the seat held?', id);
  const { error } = await supabase.from('mock_participants').update({
    full_name: str(f, 'full_name'), status, hold_until: status === 'hold' ? when(f, 'hold_until', tz) : null,
    exam: opt(f, 'exam'), exam_date: opt(f, 'exam_date'), country: opt(f, 'country'),
  }).eq('id', id);
  if (error) back(eventId, error.message, id);
  const c = await supabase.from('mock_participant_contacts').upsert(contactRow(f, id));
  const m = await supabase.from('mock_participant_money').upsert(moneyRow(f, id));
  back(eventId, c.error?.message ?? m.error?.message, id);
}

// Before the day: pair, slot and teacher for the speaking part (managers, head teacher).
export async function updateMockPair(f: FormData) {
  const eventId = str(f, 'event_id'), id = str(f, 'id');
  const supabase = await supabaseServer();
  const tz = await eventTz(supabase, eventId);
  const { data: cur } = await supabase.from('mock_participants').select('details_sent_at').eq('id', id).maybeSingle();
  const sent = str(f, 'details_sent') === 'yes';
  const { error } = await supabase.from('mock_participants').update({
    pair_no: num(f, 'pair_no'), slot_at: when(f, 'slot_local', tz), teacher_id: opt(f, 'teacher_id'),
    details_sent_at: sent ? cur?.details_sent_at ?? new Date().toISOString() : null,
  }).eq('id', id);
  back(eventId, error?.message, id);
}

// After the day: attendance, scores, review, gaps, outcome, consent (teacher, head teacher, managers).
export async function updateMockResults(f: FormData) {
  const eventId = str(f, 'event_id'), id = str(f, 'id');
  const supabase = await supabaseServer();
  const tz = await eventTz(supabase, eventId);
  const outcome = str(f, 'outcome');
  const { error } = await supabase.from('mock_participants').update({
    came_writing: yesNo(f, 'came_writing'), came_speaking: yesNo(f, 'came_speaking'),
    score_writing: num(f, 'score_writing'), score_speaking: num(f, 'score_speaking'),
    review_at: when(f, 'review_local', tz), review_done: str(f, 'review_done') === 'yes',
    gaps: opt(f, 'gaps'), outcome: ['bought', 'thinking', 'no'].includes(outcome) ? outcome : null,
    outcome_note: opt(f, 'outcome_note'), consent: yesNo(f, 'consent'),
  }).eq('id', id);
  back(eventId, error?.message, id);
}

export async function deleteMockParticipant(f: FormData) {
  const eventId = str(f, 'event_id');
  const supabase = await supabaseServer();
  const { error } = await supabase.from('mock_participants').delete().eq('id', str(f, 'id'));
  back(eventId, error?.message);
}
