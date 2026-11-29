// Money from individual packages, all in euros.
//
// A package's price per lesson comes from the payment the managers recorded
// (what was paid ÷ the lessons it covers: all of them, or the paid part of a
// package paid in parts). A package with no recorded payment is priced at the
// school's standard price for its market and level (stdPackagePrice) and
// counted as paid in full; those figures are an estimate and are shown as such.
//
// A lesson that counts against a package (held, or a no-show; a cancelled or
// rescheduled lesson never counts) earns its price in the month it took place; a 90-minute lesson
// earns 1.5. What is paid and not yet taught is unearned. Part of it is not the
// school's: the teachers' pay for those lessons (the reserve), worked out from
// each teacher's rate the same way the database pays a held lesson.

import { individualRate, type RateRow } from './rates';

export type FinPkg = {
  package_id: string; student_id: string; lessons_total: number; lessons_used: number | string;
  paid_lessons: number | null; status: string; valid_until: string | null;
};
export type FinPay = { package_id: string; amount: number | string; currency: string };
export type FinLesson = { package_id: string | null; duration_min: number };
export type FinStudent = { id: string; market: string | null; level: string | null; teacher_id: string | null };
export type Rates = Record<string, number>; // UAH per unit

export const lessonUnits = (min: number) => Math.round(((min || 60) / 60) * 100) / 100;
const r2 = (n: number) => Math.round(n * 100) / 100;

// Standard prices in euros. Ukrainian market: A0–A2 8 lessons 200 €, B1 and up
// 250 €, 12 lessons 340 €. International: 4 lessons 200 €, 8 lessons 380 €,
// 12 lessons 540 €. Other sizes at the 8-lesson rate per lesson.
const PRICES = {
  intl: { 4: 200, 8: 380, 12: 540 },
  uaA: { 8: 200, 12: 340 },
  uaB: { 8: 250, 12: 340 },
} as const;
// "А2" typed in Cyrillic is still A2
const latin = (s: string) => s.toUpperCase().replace(/А/g, 'A').replace(/В/g, 'B');
export const priceBand = (level: string | null | undefined) => (level && latin(level.trim()).startsWith('A') ? 'A' : 'B');
export function stdPackagePrice(total: number, market: string | null | undefined, level: string | null | undefined) {
  const table: Record<number, number> = market === 'intl' ? PRICES.intl : priceBand(level) === 'A' ? PRICES.uaA : PRICES.uaB;
  return table[total] ?? total * (table[8] / 8);
}

// Used only when the NBU cannot be reached (NBU rates of 27.11.2026).
export const FALLBACK_RATES: Rates = { UAH: 1, EUR: 49.4942, USD: 45.1064 };

export const toEur = (amount: number, currency: string, rates: Rates) =>
  currency === 'EUR' ? amount : (amount * (rates[currency] ?? 1)) / rates.EUR;
export const toUah = (amount: number, currency: string, rates: Rates) => amount * (rates[currency] ?? 1);

export type FinRow = {
  pkg: FinPkg; estimate: boolean; paid: number; price: number; used: number; monthUnits: number;
  earnedMonth: number; unearned: number; receivable: number; toPay: number;
  reserveUah: number | null; // teachers' pay for the paid lessons still ahead; null = no rate found
};
export type Split = { recorded: number; estimate: number; total: number };

