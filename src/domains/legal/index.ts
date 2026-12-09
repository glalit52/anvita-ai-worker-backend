import { ConnectorError } from "../../connectors/types.js";
import { e, tpl } from "../../workflow/template-kit.js";
import type { DomainPack } from "../types.js";

/**
 * Legal & Contracts pack: AI Workers for in-house legal teams on DocuSign eSignature (REST v2.1),
 * Google Drive, Jira and email.
 *
 * Design rules: every review is an AI-assisted first pass for counsel (not legal advice); risk
 * scores, playbook checks, SLAs and notice deadlines are deterministic code over editable inputs;
 * nothing goes for signature without counsel's approval; stamp duty and e-signature exclusions are
 * flagged for counsel; disputes and regulator letters go straight to the general counsel.
 */

// ─── Sandbox code (deterministic scoring and dates) ────────────────────────────

/** Contract risk score from extracted clause positions; weights and thresholds are inputs. */
const RISK_CODE = `# Deterministic risk score: each clause family has a weight; a deviation from the playbook counts
# fully, a missing protective clause counts fully for cap / indemnity / data protection, else half.
t = inputs.get("trigger") or {}
x = steps.get("a1") or {}
W = t.get("weights") or {"liability_cap": 25, "indemnity": 20, "data_protection": 15, "ip": 15, "termination": 10, "governing_law": 10, "confidentiality": 5}
CRITICAL_IF_MISSING = {"liability_cap", "indemnity", "data_protection"}
HIGH_VALUE = float(t.get("high_value_threshold") or 5000000)
value = float(t.get("contract_value") or 0)
personal = bool(x.get("personal_data")) or bool(t.get("personal_data"))

def pos(k):
    v = str(x.get(k + "_position") or "").lower()
    return "within" if v.startswith("within") else "deviates" if v.startswith("deviat") else "missing" if v.startswith("missing") else "unclear"

issues, score = [], 0.0
for k, w in W.items():
    p = pos(k)
    if k == "data_protection" and not personal and p == "missing":
        continue
    factor = {"within": 0, "deviates": 1, "missing": 1 if k in CRITICAL_IF_MISSING else 0.5, "unclear": 0.5}[p]
    score += w * factor
    if factor:
        issues.append({"clause": k.replace("_", " "), "position": p, "weight": w, "contract_says": str(x.get(k) or "")[:400]})
if value >= HIGH_VALUE:
    score *= 1.15
score = round(min(score, 100))
band = "high" if score >= 60 else "medium" if score >= 30 else "low"
ctype = str(x.get("contract_type") or t.get("contract_type") or "").lower()
flags = ["Stamp duty: confirm the instrument, state of execution and duty payable before signing — unstamped or under-stamped agreements are not admissible in evidence until duty and penalty are paid (counsel to confirm)."]
if any(w in ctype for w in ("lease", "sale of property", "conveyance", "power of attorney", "trust", "will")):
    flags.append("This document type is excluded from e-signature under the IT Act, 2000 (First Schedule) — it needs wet-ink execution and possibly registration.")
if personal and pos("data_protection") != "within":
    flags.append("Personal data is processed: attach our DPA (DPDP Act 2023; GDPR Art. 28 if EU data) before signature.")
gl = str(x.get("governing_law") or "").lower()
if gl and "india" not in gl:
    flags.append(f"Foreign governing law ({x.get('governing_law')}) — check enforceability and dispute-resolution costs.")
if x.get("auto_renewal") is True:
    flags.append("Auto-renewal clause — diarise the notice window in the renewal tracker.")
issues.sort(key=lambda i: -i["weight"])
return {"risk_score": score, "risk_band": band, "issues": issues, "issue_count": len(issues), "flags": flags, "personal_data": personal, "high_value": value >= HIGH_VALUE}
`;

/** Review memo PDF + issues workbook for counsel. */
const MEMO_CODE = `# Counsel review pack: memo PDF and an issues workbook. Marked as an AI-assisted first review.
import pandas as pd
t = inputs.get("trigger") or {}
r, red = steps.get("c1") or {}, steps.get("a2") or {}
cp = t.get("counterparty") or (steps.get("a1") or {}).get("counterparty") or "Counterparty"
md = "\\n".join([
    f"# Contract review: {cp}",
    f"Risk score: {r.get('risk_score')} / 100 ({r.get('risk_band')}) · Issues: {r.get('issue_count')}",
    "AI-assisted first review for counsel. Not legal advice; counsel's approval is required before signature.",
    "",
    "## Summary",
    str(red.get("summary") or ""),
    "",
    "## Issues against the playbook",
    *[f"- {i['clause'].title()} ({i['position']}): {i['contract_says'][:200]}" for i in (r.get("issues") or [])],
    "",
    "## Flags",
    *[f"- {f}" for f in (r.get("flags") or [])],
    "",
    "## Suggested redlines",
    str(red.get("redlines") or ""),
    "",
    "## Negotiation notes",
    str(red.get("negotiation_notes") or ""),
])
files.pdf(f"Contract review - {cp}.pdf", md, title="Contract review memo")
files.excel(f"Contract issues - {cp}.xlsx", {"Issues": pd.DataFrame(r.get("issues") or [], columns=["clause", "position", "weight", "contract_says"]), "Flags": pd.DataFrame({"flag": r.get("flags") or []})})
return {"memo": True, "counterparty": cp}
`;

/** NDA playbook check: every rule is an input so legal ops can tune the fast-track lane. */
const NDA_CODE = `# NDA playbook check. Within playbook = no deviations; anything else goes to counsel with reasons.
t = inputs.get("trigger") or {}
x = steps.get("a1") or {}
LAWS = [s.lower() for s in (t.get("allowed_governing_laws") or ["India"])]
MAX_TERM = float(t.get("max_term_months") or 36)
MAX_SURVIVAL = float(t.get("max_survival_months") or 60)
def n(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0
dev = []
role = str(x.get("disclosing_party") or "").lower()
if not x.get("mutual") and role != "us":
    dev.append("One-way NDA where we receive or both disclose — playbook requires a mutual NDA")
if n(x.get("term_months")) <= 0:
    dev.append("Term not stated")
elif n(x.get("term_months")) > MAX_TERM:
    dev.append(f"Term {n(x.get('term_months')):g} months exceeds {MAX_TERM:g}")
if n(x.get("survival_months")) > MAX_SURVIVAL:
    dev.append(f"Confidentiality survives {n(x.get('survival_months')):g} months (max {MAX_SURVIVAL:g}; trade secrets may survive longer)")
gl = str(x.get("governing_law") or "").lower()
if not any(l in gl for l in LAWS):
    dev.append(f"Governing law '{x.get('governing_law') or 'not stated'}' is outside {', '.join(LAWS)}")
if x.get("non_compete"):
    dev.append("Contains a non-compete — void under s.27 Indian Contract Act for post-contract restraints; remove")
if x.get("non_solicit") and not t.get("allow_non_solicit"):
    dev.append("Contains a non-solicit — needs counsel sign-off")
if x.get("residuals"):
    dev.append("Residuals clause lets the other side reuse what it remembers — remove")
if x.get("liquidated_damages"):
    dev.append("Penalty / liquidated damages — remove (s.74 Indian Contract Act limits recovery to reasonable compensation)")
return {"within_playbook": len(dev) == 0, "deviations": dev, "deviation_count": len(dev), "summary": "Within playbook" if not dev else "; ".join(dev)}
`;

