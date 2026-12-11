/**
 * India indirect and direct tax helpers used by the Tax, Finance and Audit AI Employees.
 * Pure functions: the numbers come from rules, not from a model. Rates and thresholds follow
 * the Finance Act 2025 (FY 2025-26); `RULES_AS_OF` is shown with every result so reviewers know
 * what was applied. Filing itself goes through a GSP / the tax portal with human approval.
 */

export const RULES_AS_OF = "Finance Act 2025 (FY 2025-26)";

export const STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "28": "Andhra Pradesh (old)", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory", "99": "Centre Jurisdiction",
};

const PAN_HOLDER: Record<string, string> = { P: "Individual", C: "Company", H: "Hindu Undivided Family", F: "Firm / LLP", A: "Association of Persons", T: "Trust", B: "Body of Individuals", L: "Local Authority", J: "Artificial Juridical Person", G: "Government" };

export function validatePan(raw: string) {
  const pan = String(raw ?? "").trim().toUpperCase();
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) return { pan, valid: false, reason: "A PAN is 5 letters, 4 digits and a letter (e.g. ABCDE1234F)" };
  const holder = PAN_HOLDER[pan[3]];
  if (!holder) return { pan, valid: false, reason: `"${pan[3]}" isn't a valid holder-type letter (4th character)` };
  return { pan, valid: true, holderType: holder };
}

const B36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** GSTIN check character (15th) from the first 14, per the GSTN modulus-36 scheme. */
export function gstinCheckChar(first14: string) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = B36.indexOf(first14[i]);
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return B36[(36 - (sum % 36)) % 36];
}

export function validateGstin(raw: string) {
  const gstin = String(raw ?? "").trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) return { gstin, valid: false, reason: "A GSTIN is 15 characters: state code, PAN, entity number, Z and a check character" };
  const state = STATES[gstin.slice(0, 2)];
  if (!state) return { gstin, valid: false, reason: `${gstin.slice(0, 2)} isn't a GST state code` };
  const expected = gstinCheckChar(gstin.slice(0, 14));
  if (expected !== gstin[14]) return { gstin, valid: false, reason: `Check character should be ${expected}, not ${gstin[14]} — likely a typo` };
  const pan = validatePan(gstin.slice(2, 12));
  return { gstin, valid: pan.valid, stateCode: gstin.slice(0, 2), state, pan: gstin.slice(2, 12), holderType: pan.valid ? pan.holderType : undefined, ...(pan.valid ? {} : { reason: pan.reason }) };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** GST on a supply: CGST+SGST within a state, IGST across states (or for exports / SEZ). */
export function computeGst(o: { taxableValue: number; rate: number; supplierState: string; placeOfSupply: string; sezOrExport?: boolean }) {
  if (![0, 0.1, 0.25, 1.5, 3, 5, 6, 12, 18, 28, 40].includes(o.rate)) throw new Error(`${o.rate}% isn't a GST rate`);
  const sup = o.supplierState.slice(0, 2);
  const pos = o.placeOfSupply.slice(0, 2);
  const tax = r2((o.taxableValue * o.rate) / 100);
  const inter = o.sezOrExport || sup !== pos;
  const half = r2(tax / 2);
  return { taxableValue: r2(o.taxableValue), rate: o.rate, type: inter ? "IGST" : "CGST+SGST", igst: inter ? tax : 0, cgst: inter ? 0 : half, sgst: inter ? 0 : r2(tax - half), totalTax: tax, invoiceValue: r2(o.taxableValue + tax) };
}

// ─── TDS ───────────────────────────────────────────────────────────────────────

type Payee = "individual" | "huf" | "company" | "other";
interface TdsRule { title: string; rate: (p: Payee, sub?: string) => number; single?: number; aggregate?: number; monthly?: number; note?: string }

export const TDS_SECTIONS: Record<string, TdsRule> = {
  "194C": { title: "Payments to contractors", rate: (p) => (p === "individual" || p === "huf" ? 1 : 2), single: 30_000, aggregate: 1_00_000 },
  "194J": { title: "Professional / technical services", rate: (_p, sub) => (sub === "technical" || sub === "call_centre" ? 2 : 10), aggregate: 50_000, note: "Director fees have no threshold" },
  "194I": { title: "Rent", rate: (_p, sub) => (sub === "plant_machinery" ? 2 : 10), monthly: 50_000 },
  "194H": { title: "Commission or brokerage", rate: () => 2, aggregate: 20_000 },
  "194A": { title: "Interest (other than on securities)", rate: () => 10, aggregate: 10_000, note: "₹50,000 for banks, co-operative banks and post offices (₹1,00,000 for senior citizens)" },
  "194Q": { title: "Purchase of goods", rate: () => 0.1, aggregate: 50_00_000, note: "Only on the amount above ₹50 lakh; buyer turnover must exceed ₹10 crore" },
  "194O": { title: "E-commerce operator payments", rate: () => 0.1, aggregate: 5_00_000 },
  "194T": { title: "Partner remuneration / interest", rate: () => 10, aggregate: 20_000 },
};