export function computeFinance(
  pkgs: FinPkg[], pays: FinPay[], monthLessons: FinLesson[], rates: Rates,
  students: FinStudent[] = [], teacherRates: RateRow[] = [], today = new Date().toISOString().slice(0, 10),
) {
  const stu = new Map(students.map((s) => [s.id, s]));
  const paidBy = new Map<string, number>();
  for (const p of pays) paidBy.set(p.package_id, (paidBy.get(p.package_id) ?? 0) + toEur(Number(p.amount), p.currency, rates));
  const monthUnitsBy = new Map<string, number>();
  let monthUnitsAll = 0, noPackageUnits = 0;
  for (const l of monthLessons) {
    const u = lessonUnits(l.duration_min);
    monthUnitsAll += u;
    if (l.package_id) monthUnitsBy.set(l.package_id, (monthUnitsBy.get(l.package_id) ?? 0) + u);
    else noPackageUnits += u;
  }

  const rows: FinRow[] = [];
  const split = (): Split => ({ recorded: 0, estimate: 0, total: 0 });
  const revenue = split(), unearned = split();
  let receivable = 0, toPay = 0, reserveUah = 0, noRate = 0;
  const add = (s: Split, estimate: boolean, v: number) => {
    if (estimate) s.estimate += v; else s.recorded += v;
    s.total += v;
  };

  for (const pkg of pkgs) {
    if (pkg.status === 'cancelled') continue;
    const s = stu.get(pkg.student_id);
    const paidEur = paidBy.get(pkg.package_id);
    const estimate = paidEur == null;
    const covers = estimate ? pkg.lessons_total : (pkg.paid_lessons ?? pkg.lessons_total);
    const std = stdPackagePrice(pkg.lessons_total, s?.market, s?.level);
    const price = estimate ? std / pkg.lessons_total : (covers > 0 ? paidEur / covers : 0);
    const paid = estimate ? std : paidEur;
    const used = Number(pkg.lessons_used);
    const monthUnits = monthUnitsBy.get(pkg.package_id) ?? 0;
    const earnedTotal = used * price;

    // a package closed by hand with lessons left (the student stopped coming)
    // keeps its money: nothing is unearned and no teacher pay is ahead
    const closed = pkg.status === 'finished';
    // teachers' pay still ahead for lessons already paid for
    const aheadPaid = closed ? 0 : Math.max(0, covers - used);
    let reserve: number | null = 0;
    if (aheadPaid > 0) {
      const rate = s?.teacher_id ? individualRate(teacherRates, {
        teacherId: s.teacher_id, studentId: s.id, market: s.market, level: s.level, pkgSize: pkg.lessons_total, date: today,
      }) : null;
      reserve = rate ? r2(aheadPaid * toUah(Number(rate.amount), rate.currency ?? 'UAH', rates)) : null;
      if (reserve == null) noRate += 1; else reserveUah += reserve;
    }

    const row: FinRow = {
      pkg, estimate, paid: r2(paid), price: r2(price), used, monthUnits,
      earnedMonth: r2(monthUnits * price),
      unearned: closed ? 0 : r2(Math.max(0, paid - earnedTotal)),
      receivable: r2(Math.max(0, earnedTotal - paid)),
      toPay: r2(Math.max(0, pkg.lessons_total - covers) * price),
      reserveUah: reserve,
    };
    if (row.earnedMonth === 0 && row.unearned === 0 && row.receivable === 0 && row.toPay === 0) continue;
    rows.push(row);
    add(revenue, estimate, row.earnedMonth);
    add(unearned, estimate, row.unearned);
    receivable += row.receivable;
    toPay += row.toPay;
  }

  const round = (s: Split): Split => ({ recorded: r2(s.recorded), estimate: r2(s.estimate), total: r2(s.total) });
  return {
    rows: rows.sort((a, b) => Number(a.estimate) - Number(b.estimate) || b.earnedMonth - a.earnedMonth || b.unearned - a.unearned),
    revenue: round(revenue), unearned: round(unearned), receivable: r2(receivable), toPay: r2(toPay),
    reserve: { uah: r2(reserveUah), eur: r2(reserveUah / rates.EUR), noRate },
    coverage: {
      monthUnitsAll: r2(monthUnitsAll), noPackageUnits: r2(noPackageUnits),
      noPackageEur: r2(noPackageUnits * (PRICES.uaB[8] / 8)),
    },
  };
}

// Today's official NBU rates (UAH per unit). Falls back to fixed rates when
// the NBU is unreachable; `live` says which it is.
export async function nbuRates(): Promise<{ rates: Rates; live: boolean }> {
  try {
    const res = await fetch('https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json', {
      next: { revalidate: 3600 }, signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(String(res.status));
    const list = (await res.json()) as { cc: string; rate: number }[];
    const out: Rates = { UAH: 1 };
    for (const x of list) if (x.cc === 'EUR' || x.cc === 'USD') out[x.cc] = x.rate;
    if (!out.EUR || !out.USD) throw new Error('missing');
    return { rates: out, live: true };
  } catch {
    return { rates: FALLBACK_RATES, live: false };
  }
}

// ---------------------------------------------------------------------------
// Net income for a month: what is left of the month's revenue after the
// teachers' pay for that month, the fixed costs, tax and the card commission.
// ---------------------------------------------------------------------------
export const GROUP_FLOW_EUR = 139; // one student, one flow of 8 lessons
export const GROUP_FLOW_LESSONS = 8;
export const DIAGNOSTIC_UAH = 500;
export const TAX_RATE = 0.06; // 5% single tax + 1% military levy
export const COMMISSION_RATE = 0.02;
export type Cost = { label: string; uah: number };
export const DEFAULT_COSTS: Cost[] = [
  { label: 'Менеджерки', uah: 37000 },
  { label: 'Маркетинг', uah: 8000 },
  { label: 'Агата', uah: 8000 },
];

// The month's own list, else the latest earlier one, else the defaults.
export function costsFor(month: string, saved: { key: string; value: unknown }[]): { costs: Cost[]; from: string | null } {
  const lists = saved
    .filter((s) => s.key.startsWith('costs:') && s.key.slice(6) <= month)
    .sort((a, b) => b.key.localeCompare(a.key));
  if (!lists.length) return { costs: DEFAULT_COSTS, from: null };
  return { costs: (lists[0].value as Cost[]) ?? [], from: lists[0].key.slice(6) };
}

export function netIncome(x: {
  individualEur: number; noPackageEur: number; groupStudentLessons: number; diagnostics: number;
  teachersUah: number; costs: Cost[]; rates: Rates;
}) {
  const eur = (uah: number) => uah / x.rates.EUR;
  const groups = x.groupStudentLessons * (GROUP_FLOW_EUR / GROUP_FLOW_LESSONS);
  const diagnostics = eur(x.diagnostics * DIAGNOSTIC_UAH);
  const revenue = x.individualEur + x.noPackageEur + groups + diagnostics;
  const teachers = eur(x.teachersUah);
  const costs = x.costs.map((c) => ({ label: c.label, eur: r2(eur(c.uah)), uah: c.uah }));
  const fixed = costs.reduce((s, c) => s + c.eur, 0);
  const tax = revenue * TAX_RATE;
  const commission = revenue * COMMISSION_RATE;
  return {
    revenue: r2(revenue), individual: r2(x.individualEur), noPackage: r2(x.noPackageEur), groups: r2(groups),
    diagnostics: r2(diagnostics), teachers: r2(teachers), costs, tax: r2(tax), commission: r2(commission),
    net: r2(revenue - teachers - fixed - tax - commission),
  };
}
