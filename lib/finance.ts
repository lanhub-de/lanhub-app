// Earned and unearned revenue from individual packages, all in euros.
//
// A package's price per lesson comes from the payment the managers recorded
// (what was paid ÷ the lessons it covers: all of them, or the paid part of a
// package paid in parts), converted to euros at the NBU rate. A package with
// no recorded payment is priced at the school's standard price (8 lessons
// 250 €, 12 lessons 340 €, other sizes at the 8-lesson rate) and counted as
// paid in full; those figures are an estimate and are shown as such.
//
// A lesson that counts against a package (held, a no-show, a late
// cancellation) earns its price in the month it took place; a 90-minute lesson
// earns 1.5. What is paid and not yet taught is unearned.

export type FinPkg = {
  package_id: string; student_id: string; lessons_total: number; lessons_used: number | string;
  paid_lessons: number | null; status: string; valid_until: string | null;
};
export type FinPay = { package_id: string; amount: number | string; currency: string };
export type FinLesson = { package_id: string | null; duration_min: number };
export type Rates = Record<string, number>; // UAH per unit

export const lessonUnits = (min: number) => Math.round(((min || 60) / 60) * 100) / 100;
const r2 = (n: number) => Math.round(n * 100) / 100;

export const STD_EUR = { 8: 250, 12: 340 } as const;
export const stdPrice = (total: number) => (total === 12 ? STD_EUR[12] / 12 : STD_EUR[8] / 8);

// Used only when the NBU cannot be reached (NBU rates of 27.11.2026).
export const FALLBACK_RATES: Rates = { UAH: 1, EUR: 49.4942, USD: 45.1064 };

export const toEur = (amount: number, currency: string, rates: Rates) =>
  currency === 'EUR' ? amount : (amount * (rates[currency] ?? 1)) / rates.EUR;

export type FinRow = {
  pkg: FinPkg; estimate: boolean; paidOrig: { amount: number; currency: string } | null;
  paid: number; price: number; used: number; monthUnits: number;
  earnedMonth: number; unearned: number; receivable: number; toPay: number;
};
export type Split = { recorded: number; estimate: number; total: number };

export function computeFinance(pkgs: FinPkg[], pays: FinPay[], monthLessons: FinLesson[], rates: Rates) {
  const paidBy = new Map<string, { eur: number; amount: number; currency: string }>();
  for (const p of pays) {
    const cur = paidBy.get(p.package_id);
    const amount = Number(p.amount);
    paidBy.set(p.package_id, {
      eur: (cur?.eur ?? 0) + toEur(amount, p.currency, rates),
      amount: (cur?.amount ?? 0) + amount,
      currency: cur && cur.currency !== p.currency ? 'mixed' : p.currency,
    });
  }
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
  let receivable = 0, toPay = 0, monthUnitsPriced = 0;
  const add = (s: Split, estimate: boolean, v: number) => {
    if (estimate) s.estimate += v; else s.recorded += v;
    s.total += v;
  };

  for (const pkg of pkgs) {
    if (pkg.status === 'cancelled') continue;
    const pay = paidBy.get(pkg.package_id);
    const estimate = !pay;
    const covers = pay ? (pkg.paid_lessons ?? pkg.lessons_total) : pkg.lessons_total;
    const price = pay ? (covers > 0 ? pay.eur / covers : 0) : stdPrice(pkg.lessons_total);
    const paid = pay ? pay.eur : pkg.lessons_total * price;
    const used = Number(pkg.lessons_used);
    const monthUnits = monthUnitsBy.get(pkg.package_id) ?? 0;
    monthUnitsPriced += monthUnits;
    const earnedTotal = used * price;
    const row: FinRow = {
      pkg, estimate, paidOrig: pay ? { amount: r2(pay.amount), currency: pay.currency } : null,
      paid: r2(paid), price: r2(price), used, monthUnits,
      earnedMonth: r2(monthUnits * price),
      unearned: r2(Math.max(0, paid - earnedTotal)),
      receivable: r2(Math.max(0, earnedTotal - paid)),
      toPay: r2(Math.max(0, pkg.lessons_total - covers) * price),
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
    coverage: {
      monthUnitsAll: r2(monthUnitsAll), monthUnitsPriced: r2(monthUnitsPriced),
      noPackageUnits: r2(noPackageUnits), noPackageEur: r2(noPackageUnits * stdPrice(8)),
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
