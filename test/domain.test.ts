import { describe, expect, it } from "vitest";
import { accessReview, cvss31, phishingSignals } from "../src/domain/security.js";
import { arAgeing, auditSample, bankReconcile, duplicateVendors, journalTests } from "../src/domain/finance-audit.js";
import { complianceCalendar, computeGst, computeTds, gstinCheckChar, reconcileGstr2b, validateGstin, validatePan } from "../src/domain/india-tax.js";
import { payrollCheck } from "../src/domain/hr.js";
import { checkIcd10, claimChecklist, redactPhi } from "../src/domain/health.js";

describe("India tax", () => {
  it("validates GSTIN (checksum, state, PAN) and PAN", () => {
    expect(validateGstin("27aapfu0939f1zv")).toMatchObject({ valid: true, state: "Maharashtra", pan: "AAPFU0939F", holderType: "Firm / LLP" });
    expect(validateGstin("27AAPFU0939F1ZX").reason).toMatch(/should be V/);
    expect(validateGstin("88AAPFU0939F1Z" + gstinCheckChar("88AAPFU0939F1Z")).reason).toMatch(/state code/);
    expect(validatePan("ABCPE1234F")).toMatchObject({ valid: true, holderType: "Individual" });
    expect(validatePan("ABCXE1234F").valid).toBe(false);
  });

  it("splits GST by place of supply and computes TDS by section and threshold", () => {
    expect(computeGst({ taxableValue: 10000, rate: 18, supplierState: "29", placeOfSupply: "29" })).toMatchObject({ type: "CGST+SGST", cgst: 900, sgst: 900, igst: 0, invoiceValue: 11800 });
    expect(computeGst({ taxableValue: 10000, rate: 18, supplierState: "29", placeOfSupply: "27" })).toMatchObject({ type: "IGST", igst: 1800 });
    expect(() => computeGst({ taxableValue: 1, rate: 17, supplierState: "29", placeOfSupply: "29" })).toThrow();
    expect(computeTds({ section: "194C", amount: 25000, payeeType: "company" })).toMatchObject({ applicable: false, tds: 0 });
    expect(computeTds({ section: "194C", amount: 25000, payeeType: "company", paidThisYear: 90000 })).toMatchObject({ applicable: true, rate: 2, tds: 500 });
    expect(computeTds({ section: "194J", amount: 60000 })).toMatchObject({ rate: 10, tds: 6000 });
    expect(computeTds({ section: "194J", amount: 60000, subType: "technical" })).toMatchObject({ rate: 2, tds: 1200 });
    expect(computeTds({ section: "194I", amount: 60000, panAvailable: false })).toMatchObject({ rate: 20, tds: 12000 });
    expect(computeTds({ section: "194Q", amount: 20_00_000, paidThisYear: 40_00_000 })).toMatchObject({ applicable: true, taxableBase: 10_00_000, tds: 1000 });
  });

  it("reconciles books with GSTR-2B", () => {
    const g = "27AAPFU0939F1ZV";
    const r = reconcileGstr2b(
      [
        { gstin: g, invoiceNumber: "INV-001", taxableValue: 1000, igst: 180 },
        { gstin: g, invoiceNumber: "INV-002", taxableValue: 2000, igst: 360 },
        { gstin: g, invoiceNumber: "INV-003", taxableValue: 500, cgst: 45, sgst: 45 },
      ],
      [
        { gstin: g, invoiceNumber: "inv/001", taxableValue: 1000, igst: 180 },
        { gstin: g, invoiceNumber: "INV-002", taxableValue: 2000, igst: 300 },
        { gstin: g, invoiceNumber: "INV-009", taxableValue: 100, igst: 18 },
      ],
    );
    expect(r.summary).toMatchObject({ matched: 1, mismatched: 1, missingIn2b: 1, missingInBooks: 1, itcAtRisk: 90, itcNotBooked: 18, taxDifferenceOnMismatches: 60 });
  });

  it("lists statutory due dates for a month", () => {
    const cal = complianceCalendar({ year: 2026, month: 7, gstScheme: "monthly", company: true });
    const forms = cal.items.map((i) => i.form);
    expect(forms).toEqual(expect.arrayContaining(["GSTR-1", "GSTR-3B", "Challan 281", "24Q / 26Q / 27Q", "ECR", "ITR"]));
    expect(cal.items.find((i) => i.form === "GSTR-3B")?.date).toBe("2026-07-20");
    expect(complianceCalendar({ year: 2026, month: 4, gstScheme: "qrmp" }).items.find((i) => i.form === "Challan 281")?.date).toBe("2026-04-30");
  });
});

