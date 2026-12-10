/**
 * Payroll statutory checks for Indian payroll (EPF, ESI, professional tax, the wage-code basic
 * pay rule). Used by the HR & Payroll AI Employee before a payroll run; results go to a human.
 */

const r0 = (n: number) => Math.round(n);

export const PF_WAGE_CEILING = 15_000;
export const ESI_WAGE_CEILING = 21_000;

/** Monthly professional tax by state (common slabs; February differs in some states). */
function professionalTax(state: string | undefined, gross: number, gender: "male" | "female" | "other" = "male", month = 1): number {
  const s = String(state ?? "").toLowerCase();
  if (s.includes("maharashtra")) {
    if (gender === "female" ? gross <= 25_000 : gross <= 7_500) return 0;
    if (gross <= 10_000) return 175;
    return month === 2 ? 300 : 200;
  }
  if (s.includes("karnataka")) return gross >= 25_000 ? (month === 2 ? 300 : 200) : 0;
  if (s.includes("west bengal")) return gross <= 10_000 ? 0 : gross <= 15_000 ? 110 : gross <= 25_000 ? 130 : gross <= 40_000 ? 150 : 200;
  if (s.includes("telangana") || s.includes("andhra")) return gross <= 15_000 ? 0 : gross <= 20_000 ? 150 : 200;
  if (s.includes("gujarat")) return gross < 12_000 ? 0 : 200;
  if (s.includes("tamil")) return 0; // levied half-yearly by local bodies; handled outside monthly payroll
  return 0;
}

export interface PayrollRow { id: string; name: string; state: string; basic: number; gross: number; gender?: "male" | "female" | "other"; pfOptedOut?: boolean; pfOnFullBasic?: boolean; daysPaid?: number; daysInMonth?: number }

/**
 * Contributions and red flags per employee: EPF (12% + employer 3.67% EPF / 8.33% EPS capped at
 * ₹1,250), ESI (0.75% / 3.25% when gross ≤ ₹21,000), professional tax, and basic pay under 50%
 * of gross (Code on Wages).
 */
export function payrollCheck(rows: PayrollRow[], opts: { month?: number; minimumWage?: number } = {}) {
  const month = opts.month ?? new Date().getMonth() + 1;
  const num = (v: unknown) => (typeof v === "number" ? v : Number(String(v ?? "").replace(/[,₹\s]/g, "")) || 0);
  const out = rows.map((raw) => {
    const flags: string[] = [];
    const r = { ...raw, basic: num(raw.basic), gross: num(raw.gross), daysPaid: raw.daysPaid === undefined ? undefined : num(raw.daysPaid), daysInMonth: raw.daysInMonth === undefined ? undefined : num(raw.daysInMonth) };
    if (!r.state) flags.push("State missing: professional tax not computed");
    if (!r.gross) flags.push("Gross pay missing or zero");
    if (!r.basic) flags.push("Basic pay missing or zero");
    const factor = r.daysPaid !== undefined && r.daysInMonth ? r.daysPaid / r.daysInMonth : 1;
    const basic = r.basic * factor;
    const gross = r.gross * factor;
    const pfWage = r.pfOnFullBasic ? basic : Math.min(basic, PF_WAGE_CEILING);
    const pfApplies = !r.pfOptedOut || r.basic <= PF_WAGE_CEILING;
    if (r.pfOptedOut && r.basic <= PF_WAGE_CEILING) flags.push("PF opt-out isn't allowed when basic is ≤ ₹15,000");
    const pfEmployee = pfApplies ? r0(pfWage * 0.12) : 0;
    const eps = pfApplies ? Math.min(r0(Math.min(pfWage, PF_WAGE_CEILING) * 0.0833), 1_250) : 0;
    const pfEmployer = pfApplies ? r0(pfWage * 0.12) : 0;
    const esiApplies = r.gross > 0 && r.gross <= ESI_WAGE_CEILING;
    const esiEmployee = esiApplies ? Math.ceil(gross * 0.0075) : 0;
    const esiEmployer = esiApplies ? Math.ceil(gross * 0.0325) : 0;
    const pt = professionalTax(r.state, r.gross, r.gender, month);
    if (r.basic && r.basic < r.gross * 0.5) flags.push("Basic pay is under 50% of gross (Code on Wages): PF and gratuity base may be understated");
    if (opts.minimumWage && gross < opts.minimumWage) flags.push(`Gross ₹${r0(gross).toLocaleString("en-IN")} is below the minimum wage ₹${opts.minimumWage.toLocaleString("en-IN")}`);
    if (r.basic > r.gross) flags.push("Basic is higher than gross");
    const deductions = pfEmployee + esiEmployee + pt;
    return { id: r.id, name: r.name, gross: r0(gross), basic: r0(basic), pf: { applies: pfApplies, wage: r0(pfWage), employee: pfEmployee, employerEpf: pfEmployer - eps, employerEps: eps }, esi: { applies: esiApplies, employee: esiEmployee, employer: esiEmployer }, professionalTax: pt, statutoryDeductions: deductions, netBeforeTds: r0(gross - deductions), flags };
  });
  const sum = (f: (x: (typeof out)[number]) => number) => out.reduce((a, x) => a + f(x), 0);
  return {
    month,
    employees: out.length,
    totals: { gross: sum((x) => x.gross), pfEmployee: sum((x) => x.pf.employee), pfEmployer: sum((x) => x.pf.employerEpf + x.pf.employerEps), esiEmployee: sum((x) => x.esi.employee), esiEmployer: sum((x) => x.esi.employer), professionalTax: sum((x) => x.professionalTax) },
    flagged: out.filter((x) => x.flags.length).length,
    rows: out,
  };
}