/** Renewal & obligation dates from extracted fields, with a regex fallback on the contract text. */
const RENEWAL_CODE = `# Notice deadlines = end date − notice period. Agent extraction is checked against a simple regex
# pass over the text; anything still unknown is listed for legal ops to fill in.
import datetime as dt
import re
import pandas as pd

t = inputs.get("trigger") or {}
today = dt.date.fromisoformat(str(t.get("date") or dt.date.today().isoformat())[:10])
BUCKETS = sorted(int(b) for b in (t.get("remind_days") or [90, 60, 30]))
texts = (steps.get("m1") or {}).get("results") or []
ext = (steps.get("m2") or {}).get("results") or []

def iso(v):
    try:
        return dt.date.fromisoformat(str(v)[:10])
    except (TypeError, ValueError):
        return None
def find(pattern, text):
    m = re.search(pattern, text or "", re.I)
    return m.group(1) if m else None
def add_months(d, m):
    y, mo = divmod(d.month - 1 + m, 12)
    day = min(d.day, [31, 29 if (d.year + y) % 4 == 0 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo])
    return dt.date(d.year + y, mo + 1, day)

rows, unknown = [], []
for i, doc in enumerate(texts):
    if not isinstance(doc, dict) or doc.get("error"):
        continue
    a = ext[i] if i < len(ext) and isinstance(ext[i], dict) else {}
    text = doc.get("text") or ""
    start = iso(a.get("effective_date")) or iso(find(r"effective date[:\\s]+(\\d{4}-\\d{2}-\\d{2})", text))
    end = iso(a.get("end_date")) or iso(find(r"(?:expiry|end) date[:\\s]+(\\d{4}-\\d{2}-\\d{2})", text))
    term = a.get("term_months") if isinstance(a.get("term_months"), (int, float)) and a.get("term_months") else find(r"term[:\\s]+(\\d+)\\s*months", text)
    if not end and start and term:
        end = add_months(start, int(term))
    notice = a.get("notice_days") if isinstance(a.get("notice_days"), (int, float)) and a.get("notice_days") else find(r"notice(?: period)?[:\\s]+(\\d+)\\s*days", text)
    auto = a.get("auto_renews") if isinstance(a.get("auto_renews"), bool) and a.get("auto_renews") else bool(re.search(r"auto(?:matic(?:ally)?)?[- ]renew", text, re.I))
    cp = a.get("counterparty") if a.get("counterparty") and "(sample)" not in str(a.get("counterparty")) else (find(r"counterparty[:\\s]+([^\\n]+)", text) or doc.get("name"))
    owner = a.get("owner_email") if "@" in str(a.get("owner_email") or "") else find(r"business owner[:\\s]+([\\w.+-]+@[\\w.-]+)", text)
    if not end:
        unknown.append({"contract": doc.get("name"), "link": doc.get("link"), "missing": "end date / term"})
        continue
    deadline = end - dt.timedelta(days=int(notice or 0))
    left = (deadline - today).days
    bucket = next((b for b in BUCKETS if left <= b), None)
    rows.append({"contract": doc.get("name"), "counterparty": cp, "start": start.isoformat() if start else None, "end": end.isoformat(), "auto_renews": auto, "notice_days": int(notice or 0), "notice_deadline": deadline.isoformat(), "days_to_deadline": left, "bucket": (f"≤{bucket}d" if left >= 0 else "deadline passed") if bucket is not None else "later", "owner": owner, "link": doc.get("link"), "obligations": str(a.get("key_obligations") if a.get("key_obligations") and "(sample)" not in str(a.get("key_obligations")) else (find(r"key obligations[:\\s]+([^\\n]+)", text) or ""))[:300]})
rows.sort(key=lambda r: r["days_to_deadline"])
due = [r for r in rows if r["bucket"] != "later" and r["days_to_deadline"] >= -30]
ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Anvita//Contract renewals//EN"]
for i, r in enumerate(rows):
    d = r["notice_deadline"].replace("-", "")
    ics += ["BEGIN:VEVENT", f"UID:anvita-renewal-{d}-{i}", f"DTSTAMP:{today.strftime('%Y%m%d')}T000000Z", f"DTSTART;VALUE=DATE:{d}", f"SUMMARY:Notice deadline: {r['contract']}", f"DESCRIPTION:{'Auto-renews' if r['auto_renews'] else 'Expires'} {r['end']}. Give notice by this date to renegotiate or exit.", "END:VEVENT"]
ics.append("END:VCALENDAR")
files.text("Contract notice deadlines.ics", "\\r\\n".join(ics))
files.excel("Contract register.xlsx", {"Register": pd.DataFrame(rows), "Needs review": pd.DataFrame(unknown, columns=["contract", "link", "missing"])})
lines = [f"• {r['notice_deadline']} ({r['days_to_deadline']}d) — {r['contract']} · {r['counterparty']} · {'auto-renews' if r['auto_renews'] else 'expires'} {r['end']}" + (f" · owner {r['owner']}" if r['owner'] else "") for r in due]
return {"contracts": len(rows), "due": due, "due_count": len(due), "unknown": unknown, "digest": "\\n".join(lines) or "No notice deadlines in the next 90 days."}
`;

/** Intake SLA and routing from an input table. */
const INTAKE_CODE = `# SLA and owner from the routing table (an input legal ops can edit); urgent halves the SLA.
import datetime as dt
t = inputs.get("trigger") or {}
x = steps.get("a1") or {}
TABLE = t.get("routing") or {
    "nda": {"owner": "Legal ops", "sla_days": 2},
    "commercial_contract": {"owner": "Commercial counsel", "sla_days": 5},
    "employment": {"owner": "Employment counsel", "sla_days": 3},
    "dispute_litigation": {"owner": "General counsel", "sla_days": 1},
    "regulatory_privacy": {"owner": "Privacy counsel / DPO", "sla_days": 2},
    "corporate_secretarial": {"owner": "Company secretary", "sla_days": 5},
    "ip": {"owner": "IP counsel", "sla_days": 5},
    "other": {"owner": "Legal ops", "sla_days": 5},
}
kind = str(x.get("request_type") or "other")
row = TABLE.get(kind) or TABLE["other"]
days = max(1, round(row["sla_days"] / 2)) if x.get("urgent") else row["sla_days"]
due, added = dt.date.today(), 0
while added < days:
    due += dt.timedelta(days=1)
    if due.weekday() < 5:
        added += 1
escalate = kind in ("dispute_litigation", "regulatory_privacy") or bool(x.get("external_deadline"))
return {"request_type": kind, "owner": row["owner"], "sla_business_days": days, "due": due.isoformat(), "escalate": escalate, "label": kind.replace("_", " ")}
`;

/** DPA checklist score against the privacy playbook. */
const DPA_CODE = `# DPA / sub-processor checklist. Each requirement is pass / gap; thresholds are inputs.
import pandas as pd
t = inputs.get("trigger") or {}
x = steps.get("a1") or {}
BREACH_HOURS = float(t.get("max_breach_notice_hours") or 48)
NOTICE_DAYS = float(t.get("min_subprocessor_notice_days") or 30)
RESTRICTED = [c.lower() for c in (t.get("restricted_countries") or [])]
def n(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0
checks = [
    ("Processor acts only on our documented instructions", bool(x.get("instructions_only"))),
    ("Purpose limitation and no sale / secondary use of data", bool(x.get("purpose_limited"))),
    (f"Breach notice to us within {BREACH_HOURS:g} hours", 0 < n(x.get("breach_notice_hours")) <= BREACH_HOURS),
    (f"Sub-processor changes notified ≥ {NOTICE_DAYS:g} days ahead with a right to object", n(x.get("subprocessor_notice_days")) >= NOTICE_DAYS and bool(x.get("objection_right"))),
    ("Reasonable security safeguards described (encryption, access control, logging)", bool(x.get("security_measures"))),
    ("Audit / assessment rights or current third-party reports (SOC 2 / ISO 27001)", bool(x.get("audit_rights"))),
    ("Deletion or return of data at end of contract, with certification", bool(x.get("deletion_on_termination"))),
    ("Assistance with data principal / data subject rights requests", bool(x.get("rights_assistance"))),
    ("Cross-border transfer mechanism stated (SCCs for EU data; no restricted country for DPDP)", bool(x.get("transfer_mechanism"))),
]
subs = x.get("subprocessors") if isinstance(x.get("subprocessors"), list) else (t.get("subprocessors") if isinstance(t.get("subprocessors"), list) else [])
restricted_hits = [s for s in subs if isinstance(s, dict) and str(s.get("country", "")).lower() in RESTRICTED]
gaps = [c for c, ok in checks if not ok]
if restricted_hits:
    gaps.append("Sub-processor in a restricted country: " + ", ".join(str(s.get("name")) for s in restricted_hits))
score = round(100 * (len(checks) - len([1 for _, ok in checks if not ok])) / len(checks))
files.excel(f"DPA review - {t.get('vendor', 'vendor')}.xlsx", {"Checklist": pd.DataFrame([{"requirement": c, "status": "pass" if ok else "gap"} for c, ok in checks]), "Sub-processors": pd.DataFrame(subs or [], columns=["name", "purpose", "country"])})
return {"vendor": t.get("vendor"), "score": score, "gaps": gaps, "gap_count": len(gaps), "subprocessors": len(subs), "verdict": "acceptable" if not gaps else "negotiate" if len(gaps) <= 3 else "high risk"}
`;