describe("finance and audit", () => {
  it("runs journal entry tests", () => {
    const entries = [
      { id: "J1", date: "2026-03-28", amount: 50000, account: "Misc", description: "Year-end adjustment" }, // Saturday, round, sensitive
      { id: "J2", date: "2026-03-30", amount: 99000, account: "Travel" }, // just below 1L
      { id: "J3", date: "2026-03-31", amount: 12345, account: "Rent" },
      { id: "J4", date: "2026-04-01", amount: 12345, account: "Rent" }, // duplicate
    ];
    const r = journalTests(entries, { approvalLimit: 100000, periodEnd: "2026-03-31" });
    expect(r.byTest).toMatchObject({ weekend_posting: 1, round_amount: 1, just_below_limit: 1, possible_duplicate: 1, sensitive_description: 1 });
    expect(r.benford.conformity).toMatch(/too few/);
    expect(r.periodEnd?.flagged).toBe(true);
  });

  it("sizes and draws a reproducible attribute sample", () => {
    const a = auditSample({ population: 1000, confidence: 95, tolerableRate: 0.05 });
    expect(a.sampleSize).toBe(60);
    expect(auditSample({ population: 1000, confidence: 95, tolerableRate: 0.05 }).selectedIndexes).toEqual(a.selectedIndexes);
    expect(auditSample({ population: 1000, confidence: 95, tolerableRate: 0.05, expectedDeviations: 1 }).sampleSize).toBe(95);
    expect(auditSample({ population: ["a", "b", "c"], tolerableRate: 0.05 }).selected).toHaveLength(3);
    expect(auditSample({ population: [] }).sampleSize).toBe(0);
    expect(() => auditSample({ population: -4 })).toThrow();
  });

  it("reconciles bank vs ledger, finds duplicate vendors and ages receivables", () => {
    const r = bankReconcile(
      [{ date: "2026-11-01", amount: -5000, reference: "UTR123" }, { date: "2026-11-03", amount: 12000 }, { date: "2026-11-05", amount: -250 }],
      [{ date: "2026-10-31", amount: -5000, reference: "utr-123" }, { date: "2026-11-02", amount: 12000 }, { date: "2026-11-06", amount: 900 }],
    );
    expect(r.summary).toMatchObject({ matched: 2, unmatchedBank: 1, unmatchedLedger: 1 });
    expect(r.matched[0].by).toBe("reference");
    const d = duplicateVendors([
      { id: "V1", name: "Sharma Packaging Pvt Ltd", gstin: "27AAPFU0939F1ZV" },
      { id: "V2", name: "Sharma Packaging Private Limited" },
      { id: "V3", name: "Other Co", bankAccount: "1234 5678", ifsc: "HDFC0001" },
      { id: "V4", name: "Another", bankAccount: "12345678", ifsc: "hdfc0001" },
    ]);
    expect(d.groups.map((g) => g.reason).sort()).toEqual(["near-identical name", "same bank account"]);
    const ag = arAgeing([{ id: "I1", customer: "A", dueDate: "2026-10-01", amount: 1000 }, { id: "I2", customer: "A", dueDate: "2026-12-31", amount: 500, paid: 100 }, { id: "I3", customer: "B", dueDate: "2026-06-01", amount: 300, paid: 300 }], "2026-11-15");
    expect(ag).toMatchObject({ totalOutstanding: 1400, buckets: { current: 400, "31-60": 1000 } });
  });
});

