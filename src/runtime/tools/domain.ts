import { accessReview, cvss31, PATCH_SLA_DAYS, phishingSignals } from "../../domain/security.js";
import { arAgeing, auditSample, bankReconcile, duplicateVendors, journalTests } from "../../domain/finance-audit.js";
import { complianceCalendar, computeGst, computeTds, reconcileGstr2b, validateGstin, validatePan } from "../../domain/india-tax.js";
import { payrollCheck } from "../../domain/hr.js";
import { checkIcd10, claimChecklist, redactPhi } from "../../domain/health.js";
import type { ToolDef, ToolResult } from "./types.js";

/**
 * Domain tools for the department AI Employees: tax, finance, audit, HR, security, compliance
 * and healthcare administration. They compute with fixed rules (no model involved), have no
 * side effects and need no connection, so the model can't invent a tax amount or a CVSS score.
 */

const arr = (description: string, items: Record<string, unknown> = { type: "object" }) => ({ type: "array", description, items });
const s = (description: string) => ({ type: "string", description });
const nu = (description: string) => ({ type: "number", description });
const bool = (description: string) => ({ type: "boolean", description });

function domainTool<I>(o: { name: string; action: string; description: string; properties: Record<string, unknown>; required?: string[]; label: (i: I) => string; run: (i: I, ctx: Parameters<ToolDef["execute"]>[1]) => unknown; summary: (out: any) => string }): ToolDef<I> {
  return {
    name: o.name,
    action: o.action,
    appId: "anvita",
    kind: "tool",
    description: o.description,
    inputSchema: { type: "object", properties: o.properties, required: o.required ?? [] },
    sideEffect: "none",
    needsConnection: false,
    label: o.label,
    execute: async (input, ctx): Promise<ToolResult> => {
      const output = await o.run(input, ctx);
      return { output, summary: o.summary(output), credits: 1 };
    },
  };
}

const list = <T>(v: T | T[] | undefined | null): T[] => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);