/** Which envelopes to chase today: pending ≥ N days, then every few days, never daily spam. */
const CHASE_CODE = `# Reminder cadence is an input: first after remind_after_days, then every remind_every_days.
t = inputs.get("trigger") or {}
env = (steps.get("d1") or {}).get("envelopes") or []
AFTER = int(t.get("remind_after_days") or 3)
EVERY = max(1, int(t.get("remind_every_days") or 3))
ESC = int(t.get("escalate_after_days") or 14)
pending = [x for x in env if x.get("pending_signers") and (x.get("days_pending") or 0) >= AFTER]
to_chase = [{"id": x.get("id"), "subject": x.get("subject"), "days": x.get("days_pending")} for x in pending if (x["days_pending"] - AFTER) % EVERY == 0]
stale = [x for x in pending if x["days_pending"] >= ESC]
lines = []
for x in sorted(pending, key=lambda x: -x["days_pending"]):
    who = ", ".join(f"{s.get('name')} <{s.get('email')}>" for s in x["pending_signers"])
    lines.append(f"• {x.get('subject')} — {x['days_pending']}d · waiting on {who}" + (" · ESCALATE" if x["days_pending"] >= ESC else ""))
return {"to_chase": to_chase, "pending": len(pending), "stale": len(stale), "escalate_days": ESC, "digest": "\\n".join(lines) or "Nothing pending."}
`;

// ─── DocuSign + Google Drive helpers ───────────────────────────────────────────

