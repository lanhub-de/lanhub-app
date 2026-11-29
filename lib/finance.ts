// Earned and unearned revenue from individual packages, worked out from the
// payments the school recorded. A package's price per lesson is what was paid
// divided by the lessons that payment covers (all of them, or the paid part of
// a package paid in parts). A lesson that counts against a package (held, a
// no-show, a late cancellation) earns its price in the month it took place; a
// 90-minute lesson earns 1.5. What is paid and not yet taught is unearned.

export type FinPkg = {
  package_id: string; student_id: string; lessons_total: number; lessons_used: number | string;
  paid_lessons: number | null; status: string; valid_until: string | null;
};
export type FinPay = { package_id: string; amount: number | string; currency: string };
export type FinLesson = { package_id: string | null; duration_min: number };

export const lessonUnits = (min: number) => Math.round(((min || 60) / 60) * 100) / 100;
const r2 = (n: number) => Math.round(n * 100) / 100;

export type FinRow = {
  pkg: FinPkg; currency: string; paid: number; price: number; used: number; monthUnits: number;
  earnedMonth: number; earnedTotal: number; unearned: number; receivable: number;
};
export type Money = Record<string, number>;

export function computeFinance(pkgs: FinPkg[], pays: FinPay[], monthLessons: FinLesson[]) {
  const paidBy = new Map<string, { amount: number; currency: string }>();
  for (const p of pays) {
    const cur = paidBy.get(p.package_id);
    paidBy.set(p.package_id, { amount: (cur?.amount ?? 0) + Number(p.amount), currency: cur?.currency ?? p.currency });
  }
  const monthUnitsBy = new Map<string, number>();
  let monthUnitsAll = 0;
  for (const l of monthLessons) {
    const u = lessonUnits(l.duration_min);
    monthUnitsAll += u;
    if (l.package_id) monthUnitsBy.set(l.package_id, (monthUnitsBy.get(l.package_id) ?? 0) + u);
  }

  const rows: FinRow[] = [];
  const revenue: Money = {}, unearned: Money = {}, receivable: Money = {}, received: Money = {};
  let monthUnitsPriced = 0;
  const add = (m: Money, c: string, v: number) => { if (v) m[c] = r2((m[c] ?? 0) + v); };

  for (const pkg of pkgs) {
    if (pkg.status === 'cancelled') continue;
    const pay = paidBy.get(pkg.package_id);
    if (!pay) continue;
    const covers = pkg.paid_lessons ?? pkg.lessons_total;
    const price = covers > 0 ? pay.amount / covers : 0;
    const used = Number(pkg.lessons_used);
    const monthUnits = monthUnitsBy.get(pkg.package_id) ?? 0;
    monthUnitsPriced += monthUnits;
    const earnedTotal = used * price;
    const row: FinRow = {
      pkg, currency: pay.currency, paid: r2(pay.amount), price: r2(price), used, monthUnits,
      earnedMonth: r2(monthUnits * price), earnedTotal: r2(earnedTotal),
      unearned: r2(Math.max(0, pay.amount - earnedTotal)),
      receivable: r2(Math.max(0, earnedTotal - pay.amount)),
    };
    rows.push(row);
    add(revenue, row.currency, row.earnedMonth);
    add(unearned, row.currency, row.unearned);
    add(receivable, row.currency, row.receivable);
    add(received, row.currency, row.paid);
  }

  const unpaid = pkgs.filter((p) => (p.status === 'active' || p.status === 'expired') && !paidBy.has(p.package_id));
  return {
    rows: rows.sort((a, b) => b.unearned - a.unearned || b.earnedMonth - a.earnedMonth),
    revenue, unearned, receivable, received, unpaid,
    coverage: { monthUnitsAll: r2(monthUnitsAll), monthUnitsPriced: r2(monthUnitsPriced), unpaidMonthUnits: r2(monthUnitsAll - monthUnitsPriced) },
  };
}

// Today's official NBU rates (UAH per unit), for a total in hryvnias. Null when unreachable.
export async function nbuRates(): Promise<Record<string, number> | null> {
  try {
    const res = await fetch('https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json', {
      next: { revalidate: 3600 }, signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const list = (await res.json()) as { cc: string; rate: number }[];
    const out: Record<string, number> = { UAH: 1 };
    for (const x of list) if (x.cc === 'EUR' || x.cc === 'USD') out[x.cc] = x.rate;
    return out;
  } catch {
    return null;
  }
}

export function inUah(m: Money, rates: Record<string, number> | null) {
  if (!rates) return null;
  let sum = 0;
  for (const [c, v] of Object.entries(m)) {
    if (!rates[c]) return null;
    sum += v * rates[c];
  }
  return r2(sum);
}