/**
 * TDS on one payment. `paidThisYear` is what was already paid to the payee this financial year
 * (for aggregate thresholds). Without a PAN the higher 206AA rate applies (20%, or 5% for 194Q/194O).
 */
export function computeTds(o: { section: string; amount: number; payeeType?: Payee; panAvailable?: boolean; paidThisYear?: number; subType?: string }) {
  const sec = o.section.toUpperCase().replace(/^SEC(TION)?\s*/, "");
  const rule = TDS_SECTIONS[sec];
  if (!rule) throw new Error(`Section ${o.section} isn't covered — supported: ${Object.keys(TDS_SECTIONS).join(", ")}`);
  const payee = o.payeeType ?? "company";
  const prior = o.paidThisYear ?? 0;
  const total = prior + o.amount;
  let applicable: boolean;
  let base = o.amount;
  if (sec === "194Q") {
    applicable = total > rule.aggregate!;
    base = applicable ? Math.min(o.amount, total - rule.aggregate!) : 0;
  } else if (rule.monthly) applicable = o.amount > rule.monthly;
  else applicable = (rule.single !== undefined && o.amount > rule.single) || (rule.aggregate !== undefined && total > rule.aggregate) || (rule.single === undefined && rule.aggregate === undefined);
  let rate = rule.rate(payee, o.subType);
  if (o.panAvailable === false) rate = ["194Q", "194O"].includes(sec) ? Math.max(rate, 5) : Math.max(rate, 20);
  const tds = applicable ? Math.round((base * rate) / 100) : 0;
  return {
    section: sec,
    title: rule.title,
    applicable,
    rate,
    taxableBase: applicable ? r2(base) : 0,
    tds,
    netPayable: r2(o.amount - tds),
    reason: applicable ? `${sec} applies at ${rate}%${o.panAvailable === false ? " (no PAN: section 206AA)" : ""}` : `Below the threshold (${[rule.single && `₹${rule.single.toLocaleString("en-IN")} per payment`, rule.aggregate && `₹${rule.aggregate.toLocaleString("en-IN")} a year`, rule.monthly && `₹${rule.monthly.toLocaleString("en-IN")} a month`].filter(Boolean).join(" / ")})`,
    note: rule.note,
    rulesAsOf: RULES_AS_OF,
  };
}

// ─── GSTR-2B reconciliation ────────────────────────────────────────────────────

export interface GstDoc { gstin: string; invoiceNumber: string; invoiceDate?: string; taxableValue: number; igst?: number; cgst?: number; sgst?: number; vendor?: string }

const normInv = (s: string) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^0+/, "");
const taxOf = (d: GstDoc) => (d.igst ?? 0) + (d.cgst ?? 0) + (d.sgst ?? 0);

/**
 * Match the purchase register against GSTR-2B by GSTIN + invoice number (normalised: case,
 * punctuation and leading zeros ignored). Differences within `tolerance` rupees count as matched.
 * ITC on invoices missing from 2B is at risk until the supplier files.
 */
export function reconcileGstr2b(books: GstDoc[], gstr2b: GstDoc[], tolerance = 1) {
  const key = (d: GstDoc) => `${String(d.gstin).toUpperCase().trim()}|${normInv(d.invoiceNumber)}`;
  const portal = new Map(gstr2b.map((d) => [key(d), d]));
  const seen = new Set<string>();
  const matched: unknown[] = [];
  const mismatched: unknown[] = [];
  const missingIn2b: unknown[] = [];
  for (const b of books) {
    const k = key(b);
    const p = portal.get(k);
    if (!p) {
      missingIn2b.push({ ...b, itcAtRisk: r2(taxOf(b)), gstinValid: validateGstin(b.gstin).valid });
      continue;
    }
    seen.add(k);
    const dTax = r2(taxOf(b) - taxOf(p));
    const dVal = r2(b.taxableValue - p.taxableValue);
    if (Math.abs(dTax) <= tolerance && Math.abs(dVal) <= tolerance) matched.push({ gstin: b.gstin, invoiceNumber: b.invoiceNumber, tax: r2(taxOf(b)) });
    else mismatched.push({ gstin: b.gstin, invoiceNumber: b.invoiceNumber, vendor: b.vendor ?? p.vendor, booksTaxable: b.taxableValue, portalTaxable: p.taxableValue, booksTax: r2(taxOf(b)), portalTax: r2(taxOf(p)), taxDifference: dTax });
  }
  const missingInBooks = gstr2b.filter((p) => !seen.has(key(p))).map((p) => ({ ...p, itcAvailable: r2(taxOf(p)) }));
  const sum = (xs: unknown[], f: string) => r2((xs as Record<string, number>[]).reduce((a, x) => a + (x[f] ?? 0), 0));
  return {
    summary: {
      booksInvoices: books.length,
      portalInvoices: gstr2b.length,
      matched: matched.length,
      mismatched: mismatched.length,
      missingIn2b: missingIn2b.length,
      missingInBooks: missingInBooks.length,
      itcMatched: sum(matched, "tax"),
      itcAtRisk: sum(missingIn2b, "itcAtRisk"),
      itcNotBooked: sum(missingInBooks, "itcAvailable"),
      taxDifferenceOnMismatches: sum(mismatched, "taxDifference"),
    },
    matched,
    mismatched,
    missingIn2b,
    missingInBooks,
  };
}

