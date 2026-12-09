/**
 * Healthcare administration helpers. These support admin work (scheduling, claims, coding
 * review, documentation) — never diagnosis or treatment decisions, which stay with clinicians.
 */

/** Mask patient identifiers in free text (on top of the workspace's general PII redaction). */
export function redactPhi(text: string) {
  const counts: Record<string, number> = {};
  const rep = (label: string) => () => {
    counts[label] = (counts[label] ?? 0) + 1;
    return `[${label}]`;
  };
  const out = String(text ?? "")
    .replace(/\b\d{2}-\d{4}-\d{4}-\d{4}\b/g, rep("abha"))
    .replace(/\b[2-9]\d{3}\s?\d{4}\s?\d{4}\b/g, rep("aadhaar"))
    .replace(/\b(?:MRN|UHID|IP\s?No|OP\s?No|Reg(?:istration)?\s?No)[:#.\s]*[A-Z0-9/-]{4,}\b/gi, rep("record-id"))
    .replace(/\b(?:policy|member|card)\s*(?:no|number|id)?[:#.\s]*[A-Z0-9/-]{6,}\b/gi, rep("insurance-id"))
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, rep("email"))
    .replace(/(?:\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/g, rep("phone"))
    .replace(/\b(?:DOB|D\.O\.B\.?|date of birth)[:\s]*\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/gi, rep("dob"))
    .replace(/\b(?:Mr|Mrs|Ms|Miss|Master|Baby|Patient|Pt)\.?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}/g, rep("name"))
    .replace(/\b\d{6}\b(?=[^\d]*$|[\s,.])/g, (m) => (/^[1-9]/.test(m) ? rep("pincode")() : m));
  return { text: out, redacted: counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}

/** ICD-10 code format check (e.g. E11.9, I10, S72.001A). Clinical correctness needs a coder's review. */
export function checkIcd10(codes: string[]) {
  return codes.map((raw) => {
    const code = String(raw ?? "").trim().toUpperCase();
    const ok = /^[A-TV-Z][0-9][0-9AB](\.[0-9A-TV-Z]{1,4})?$/.test(code);
    return { code, validFormat: ok, chapter: ok ? chapterOf(code) : null };
  });
}

function chapterOf(code: string) {
  const c = code[0];
  const n = Number(code.slice(1, 3)) || 0;
  if (c === "A" || c === "B") return "Infectious and parasitic diseases";
  if (c === "C" || (c === "D" && n <= 49)) return "Neoplasms";
  if (c === "D") return "Blood and immune disorders";
  if (c === "E") return "Endocrine, nutritional and metabolic";
  if (c === "F") return "Mental and behavioural";
  if (c === "G") return "Nervous system";
  if (c === "H") return n <= 59 ? "Eye and adnexa" : "Ear and mastoid";
  if (c === "I") return "Circulatory system";
  if (c === "J") return "Respiratory system";
  if (c === "K") return "Digestive system";
  if (c === "L") return "Skin";
  if (c === "M") return "Musculoskeletal";
  if (c === "N") return "Genitourinary";
  if (c === "O") return "Pregnancy and childbirth";
  if (c === "P") return "Perinatal conditions";
  if (c === "Q") return "Congenital anomalies";
  if (c === "R") return "Symptoms and abnormal findings";
  if (c === "S" || c === "T") return "Injury and poisoning";
  if (c === "V" || c === "W" || c === "X" || c === "Y") return "External causes";
  if (c === "Z") return "Factors influencing health status";
  return "Other";
}

/** Pre-authorisation / claim document checklist for Indian cashless claims (TPA). */
export function claimChecklist(o: { claimType: "cashless_preauth" | "cashless_final" | "reimbursement"; planned?: boolean; surgery?: boolean; accident?: boolean; documents: string[] }) {
  const need: string[] = ["Patient photo ID (Aadhaar / PAN / passport)", "Insurance card or policy number", "Doctor's consultation notes with diagnosis"];
  if (o.claimType === "cashless_preauth") need.push("Pre-authorisation form signed by the treating doctor", "Estimated cost of treatment", ...(o.planned ? ["Admission advice"] : []));
  if (o.claimType !== "cashless_preauth") need.push("Discharge summary", "Final hospital bill with itemised breakup", "Pharmacy bills", "Investigation reports", "Payment receipts");
  if (o.claimType === "reimbursement") need.push("Claim form (Part A signed by insured, Part B by hospital)", "Cancelled cheque / bank details", "KYC form for claims above ₹1 lakh");
  if (o.surgery) need.push("Operation theatre notes", "Implant sticker / invoice (if any)");
  if (o.accident) need.push("FIR or Medico-Legal Certificate (MLC)");
  const have = o.documents.map((d) => d.toLowerCase());
  const has = (req: string) => {
    const words = req.toLowerCase().replace(/[()/,]/g, " ").split(/\s+/).filter((w) => w.length > 3);
    return have.some((h) => words.filter((w) => h.includes(w)).length >= Math.min(2, words.length));
  };
  const missing = need.filter((n) => !has(n));
  return { claimType: o.claimType, required: need.length, provided: need.length - missing.length, complete: missing.length === 0, missing };
}