describe("HR and payroll", () => {
  it("computes PF, ESI and professional tax with flags", () => {
    const r = payrollCheck(
      [
        { id: "E1", name: "Asha", state: "Maharashtra", basic: 20000, gross: 50000, gender: "female" },
        { id: "E2", name: "Ravi", state: "Karnataka", basic: 9000, gross: 18000 },
        { id: "E3", name: "Meena", state: "Karnataka", basic: 12000, gross: 30000, pfOptedOut: true },
      ],
      { month: 11 },
    );
    expect(r.rows[0]).toMatchObject({ pf: { wage: 15000, employee: 1800, employerEps: 1250, employerEpf: 550 }, esi: { applies: false }, professionalTax: 200 });
    expect(r.rows[0].flags[0]).toMatch(/under 50%/);
    expect(r.rows[1]).toMatchObject({ esi: { applies: true, employee: 135, employer: 585 }, professionalTax: 0, pf: { employee: 1080 } });
    expect(r.rows[2].flags.join()).toMatch(/opt-out isn't allowed/);
    // Messy rows (e.g. mapped by AI from a sheet) are flagged, not fatal.
    const messy = payrollCheck([{ id: "E9", name: "X", basic: "12,000" as never, gross: "" as never } as never]);
    expect(messy.rows[0].flags.join()).toMatch(/State missing.*Gross pay missing/);
  });
});

describe("security", () => {
  it("scores CVSS 3.1 vectors like the official calculator", () => {
    expect(cvss31("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")).toMatchObject({ baseScore: 9.8, severity: "Critical" });
    expect(cvss31("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H").baseScore).toBe(10);
    expect(cvss31("AV:N/AC:L/PR:L/UI:N/S:U/C:L/I:L/A:N")).toMatchObject({ baseScore: 5.4, severity: "Medium" });
    expect(cvss31("CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:H/I:H/A:H").baseScore).toBe(7.8);
    expect(cvss31("CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N").baseScore).toBe(6.1);
    expect(() => cvss31("AV:N/AC:L")).toThrow(/missing/);
  });

  it("reviews access and scores phishing", () => {
    const r = accessReview(
      [
        { email: "ceo@kesar.in", isAdmin: true, mfa: false, lastLogin: "2026-12-01" },
        { email: "old@kesar.in", lastLogin: "2026-01-01", mfa: true },
        { email: "left@kesar.in", lastLogin: "2026-12-01", mfa: true },
        { email: "vendor@gmail.com", lastLogin: "2026-12-01", mfa: true },
      ],
      { leavers: ["left@kesar.in"], companyDomains: ["kesar.in"], asOf: "2026-12-09" },
    );
    expect(r.items.filter((f) => f.severity === "high").map((f) => f.email).sort()).toEqual(["ceo@kesar.in", "left@kesar.in"]);
    expect(r.items.some((f) => f.email === "old@kesar.in" && /No sign-in/.test(f.issue))).toBe(true);
    const p = phishingSignals(
      { from: '"Kesar Accounts" <accounts@kesarr.in>', replyTo: "pay@mailbox.top", subject: "URGENT: updated bank details", body: "Kindly pay to our new bank account immediately", links: [{ text: "https://kesar.in/invoice", url: "http://185.22.1.4/inv" }], attachments: ["invoice.html"] },
      { companyDomains: ["kesar.in"] },
    );
    expect(p.verdict).toBe("likely phishing");
    expect(p.signals.map((s) => s.signal).join(" ")).toMatch(/looks like your domain/);
    expect(phishingSignals({ from: "Asha <asha@kesar.in>", subject: "Lunch?", body: "Are you free at 1?" }, { companyDomains: ["kesar.in"] }).score).toBe(0);
  });
});

describe("healthcare admin", () => {
  it("redacts patient identifiers, checks ICD-10 format and claim documents", () => {
    const r = redactPhi("Patient Ramesh Kumar, UHID: AB12345, ABHA 12-3456-7890-1234, ph 9820011223, DOB: 12/04/1980");
    expect(r.text).not.toMatch(/Ramesh|AB12345|9820011223|1980|7890/);
    expect(r.redacted).toMatchObject({ name: 1, "record-id": 1, abha: 1, phone: 1, dob: 1 });
    expect(checkIcd10(["E11.9", "I10", "S72.001A", "U07", "12.3"]).map((c) => c.validFormat)).toEqual([true, true, true, false, false]);
    const c = claimChecklist({ claimType: "reimbursement", accident: true, documents: ["Aadhaar card", "Policy number", "Consultation notes with diagnosis", "Discharge summary", "Final bill itemised", "Pharmacy bills", "Lab investigation reports", "Payment receipts", "Claim form signed", "Cancelled cheque"] });
    expect(c.complete).toBe(false);
    expect(c.missing.join()).toMatch(/FIR|KYC/);
  });
});