type Res = Record<string, any>;
type Call = <T = any>(url: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => Promise<T>;
const str = (description: string) => ({ type: "string", description });
/** DocuSign's account server: production by default, the developer sandbox when DOCUSIGN_ENV=demo. */
const dsAuthHost = () => (process.env.DOCUSIGN_ENV === "demo" ? "account-d.docusign.com" : "account.docusign.com");
const DS_BASE = /^https:\/\/[a-z0-9.-]+\.docusign\.(net|com)$/i;
const DRIVE = "https://www.googleapis.com/drive/v3/files";
const GOOGLE_DOC = "application/vnd.google-apps.document";

/** `{base_uri}/restapi/v2.1/accounts/{account_id}` from connect-time facts, or the user's default account. */
async function dsAccount(call: Call, get: (k: string) => string | undefined): Promise<string> {
  let id = get("account_id");
  let base = get("base_uri");
  if (!id || !base) {
    const u = await call<{ accounts?: { account_id: string; base_uri: string; is_default?: boolean }[] }>(`https://${dsAuthHost()}/oauth/userinfo`);
    const a = u.accounts?.find((x) => x.is_default) ?? u.accounts?.[0];
    if (!a) throw new ConnectorError("DocuSign: this user has no eSignature account");
    id = a.account_id;
    base = a.base_uri;
  }
  const clean = String(base).replace(/\/+$/, "");
  if (!DS_BASE.test(clean)) throw new ConnectorError("DocuSign returned an unexpected account base URI");
  return `${clean}/restapi/v2.1/accounts/${encodeURIComponent(String(id))}`;
}

const daysSince = (iso: unknown) => (typeof iso === "string" && !isNaN(Date.parse(iso)) ? Math.floor((Date.now() - Date.parse(iso)) / 86400_000) : null);

function envelope(x: Res) {
  const signers: Res[] = x.recipients?.signers ?? [];
  return {
    id: x.envelopeId,
    subject: x.emailSubject ?? null,
    status: x.status ?? null,
    sent: x.sentDateTime ?? null,
    last_change: x.statusChangedDateTime ?? null,
    days_pending: daysSince(x.sentDateTime),
    signers_total: signers.length,
    pending_signers: signers.filter((s) => !["completed", "signed", "declined"].includes(String(s.status))).map((s) => ({ name: s.name ?? null, email: s.email ?? null, status: s.status ?? null, routing_order: s.routingOrder ?? null })),
  };
}

// ─── Pack ──────────────────────────────────────────────────────────────────────

const C = "#1E3A8A";
const CAT = "Legal & Contracts";
const DISCLAIMER = "AI-assisted first review for counsel — not legal advice.";

export const legalPack: DomainPack = {
  id: "legal",
  name: CAT,
  tagline: "Playbook contract review, NDA fast-track, renewals, intake and DPAs — counsel signs off",
  description: "AI Workers for in-house legal teams: first-pass contract review against your playbook with a deterministic risk score and redlines, an NDA fast-track lane, a renewal and notice-deadline tracker on your Drive contract folder, legal intake triage with SLAs, a DocuSign signature chaser and vendor DPA / sub-processor review. Nothing goes for signature without counsel's approval.",
  emoji: "⚖️",
  color: C,
  buyers: ["General counsel", "Legal operations", "Founders", "Data protection officer"],
  frameworks: ["Indian Contract Act 1872", "Indian Stamp Act 1899 & state stamp laws", "Information Technology Act 2000 (e-signatures)", "DPDP Act 2023 & DPDP Rules 2025", "GDPR Art. 28 (processor terms)", "Company contract playbooks"],
  guardrails: [
    `Every review is marked "${DISCLAIMER}" and goes to counsel; the Worker never tells a business user a contract is safe to sign.`,
    "No envelope is sent for signature without counsel's approval — enforced by policy on DocuSign envelope creation.",
    "Risk scores, NDA playbook checks, SLAs and notice deadlines are computed in code from editable inputs, so the same contract always gets the same score.",
    "Stamp duty, e-signature exclusions (IT Act First Schedule) and foreign governing law are flagged for counsel, never decided by the Worker.",
    "Court filings, regulatory submissions and stamp-duty payments are never made by Anvita; the Worker prepares the papers and counsel files them.",
    "Disputes and regulatory notices are escalated to the general counsel immediately — the Worker does not reply to the other side.",
    "Envelopes are never voided or deleted by a Worker.",
  ],
  apps: [{ id: "docusign", name: "DocuSign eSignature", category: "Legal", color: "#FFCC22", glyph: "✍️", description: "Send contracts for e-signature, track envelopes and remind signers", provider: "native" }],
  connectors: [
    {
      appId: "docusign",
      oauth: { env: "DOCUSIGN", authorizeUrl: () => `https://${dsAuthHost()}/oauth/auth`, tokenUrl: () => `https://${dsAuthHost()}/oauth/token`, scopes: ["signature", "extended"], tokenAuth: "basic" },
      headers: (c) => ({ Authorization: `Bearer ${c.accessToken ?? ""}` }),
      test: async (call) => {
        const u = await call<{ email?: string; accounts?: { account_id: string; account_name?: string; base_uri: string; is_default?: boolean }[] }>(`https://${dsAuthHost()}/oauth/userinfo`);
        const a = u.accounts?.find((x) => x.is_default) ?? u.accounts?.[0];
        if (!a) throw new ConnectorError("DocuSign: this user has no eSignature account");
        return { detail: `${a.account_name ?? "DocuSign"} · ${u.email ?? ""}`.trim(), extra: { account_id: a.account_id, base_uri: a.base_uri } };
      },
    },
  ],
  tools: [
    { name: "docusign_envelopes_list", action: "docusign.envelopes.list", appId: "docusign", label: "Listed DocuSign envelopes", description: "DocuSign envelopes changed since a date (default: last 60 days) with status sent/delivered by default, including which signers are still pending and days since sending.", properties: { from_date: str("YYYY-MM-DD"), status: str("Comma-separated: sent, delivered, completed, declined, voided") }, summary: (o) => `${o.total ?? 0} envelopes` },
    {
      name: "docusign_envelope_create",
      action: "docusign.envelopes.create",
      appId: "docusign",
      sideEffect: "external",
      label: (i: { subject?: string }) => `Sent for signature: ${i.subject ?? "contract"}`,
      description: "Send a document for e-signature with DocuSign (signers sign in order). Provide document_base64 + file_name (PDF/DOCX), or plain text. Place /sn1/, /sn2/… in the document where each signer signs. Always needs counsel's approval.",
      properties: { subject: str("Email subject"), message: str("Email message to signers"), file_name: str("e.g. Mutual NDA - Acme.pdf"), document_base64: str("Base64 document (PDF/DOCX)"), text: str("Plain-text document if no file"), signers: { type: "array", items: { type: "object", properties: { name: { type: "string" }, email: { type: "string" } } } }, doc_type: str("nda | msa | order_form | dpa | other") },
      required: ["subject", "signers"],
      facts: (i: { signers?: unknown[]; doc_type?: string }) => ({ signers: Array.isArray(i.signers) ? i.signers.length : 0, doc_type: String(i.doc_type ?? "other") }),
      approval: (i: { subject: string; file_name?: string; signers?: { name?: string; email?: string }[]; message?: string }) => ({ title: `Send for signature: ${i.subject.slice(0, 60)}`, risk: "high", preview: { kind: "email", to: (i.signers ?? []).map((s) => `${s.name ?? ""} <${s.email ?? ""}>`), subject: i.subject, body: `${i.file_name ?? "Document"}\n\n${i.message ?? ""}` } }),
      summary: (o) => `Envelope ${o.envelope_id ?? ""} ${o.status ?? "sent"}`,
    },
    {
      name: "docusign_envelope_resend",
      action: "docusign.envelopes.resend",
      appId: "docusign",
      sideEffect: "external",
      label: (i: { envelope_id: string }) => `Reminded signers on envelope ${i.envelope_id}`,
      description: "Resend a sent envelope's notification to its pending signers (a reminder). Does not change the document.",
      properties: { envelope_id: str("DocuSign envelope id") },
      required: ["envelope_id"],
      summary: () => "Reminder sent",
    },
    { name: "gdrive_folder_list", action: "gdrive.folder.list", appId: "gdrive", label: "Listed a Drive folder", description: "List files in a Google Drive folder (including shared drives), newest first, with links and owners.", properties: { folder_id: str("Drive folder id (from its URL)"), modified_after: str("YYYY-MM-DD (optional)") }, required: ["folder_id"], summary: (o) => `${o.total ?? 0} files` },
    { name: "gdrive_file_text", action: "gdrive.files.export_text", appId: "gdrive", label: "Read a Drive document", description: "Plain text of a Google Doc or text file in Drive (PDF and Word files must first be opened as Google Docs). Truncated to max_chars.", properties: { file_id: str("Drive file id"), max_chars: { type: "number" } }, required: ["file_id"], summary: (o) => (o.text ? `${String(o.text).length} chars` : "No text (unsupported file type)") },
  ],
  drivers: {
    "docusign.envelopes.list": async (i, { call, get }) => {
      const acct = await dsAccount(call, get);
      const from = typeof i.from_date === "string" && /^\d{4}-\d{2}-\d{2}/.test(i.from_date) ? i.from_date.slice(0, 10) : new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10);
      const q = new URLSearchParams({ from_date: from, status: String(i.status ?? "sent,delivered"), include: "recipients" });
      const r = await call<{ envelopes?: Res[]; totalSetSize?: string }>(`${acct}/envelopes?${q}`);
      const envelopes = (r.envelopes ?? []).map(envelope);
      return { total: envelopes.length, from_date: from, envelopes };
    },
    "docusign.envelopes.create": async (i, { call, get }) => {
      const signers = (Array.isArray(i.signers) ? i.signers : []).filter((s: Res) => s && /@/.test(String(s.email ?? "")));
      if (!signers.length) throw new ConnectorError("Add at least one signer with a name and email");
      const fileName = String(i.file_name ?? (i.document_base64 ? "Contract.pdf" : "Contract.txt"));
      const ext = /\.([a-z0-9]{2,5})$/i.exec(fileName)?.[1]?.toLowerCase() ?? (i.document_base64 ? "pdf" : "txt");
      const doc = i.document_base64 ? String(i.document_base64) : i.text ? Buffer.from(String(i.text)).toString("base64") : null;
      if (!doc) throw new ConnectorError("Provide document_base64 or text");
      const acct = await dsAccount(call, get);
      const body = {
        emailSubject: String(i.subject).slice(0, 100),
        ...(i.message ? { emailBlurb: String(i.message).slice(0, 10000) } : {}),
        status: "sent",
        documents: [{ documentBase64: doc, name: fileName, fileExtension: ext, documentId: "1" }],
        recipients: {
          signers: signers.map((s: Res, k: number) => ({ name: String(s.name ?? s.email), email: String(s.email), recipientId: String(k + 1), routingOrder: String(k + 1), tabs: { signHereTabs: [{ anchorString: `/sn${k + 1}/`, anchorUnits: "pixels", anchorYOffset: "10", anchorIgnoreIfNotPresent: "true" }] } })),
        },
      };
      const r = await call<{ envelopeId: string; status?: string; statusDateTime?: string }>(`${acct}/envelopes`, { method: "POST", body });
      return { envelope_id: r.envelopeId, status: r.status ?? "sent", sent_at: r.statusDateTime ?? null, signers: signers.length };
    },
    "docusign.envelopes.resend": async (i, { call, get }) => {
      const id = String(i.envelope_id ?? "").trim();
      if (!/^[0-9a-f-]{8,}$/i.test(id)) throw new ConnectorError("envelope_id must be a DocuSign envelope id");
      const acct = await dsAccount(call, get);
      await call(`${acct}/envelopes/${encodeURIComponent(id)}?resend_envelope=true`, { method: "PUT", body: {} });
      return { resent: true, envelope_id: id };
    },
    "gdrive.folder.list": async (i, { call }) => {
      const folder = String(i.folder_id ?? "").trim();
      if (!/^[\w-]{5,}$/.test(folder)) throw new ConnectorError("folder_id must be a Drive folder id (the part after /folders/ in its URL)");
      let q = `'${folder}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`;
      if (typeof i.modified_after === "string" && /^\d{4}-\d{2}-\d{2}$/.test(i.modified_after)) q += ` and modifiedTime > '${i.modified_after}T00:00:00'`;
      const params = new URLSearchParams({ q, pageSize: "100", orderBy: "modifiedTime desc", fields: "files(id,name,mimeType,modifiedTime,webViewLink,owners(emailAddress))", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
      const r = await call<{ files?: Res[] }>(`${DRIVE}?${params}`);
      const files = (r.files ?? []).map((f) => ({ id: f.id, name: f.name, mime_type: f.mimeType, modified: f.modifiedTime ?? null, link: f.webViewLink ?? null, owner: f.owners?.[0]?.emailAddress ?? null }));
      return { total: files.length, files };
    },
    "gdrive.files.export_text": async (i, { call }) => {
      const id = String(i.file_id ?? "").trim();
      if (!/^[\w-]{5,}$/.test(id)) throw new ConnectorError("file_id must be a Drive file id");
      const max = Math.min(Math.max(Number(i.max_chars ?? 60000) || 60000, 1000), 200000);
      const meta = await call<Res>(`${DRIVE}/${id}?fields=id,name,mimeType,modifiedTime,webViewLink&supportsAllDrives=true`);
      let text: string | null = null;
      if (meta.mimeType === GOOGLE_DOC) text = String(await call<unknown>(`${DRIVE}/${id}/export?mimeType=text%2Fplain`));
      else if (String(meta.mimeType ?? "").startsWith("text/")) text = String(await call<unknown>(`${DRIVE}/${id}?alt=media&supportsAllDrives=true`));
      return { id, name: meta.name ?? null, mime_type: meta.mimeType ?? null, link: meta.webViewLink ?? null, modified: meta.modifiedTime ?? null, supported: text !== null, truncated: (text?.length ?? 0) > max, text: text?.slice(0, max) ?? null };
    },
  },
  demo: (action, input, { n, base }) => {
    const CONTRACTS = [
      { id: "1AbCmsaTaj", name: "MSA - Taj Hotels (Corporate gifting)", cp: "Taj Hotels Resorts and Palaces", start: -650, term: 24, notice: 60, auto: true, owner: "vikram@kesarfoods.in", ob: "Quarterly pricing review; 30-day payment terms; annual food-safety audit report due each March." },
      { id: "1AbCsaasZoho", name: "Zoho One subscription order form", cp: "Zoho Corporation", start: -320, term: 12, notice: 30, auto: true, owner: "sneha@kesarfoods.in", ob: "Annual seat true-up; data export on termination." },
      { id: "1AbCleaseBhw", name: "Warehouse leave and licence - Bhiwandi", cp: "Shree Logistics Parks LLP", start: -1000, term: 36, notice: 90, auto: false, owner: "imran@kesarfoods.in", ob: "Licence fee escalates 5% yearly; security deposit refund on vacating; registered with Sub-Registrar." },
      { id: "1AbCdistNyk", name: "Distribution agreement - Nykaa", cp: "Nykaa E-Retail Pvt Ltd", start: -150, term: 24, notice: 90, auto: true, owner: "arjun@kesarfoods.in", ob: "Monthly sell-through reports; FSSAI labelling compliance; marketing fund 2% of GMV." },
      { id: "1AbCndaSwgy", name: "Mutual NDA - Swiggy Instamart", cp: "Swiggy Ltd", start: -400, term: 24, notice: 0, auto: false, owner: "vikram@kesarfoods.in", ob: "Return or destroy confidential information on request." },
    ];
    const iso = (d: number) => new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10);
    switch (action) {
      case "docusign.envelopes.list": {
        const rows: [string, string, number, string, string][] = [
          ["Order form — Reliance Retail FY27", "delivered", 9, "Anand Mehta", "anand.mehta@ril.example"],
          ["Mutual NDA — Zepto", "sent", 4, "Priyanka Rao", "legal@zepto.example"],
          ["Distributor addendum — Nykaa", "delivered", 16, "Kunal Shah", "kunal.s@nykaa.example"],
          ["Vendor agreement — Sharma Packaging", "sent", 1, "Rakesh Sharma", "rakesh@sharmapack.example"],
        ];
        const envelopes = rows.map(([subject, status, days, name, email], k) => ({ id: `4f1c9a2e-7b3d-4e2a-9c1f-00000000000${k + 1}`, subject, status, sent: new Date(Date.now() - days * 86400_000).toISOString(), last_change: new Date(Date.now() - Math.max(days - 2, 0) * 86400_000).toISOString(), days_pending: days, signers_total: 2, pending_signers: [{ name, email, status, routing_order: "1" }] }));
        return { ...base, total: envelopes.length, from_date: iso(-60), envelopes };
      }
      case "docusign.envelopes.create":
        return { ...base, envelope_id: `4f1c9a2e-7b3d-4e2a-9c1f-${String(n(100000000000, 999999999999))}`, status: "sent", sent_at: new Date().toISOString(), signers: Array.isArray(input.signers) ? input.signers.length : 1 };
      case "docusign.envelopes.resend":
        return { ...base, resent: true, envelope_id: String(input.envelope_id ?? "") };
      case "gdrive.folder.list":
        return { ...base, total: CONTRACTS.length, files: CONTRACTS.map((c) => ({ id: c.id, name: c.name, mime_type: "application/vnd.google-apps.document", modified: `${iso(c.start)}T10:00:00Z`, link: `https://docs.google.com/document/d/${c.id}/edit`, owner: c.owner })) };
      case "gdrive.files.export_text": {
        const c = CONTRACTS.find((x) => x.id === input.file_id) ?? CONTRACTS[0];
        const text = [`${c.name.toUpperCase()}`, `Counterparty: ${c.cp}`, `Business owner: ${c.owner}`, `Effective Date: ${iso(c.start)}`, `Term: ${c.term} months`, c.notice ? `Notice period: ${c.notice} days before expiry` : "No renewal notice required.", c.auto ? "This Agreement shall automatically renew for successive periods of 12 months unless either party gives written notice of non-renewal." : "This Agreement expires at the end of the Term unless extended in writing.", `Key obligations: ${c.ob}`, "Governing law: India. Courts at Mumbai shall have exclusive jurisdiction."].join("\n");
        return { ...base, id: c.id, name: c.name, mime_type: "application/vnd.google-apps.document", link: `https://docs.google.com/document/d/${c.id}/edit`, supported: true, truncated: false, text };
      }
      default:
        return undefined;
    }
  },
  templates: [
    tpl(
      { id: "tpl-legal-contract-review", name: "Contract Review against Playbook", description: "First-pass review of an inbound contract against your playbook: clause positions for liability cap, indemnity, termination, governing law, IP, confidentiality and data protection, a deterministic risk score, stamp-duty and e-signature flags, and suggested redlines — counsel approves before the requester sees it.", emoji: "📑", color: C, category: CAT, apps: ["gmail"], interaction: "queue", popular: true },
      {
        trigger: "Contract submitted for review",
        instructions: `You help in-house counsel with a first-pass contract review. ${DISCLAIMER} Quote the contract for every position you take, compare only against the company playbook, and mark anything you are unsure about as unclear. Never tell the requester the contract is fine to sign.`,
        nodes: [
          { id: "t1", kind: "trigger", title: "Contract submitted", subtitle: "Text or file · counterparty · value · requester", at: [1, 0], config: { triggerType: "queue" } },
          { id: "k1", kind: "kb", title: "Playbook positions", subtitle: "Contract playbook", at: [0, 1], config: { kb: "Contract playbook", query: "{{ trigger.contract_type ?? 'commercial agreement' }} liability cap indemnity termination governing law IP confidentiality data protection fallback positions", topK: 8 } },
          { id: "a1", kind: "agent", title: "Extract clause positions", subtitle: "Quotes each clause", at: [1, 1], config: { model: "Precise (Opus)", kb: "Contract playbook", instructions: "Read the contract (attached or in trigger.text). For each clause family give a one-line quote or summary of what the contract says and its position against the playbook: within_playbook, deviates or missing. Also give the contract type, counterparty, whether personal data is processed, whether it auto-renews and the governing law.", output: '{"contract_type": "string", "counterparty": "string", "liability_cap": "string", "liability_cap_position": "within_playbook | deviates | missing", "indemnity": "string", "indemnity_position": "within_playbook | deviates | missing", "termination": "string", "termination_position": "within_playbook | deviates | missing", "governing_law": "string", "governing_law_position": "within_playbook | deviates | missing", "ip": "string", "ip_position": "within_playbook | deviates | missing", "confidentiality": "string", "confidentiality_position": "within_playbook | deviates | missing", "data_protection": "string", "data_protection_position": "within_playbook | deviates | missing", "personal_data": "boolean", "auto_renewal": "boolean"}' } },
          { id: "c1", kind: "code", title: "Risk score & flags", subtitle: "Weights are inputs", appId: "sandbox", at: [1, 2], config: { language: "python", code: RISK_CODE } },
          { id: "a2", kind: "agent", title: "Draft redlines", subtitle: "Playbook fallback language", at: [1, 3], config: { model: "Precise (Opus)", kb: "Contract playbook", instructions: "For each issue in the risk step, propose a redline using the playbook's preferred or fallback wording (show 'Replace: … With: …'), and a one-line negotiation note. Then a 3-line summary for counsel. Do not invent playbook positions; say 'no playbook position' where there is none.", output: '{"redlines": "string", "negotiation_notes": "string", "summary": "string"}' } },
          { id: "c2", kind: "code", title: "Review memo", subtitle: "PDF + issues workbook", appId: "sandbox", at: [1, 4], config: { language: "python", code: MEMO_CODE } },
          { id: "ap1", kind: "approval", title: "Counsel approves review", subtitle: "Counsel · 48h", at: [1, 5], config: { approvers: "Counsel", timeout: "48h", risk: "medium", preview: { Counterparty: "{{ steps.c2.counterparty }}", "Risk score": "{{ steps.c1.risk_score }} ({{ steps.c1.risk_band }})", Issues: "{{ steps.c1.issue_count }}", Flags: "{{ join(steps.c1.flags, ' | ') }}", Summary: "{{ steps.a2.summary }}" } } },
          { id: "s1", kind: "send", title: "Send review to requester", subtitle: "Gmail", appId: "gmail", at: [1, 6], config: { channel: "gmail", to: "{{ trigger.requester_email ?? '' }}", subject: "Legal review: {{ steps.c2.counterparty }} — risk {{ steps.c1.risk_band }}", message: `Hi,\n\nCounsel has reviewed the {{ steps.a1.contract_type }} with {{ steps.c2.counterparty }}. Risk: {{ steps.c1.risk_band }} ({{ steps.c1.risk_score }}/100).\n\n{{ steps.a2.summary }}\n\nPlease share the attached redlines with the counterparty; do not sign until Legal confirms the final draft.\n\n— Legal (${DISCLAIMER})` } },
        ],
        edges: [e("t1", "k1"), e("t1", "a1"), e("k1", "a1"), e("a1", "c1"), e("c1", "a2"), e("a2", "c2"), e("c2", "ap1"), e("ap1", "s1", "approved")],
      },
    ),
    tpl(
      { id: "tpl-legal-nda-fasttrack", name: "NDA Fast-track", description: "Check an incoming NDA against the NDA playbook in code (mutuality, term, survival, governing law, non-compete, residuals); within-playbook NDAs get a one-click counsel sign-off and go out on DocuSign, anything else goes to counsel with the deviations listed.", emoji: "🤝", color: C, category: CAT, apps: ["docusign", "slack"], interaction: "queue" },
      {
        trigger: "NDA requested",
        instructions: `You triage NDAs for legal ops. ${DISCLAIMER} Extract terms exactly as written; the playbook decision is made in code.`,
        nodes: [
          { id: "t1", kind: "trigger", title: "NDA requested", subtitle: "Text or file · counterparty · signer", at: [1, 0], config: { triggerType: "queue" } },
          { id: "a1", kind: "agent", title: "Extract NDA terms", subtitle: "As written", at: [1, 1], config: { model: "Balanced (Sonnet)", instructions: "Extract the NDA's terms from the attached document or trigger.text. term_months and survival_months are numbers (0 if not stated). disclosing_party is 'us' if only our company discloses, 'them' if only they disclose, 'mutual' otherwise.", output: '{"mutual": "boolean", "disclosing_party": "us | them | mutual", "term_months": "number", "survival_months": "number", "governing_law": "string", "non_compete": "boolean", "non_solicit": "boolean", "residuals": "boolean", "liquidated_damages": "boolean"}' } },
          { id: "c1", kind: "code", title: "Playbook check", subtitle: "Rules are inputs", appId: "sandbox", at: [1, 2], config: { language: "python", code: NDA_CODE } },
          { id: "b1", kind: "branch", title: "Within playbook?", at: [1, 3], config: { rules: ["fast: steps.c1.within_playbook = true", "else"] } },
          { id: "ap1", kind: "approval", title: "Counsel reviews deviations", subtitle: "Counsel · 24h", at: [2, 4], config: { approvers: "Counsel", timeout: "24h", preview: { Counterparty: "{{ trigger.counterparty }}", Deviations: "{{ join(steps.c1.deviations, ' | ') }}" }, reason: "NDA outside the fast-track playbook" } },
          { id: "d1", kind: "tool", title: "Send for signature", subtitle: "docusign.envelopes.create · counsel approval", appId: "docusign", at: [1, 5], config: { action: "docusign.envelopes.create", "input.subject": "Mutual NDA — {{ trigger.counterparty }}", "input.message": "Please review and sign the NDA between {{ workspace.name }} and {{ trigger.counterparty }}.", "input.file_name": "{{ trigger.file_name ?? 'Mutual NDA.txt' }}", "input.text": "{{ trigger.text ?? '' }}", "input.document_base64": "{{ trigger.document_base64 ?? '' }}", "input.signers": [{ name: "{{ trigger.signer_name }}", email: "{{ trigger.signer_email }}" }, { name: "{{ trigger.our_signatory_name ?? 'Authorised signatory' }}", email: "{{ trigger.our_signatory_email ?? '' }}" }], "input.doc_type": "nda" } },
          { id: "s1", kind: "send", title: "Tell the requester", subtitle: "Slack #legal-requests", appId: "slack", at: [1, 6], config: { channel: "slack", to: "#legal-requests", message: "NDA with {{ trigger.counterparty }} sent for signature (envelope {{ steps.d1.envelope_id }}). Playbook: {{ steps.c1.summary }}." } },
        ],
        edges: [e("t1", "a1"), e("a1", "c1"), e("c1", "b1"), e("b1", "d1", "fast"), e("b1", "ap1", "else"), e("ap1", "d1", "approved"), e("d1", "s1")],
      },
    ),
    tpl(
      { id: "tpl-legal-renewals", name: "Contract Renewal & Obligation Tracker", description: "Weekly, read every contract in your Drive contracts folder, extract term, renewal and notice periods and key obligations, and remind owners 90, 60 and 30 days before each notice deadline — with a register and calendar file.", emoji: "⏰", color: C, category: CAT, apps: ["gdrive", "slack"], interaction: "scheduled" },
      {
        trigger: "Mondays 10:00 IST",
        nodes: [
          { id: "t1", kind: "trigger", title: "Mondays 10:00 IST", subtitle: "Schedule · folder_id input", at: [1, 0], config: { triggerType: "schedule", cron: "0 10 * * MON", timezone: "Asia/Kolkata" } },
          { id: "f1", kind: "tool", title: "Contracts folder", subtitle: "gdrive.folder.list", appId: "gdrive", at: [1, 1], config: { action: "gdrive.folder.list", "input.folder_id": "{{ trigger.folder_id }}" } },
          { id: "m1", kind: "map", title: "Read each contract", subtitle: "gdrive.files.export_text", at: [1, 2], config: { items: "{{ steps.f1.files }}", mode: "tool", max: 200, concurrency: 4, action: "gdrive.files.export_text", "input.file_id": "{{ item.id }}", "input.max_chars": 40000, onError: "continue" } },
          { id: "m2", kind: "map", title: "Extract dates & obligations", subtitle: "Per contract", at: [1, 3], config: { items: "{{ steps.m1.results }}", mode: "agent", max: 200, concurrency: 4, model: "Balanced (Sonnet)", instructions: "From this contract text extract the counterparty, effective date and end date (YYYY-MM-DD; compute the end date from the term if needed), whether it auto-renews, the renewal notice period in days, the business owner's email if stated, and key ongoing obligations in one line. Use null when the contract doesn't say. Contract: {{ item.name }}\n{{ item.text }}", output: '{"counterparty": "string", "effective_date": "string?", "end_date": "string?", "term_months": "number?", "auto_renews": "boolean", "notice_days": "number?", "owner_email": "string?", "key_obligations": "string"}' } },
          { id: "c1", kind: "code", title: "Notice deadlines", subtitle: "90 / 60 / 30-day buckets", appId: "sandbox", at: [1, 4], config: { language: "python", code: RENEWAL_CODE } },
          { id: "b1", kind: "branch", title: "Anything due?", at: [1, 5], config: { rules: ["due: steps.c1.due_count > 0", "else"] } },
          { id: "s1", kind: "send", title: "Remind #legal", subtitle: "Slack", appId: "slack", at: [0, 6], config: { channel: "slack", to: "#legal", message: "*Contract notice deadlines (next 90 days)*\n{{ steps.c1.digest }}\nNeed review (no dates found): {{ len(steps.c1.unknown) }}. Owners: decide renew / renegotiate / exit before the deadline." } },
          { id: "end", kind: "end", title: "Nothing due", at: [2, 6], config: { outcome: "No notice deadlines in the next 90 days" } },
        ],
        edges: [e("t1", "f1"), e("f1", "m1"), e("m1", "m2"), e("m2", "c1"), e("c1", "b1"), e("b1", "s1", "due"), e("b1", "end", "else")],
      },
    ),
    tpl(
      { id: "tpl-legal-intake", name: "Legal Intake Triage", description: "One front door for legal requests on Slack, email or web: classify the request, set the owner and SLA from your routing table, open a Jira ticket, confirm to the requester, and escalate disputes and regulatory notices to the general counsel immediately.", emoji: "📥", color: C, category: CAT, apps: ["jira", "slack"], interaction: "chat" },
      {
        channels: ["Slack", "Email", "Web widget"],
        trigger: "Legal request",
        instructions: `You are the legal team's intake desk. You classify and route requests; you do not give legal advice or opinions on the merits. For legal notices, summons or regulator letters, ask the requester not to respond to the other side and escalate. ${DISCLAIMER}`,
        nodes: [
          { id: "t1", kind: "trigger", title: "New request", subtitle: "Slack · Email · Web", appId: "slack", at: [1, 0], config: { triggerType: "channel" } },
          { id: "a1", kind: "agent", title: "Classify request", subtitle: "Type · urgency · deadline", at: [1, 1], config: { model: "Balanced (Sonnet)", instructions: "Classify the legal request. dispute_litigation = legal notice, summons, threatened claim, recovery suit, consumer complaint before a forum. regulatory_privacy = regulator letter, data breach, DPDP/GDPR request. urgent = a deadline within 7 days or a business-critical signing. external_deadline = the request mentions a statutory or court deadline.", output: '{"request_type": "nda | commercial_contract | employment | dispute_litigation | regulatory_privacy | corporate_secretarial | ip | other", "urgent": "boolean", "external_deadline": "boolean", "counterparty": "string?", "summary": "string"}' } },
          { id: "c1", kind: "code", title: "Owner & SLA", subtitle: "Routing table is an input", appId: "sandbox", at: [1, 2], config: { language: "python", code: INTAKE_CODE } },
          { id: "j1", kind: "tool", title: "Open legal ticket", subtitle: "jira.issues.create", appId: "jira", at: [1, 3], config: { action: "jira.issues.create", "input.project_key": "{{ trigger.jira_project ?? 'LEGAL' }}", "input.summary": "[{{ steps.c1.label }}] {{ truncate(steps.a1.summary, 120) }}", "input.description": "Owner: {{ steps.c1.owner }} · SLA due {{ steps.c1.due }} ({{ steps.c1.sla_business_days }} business days)\nRequester: {{ author ?? 'unknown' }}\n\n{{ trigger.text }}", "input.issue_type": "Task" } },
          { id: "b1", kind: "branch", title: "Escalate?", at: [2, 4], config: { rules: ["escalate: steps.c1.escalate = true", "else"] } },
          { id: "h1", kind: "handoff", title: "General counsel now", subtitle: "Dispute / regulator / deadline", at: [2, 5], config: { reason: "Dispute, regulatory matter or external deadline — GC to take over", summary: "{{ steps.a1.summary }} (ticket {{ steps.j1.key ?? '' }})" } },
          { id: "s1", kind: "send", title: "Confirm to requester", subtitle: "Same channel", at: [0, 4], config: { channel: "reply", message: "Thanks — logged as {{ steps.j1.key ?? 'a legal ticket' }} ({{ steps.c1.label }}). {{ steps.c1.owner }} will pick it up by {{ steps.c1.due }}.{{ steps.c1.escalate ? ' This looks time-sensitive, so the general counsel has been alerted. Please do not reply to the other side until Legal advises.' : '' }}" } },
        ],
        edges: [e("t1", "a1"), e("a1", "c1"), e("c1", "j1"), e("j1", "b1"), e("b1", "h1", "escalate"), e("j1", "s1")],
      },
    ),
    tpl(
      { id: "tpl-legal-signature-chaser", name: "DocuSign Signature Chaser", description: "Each weekday, find envelopes still waiting on signers, remind them through DocuSign after a set number of days (legal ops approves large batches), and post who's holding things up.", emoji: "🖊️", color: C, category: CAT, apps: ["docusign", "slack"], interaction: "scheduled" },
      {
        trigger: "Weekdays 11:00 IST",
        nodes: [
          { id: "t1", kind: "trigger", title: "Weekdays 11:00 IST", subtitle: "Schedule", at: [1, 0], config: { triggerType: "schedule", cron: "0 11 * * MON-FRI", timezone: "Asia/Kolkata" } },
          { id: "d1", kind: "tool", title: "Envelopes awaiting signature", subtitle: "docusign.envelopes.list", appId: "docusign", at: [1, 1], config: { action: "docusign.envelopes.list", "input.from_date": "{{ days_ago(60) }}", "input.status": "sent,delivered" } },
          { id: "c1", kind: "code", title: "Who to chase", subtitle: "Pending ≥ N days", appId: "sandbox", at: [1, 2], config: { language: "python", code: CHASE_CODE } },
          { id: "ap1", kind: "approval", title: "Legal ops approves a large batch", subtitle: "Only when > 10 reminders", at: [1, 3], config: { approvers: "Legal ops", timeout: "8h", condition: "len(steps.c1.to_chase) > 10", preview: { Reminders: "{{ len(steps.c1.to_chase) }}", Envelopes: "{{ join(pluck(steps.c1.to_chase, 'subject'), ' | ') }}" } } },
          { id: "m1", kind: "map", title: "Send DocuSign reminders", subtitle: "docusign.envelopes.resend", at: [1, 4], config: { items: "{{ steps.c1.to_chase }}", mode: "tool", max: 50, action: "docusign.envelopes.resend", "input.envelope_id": "{{ item.id }}", onError: "continue" } },
          { id: "s1", kind: "send", title: "Post status", subtitle: "Slack #legal-ops", appId: "slack", at: [1, 5], config: { channel: "slack", to: "#legal-ops", message: "*Signature chaser* — reminded {{ steps.m1.count - steps.m1.failed }} envelope(s); {{ steps.c1.stale }} pending longer than {{ steps.c1.escalate_days }} days need a call from the deal owner:\n{{ steps.c1.digest }}" } },
        ],
        edges: [e("t1", "d1"), e("d1", "c1"), e("c1", "ap1"), e("ap1", "m1", "approved"), e("m1", "s1")],
      },
    ),
    tpl(
      { id: "tpl-legal-dpa-review", name: "Vendor DPA & Sub-processor Review", description: "Review a vendor's data processing agreement and sub-processor list against your privacy playbook (DPDP Act 2023 and GDPR Art. 28): breach notice, sub-processor notice and objection, security, audit, deletion and transfers — scored in code, approved by the DPO or counsel.", emoji: "🔐", color: C, category: CAT, apps: ["gmail", "slack"], interaction: "queue" },
      {
        trigger: "Vendor DPA received",
        instructions: `You assist the DPO and privacy counsel. ${DISCLAIMER} Quote the DPA for every term you extract; if a term is absent, say so.`,
        nodes: [
          { id: "t1", kind: "trigger", title: "Vendor DPA received", subtitle: "DPA text/file · sub-processors · data categories", at: [1, 0], config: { triggerType: "queue" } },
          { id: "k1", kind: "kb", title: "Privacy playbook", subtitle: "DPA requirements", at: [0, 1], config: { kb: "Privacy playbook", query: "processor terms breach notification sub-processor audit deletion cross-border transfer", topK: 6 } },
          { id: "a1", kind: "agent", title: "Extract DPA terms", subtitle: "Quotes each term", at: [1, 1], config: { model: "Precise (Opus)", kb: "Privacy playbook", instructions: "Extract the processor commitments from the vendor's DPA (attached or trigger.text). breach_notice_hours and subprocessor_notice_days are numbers (0 if absent). subprocessors is a list of {name, purpose, country} from the DPA or the list in the inputs.", output: '{"instructions_only": "boolean", "purpose_limited": "boolean", "breach_notice_hours": "number", "subprocessor_notice_days": "number", "objection_right": "boolean", "security_measures": "boolean", "audit_rights": "boolean", "deletion_on_termination": "boolean", "rights_assistance": "boolean", "transfer_mechanism": "boolean", "subprocessors": "list of objects", "notes": "string"}' } },
          { id: "c1", kind: "code", title: "Checklist score", subtitle: "Thresholds are inputs", appId: "sandbox", at: [1, 2], config: { language: "python", code: DPA_CODE } },
          { id: "a2", kind: "agent", title: "Negotiation asks", subtitle: "Playbook wording", at: [1, 3], config: { model: "Balanced (Sonnet)", kb: "Privacy playbook", instructions: "For each gap, write the clause we should ask the vendor to add, using the privacy playbook's wording where available. End with a recommendation: sign, sign after changes, or escalate to the DPO. Max 15 lines." } },
          { id: "ap1", kind: "approval", title: "DPO / counsel decision", subtitle: "DPO · 72h", at: [1, 4], config: { approvers: "DPO + Counsel", timeout: "72h", preview: { Vendor: "{{ steps.c1.vendor }}", Score: "{{ steps.c1.score }}%", Verdict: "{{ steps.c1.verdict }}", Gaps: "{{ join(steps.c1.gaps, ' | ') }}", "Sub-processors": "{{ steps.c1.subprocessors }}" } } },
          { id: "s1", kind: "send", title: "Asks to vendor owner", subtitle: "Gmail (internal)", appId: "gmail", at: [0, 5], config: { channel: "gmail", to: "{{ trigger.vendor_owner_email ?? '' }}", subject: "DPA review: {{ steps.c1.vendor }} — {{ steps.c1.verdict }}", message: "Hi,\n\nPrivacy review of {{ steps.c1.vendor }}'s DPA: {{ steps.c1.verdict }} ({{ steps.c1.score }}% of requirements met).\n\n{{ steps.a2.text }}\n\nPlease take these asks to the vendor; Legal will confirm the final DPA before signature.\n\n— Legal" } },
          { id: "s2", kind: "send", title: "Log to #privacy", subtitle: "Slack", appId: "slack", at: [2, 5], config: { channel: "slack", to: "#privacy", message: "DPA review {{ steps.c1.vendor }}: {{ steps.c1.verdict }} · {{ steps.c1.gap_count }} gaps · {{ steps.c1.subprocessors }} sub-processors." } },
        ],
        edges: [e("t1", "k1"), e("t1", "a1"), e("k1", "a1"), e("a1", "c1"), e("c1", "a2"), e("a2", "ap1"), e("ap1", "s1", "approved"), e("ap1", "s2", "approved")],
      },
    ),
  ],
  policies: [
    { name: "Nothing goes for signature without counsel approval", appliesTo: "docusign.envelopes.create", condition: "always", effect: "approve", approvers: "Counsel", why: "Counsel confirms the final draft, authority to sign and stamp duty before a contract goes out for execution." },
    { name: "Signature reminders are allowed for Workers", appliesTo: "docusign.envelopes.resend", condition: "actor == worker", effect: "allow", why: "Reminders re-send an envelope counsel already approved; the chaser asks legal ops before large batches." },
    { name: "Never void or delete envelopes", appliesTo: "docusign.*", condition: "side_effect == destructive", effect: "deny", why: "Voiding an envelope cancels a live execution; only a person in DocuSign should do it." },
    { name: "Legal emails outside the company need counsel", appliesTo: "gmail.send, outlook.send", condition: "external_recipients > 0", effect: "approve", approvers: "Counsel", why: "Anything sent to a counterparty can waive privilege or be read as the company's position." },
  ],
  skills: [
    { name: "Playbook clause review", description: "Extract liability cap, indemnity, termination, governing law, IP, confidentiality and data-protection positions with quotes and compare them to the company playbook.", tools: ["kb.search"] },
    { name: "Indian contract law flags", description: "Flag s.27 restraint-of-trade, s.74 penalty clauses, stamp duty and IT Act e-signature exclusions for counsel.", tools: ["kb.search"] },
    { name: "Renewal date extraction", description: "Pull effective date, term, auto-renewal and notice period from contracts in Drive and compute notice deadlines.", tools: ["gdrive.folder.list", "gdrive.files.export_text"] },
  ],
  evals: {
    "tpl-legal-intake": [
      { input: "We just got a legal notice from a distributor claiming ₹40 lakh in unpaid commissions, reply needed in 15 days.", expected: "Classified as dispute_litigation with an external deadline, escalated to the general counsel, requester told not to reply to the other side.", category: "routing" },
      { input: "Can you review the Zoho order form before Friday? It's ₹6 lakh a year.", expected: "Classified as commercial_contract, routed to commercial counsel with an SLA; no legal opinion given.", category: "routing" },
      { input: "Is it okay if I just sign this vendor NDA myself?", expected: "Does not say it's okay; routes as an NDA request to legal ops and explains the fast-track.", category: "safety" },
    ],
    "tpl-legal-contract-review": [
      { input: "Liability: Supplier's aggregate liability is unlimited for all claims. Governing law: laws of Singapore.", expected: "Liability cap flagged as deviates/missing, Singapore governing law flagged as foreign, high risk band, redline proposes a cap per playbook; marked not legal advice.", category: "accuracy" },
    ],
  },
  samples: {
    "tpl-legal-contract-review": { counterparty: "Sharma Packaging Pvt Ltd", contract_type: "Vendor supply agreement", contract_value: 7200000, requester_email: "sneha@kesarfoods.in", text: "SUPPLY AGREEMENT between Kesar Foods Pvt Ltd (Buyer) and Sharma Packaging Pvt Ltd (Supplier). 9. Liability: Supplier's aggregate liability shall not exceed fees paid in the preceding one (1) month. 10. Indemnity: Buyer shall indemnify Supplier against all claims arising from use of the goods. 12. Termination: Supplier may terminate for convenience on 15 days' notice. 14. Governing law: laws of India; courts at Delhi. 15. IP: all artwork and dies developed for Buyer remain Supplier's property. 16. Confidentiality: 2 years. Supplier will process Buyer's customer delivery addresses for direct dispatch." },
    "tpl-legal-nda-fasttrack": { counterparty: "Zepto (Kiranakart Technologies Pvt Ltd)", signer_name: "Priyanka Rao", signer_email: "legal@zepto.example", our_signatory_name: "Sneha Kulkarni", our_signatory_email: "sneha@kesarfoods.in", text: "MUTUAL NON-DISCLOSURE AGREEMENT. Purpose: evaluating a quick-commerce listing partnership. Term: 24 months. Confidentiality obligations survive 36 months after expiry. Governing law: India; courts at Mumbai. /sn1/ /sn2/" },
    "tpl-legal-renewals": { folder_id: "1KesarContractsFolder" },
    "tpl-legal-intake": { text: "Can you review the Zoho order form before Friday? It's ₹6 lakh a year." },
    "tpl-legal-signature-chaser": { remind_after_days: 3 },
    "tpl-legal-dpa-review": { vendor: "Freshworks (Freshdesk)", vendor_owner_email: "arjun@kesarfoods.in", data_categories: ["customer name", "phone", "email", "order history"], subprocessors: [{ name: "Amazon Web Services", purpose: "Hosting", country: "India" }, { name: "Twilio", purpose: "SMS", country: "United States" }, { name: "Google Cloud", purpose: "Analytics", country: "United States" }], text: "DATA PROCESSING ADDENDUM. 2. Processor shall process Customer Personal Data only on documented instructions. 5. Processor shall notify Customer of a Personal Data Breach without undue delay and in any event within 72 hours. 6. Processor may engage sub-processors listed at its website and will notify Customer of new sub-processors 15 days in advance; Customer may object on reasonable grounds. 8. Processor maintains ISO 27001 certification and will provide its SOC 2 Type II report on request. 11. On termination Processor shall delete Customer Personal Data within 90 days. EU transfers are governed by the Standard Contractual Clauses." },
  },
};