export const DOMAIN_TOOLS: ToolDef[] = [
  // ─── Tax ───
  domainTool<{ gstins?: string[] | string; pans?: string[] | string }>({
    name: "tax_validate_ids",
    action: "tax.ids.validate",
    description: "Validate Indian GSTINs (format, state code, check digit, embedded PAN) and PANs. Use before posting vendor bills or onboarding vendors.",
    properties: { gstins: arr("GSTINs to check", { type: "string" }), pans: arr("PANs to check", { type: "string" }) },
    label: (i) => `Validated ${list(i.gstins).length + list(i.pans).length} tax ids`,
    run: (i) => ({ gstins: list(i.gstins).map(validateGstin), pans: list(i.pans).map(validatePan) }),
    summary: (o) => `${[...o.gstins, ...o.pans].filter((x: { valid: boolean }) => !x.valid).length} invalid of ${o.gstins.length + o.pans.length}`,
  }),
  domainTool<{ taxableValue: number; rate: number; supplierState: string; placeOfSupply: string; sezOrExport?: boolean }>({
    name: "tax_compute_gst",
    action: "tax.gst.compute",
    description: "Compute GST on a supply: CGST+SGST within a state or IGST across states/exports. States are 2-digit GST state codes or GSTINs.",
    properties: { taxableValue: nu("Taxable value in INR"), rate: nu("GST rate %, e.g. 18"), supplierState: s("Supplier state code or GSTIN"), placeOfSupply: s("Place of supply state code or buyer GSTIN"), sezOrExport: bool("Supply to SEZ or export") },
    required: ["taxableValue", "rate", "supplierState", "placeOfSupply"],
    label: (i) => `GST on ₹${Number(i.taxableValue).toLocaleString("en-IN")} at ${i.rate}%`,
    run: (i) => computeGst(i),
    summary: (o) => `${o.type} ₹${o.totalTax.toLocaleString("en-IN")}`,
  }),
  domainTool<{ payments: { section: string; amount: number; payeeType?: "individual" | "huf" | "company" | "other"; panAvailable?: boolean; paidThisYear?: number; subType?: string; payee?: string }[] }>({
    name: "tax_compute_tds",
    action: "tax.tds.compute",
    description: "Compute TDS for vendor payments by section (194C, 194J, 194I, 194H, 194A, 194Q, 194O, 194T) with thresholds, payee type and the no-PAN rate.",
    properties: { payments: arr("Payments", { type: "object", properties: { payee: s("Payee name"), section: s("e.g. 194C"), amount: nu("Payment amount in INR"), payeeType: s("individual | huf | company | other"), panAvailable: bool("Payee has furnished PAN"), paidThisYear: nu("Already paid this FY"), subType: s("194J: technical; 194I: plant_machinery") } }) },
    required: ["payments"],
    label: (i) => `TDS on ${list(i.payments).length} payments`,
    run: (i) => {
      const rows = list(i.payments).map((p) =>
        !p.section || /^(none|na|n\/a|-)$/i.test(String(p.section).trim())
          ? { payee: p.payee ?? null, section: "none", applicable: false, rate: 0, tds: 0, netPayable: Number(p.amount) || 0, reason: "No TDS section applies" }
          : { payee: p.payee ?? null, ...computeTds({ ...p, amount: Number(p.amount) || 0, panAvailable: p.panAvailable === undefined ? undefined : p.panAvailable !== false && String(p.panAvailable) !== "false" }) },
      );
      return { rows, totalTds: rows.reduce((a, r) => a + r.tds, 0) };
    },
    summary: (o) => `TDS ₹${o.totalTds.toLocaleString("en-IN")} on ${o.rows.length} payments`,
  }),
  domainTool<{ books: any[]; gstr2b: any[]; tolerance?: number }>({
    name: "tax_reconcile_gstr2b",
    action: "tax.gstr2b.reconcile",
    description: "Reconcile the purchase register with GSTR-2B: matched, value mismatches, ITC at risk (missing in 2B) and ITC not booked. Each row: gstin, invoiceNumber, taxableValue, igst/cgst/sgst.",
    properties: { books: arr("Purchase register rows"), gstr2b: arr("GSTR-2B rows"), tolerance: nu("Rupee tolerance, default 1") },
    required: ["books", "gstr2b"],
    label: (i) => `Reconciled ${list(i.books).length} invoices with GSTR-2B`,
    run: (i) => reconcileGstr2b(list(i.books), list(i.gstr2b), i.tolerance),
    summary: (o) => `${o.summary.matched} matched · ITC at risk ₹${o.summary.itcAtRisk.toLocaleString("en-IN")}`,
  }),
  domainTool<{ year?: number; month?: number; gstScheme?: "monthly" | "qrmp" | "none"; employees?: boolean; tdsDeductor?: boolean; company?: boolean; taxAudit?: boolean }>({
    name: "compliance_calendar",
    action: "compliance.calendar",
    description: "Indian statutory due dates in a month (GST, TDS, PF/ESI, advance tax, ITR, ROC filings) for this kind of business.",
    properties: { year: nu("Year, default current"), month: nu("1-12, default current"), gstScheme: s("monthly | qrmp | none"), employees: bool("Has employees (PF/ESI)"), tdsDeductor: bool("Deducts TDS"), company: bool("Is a company (ROC filings)"), taxAudit: bool("Under tax audit") },
    label: (i) => `Compliance calendar ${i.month ?? ""}/${i.year ?? ""}`.replace(/ \/$/, ""),
    run: (i) => {
      const now = new Date();
      return complianceCalendar({ ...i, year: i.year ?? now.getFullYear(), month: i.month ?? now.getMonth() + 1 });
    },
    summary: (o) => `${o.items.length} due dates in ${o.month}`,
  }),
  // ─── Finance & audit ───
  domainTool<{ entries: any[]; approvalLimit?: number; holidays?: string[]; periodEnd?: string }>({
    name: "audit_journal_tests",
    action: "audit.journal.test",
    description: "Journal entry testing: Benford first-digit analysis, weekend/holiday and after-hours postings, round amounts, just-below-approval-limit, duplicates, sensitive descriptions, period-end concentration. Entries: id, date, amount, account, user, description, postedAt.",
    properties: { entries: arr("Journal entries"), approvalLimit: nu("Approval limit in INR"), holidays: arr("Holiday dates YYYY-MM-DD", { type: "string" }), periodEnd: s("Period end date YYYY-MM-DD") },
    required: ["entries"],
    label: (i) => `Tested ${list(i.entries).length} journal entries`,
    run: (i) => journalTests(list(i.entries), i),
    summary: (o) => `${o.flaggedEntries} of ${o.entries} entries flagged · Benford: ${o.benford.conformity}`,
  }),
  domainTool<{ population: number | unknown[]; confidence?: 90 | 95 | 99; tolerableRate?: number; expectedDeviations?: number; seed?: number }>({
    name: "audit_sample",
    action: "audit.sample",
    description: "Statistical attribute sample for control testing: sample size from confidence, tolerable deviation rate and expected deviations, with a reproducible seeded selection.",
    properties: { population: { description: "List of items or a population count" }, confidence: nu("90, 95 or 99"), tolerableRate: nu("e.g. 0.05"), expectedDeviations: nu("0-5"), seed: nu("Seed for reproducibility") },
    required: ["population"],
    label: () => "Drew an audit sample",
    run: (i) => auditSample(i),
    summary: (o) => `${o.sampleSize} of ${o.populationSize} items`,
  }),
  domainTool<{ bank: any[]; ledger: any[]; dateWindowDays?: number; openingDifference?: number }>({
    name: "finance_bank_reconcile",
    action: "finance.bank.reconcile",
    description: "Bank reconciliation: match bank statement lines to ledger entries by reference, then amount within a date window. Rows: date, amount (+ receipts / − payments), reference, description.",
    properties: { bank: arr("Bank statement lines"), ledger: arr("Ledger entries"), dateWindowDays: nu("Default 3"), openingDifference: nu("Unreconciled opening difference") },
    required: ["bank", "ledger"],
    label: (i) => `Reconciled ${list(i.bank).length} bank lines`,
    run: (i) => bankReconcile(list(i.bank), list(i.ledger), i),
    summary: (o) => `${o.summary.matched} matched · ${o.summary.unmatchedBank + o.summary.unmatchedLedger} reconciling items`,
  }),
  domainTool<{ vendors: any[]; candidate?: Record<string, string> }>({
    name: "finance_duplicate_vendors",
    action: "finance.vendors.duplicates",
    description: "Find duplicate vendors in the vendor master: same GSTIN, PAN or bank account, or near-identical names (a common fraud and double-payment risk).",
    properties: { vendors: arr("Vendors: id, name, gstin, pan, bankAccount, ifsc"), candidate: { type: "object", description: "A new vendor to check against the list (reported as id NEW)" } },
    required: ["vendors"],
    label: (i) => `Checked ${list(i.vendors).length + (i.candidate ? 1 : 0)} vendors for duplicates`,
    run: (i) => {
      const clean = (v: Record<string, unknown>) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== "" && x != null));
      const vendors = [...(i.candidate?.name ? [{ ...clean(i.candidate), id: "NEW" }] : []), ...list(i.vendors).map((v, n) => ({ id: String(v.id ?? v.name ?? n), ...clean(v) }))] as Parameters<typeof duplicateVendors>[0];
      const r = duplicateVendors(vendors);
      return i.candidate?.name ? { ...r, candidateMatches: r.groups.filter((g) => g.ids.includes("NEW")) } : r;
    },
    summary: (o) => (o.candidateMatches ? `${o.candidateMatches.length} matches for the new vendor` : `${o.duplicateGroups} duplicate groups`),
  }),
  domainTool<{ invoices: any[]; asOf?: string }>({
    name: "finance_ar_ageing",
    action: "finance.ar.ageing",
    description: "Receivables ageing by bucket (current, 1-30, 31-60, 61-90, 90+) and by customer. Invoices: id, customer, dueDate, amount, paid.",
    properties: { invoices: arr("Open invoices"), asOf: s("Date YYYY-MM-DD, default today") },
    required: ["invoices"],
    label: (i) => `Aged ${list(i.invoices).length} invoices`,
    run: (i) => arAgeing(list(i.invoices), i.asOf ?? new Date().toISOString().slice(0, 10)),
    summary: (o) => `₹${o.totalOutstanding.toLocaleString("en-IN")} outstanding · 90+: ₹${o.buckets["90+"].toLocaleString("en-IN")}`,
  }),
  // ─── HR ───
  domainTool<{ employees: any[]; month?: number; minimumWage?: number }>({
    name: "hr_payroll_check",
    action: "hr.payroll.check",
    description: "Pre-payroll statutory check for India: EPF (incl. EPS split and wage ceiling), ESI, professional tax by state, PF opt-out rules and the 50% basic rule. Employees: id, name, state, basic, gross, gender, pfOptedOut, daysPaid, daysInMonth.",
    properties: { employees: arr("Payroll inputs"), month: nu("1-12"), minimumWage: nu("Applicable monthly minimum wage") },
    required: ["employees"],
    label: (i) => `Checked payroll for ${list(i.employees).length} employees`,
    run: (i) => payrollCheck(list(i.employees), i),
    summary: (o) => `${o.flagged} of ${o.employees} employees flagged`,
  }),
  // ─── Security ───
  domainTool<{ vectors: string[] | string; discoveredOn?: string }>({
    name: "security_cvss_score",
    action: "security.cvss.score",
    description: "Score CVSS v3.1 vectors (base score, severity) and give the patch-by date from the severity SLA (Critical 7d, High 30d, Medium 90d, Low 180d).",
    properties: { vectors: arr("CVSS vectors", { type: "string" }), discoveredOn: s("Date found YYYY-MM-DD, default today") },
    required: ["vectors"],
    label: (i) => `Scored ${list(i.vectors).length} CVSS vectors`,
    run: (i) => {
      const from = new Date(i.discoveredOn ?? new Date().toISOString().slice(0, 10));
      return {
        results: list(i.vectors).map((v) => {
          try {
            const r = cvss31(v);
            return { ...r, patchBy: new Date(from.getTime() + PATCH_SLA_DAYS[r.severity] * 86_400_000).toISOString().slice(0, 10) };
          } catch (e) {
            return { vector: v, error: (e as Error).message };
          }
        }),
      };
    },
    summary: (o) => o.results.map((r: { severity?: string }) => r.severity ?? "invalid").join(", "),
  }),
  domainTool<{ accounts: any[]; leavers?: string[]; staleDays?: number; companyDomains?: string[]; asOf?: string }>({
    name: "security_access_review",
    action: "security.access.review",
    description: "User access review: leavers still active, admins without MFA, dormant or never-used accounts, external accounts and too many admins. Accounts: email, status, lastLogin, mfa, isAdmin.",
    properties: { accounts: arr("Accounts from the identity provider"), leavers: arr("Emails of people who left", { type: "string" }), staleDays: nu("Default 90"), companyDomains: arr("Company email domains", { type: "string" }), asOf: s("YYYY-MM-DD") },
    required: ["accounts"],
    label: (i) => `Reviewed ${list(i.accounts).length} accounts`,
    run: (i, ctx) => accessReview(list(i.accounts), { ...i, companyDomains: i.companyDomains?.length ? i.companyDomains : ctx.workspaceDomains }),
    summary: (o) => `${o.findings} findings (${o.high} high)`,
  }),
  domainTool<{ from: string; replyTo?: string; subject?: string; body?: string; links?: { text?: string; url: string }[]; attachments?: string[]; authResults?: string }>({
    name: "security_phishing_check",
    action: "security.phishing.check",
    description: "Score a reported email for phishing indicators (look-alike domains, spoofed display names, failed SPF/DKIM/DMARC, mismatched links, risky attachments, credential or bank-change requests).",
    properties: { from: s("From header"), replyTo: s("Reply-To"), subject: s("Subject"), body: s("Body text"), links: arr("Links: text, url"), attachments: arr("Attachment file names", { type: "string" }), authResults: s("Authentication-Results header") },
    required: ["from"],
    label: (i) => `Checked email from ${i.from.slice(0, 40)}`,
    run: (i, ctx) => phishingSignals(i, { companyDomains: ctx.workspaceDomains }),
    summary: (o) => `${o.verdict} (${o.score}/100)`,
  }),
  // ─── Healthcare administration ───
  domainTool<{ text: string }>({
    name: "health_redact_phi",
    action: "health.phi.redact",
    description: "Mask patient identifiers (names after titles, UHID/MRN, ABHA, Aadhaar, phone, email, DOB, insurance ids, pincodes) before text is shared or stored outside the clinical system.",
    properties: { text: s("Text to redact") },
    required: ["text"],
    label: () => "Redacted patient identifiers",
    run: (i) => redactPhi(i.text),
    summary: (o) => `${o.total} identifiers masked`,
  }),
  domainTool<{ codes: string[] | string }>({
    name: "health_icd10_check",
    action: "health.icd10.check",
    description: "Check ICD-10 code formats and chapters. Codes suggested by AI must be confirmed by a certified coder before claims.",
    properties: { codes: arr("ICD-10 codes", { type: "string" }) },
    required: ["codes"],
    label: (i) => `Checked ${list(i.codes).length} ICD-10 codes`,
    run: (i) => ({ codes: checkIcd10(list(i.codes)) }),
    summary: (o) => `${o.codes.filter((c: { validFormat: boolean }) => !c.validFormat).length} invalid`,
  }),
  domainTool<{ claimType: "cashless_preauth" | "cashless_final" | "reimbursement"; planned?: boolean; surgery?: boolean; accident?: boolean; documents: string[] }>({
    name: "health_claim_checklist",
    action: "health.claim.checklist",
    description: "Check a health insurance claim (cashless pre-auth, cashless final or reimbursement) for missing documents before submission to the TPA/insurer.",
    properties: { claimType: s("cashless_preauth | cashless_final | reimbursement"), planned: bool("Planned admission"), surgery: bool("Surgery involved"), accident: bool("Accident case"), documents: arr("Documents on file", { type: "string" }) },
    required: ["claimType", "documents"],
    label: (i) => `Checked ${i.claimType.replace(/_/g, " ")} documents`,
    run: (i) => claimChecklist({ ...i, documents: list(i.documents) }),
    summary: (o) => (o.complete ? "Complete" : `${o.missing.length} documents missing`),
  }),
];