// ─── Statutory calendar ────────────────────────────────────────────────────────

export interface CalendarItem { date: string; obligation: string; form: string; law: string; for: string }

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * Statutory due dates falling in a month for an Indian business (the commonly applicable set;
 * state professional tax and sector-specific filings vary). Government extensions aren't
 * reflected: check notifications before relying on a date.
 */
export function complianceCalendar(o: { year: number; month: number; gstScheme?: "monthly" | "qrmp" | "none"; employees?: boolean; tdsDeductor?: boolean; company?: boolean; taxAudit?: boolean }) {
  const { year: y, month: m } = o;
  const prevMonth = MONTHS[(m + 10) % 12];
  const items: CalendarItem[] = [];
  const add = (d: number, obligation: string, form: string, law: string, forWhat: string) => items.push({ date: iso(y, m, d), obligation, form, law, for: forWhat });
  const quarterEnd = [4, 7, 10, 1].includes(m); // month after a quarter ends
  if (o.gstScheme !== "none") {
    if (o.gstScheme === "qrmp") {
      if (quarterEnd) {
        add(13, "Outward supplies (quarterly)", "GSTR-1", "GST", `Quarter ending ${prevMonth}`);
        add(22, "Summary return and tax (quarterly; 24th for northern/eastern states)", "GSTR-3B", "GST", `Quarter ending ${prevMonth}`);
      } else {
        add(13, "Invoice furnishing facility (optional)", "IFF", "GST", prevMonth);
        add(25, "Monthly tax payment", "PMT-06", "GST", prevMonth);
      }
    } else {
      add(11, "Outward supplies", "GSTR-1", "GST", prevMonth);
      add(20, "Summary return and tax payment", "GSTR-3B", "GST", prevMonth);
    }
    if (m === 12) add(31, "Annual return", "GSTR-9 / 9C", "GST", `FY ${y - 1}-${String(y).slice(2)}`);
  }
  if (o.tdsDeductor !== false) {
    if (m === 4) add(30, "TDS/TCS deposit for March", "Challan 281", "Income Tax", "March");
    else add(7, "TDS/TCS deposit", "Challan 281", "Income Tax", prevMonth);
    const tdsReturn: Record<number, string> = { 7: "Q1 (Apr–Jun)", 10: "Q2 (Jul–Sep)", 1: "Q3 (Oct–Dec)", 5: "Q4 (Jan–Mar)" };
    if (tdsReturn[m]) add(31, "Quarterly TDS returns", "24Q / 26Q / 27Q", "Income Tax", tdsReturn[m]);
    if (m === 6) add(15, "Form 16 to employees", "Form 16", "Income Tax", `FY ${y - 1}-${String(y).slice(2)}`);
  }
  if (o.employees !== false) {
    add(15, "PF contribution and ECR", "ECR", "EPF Act", prevMonth);
    add(15, "ESI contribution", "ESI challan", "ESI Act", prevMonth);
  }
  const advance: Record<number, string> = { 6: "15%", 9: "45%", 12: "75%", 3: "100%" };
  if (advance[m]) add(15, `Advance tax instalment (cumulative ${advance[m]})`, "Challan 280", "Income Tax", `FY ${m === 3 ? y - 1 : y}-${String(m === 3 ? y : y + 1).slice(2)}`);
  if (m === 7 && !o.taxAudit) add(31, "Income tax return (non-audit cases)", "ITR", "Income Tax", `AY ${y}-${String(y + 1).slice(2)}`);
  if (o.taxAudit && m === 9) add(30, "Tax audit report", "Form 3CA/3CB-3CD", "Income Tax", `FY ${y - 1}-${String(y).slice(2)}`);
  if (o.taxAudit && m === 10) add(31, "Income tax return (audit cases)", "ITR", "Income Tax", `AY ${y}-${String(y + 1).slice(2)}`);
  if (o.company) {
    if (m === 9) add(30, "Director KYC", "DIR-3 KYC", "Companies Act", "All directors");
    if (m === 10) add(29, "Financial statements (30 days after AGM, assuming AGM by 30 Sep)", "AOC-4", "Companies Act", `FY ${y - 1}-${String(y).slice(2)}`);
    if (m === 11) add(28, "Annual return (60 days after AGM)", "MGT-7 / 7A", "Companies Act", `FY ${y - 1}-${String(y).slice(2)}`);
    if (m === 4) add(30, "MSME outstanding payments (half-yearly)", "MSME-1", "Companies Act", `Oct–Mar`);
    if (m === 10) add(31, "MSME outstanding payments (half-yearly)", "MSME-1", "Companies Act", `Apr–Sep`);
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.form.localeCompare(b.form));
  return { month: `${MONTHS[m - 1]} ${y}`, items, note: "Common obligations only. Extensions notified by the government and state professional tax dates aren't included." };
}
