/**
 * Finance and audit analytics used by the Finance, Audit and Compliance AI Employees. Pure and
 * deterministic so results are reproducible in audit working papers.
 */

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (typeof v === "number" ? v : Number(String(v ?? "").replace(/[,₹\s]/g, "")) || 0);
const day = (s: string) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`);
const daysBetween = (a: string, b: string) => Math.abs(day(a).getTime() - day(b).getTime()) / 86_400_000;

// ─── Journal entry testing ─────────────────────────────────────────────────────

export interface JournalEntry { id: string; date: string; amount: number; account?: string; user?: string; description?: string; postedAt?: string }

const BENFORD = [0, 0.301, 0.176, 0.125, 0.097, 0.079, 0.067, 0.058, 0.051, 0.046];

/**
 * Journal entry tests (SA 240 / SA 330 style): Benford first-digit analysis with MAD conformity,
 * weekend and holiday postings, round amounts, amounts just below an approval limit, likely
 * duplicates, postings outside business hours and period-end concentration.
 */
export function journalTests(entries: JournalEntry[], opts: { approvalLimit?: number; holidays?: string[]; periodEnd?: string } = {}) {
  const rows = entries.map((e) => ({ ...e, amount: num(e.amount) })).filter((e) => e.amount !== 0);
  const flags: { id: string; test: string; detail: string }[] = [];
  const flag = (id: string, test: string, detail: string) => flags.push({ id, test, detail });

  // Benford (amounts ≥ 10 only; small values distort the first digit).
  const counts = Array(10).fill(0) as number[];
  for (const e of rows) {
    const a = Math.abs(e.amount);
    if (a < 10) continue;
    counts[Number(String(Math.floor(a))[0])]++;
  }
  const n = counts.reduce((a, b) => a + b, 0);
  const digits = counts.slice(1).map((c, i) => ({ digit: i + 1, actual: n ? r2(c / n) : 0, expected: BENFORD[i + 1], count: c }));
  const mad = n ? digits.reduce((a, d) => a + Math.abs(d.actual - d.expected), 0) / 9 : 0;
  const conformity = n < 50 ? "too few entries (need 50+)" : mad <= 0.006 ? "close conformity" : mad <= 0.012 ? "acceptable conformity" : mad <= 0.015 ? "marginal conformity" : "nonconformity — investigate";

  const holidays = new Set((opts.holidays ?? []).map((d) => d.slice(0, 10)));
  for (const e of rows) {
    const d = day(e.date);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) flag(e.id, "weekend_posting", `Posted on a ${dow === 0 ? "Sunday" : "Saturday"}`);
    if (holidays.has(e.date.slice(0, 10))) flag(e.id, "holiday_posting", "Posted on a holiday");
    const a = Math.abs(e.amount);
    if (a >= 10_000 && a % 10_000 === 0) flag(e.id, "round_amount", `Round amount ${a.toLocaleString("en-IN")}`);
    if (opts.approvalLimit && a < opts.approvalLimit && a >= opts.approvalLimit * 0.95) flag(e.id, "just_below_limit", `Within 5% below the ${opts.approvalLimit.toLocaleString("en-IN")} approval limit`);
    if (e.postedAt) {
      const h = new Date(e.postedAt).getUTCHours() + 5.5; // IST
      const hh = h >= 24 ? h - 24 : h;
      if (hh < 8 || hh >= 21) flag(e.id, "after_hours", `Posted at ${Math.floor(hh)}:${String(Math.round((hh % 1) * 60)).padStart(2, "0")} IST`);
    }
    if (/\b(adjust\w*|revers\w*|misc\w*|suspense|plug|write.?offs?|rectif\w*|provision\w*)\b/i.test(e.description ?? "")) flag(e.id, "sensitive_description", `Description: "${e.description}"`);
  }
  // Duplicates: same amount and account within 3 days.
  const byKey = new Map<string, JournalEntry[]>();
  for (const e of rows) {
    const k = `${e.account ?? ""}|${e.amount}`;
    byKey.set(k, [...(byKey.get(k) ?? []), e]);
  }
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < sorted.length; i++) if (daysBetween(sorted[i].date, sorted[i - 1].date) <= 3) flag(sorted[i].id, "possible_duplicate", `Same amount and account as ${sorted[i - 1].id} within 3 days`);
  }
  // Period-end concentration: share of value in the last 3 days of the period.
  let periodEnd: { share: number; flagged: boolean } | null = null;
  if (opts.periodEnd) {
    const total = rows.reduce((a, e) => a + Math.abs(e.amount), 0);
    const late = rows.filter((e) => daysBetween(e.date, opts.periodEnd!) <= 3 && day(e.date) <= day(opts.periodEnd!)).reduce((a, e) => a + Math.abs(e.amount), 0);
    const share = total ? late / total : 0;
    periodEnd = { share: r2(share), flagged: share > 0.3 };
  }
  const byTest: Record<string, number> = {};
  for (const f of flags) byTest[f.test] = (byTest[f.test] ?? 0) + 1;
  const flaggedIds = new Set(flags.map((f) => f.id));
  return { entries: rows.length, flaggedEntries: flaggedIds.size, byTest, benford: { n, mad: Math.round(mad * 10_000) / 10_000, conformity, digits }, periodEnd, flags };
}

// ─── Sampling ──────────────────────────────────────────────────────────────────

/** Seeded PRNG so a sample can be reproduced from the working paper. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// Poisson confidence factors for 0..5 expected deviations (AICPA attribute sampling tables).
const R_FACTORS: Record<number, number[]> = {
  90: [2.31, 3.89, 5.33, 6.69, 7.99, 9.28],
  95: [3.0, 4.75, 6.3, 7.76, 9.16, 10.52],
  99: [4.61, 6.64, 8.41, 10.05, 11.61, 13.11],
};

/**
 * Attribute (controls) sample size: n = R / tolerable rate, with R the Poisson factor for the
 * confidence level and the number of deviations expected. Selects items with a seeded random draw.
 */
export function auditSample(o: { population: number | unknown[]; confidence?: 90 | 95 | 99; tolerableRate?: number; expectedDeviations?: number; seed?: number }) {
  const items = Array.isArray(o.population) ? o.population : null;
  const size = items ? items.length : Number(o.population);
  // Nothing to test (e.g. no flagged entries this period) is a result, not an error.
  if (size === 0) return { populationSize: 0, confidence: o.confidence ?? 95, tolerableRate: o.tolerableRate ?? 0.05, expectedDeviations: 0, sampleSize: 0, seed: o.seed ?? 20_261_209, selectedIndexes: [] as number[], selected: items ? [] : undefined, method: "Empty population — nothing to sample" };
  if (!Number.isFinite(size) || size < 1) throw new Error("population must be a list of items or a positive count");
  const conf = o.confidence ?? 95;
  const tol = o.tolerableRate ?? 0.05;
  if (!(tol > 0 && tol < 1)) throw new Error("tolerableRate must be between 0 and 1 (e.g. 0.05)");
  const k = Math.max(0, Math.min(5, Math.round(o.expectedDeviations ?? 0)));
  const factor = R_FACTORS[conf]?.[k];
  if (!factor) throw new Error("confidence must be 90, 95 or 99");
  const n = Math.min(size, Math.ceil(factor / tol));
  const seed = o.seed ?? 20_261_209;
  const rand = mulberry32(seed);
  const idx = [...Array(size).keys()];
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  const picked = idx.slice(0, n).sort((a, b) => a - b);
  return { populationSize: size, confidence: conf, tolerableRate: tol, expectedDeviations: k, sampleSize: n, seed, selectedIndexes: picked, selected: items ? picked.map((i) => items[i]) : undefined, method: `Attribute sampling, Poisson factor ${factor} / ${tol}` };
}

// ─── Bank reconciliation ───────────────────────────────────────────────────────

export interface Txn { id?: string; date: string; amount: number; reference?: string; description?: string }

/**
 * Match bank lines to ledger entries: exact reference first, then same amount within
 * `dateWindowDays`. Unmatched items on each side are the reconciling items.
 */
export function bankReconcile(bank: Txn[], ledger: Txn[], opts: { dateWindowDays?: number; openingDifference?: number } = {}) {
  const window = opts.dateWindowDays ?? 3;
  const pool = ledger.map((l, i) => ({ ...l, amount: num(l.amount), _i: i, used: false }));
  const matched: { bank: Txn; ledger: Txn; by: string }[] = [];
  const unmatchedBank: Txn[] = [];
  const ref = (s?: string) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  for (const raw of bank) {
    const b = { ...raw, amount: num(raw.amount) };
    let hit = b.reference ? pool.find((l) => !l.used && ref(l.reference) && ref(l.reference) === ref(b.reference) && Math.abs(l.amount - b.amount) < 0.01) : undefined;
    let by = "reference";
    if (!hit) {
      hit = pool.filter((l) => !l.used && Math.abs(l.amount - b.amount) < 0.01 && daysBetween(l.date, b.date) <= window).sort((x, y) => daysBetween(x.date, b.date) - daysBetween(y.date, b.date))[0];
      by = "amount_and_date";
    }
    if (hit) {
      hit.used = true;
      const { _i, used, ...l } = hit;
      void _i, void used;
      matched.push({ bank: b, ledger: l, by });
    } else unmatchedBank.push(b);
  }
  const unmatchedLedger = pool.filter((l) => !l.used).map(({ _i, used, ...l }) => (void _i, void used, l));
  const sum = (xs: Txn[]) => r2(xs.reduce((a, x) => a + num(x.amount), 0));
  return {
    summary: { bankLines: bank.length, ledgerLines: ledger.length, matched: matched.length, unmatchedBank: unmatchedBank.length, unmatchedLedger: unmatchedLedger.length, unmatchedBankTotal: sum(unmatchedBank), unmatchedLedgerTotal: sum(unmatchedLedger), difference: r2(sum(bank) - sum(ledger) + (opts.openingDifference ?? 0)) },
    matched,
    unmatchedBank,
    unmatchedLedger,
  };
}

// ─── Vendor master hygiene ─────────────────────────────────────────────────────

const normName = (s: string) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/\b(private|pvt|limited|ltd|llp|inc|co|company|enterprises|traders|the|and|&)\b/g, " ")
    .replace(/[^a-z0-9]/g, "");

/** Likely duplicate vendors: same GSTIN, PAN or bank account, or near-identical names. */
export function duplicateVendors(vendors: { id: string; name: string; gstin?: string; pan?: string; bankAccount?: string; ifsc?: string }[]) {
  const groups: { reason: string; ids: string[]; names: string[] }[] = [];
  const by = (reason: string, keyOf: (v: (typeof vendors)[number]) => string | undefined) => {
    const m = new Map<string, typeof vendors>();
    for (const v of vendors) {
      const k = keyOf(v);
      if (k) m.set(k, [...(m.get(k) ?? []), v]);
    }
    for (const g of m.values()) if (g.length > 1) groups.push({ reason, ids: g.map((v) => v.id), names: g.map((v) => v.name) });
  };
  by("same GSTIN", (v) => v.gstin?.toUpperCase().trim() || undefined);
  by("same PAN", (v) => (v.pan || v.gstin?.slice(2, 12))?.toUpperCase().trim() || undefined);
  by("same bank account", (v) => (v.bankAccount ? `${v.bankAccount.replace(/\D/g, "")}|${(v.ifsc ?? "").toUpperCase()}` : undefined));
  by("near-identical name", (v) => normName(v.name) || undefined);
  // One group per set of ids.
  const seen = new Set<string>();
  const unique = groups.filter((g) => {
    const k = [...g.ids].sort().join(",");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { vendors: vendors.length, duplicateGroups: unique.length, groups: unique };
}

// ─── Receivables ageing ────────────────────────────────────────────────────────

export function arAgeing(invoices: { id: string; customer: string; dueDate: string; amount: number; paid?: number }[], asOf: string) {
  const buckets = { current: 0, "1-30": 0, "31-60": 0, "61-90": 0, "90+": 0 } as Record<string, number>;
  const byCustomer = new Map<string, { customer: string; outstanding: number; oldestDaysOverdue: number; invoices: number }>();
  const rows = invoices.map((i) => {
    const outstanding = r2(num(i.amount) - num(i.paid ?? 0));
    const overdue = Math.floor((day(asOf).getTime() - day(i.dueDate).getTime()) / 86_400_000);
    const bucket = overdue <= 0 ? "current" : overdue <= 30 ? "1-30" : overdue <= 60 ? "31-60" : overdue <= 90 ? "61-90" : "90+";
    if (outstanding > 0) {
      buckets[bucket] = r2(buckets[bucket] + outstanding);
      const c = byCustomer.get(i.customer) ?? { customer: i.customer, outstanding: 0, oldestDaysOverdue: 0, invoices: 0 };
      c.outstanding = r2(c.outstanding + outstanding);
      c.oldestDaysOverdue = Math.max(c.oldestDaysOverdue, overdue);
      c.invoices++;
      byCustomer.set(i.customer, c);
    }
    return { ...i, outstanding, daysOverdue: Math.max(0, overdue), bucket };
  });
  const total = r2(Object.values(buckets).reduce((a, b) => a + b, 0));
  return { asOf, totalOutstanding: total, buckets, customers: [...byCustomer.values()].sort((a, b) => b.outstanding - a.outstanding), invoices: rows.filter((r) => r.outstanding > 0) };
}
