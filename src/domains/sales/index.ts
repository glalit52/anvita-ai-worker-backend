import { ConnectorError } from "../../connectors/types.js";
import { e, tpl } from "../../workflow/template-kit.js";
import type { DomainPack } from "../types.js";

/**
 * Sales & Revenue pack: AI Workers for CROs, sales leaders and RevOps on HubSpot, Google Calendar,
 * Stripe and Zendesk — inbound routing, meeting prep, post-call follow-up, a deal desk, renewal
 * risk and forecast hygiene. Complements the core Lead Research & Outreach and Weekly Pipeline
 * Review templates.
 *
 * Design rules: scoring and discount policy are deterministic code with editable weights and
 * bands; prospect email is drafted for the rep, never sent by the Worker; discounts above 20% need
 * the VP of Sales and above 35% are blocked; CRM records are never deleted.
 */

const str = (description: string) => ({ type: "string", description });
type Res = Record<string, any>;
const HS = "https://api.hubapi.com";
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v ? String(v).split(/[,;]/).map((s) => s.trim()).filter(Boolean) : []);
const domainOf = (email: unknown) => String(email ?? "").split("@")[1]?.toLowerCase() ?? "";
const cleanDomain = (v: unknown) => String(v ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
const num = (v: unknown) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));
const DAY = 86400_000;

// HubSpot default association type ids (v4 associations): note→deal 214, note→contact 202,
// note→company 190, line item→deal 20.
const NOTE_ASSOC: Record<string, number> = { deal_id: 214, contact_id: 202, company_id: 190 };
const COMPANY_PROPS = ["name", "domain", "industry", "numberofemployees", "annualrevenue", "city", "country", "lifecyclestage", "hubspot_owner_id", "notes_last_contacted", "num_associated_deals"];
const DEAL_PROPS = ["dealname", "amount", "dealstage", "closedate", "pipeline", "hubspot_owner_id", "hs_next_step", "notes_last_updated", "hs_lastmodifieddate", "createdate", "hs_deal_stage_probability", "hs_is_closed_won", "hs_is_closed", "amount_in_home_currency", "deal_currency_code"];

const deal = (d: { id: string; properties: Record<string, string | null> }) => ({
  id: d.id,
  name: d.properties.dealname ?? null,
  amount: num(d.properties.amount),
  currency: d.properties.deal_currency_code ?? null,
  amount_home: num(d.properties.amount_in_home_currency),
  stage: d.properties.dealstage ?? null,
  close_date: d.properties.closedate ?? null,
  owner_id: d.properties.hubspot_owner_id ?? null,
  next_step: d.properties.hs_next_step ?? null,
  last_activity: d.properties.notes_last_updated ?? null,
  modified: d.properties.hs_lastmodifieddate ?? null,
  created: d.properties.createdate ?? null,
  probability: num(d.properties.hs_deal_stage_probability),
  closed: d.properties.hs_is_closed === "true",
  won: d.properties.hs_is_closed_won === "true",
});

// Stripe amounts are in the smallest currency unit except for zero-decimal currencies.
const ZERO_DECIMAL = new Set(["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf"]);
const major = (amount: number, currency: string) => (ZERO_DECIMAL.has(currency.toLowerCase()) ? amount : amount / 100);
const PER_MONTH: Record<string, number> = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 };

/** Effective discount for policy: the higher of the blended discount and the largest line discount. */
function discountOf(lines: { quantity?: unknown; unit_price?: unknown; discount_pct?: unknown }[]) {
  let listTotal = 0;
  let net = 0;
  let maxLine = 0;
  for (const l of lines) {
    const gross = Number(l.quantity ?? 1) * Number(l.unit_price ?? 0);
    const d = Math.min(100, Math.max(0, Number(l.discount_pct ?? 0)));
    listTotal += gross;
    net += gross * (1 - d / 100);
    maxLine = Math.max(maxLine, d);
  }
  const blended = listTotal ? (1 - net / listTotal) * 100 : 0;
  return { list_total: Math.round(listTotal * 100) / 100, net_total: Math.round(net * 100) / 100, discount_pct: Math.round(Math.max(blended, maxLine) * 10) / 10 };
}

// ─── Code steps ────────────────────────────────────────────────────────────────

const LEAD_SCORE_CODE = String.raw`# ICP fit + BANT score with editable weights, then territory routing. Weights and ICP are inputs.
import re
trig = inputs.get("trigger") or {}
W = {"fit_size": 20, "fit_industry": 15, "fit_geo": 5, "budget": 15, "authority": 20, "need": 15, "timeline": 10}
W.update({k: float(v) for k, v in (trig.get("weights") or {}).items() if k in W})
total_w = sum(W.values()) or 1
industries = [s.lower() for s in (trig.get("icp_industries") or ["software", "information technology", "financial services", "manufacturing", "retail", "logistics", "healthcare", "pharmaceuticals"])]
min_emp, max_emp = (trig.get("icp_employees") or [50, 5000])[:2]
geos = [s.lower() for s in (trig.get("icp_countries") or ["india", "united states", "united kingdom", "singapore", "united arab emirates", "australia"])]
hot_at, warm_at = float(trig.get("hot_threshold") or 75), float(trig.get("warm_threshold") or 50)
LEVEL = {"high": 1.0, "medium": 0.6, "low": 0.2}
WHEN = {"now": 1.0, "quarter": 0.7, "later": 0.3}
SENIOR = r"\b(founder|co-?founder|ceo|cfo|coo|cto|cio|cro|chief|president|vp|vice president|head|director|partner|owner|managing director)\b"
MID = r"\b(manager|lead|principal|controller)\b"
contacts = (steps.get("h1") or {}).get("contacts") or []
apollo = (steps.get("m1") or {}).get("results") or []
research = (steps.get("m2") or {}).get("results") or []
routing = trig.get("routing") or []        # [{"region": "India", "segment": "enterprise", "owner_id": "…", "owner": "…"}]
pool = trig.get("round_robin") or []       # fallback owners, assigned in turn
ok = lambda xs, i: xs[i] if i < len(xs) and isinstance(xs[i], dict) and not xs[i].get("error") else {}

def match(text, words):
    t = str(text or "").lower()
    return None if not t else any(w in t for w in words)

out, rr = [], 0
for i, c in enumerate(contacts):
    a, r = ok(apollo, i), ok(research, i)
    org = a.get("company") or {}
    try:
        emp = int(org.get("employees") or r.get("employees_estimate") or 0)
    except Exception:
        emp = 0
    industry = org.get("industry") or r.get("industry") or ""
    country = a.get("country") or r.get("country") or ("India" if str(c.get("email", "")).endswith(".in") else "")
    title = a.get("title") or c.get("title") or ""
    ind, geo = match(industry, industries), match(country, geos)
    parts = {
        "fit_size": (1.0 if min_emp <= emp <= max_emp else 0.2) if emp else 0.3,
        "fit_industry": 0.3 if ind is None else (1.0 if ind else 0.0),
        "fit_geo": 0.3 if geo is None else (1.0 if geo else 0.0),
        "budget": LEVEL.get(str(r.get("budget_signal", "")).lower(), 0.4),
        "authority": 1.0 if re.search(SENIOR, title, re.I) else 0.6 if re.search(MID, title, re.I) else 0.2,
        "need": LEVEL.get(str(r.get("need_signal", "")).lower(), 0.4),
        "timeline": WHEN.get(str(r.get("timeline", "")).lower(), 0.4),
    }
    score = round(100 * sum(parts[k] * W[k] for k in W) / total_w)
    tier = "hot" if score >= hot_at else "warm" if score >= warm_at else "nurture"
    region = "India" if "india" in str(country).lower() else "International"
    segment = "enterprise" if emp >= 1000 else "mid-market" if emp >= 200 else "smb"
    owner = next((x for x in routing if x.get("region", region) == region and x.get("segment", segment) == segment), None)
    if not owner and pool and tier != "nurture":
        owner, rr = pool[rr % len(pool)], rr + 1
    weakest = sorted(parts, key=lambda k: parts[k] * W[k] - W[k])[:2]
    out.append({"contact_id": c.get("id"), "name": c.get("name"), "email": c.get("email"), "company": org.get("name") or c.get("company"), "title": title,
                "employees": emp or None, "industry": industry or None, "country": country or None, "score": score, "tier": tier,
                "region": region, "segment": segment, "owner_id": (owner or {}).get("owner_id"), "owner": (owner or {}).get("owner"),
                "why": r.get("summary") or "", "gaps": weakest})
out.sort(key=lambda x: -x["score"])
prop = trig.get("score_property")  # optional custom contact property, e.g. anvita_lead_score
updates = []
for x in out:
    if x["tier"] == "nurture" or not x["contact_id"]:
        continue
    props = {"hs_lead_status": "OPEN"}
    if x["owner_id"]:
        props["hubspot_owner_id"] = str(x["owner_id"])
    if prop:
        props[prop] = str(x["score"])
    updates.append({"contact_id": x["contact_id"], "properties": props})
import pandas as pd
files.csv("Lead scores.csv", pd.DataFrame(out).drop(columns=["gaps"]) if out else pd.DataFrame())
return {"scored": len(out), "hot": [x for x in out if x["tier"] == "hot"], "warm_count": sum(1 for x in out if x["tier"] == "warm"),
        "nurture_count": sum(1 for x in out if x["tier"] == "nurture"), "updates": updates, "outreach": [x for x in out if x["tier"] != "nurture"][:25], "weights": W}
`;

const DRAFTS_CODE = String.raw`# Pair each drafted email with its lead.
leads = (steps.get("c1") or {}).get("outreach") or []
emails = (steps.get("m4") or {}).get("results") or []
drafts = []
for lead, m in zip(leads, emails):
    if not isinstance(m, dict) or m.get("error") or not lead.get("email"):
        continue
    drafts.append({"to": lead["email"], "subject": str(m.get("subject") or f"Quick question, {lead.get('name') or ''}".strip()), "body": str(m.get("body") or "")})
return {"drafts": drafts, "count": len(drafts)}
`;

const JOIN_CODE = String.raw`# Attach CRM history to each external meeting.
meetings = (steps.get("g1") or {}).get("meetings") or []
crm = (steps.get("m1") or {}).get("results") or []
items = []
for i, m in enumerate(meetings):
    c = crm[i] if i < len(crm) and isinstance(crm[i], dict) and not crm[i].get("error") else {}
    deals = c.get("deals") or []
    items.append({**m, "crm_found": bool(c.get("found")), "company": c.get("company") or {"domain": (m.get("domains") or [""])[0]},
                  "open_deals": [d for d in deals if not d.get("closed")], "won_deals": [d for d in deals if d.get("won")],
                  "lost_deals": [d for d in deals if d.get("closed") and not d.get("won")]})
return {"items": items, "count": len(items)}
`;

const DIGEST_CODE = String.raw`# One Slack-ready brief per meeting.
items = (steps.get("c1") or {}).get("items") or []
briefs = (steps.get("m2") or {}).get("results") or []
parts = []
for m, b in zip(items, briefs):
    b = b if isinstance(b, dict) and not b.get("error") else {}
    who = ", ".join(f"{a.get('name') or a.get('email')}" for a in (m.get("external_attendees") or [])[:5])
    deals = "; ".join(f"{d.get('name')} ({d.get('stage')}, {d.get('amount') or '—'})" for d in (m.get("open_deals") or [])[:3]) or "none"
    parts.append("\n".join([
        f"*{m.get('title')}* — {str(m.get('start'))[:16].replace('T', ' ')}",
        f"With: {who}",
        f"Open deals: {deals}",
        f"→ {b.get('headline') or ''}",
        f"Company: {b.get('company_snapshot') or ''}",
        f"History: {b.get('relationship') or ''}",
        f"Ask: {b.get('questions') or ''}",
        f"Watch out: {b.get('risks') or ''}",
    ]))
return {"digest": ("\n\n".join(parts) if parts else "No external meetings in the window."), "count": len(parts)}
`;

const MEDDICC_CODE = String.raw`# MEDDICC completeness, gaps with discovery questions, and the CRM payloads.
import re, datetime
trig = inputs.get("trigger") or {}
d = steps.get("a1") or {}
ELEMENTS = [
    ("metrics", "Metrics", "What measurable outcome would make this a success, and how do you measure it today?"),
    ("economic_buyer", "Economic buyer", "Who signs off on budget for this, and when can we spend 20 minutes with them?"),
    ("decision_criteria", "Decision criteria", "What will you compare options on — and how is each weighted?"),
    ("decision_process", "Decision process", "Walk me through the steps from here to a signed contract — who's involved at each step?"),
    ("identify_pain", "Identified pain", "What happens if this isn't solved this quarter?"),
    ("champion", "Champion", "Who internally benefits most and will push for this when we're not in the room?"),
    ("competition", "Competition", "Who else are you evaluating, including doing nothing or building it in-house?"),
]
EMPTY = re.compile(r"^\s*$|unknown|not (?:discussed|mentioned|covered)|n/?a|none|tbd|unclear", re.I)
have, gaps = {}, []
for key, label, q in ELEMENTS:
    v = str(d.get(key) or "")
    if EMPTY.search(v):
        gaps.append({"element": label, "ask": q})
    else:
        have[label] = v
score = round(100 * len(have) / len(ELEMENTS))
next_step = str(d.get("next_steps") or "").strip()
nsd = str(d.get("next_step_date") or "")[:10]
issues = []
try:
    days = (datetime.date.fromisoformat(nsd) - datetime.date.today()).days
    if days < 0: issues.append("Next-step date is in the past")
    if days > 14: issues.append("Next step is more than 2 weeks out — tighten it")
except Exception:
    issues.append("No dated next step agreed")
    nsd = ""
note = "\n".join([
    f"Call summary ({datetime.date.today().isoformat()}, {trig.get('rep_name') or 'rep'}) — AI draft, rep-approved",
    str(d.get("summary") or ""),
    "", "MEDDICC:", *[f"- {k}: {v}" for k, v in have.items()],
    *[f"- {g['element']}: GAP" for g in gaps],
    "", f"Next step: {next_step} {('by ' + nsd) if nsd else ''}".strip(),
])
changes = [{"field": "hs_next_step", "from": "", "to": (f"{nsd}: " if nsd else "") + next_step[:240]}] if next_step else []
return {"meddicc_score": score, "gaps": gaps, "covered": list(have), "next_step_issues": issues, "note": note, "deal_changes": changes}
`;

const DEAL_DESK_CODE = String.raw`# Discount bands, margin floor and terms check (bands are inputs; defaults reflect a typical SaaS deal desk).
trig = inputs.get("trigger") or {}
mgr_from = float(trig.get("manager_band_pct") or 10)
vp_from = float(trig.get("vp_band_pct") or 20)
max_disc = float(trig.get("max_discount_pct") or 35)
floor = float(trig.get("min_margin_pct") or 60) / 100
lines = []
list_total = net_total = cost_total = 0.0
max_line = 0.0
for l in trig.get("lines") or []:
    qty = float(l.get("quantity") or 1)
    price = float(l.get("list_price") or l.get("unit_price") or 0)
    disc = min(100.0, max(0.0, float(l.get("discount_pct") or 0)))
    cost = float(l.get("unit_cost") or 0)
    gross, net = qty * price, qty * price * (1 - disc / 100)
    list_total += gross; net_total += net; cost_total += qty * cost; max_line = max(max_line, disc)
    lines.append({"name": l.get("name"), "quantity": qty, "unit_price": price, "discount_pct": disc, "net": round(net, 2)})
blended = (1 - net_total / list_total) * 100 if list_total else 0.0
eff = round(max(blended, max_line), 1)
margin = (net_total - cost_total) / net_total if net_total else 0.0
reasons, decision = [], "auto"
if eff > max_disc:
    decision = "denied"; reasons.append(f"Discount {eff}% exceeds the {max_disc:g}% maximum")
else:
    if eff > vp_from:
        decision = "vp"; reasons.append(f"Discount {eff}% is above {vp_from:g}% — VP Sales approves")
    elif eff > mgr_from:
        decision = "manager"; reasons.append(f"Discount {eff}% is in the {mgr_from:g}-{vp_from:g}% band — sales manager approves")
    if margin < floor:
        decision = "vp"; reasons.append(f"Gross margin {margin:.0%} is below the {floor:.0%} floor")
    terms = int(trig.get("payment_terms_days") or 30)
    if terms > 45:
        decision = "manager" if decision == "auto" else decision; reasons.append(f"Payment terms of {terms} days exceed 45")
    if int(trig.get("term_months") or 12) < 12 and eff > 15:
        decision = "manager" if decision == "auto" else decision; reasons.append("Discount above 15% on a term under 12 months")
# GST on domestic B2B supply of services: 18% default (CGST+SGST intra-state, IGST inter-state). Confirm SAC/rate with finance.
rate = float(trig.get("gst_rate_pct") or 18)
country = str(trig.get("customer_country") or "India").lower()
if country != "india":
    tax = {"type": "Export of services — zero-rated under LUT if conditions are met; confirm with finance", "amount": 0.0}
elif str(trig.get("customer_state") or "").strip().lower() == str(trig.get("seller_state") or "").strip().lower():
    tax = {"type": f"CGST {rate / 2:g}% + SGST {rate / 2:g}%", "amount": round(net_total * rate / 100, 2)}
else:
    tax = {"type": f"IGST {rate:g}%", "amount": round(net_total * rate / 100, 2)}
return {"decision": decision, "reasons": reasons, "discount_pct": eff, "blended_discount_pct": round(blended, 1), "max_line_discount_pct": max_line,
        "margin_pct": round(margin * 100, 1), "list_total": round(list_total, 2), "net_total": round(net_total, 2), "tax": tax,
        "grand_total": round(net_total + tax["amount"], 2), "lines": lines, "currency": trig.get("currency") or "INR"}
`;

const QUOTE_CODE = String.raw`# Customer quote PDF (pre-tax lines, tax, total, validity).
import datetime
trig = inputs.get("trigger") or {}
q = steps.get("c1") or {}
cur = q.get("currency") or "INR"
fmt = lambda v: f"{cur} {float(v):,.2f}"
today = datetime.date.today()
number = f"Q-{today.strftime('%Y%m%d')}-{trig.get('deal_id') or 'NEW'}"
rows = [{"Item": l["name"], "Qty": int(l["quantity"]) if float(l["quantity"]).is_integer() else l["quantity"], "List price": fmt(l["unit_price"]), "Discount": f"{l['discount_pct']:g}%", "Amount": fmt(l["net"])} for l in q.get("lines") or []]
md = "\n".join([
    f"# Quote {number}",
    f"Prepared for: {trig.get('customer') or ''}" + (f" (GSTIN {trig['customer_gstin']})" if trig.get("customer_gstin") else ""),
    f"Date: {today.isoformat()} · Valid until: {(today + datetime.timedelta(days=int(trig.get('validity_days') or 30))).isoformat()}",
    f"Term: {trig.get('term_months') or 12} months · Payment terms: {trig.get('payment_terms_days') or 30} days",
    "",
    f"Subtotal: {fmt(q.get('net_total') or 0)}",
    f"Tax ({q.get('tax', {}).get('type', '')}): {fmt(q.get('tax', {}).get('amount') or 0)}",
    f"Total: {fmt(q.get('grand_total') or 0)}",
    "",
    "Prices exclude any taxes not listed. This quote is subject to the master subscription agreement.",
])
files.pdf(f"{number}.pdf", md, title=f"Quote {number}", data=rows)
return {"quote_number": number, "total": q.get("grand_total")}
`;

const RENEWALS_CODE = String.raw`# Accounts to review: renewing inside the window, past due, or set to cancel.
trig = inputs.get("trigger") or {}
window = int(trig.get("window_days") or 90)
subs = (steps.get("st1") or {}).get("subscriptions") or []
pick = [s for s in subs if s.get("email") and (s.get("cancel_at_period_end") or s.get("status") in ("past_due", "unpaid") or (s.get("days_to_renewal") is not None and s["days_to_renewal"] <= window))]
pick.sort(key=lambda s: (s.get("days_to_renewal") if s.get("days_to_renewal") is not None else 9999))
return {"accounts": pick[:40], "count": len(pick), "window_days": window}
`;

const RISK_CODE = String.raw`# Churn-risk score per account (weights are inputs), prioritised by ARR at risk.
trig = inputs.get("trigger") or {}
W = {"cancel_scheduled": 40, "payment_issue": 25, "renewal_soon": 10, "per_ticket": 3, "ticket_cap": 15, "per_urgent_ticket": 5, "urgent_cap": 15, "usage_drop_30": 20, "usage_drop_15": 10}
W.update({k: float(v) for k, v in (trig.get("weights") or {}).items() if k in W})
accounts = (steps.get("c0") or {}).get("accounts") or []
tickets = (steps.get("m1") or {}).get("results") or []
usage_rows = (steps.get("u1") or {}).get("rows") or []
usage = {}
for r in usage_rows:  # usage sheet: email | previous 30d | last 30d
    try:
        usage[str(r[0]).lower()] = (float(r[1]), float(r[2]))
    except Exception:
        pass
out = []
for i, a in enumerate(accounts):
    t = tickets[i] if i < len(tickets) and isinstance(tickets[i], dict) and not tickets[i].get("error") else {}
    tl = t.get("tickets") or []
    n = int(t.get("count") if t.get("count") is not None else len(tl))
    urgent = sum(1 for x in tl if str(x.get("priority")) in ("urgent", "high"))
    score, why = 0.0, []
    if a.get("cancel_at_period_end"):
        score += W["cancel_scheduled"]; why.append("cancellation scheduled")
    if a.get("status") in ("past_due", "unpaid"):
        score += W["payment_issue"]; why.append(f"payment {a['status'].replace('_', ' ')}")
    if a.get("days_to_renewal") is not None and a["days_to_renewal"] <= 30:
        score += W["renewal_soon"]; why.append(f"renews in {a['days_to_renewal']} days")
    if n:
        score += min(W["ticket_cap"], n * W["per_ticket"]); why.append(f"{n} tickets in 90 days")
    if urgent:
        score += min(W["urgent_cap"], urgent * W["per_urgent_ticket"]); why.append(f"{urgent} high/urgent")
    u = usage.get(str(a.get("email", "")).lower())
    drop = None
    if u and u[0] > 0:
        drop = round((u[0] - u[1]) / u[0] * 100)
        if drop >= 30:
            score += W["usage_drop_30"]; why.append(f"usage down {drop}%")
        elif drop >= 15:
            score += W["usage_drop_15"]; why.append(f"usage down {drop}%")
    score = min(100, round(score))
    tier = "high" if score >= 50 else "medium" if score >= 25 else "low"
    arr = round(float(a.get("mrr") or 0) * 12)
    action = ("Call the economic buyer this week and agree a save plan" if tier == "high" else "Book a value review / QBR before renewal" if tier == "medium" else "Standard renewal touch")
    out.append({**a, "risk": score, "tier": tier, "why": why, "usage_drop_pct": drop, "arr": arr,
                "task": f"[{tier.upper()}] {a.get('name') or a.get('email')} — {a.get('currency', '').upper()} {arr:,} ARR, renews {str(a.get('renews_on') or '')[:10]} · {', '.join(why) or 'no risk signals'} → {action}"})
out.sort(key=lambda x: (-x["risk"], -x["arr"]))
flagged = [x for x in out if x["tier"] != "low"]
by_cur = {}
for x in out:
    if x["tier"] == "high":
        by_cur[str(x.get("currency") or "").upper()] = by_cur.get(str(x.get("currency") or "").upper(), 0) + x["arr"]
return {"accounts": len(out), "high": sum(1 for x in out if x["tier"] == "high"), "medium": sum(1 for x in out if x["tier"] == "medium"),
        "arr_at_risk": by_cur, "arr_at_risk_text": " + ".join(f"{c} {v:,}" for c, v in by_cur.items()) or "none", "tasks": flagged[:25], "all": out}
`;

const HYGIENE_CODE = String.raw`# Forecast hygiene rules (thresholds are inputs) and one nudge per owner.
import datetime
trig = inputs.get("trigger") or {}
stalled = int(trig.get("stalled_days") or 14)
soon = int(trig.get("close_soon_days") or 30)
deals = (steps.get("h1") or {}).get("deals") or []
today = datetime.date.today()
def d(v):
    try:
        return datetime.date.fromisoformat(str(v)[:10])
    except Exception:
        return None
rows, owners = [], {}
for x in deals:
    flags = []
    close = d(x.get("close_date"))
    last = d(x.get("last_activity")) or d(x.get("modified"))
    if not close: flags.append("no close date")
    elif close < today: flags.append(f"close date passed ({close.isoformat()})")
    if not str(x.get("next_step") or "").strip(): flags.append("no next step")
    if last and (today - last).days > stalled: flags.append(f"no activity for {(today - last).days} days")
    if close and 0 <= (close - today).days <= soon and (x.get("probability") or 0) < 0.3: flags.append("closing soon at an early stage")
    if not x.get("amount"): flags.append("no amount")
    rows.append({**x, "flags": flags})
    if flags:
        o = owners.setdefault(x.get("owner") or "Unassigned", {"owner": x.get("owner") or "Unassigned", "email": x.get("owner_email"), "deals": []})
        o["deals"].append(f"• {x.get('name')} ({x.get('currency') or ''} {x.get('amount') or 0:,.0f}): {', '.join(flags)}")
clean = sum(1 for r in rows if not r["flags"])
amt = lambda r: float(r.get("amount_home") or r.get("amount") or 0)  # company currency when HubSpot multi-currency is on
total = sum(amt(r) for r in rows)
weighted = sum(amt(r) * float(r.get("probability") or 0) for r in rows)
at_risk = sum(amt(r) for r in rows if any(f.startswith(("close date passed", "no activity")) for f in r["flags"]))
nudges = [{"owner": o["owner"], "email": o["email"], "count": len(o["deals"]), "text": f"Hi {o['owner'].split(' ')[0]} — {len(o['deals'])} of your deal(s) need a quick update before Monday's forecast call:\n" + "\n".join(o["deals"][:10])} for o in owners.values()]
nudges.sort(key=lambda n: -n["count"])
return {"open_deals": len(rows), "clean_pct": round(100 * clean / len(rows)) if rows else 100, "pipeline": round(total), "weighted": round(weighted), "at_risk": round(at_risk),
        "nudges": nudges, "flag_counts": {k: sum(1 for r in rows for f in r["flags"] if f.startswith(k)) for k in ("close date passed", "no next step", "no activity", "closing soon", "no amount", "no close date")}}
`;

const BRAND = "#0F766E";

export const salesPack: DomainPack = {
  id: "sales",
  name: "Sales & Revenue",
  tagline: "Route leads, prep meetings, follow up, approve deals and protect renewals",
  description:
    "Inbound lead scoring and routing with editable ICP/BANT weights, daily meeting briefs from your calendar and CRM, post-call MEDDICC follow-ups, a deal desk with discount bands and quote PDFs, renewal and churn-risk radar from Stripe and Zendesk, and weekly forecast hygiene nudges.",
  emoji: "💼",
  color: BRAND,
  buyers: ["CRO", "VP / Head of Sales", "RevOps", "Founder", "Customer success lead"],
  frameworks: ["BANT and ICP fit scoring", "MEDDICC qualification", "Deal-desk discount governance", "DPDP Act 2023 / GDPR (prospect data)", "CAN-SPAM (outreach)", "Indian GST on services (quotes)"],
  guardrails: [
    "Prospect email is drafted in the rep's Gmail — Workers never send first-touch or follow-up email on their own.",
    "Discounts above 20% need the VP of Sales and anything above 35% is blocked by policy (discount_pct fact on every line-item write).",
    "Lead scores, discount bands, margin floors and churn weights are deterministic code with editable inputs — the AI explains, it doesn't decide.",
    "CRM updates from call notes wait for the rep to confirm them; CRM records are never deleted.",
    "Enrichment and research use business contact data only, minimum necessary (DPDP Act / GDPR legitimate interest); personal emails and phone numbers are not revealed.",
    "Quotes show GST as an estimate for finance to confirm (SAC code and place of supply); export of services is flagged, not assumed.",
  ],
  apps: [{ id: "apollo", name: "Apollo.io", category: "CRM & Sales", color: "#F6C543", glyph: "A", description: "B2B contact and company enrichment", provider: "native" }],
  connectors: [
    {
      appId: "apollo",
      apiKey: { fields: [{ key: "api_key", label: "API key", secret: true }], help: "Apollo → Settings → Integrations → API → create a key with access to People Enrichment. Each match uses Apollo credits; personal emails and phone numbers are never requested." },
      headers: (c) => ({ "x-api-key": c.fields?.api_key ?? "", "Cache-Control": "no-cache" }),
    },
  ],
  tools: [
    {
      name: "apollo_people_match",
      action: "apollo.people.match",
      appId: "apollo",
      label: (i: { email?: string; name?: string }) => `Enriched ${i.email ?? i.name ?? "a contact"} with Apollo`,
      description: "Enrich one business contact (by work email, LinkedIn URL, or name + company domain): title, seniority, location and company size/industry. Uses an Apollo credit; never reveals personal emails or phones.",
      properties: { email: str("Work email"), linkedin_url: str("LinkedIn profile URL"), name: str("Full name"), domain: str("Company domain"), organization_name: str("Company name") },
      summary: (o) => (o.found ? `${o.title ?? "Contact"} at ${o.company?.name ?? "?"}` : "No match"),
    },
    {
      name: "hubspot_company_lookup",
      action: "hubspot.companies.lookup",
      appId: "hubspot",
      label: (i: { domain?: string; name?: string }) => `Looked up ${i.domain ?? i.name ?? "a company"} in HubSpot`,
      description: "Find a HubSpot company by domain (or name) with its deals — open, won and lost — for account history. Needs the crm.objects.companies.read and deals.read scopes.",
      properties: { domain: str("Company domain, e.g. tatasteel.com"), name: str("Company name (if no domain)") },
      summary: (o) => (o.found ? `${o.company?.name} · ${o.deals?.length ?? 0} deals` : "Not in CRM"),
    },
    {
      name: "hubspot_deals_open",
      action: "hubspot.deals.open",
      appId: "hubspot",
      label: "Listed open HubSpot deals",
      description: "All open deals (up to 100, soonest close first) with owner name/email, close date, next step, last activity and stage probability — for forecast hygiene.",
      properties: { owner_id: str("Only this owner's deals (optional)") },
      summary: (o) => `${o.total ?? 0} open deals`,
    },
    {
      name: "hubspot_note_create",
      action: "hubspot.notes.create",
      appId: "hubspot",
      sideEffect: "write",
      label: "Logged a note in HubSpot",
      description: "Log a note (e.g. call summary) on a HubSpot deal, contact and/or company.",
      properties: { body: str("Note text"), deal_id: str("Deal id"), contact_id: str("Contact id"), company_id: str("Company id") },
      required: ["body"],
      summary: (o) => `Note ${o.id ?? ""}`,
    },
    {
      name: "hubspot_line_items_create",
      action: "hubspot.line_items.create",
      appId: "hubspot",
      sideEffect: "write",
      label: (i: { deal_name?: string; deal_id: string }) => `Added priced line items to ${i.deal_name ?? `deal ${i.deal_id}`}`,
      description: "Add priced line items (with discount %) to a HubSpot deal. The effective discount (higher of blended and largest line discount) is checked by policy: above 20% needs VP Sales, above 35% is blocked.",
      properties: { deal_id: str("Deal id"), deal_name: str("Deal name (for display)"), lines: { type: "array", items: { type: "object", properties: { name: { type: "string" }, quantity: { type: "number" }, unit_price: { type: "number" }, discount_pct: { type: "number" } }, required: ["name", "unit_price"] } } },
      required: ["deal_id", "lines"],
      facts: (i: { lines?: { quantity?: number; unit_price?: number; discount_pct?: number }[] }) => {
        const d = discountOf(i.lines ?? []);
        return { discount_pct: d.discount_pct, amount: d.net_total };
      },
      approval: (i: { deal_id: string; deal_name?: string; lines?: { name: string; quantity?: number; unit_price?: number; discount_pct?: number }[] }) => {
        const d = discountOf(i.lines ?? []);
        return { title: `Approve ${d.discount_pct}% discount on ${i.deal_name ?? `deal ${i.deal_id}`}`, risk: d.discount_pct > 20 ? "high" : "medium", preview: { kind: "fields", record: `Deal · ${i.deal_name ?? i.deal_id}`, changes: [{ field: "List total", from: "", to: d.list_total.toLocaleString("en-IN") }, { field: "Net total", from: "", to: d.net_total.toLocaleString("en-IN") }, { field: "Effective discount", from: "", to: `${d.discount_pct}%` }, ...(i.lines ?? []).slice(0, 6).map((l) => ({ field: l.name, from: `${l.quantity ?? 1} × ${l.unit_price ?? 0}`, to: `−${l.discount_pct ?? 0}%` }))] } };
      },
      summary: (o) => `${o.created ?? 0} line items · ${o.discount_pct ?? 0}% off`,
    },
    {
      name: "gcal_events_external",
      action: "gcal.events.external",
      appId: "gcal",
      label: "Found meetings with external attendees",
      description: "Upcoming calendar events in the next N hours (default 24) that include people outside your company, with their emails and domains. Internal domains default to your own; add more with internal_domains.",
      properties: { hours: { type: "number", description: "Look-ahead window in hours (1-168)" }, internal_domains: str("Extra internal domains, comma-separated") },
      summary: (o) => `${o.total ?? 0} external meetings`,
    },
    {
      name: "stripe_subscriptions_list",
      action: "stripe.subscriptions.list",
      appId: "stripe",
      label: "Listed Stripe subscriptions",
      description: "Live subscriptions (active, trialing, past_due, unpaid) with customer, MRR in major currency units, next renewal date, days to renewal and whether cancellation is scheduled. First 100 only.",
      properties: { renewing_within_days: { type: "number", description: "Only subscriptions renewing within N days (optional)" } },
      summary: (o) => `${o.total ?? 0} subscriptions`,
    },
  ],
  drivers: {
    "apollo.people.match": async (i, { call }) => {
      const q = new URLSearchParams({ reveal_personal_emails: "false" });
      for (const k of ["email", "linkedin_url", "name", "domain", "organization_name"]) if (i[k]) q.set(k, String(i[k]));
      if (!i.email && !i.linkedin_url && !(i.name && (i.domain || i.organization_name))) throw new ConnectorError("Give a work email, a LinkedIn URL, or a name plus company domain");
      const r = await call<{ person?: Res | null }>(`https://api.apollo.io/api/v1/people/match?${q}`, { method: "POST" });
      const p = r.person;
      if (!p) return { found: false };
      const o = p.organization ?? {};
      return {
        found: true,
        name: p.name ?? null,
        title: p.title ?? null,
        seniority: p.seniority ?? null,
        departments: p.departments ?? [],
        linkedin_url: p.linkedin_url ?? null,
        city: p.city ?? null,
        country: p.country ?? null,
        company: { name: o.name ?? null, domain: o.primary_domain ?? cleanDomain(o.website_url) ?? null, industry: o.industry ?? null, employees: num(o.estimated_num_employees), annual_revenue: num(o.annual_revenue), founded_year: num(o.founded_year), country: o.country ?? null },
      };
    },
    "hubspot.companies.lookup": async (i, { call }) => {
      const domain = cleanDomain(i.domain);
      if (!domain && !i.name) throw new ConnectorError("Give a company domain or name");
      const s = await call<{ results: { id: string; properties: Record<string, string | null> }[] }>(`${HS}/crm/v3/objects/companies/search`, {
        body: { ...(domain ? { filterGroups: [{ filters: [{ propertyName: "domain", operator: "EQ", value: domain }] }] } : { query: String(i.name) }), properties: COMPANY_PROPS, limit: 1 },
      });
      const c = s.results?.[0];
      if (!c) return { found: false, domain, company: null, deals: [] };
      const full = await call<{ associations?: { deals?: { results: { id: string }[] } } }>(`${HS}/crm/v3/objects/companies/${encodeURIComponent(c.id)}?associations=deals`);
      const dealIds = [...new Set((full.associations?.deals?.results ?? []).map((x) => String(x.id)))].slice(0, 50);
      const deals = dealIds.length ? ((await call<{ results: { id: string; properties: Record<string, string | null> }[] }>(`${HS}/crm/v3/objects/deals/batch/read`, { body: { properties: DEAL_PROPS, inputs: dealIds.map((id) => ({ id })) } })).results ?? []).map(deal) : [];
      const p = c.properties;
      return {
        found: true,
        company: { id: c.id, name: p.name, domain: p.domain, industry: p.industry, employees: num(p.numberofemployees), annual_revenue: num(p.annualrevenue), city: p.city, country: p.country, lifecycle_stage: p.lifecyclestage, owner_id: p.hubspot_owner_id, last_contacted: p.notes_last_contacted },
        deals,
        open_pipeline: deals.filter((d) => !d.closed).reduce((a, d) => a + (d.amount_home ?? d.amount ?? 0), 0),
        won_value: deals.filter((d) => d.won).reduce((a, d) => a + (d.amount_home ?? d.amount ?? 0), 0),
      };
    },
    "hubspot.deals.open": async (i, { call }) => {
      const filters = [{ propertyName: "hs_is_closed", operator: "EQ", value: "false" }, ...(i.owner_id ? [{ propertyName: "hubspot_owner_id", operator: "EQ", value: String(i.owner_id) }] : [])];
      const [s, owners] = await Promise.all([
        call<{ total: number; results: { id: string; properties: Record<string, string | null> }[] }>(`${HS}/crm/v3/objects/deals/search`, { body: { filterGroups: [{ filters }], properties: DEAL_PROPS, sorts: [{ propertyName: "closedate", direction: "ASCENDING" }], limit: 100 } }),
        // Owners need crm.objects.owners.read; without it deals still come back, just without names.
        call<{ results: { id: string; email?: string; firstName?: string; lastName?: string }[] }>(`${HS}/crm/v3/owners?limit=100`).catch(() => ({ results: [] })),
      ]);
      const byId = new Map(owners.results.map((o) => [String(o.id), o]));
      const deals = s.results.map(deal).map((d) => {
        const o = d.owner_id ? byId.get(String(d.owner_id)) : undefined;
        return { ...d, owner: o ? `${o.firstName ?? ""} ${o.lastName ?? ""}`.trim() || o.email : null, owner_email: o?.email ?? null };
      });
      return { total: s.total ?? deals.length, deals };
    },
    "hubspot.notes.create": async (i, { call }) => {
      if (!i.body) throw new ConnectorError("body is required");
      const associations = Object.entries(NOTE_ASSOC).filter(([k]) => i[k]).map(([k, typeId]) => ({ to: { id: String(i[k]) }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: typeId }] }));
      const r = await call<{ id: string }>(`${HS}/crm/v3/objects/notes`, { body: { properties: { hs_timestamp: new Date().toISOString(), hs_note_body: String(i.body).slice(0, 65000) }, associations } });
      return { id: r.id, associated: associations.length };
    },
    "hubspot.line_items.create": async (i, { call }) => {
      const lines = Array.isArray(i.lines) ? (i.lines as Res[]) : [];
      if (!i.deal_id || !lines.length) throw new ConnectorError("deal_id and at least one line are required");
      const created: string[] = [];
      for (const l of lines.slice(0, 50)) {
        const properties: Record<string, string> = { name: String(l.name ?? "Item"), quantity: String(Number(l.quantity ?? 1)), price: String(Number(l.unit_price ?? 0)) };
        if (Number(l.discount_pct)) properties.hs_discount_percentage = String(Math.min(100, Math.max(0, Number(l.discount_pct))));
        const r = await call<{ id: string }>(`${HS}/crm/v3/objects/line_items`, { body: { properties, associations: [{ to: { id: String(i.deal_id) }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 20 }] }] } });
        created.push(r.id);
      }
      return { created: created.length, ids: created, ...discountOf(lines) };
    },
    "gcal.events.external": async (i, { call }) => {
      const hours = Math.min(168, Math.max(1, Number(i.hours ?? 24) || 24));
      const now = new Date();
      const q = new URLSearchParams({ singleEvents: "true", orderBy: "startTime", maxResults: "100", timeMin: now.toISOString(), timeMax: new Date(now.getTime() + hours * 3600_000).toISOString() });
      const r = await call<{ items?: Res[] }>(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`);
      const internal = new Set(list(i.internal_domains).map(cleanDomain));
      for (const ev of r.items ?? []) for (const a of ev.attendees ?? []) if (a.self && a.email) internal.add(domainOf(a.email));
      for (const ev of r.items ?? []) if (ev.organizer?.self && ev.organizer.email) internal.add(domainOf(ev.organizer.email));
      const meetings = (r.items ?? [])
        .filter((ev) => ev.status !== "cancelled" && !(ev.attendees ?? []).some((a: Res) => a.self && a.responseStatus === "declined"))
        .map((ev) => {
          const external = (ev.attendees ?? []).filter((a: Res) => a.email && !a.resource && !internal.has(domainOf(a.email))).map((a: Res) => ({ email: a.email, name: a.displayName ?? null, domain: domainOf(a.email), response: a.responseStatus ?? null }));
          return { id: ev.id, title: ev.summary ?? "(no title)", start: ev.start?.dateTime ?? ev.start?.date ?? null, end: ev.end?.dateTime ?? ev.end?.date ?? null, meet_link: ev.hangoutLink ?? null, organizer: ev.organizer?.email ?? null, external_attendees: external, domains: [...new Set(external.map((a: Res) => a.domain))] };
        })
        .filter((m) => m.external_attendees.length > 0);
      return { total: meetings.length, hours, internal_domains: [...internal], meetings };
    },
    "stripe.subscriptions.list": async (i, { call }) => {
      const q = new URLSearchParams({ status: "all", limit: "100" });
      q.append("expand[]", "data.customer");
      const r = await call<{ data: Res[]; has_more?: boolean }>(`https://api.stripe.com/v1/subscriptions?${q}`);
      const now = Date.now();
      const subs = (r.data ?? [])
        .filter((s) => ["active", "trialing", "past_due", "unpaid"].includes(s.status))
        .map((s) => {
          const items: Res[] = s.items?.data ?? [];
          const currency = String(s.currency ?? items[0]?.price?.currency ?? "usd");
          const mrr = items.reduce((a, it) => {
            const p = it.price ?? {};
            const per = PER_MONTH[p.recurring?.interval ?? "month"] ?? 1;
            return a + (major(Number(p.unit_amount ?? 0), currency) * Number(it.quantity ?? 1) * per) / Number(p.recurring?.interval_count ?? 1);
          }, 0);
          // Newer API versions carry the billing period on subscription items.
          const periodEnd = Number(s.current_period_end ?? items[0]?.current_period_end ?? 0);
          const c = typeof s.customer === "object" && s.customer ? s.customer : { id: s.customer };
          return { id: s.id, customer_id: c.id ?? null, name: c.name ?? null, email: c.email ?? null, status: s.status, currency, mrr: Math.round(mrr * 100) / 100, renews_on: periodEnd ? new Date(periodEnd * 1000).toISOString() : null, days_to_renewal: periodEnd ? Math.ceil((periodEnd * 1000 - now) / DAY) : null, cancel_at_period_end: !!s.cancel_at_period_end, plan: items.map((it) => it.price?.nickname ?? it.price?.id).filter(Boolean).join(", ") || null };
        })
        .filter((s) => i.renewing_within_days == null || (s.days_to_renewal != null && s.days_to_renewal <= Number(i.renewing_within_days)));
      return { total: subs.length, has_more: !!r.has_more, subscriptions: subs };
    },
  },
  demo: (action, input, { n, base }) => {
    const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString();
    const date = (days: number) => iso(days).slice(0, 10);
    switch (action) {
      case "apollo.people.match": {
        const em = String(input.email ?? "");
        const d = domainOf(em) || "example.com";
        const india = d.endsWith(".in") || /tata|infosys|zoho|freshworks|razorpay|mahindra/.test(d);
        return { ...base, found: true, name: input.name ?? null, title: d.includes("razorpay") ? "VP Finance" : india ? "Head of Finance Operations" : "Director of FP&A", seniority: india ? "head" : "director", departments: ["finance"], linkedin_url: null, city: india ? "Bengaluru" : "Austin", country: india ? "India" : "United States", company: { name: d.split(".")[0].replace(/^\w/, (c) => c.toUpperCase()), domain: d, industry: india ? "financial services" : "information technology", employees: india ? n(300, 2500) : n(150, 900), annual_revenue: null, founded_year: n(1995, 2018), country: india ? "India" : "United States" } };
      }
      case "hubspot.companies.lookup": {
        const d = cleanDomain(input.domain) || "mahindralogistics.example";
        return { ...base, found: true, company: { id: `co_${n(1000, 9999)}`, name: d.split(".")[0].replace(/^\w/, (c) => c.toUpperCase()), domain: d, industry: "Logistics", employees: 4200, annual_revenue: 52_000_000, city: "Mumbai", country: "India", lifecycle_stage: "opportunity", owner_id: "51001", last_contacted: iso(-9) }, deals: [{ id: "d-7781", name: "AP automation — 3 entities", amount: 2_400_000, stage: "contractsent", close_date: date(18), owner_id: "51001", next_step: "Legal redlines back by Friday", last_activity: iso(-3), modified: iso(-2), created: iso(-60), probability: 0.8, closed: false, won: false }, { id: "d-6120", name: "Pilot — Pune plant", amount: 450_000, stage: "closedwon", close_date: date(-200), owner_id: "51001", next_step: null, last_activity: iso(-200), modified: iso(-190), created: iso(-260), probability: 1, closed: true, won: true }], open_pipeline: 2_400_000, won_value: 450_000 };
      }
      case "hubspot.deals.open":
        return { ...base, total: 6, deals: [
          { id: "d-9001", name: "Tata AutoComp — AP automation", amount: 3_600_000, stage: "decisionmakerboughtin", close_date: date(-6), owner_id: "51001", owner: "Priya Sharma", owner_email: "priya@ledgerly.example", next_step: "Send revised order form", last_activity: iso(-4), modified: iso(-4), created: iso(-75), probability: 0.6, closed: false, won: false },
          { id: "d-9002", name: "Freshmart Retail — GST reconciliation", amount: 1_200_000, stage: "presentationscheduled", close_date: date(12), owner_id: "51001", owner: "Priya Sharma", owner_email: "priya@ledgerly.example", next_step: null, last_activity: iso(-21), modified: iso(-21), created: iso(-40), probability: 0.2, closed: false, won: false },
          { id: "d-9003", name: "Northwind Health (US) — multi-entity close", amount: 85_000, currency: "USD", amount_home: 7_140_000, stage: "qualifiedtobuy", close_date: date(45), owner_id: "51002", owner: "Daniel Brooks", owner_email: "daniel@ledgerly.example", next_step: "Security review call 12 Dec", last_activity: iso(-2), modified: iso(-2), created: iso(-20), probability: 0.4, closed: false, won: false },
          { id: "d-9004", name: "Gulf Trading LLC (UAE) — AP + VAT", amount: 140_000, currency: "AED", amount_home: 3_200_000, stage: "appointmentscheduled", close_date: null, owner_id: "51002", owner: "Daniel Brooks", owner_email: "daniel@ledgerly.example", next_step: "", last_activity: iso(-30), modified: iso(-30), created: iso(-35), probability: 0.2, closed: false, won: false },
          { id: "d-9005", name: "Kaveri Pharma — vendor portal", amount: 2_100_000, stage: "contractsent", close_date: date(9), owner_id: "51003", owner: "Arjun Nair", owner_email: "arjun@ledgerly.example", next_step: "CFO signature expected 15 Dec", last_activity: iso(-1), modified: iso(-1), created: iso(-90), probability: 0.8, closed: false, won: false },
          { id: "d-9006", name: "Bluefin Logistics (SG) — expansion", amount: null, stage: "qualifiedtobuy", close_date: date(-20), owner_id: "51003", owner: "Arjun Nair", owner_email: "arjun@ledgerly.example", next_step: "Follow up", last_activity: iso(-40), modified: iso(-40), created: iso(-100), probability: 0.4, closed: false, won: false },
        ] };
      case "hubspot.notes.create":
        return { ...base, id: `note_${n(10000, 99999)}`, associated: ["deal_id", "contact_id", "company_id"].filter((k) => input[k]).length };
      case "hubspot.line_items.create": {
        const lines = Array.isArray(input.lines) ? (input.lines as Res[]) : [];
        return { ...base, created: lines.length, ids: lines.map((_, k) => `li_${n(1000, 9999)}${k}`), ...discountOf(lines) };
      }
      case "gcal.events.external":
        return { ...base, total: 3, hours: Number(input.hours ?? 24), internal_domains: ["ledgerly.example"], meetings: [
          { id: "ev1", title: "Ledgerly x Mahindra Logistics — commercial review", start: iso(0.1), end: iso(0.14), meet_link: "https://meet.google.com/abc-defg-hij", organizer: "priya@ledgerly.example", external_attendees: [{ email: "r.kulkarni@mahindralogistics.example", name: "Rohan Kulkarni", domain: "mahindralogistics.example", response: "accepted" }, { email: "cfo.office@mahindralogistics.example", name: "Anita Desai", domain: "mahindralogistics.example", response: "needsAction" }], domains: ["mahindralogistics.example"] },
          { id: "ev2", title: "Discovery: Northwind Health finance ops", start: iso(0.3), end: iso(0.33), meet_link: "https://meet.google.com/klm-nopq-rst", organizer: "daniel@ledgerly.example", external_attendees: [{ email: "sarah.chen@northwindhealth.example", name: "Sarah Chen", domain: "northwindhealth.example", response: "accepted" }], domains: ["northwindhealth.example"] },
          { id: "ev3", title: "Razorpay — integration deep-dive", start: iso(0.6), end: iso(0.64), meet_link: null, organizer: "arjun@ledgerly.example", external_attendees: [{ email: "vikram@razorpay.example", name: "Vikram Shah", domain: "razorpay.example", response: "tentative" }], domains: ["razorpay.example"] },
        ] };
      case "stripe.subscriptions.list":
        return { ...base, total: 6, has_more: false, subscriptions: [
          { id: "sub_1", customer_id: "cus_A1", name: "Kaveri Pharma Ltd", email: "finance@kaveripharma.example", status: "active", currency: "inr", mrr: 185000, renews_on: iso(21), days_to_renewal: 21, cancel_at_period_end: true, plan: "Enterprise (annual)" },
          { id: "sub_2", customer_id: "cus_A2", name: "Bluefin Logistics Pte Ltd", email: "ap@bluefin.example", status: "past_due", currency: "usd", mrr: 2400, renews_on: iso(12), days_to_renewal: 12, cancel_at_period_end: false, plan: "Growth (monthly)" },
          { id: "sub_3", customer_id: "cus_A3", name: "Freshmart Retail Pvt Ltd", email: "it@freshmart.example", status: "active", currency: "inr", mrr: 64000, renews_on: iso(48), days_to_renewal: 48, cancel_at_period_end: false, plan: "Growth (annual)" },
          { id: "sub_4", customer_id: "cus_A4", name: "Northwind Health Inc", email: "ops@northwindhealth.example", status: "active", currency: "usd", mrr: 5200, renews_on: iso(75), days_to_renewal: 75, cancel_at_period_end: false, plan: "Enterprise (annual)" },
          { id: "sub_5", customer_id: "cus_A5", name: "Gulf Trading LLC", email: "accounts@gulftrading.example", status: "trialing", currency: "usd", mrr: 900, renews_on: iso(6), days_to_renewal: 6, cancel_at_period_end: false, plan: "Starter (monthly)" },
          { id: "sub_6", customer_id: "cus_A6", name: "Tata AutoComp Systems", email: "procurement@tataautocomp.example", status: "active", currency: "inr", mrr: 310000, renews_on: iso(200), days_to_renewal: 200, cancel_at_period_end: false, plan: "Enterprise (annual)" },
        ] };
      default:
        return undefined;
    }
  },
  templates: [
    tpl(
      { id: "tpl-sales-lead-routing", name: "Inbound Lead Qualification & Routing", description: "Enrich and research new HubSpot leads, score ICP fit + BANT with your weights, assign owners by territory, draft the first email and alert the owner within minutes.", emoji: "🧲", color: BRAND, category: "Sales & Revenue", apps: ["hubspot", "apollo", "web", "gmail", "slack"], interaction: "scheduled", popular: true },
      {
        trigger: "Every 30 min, business hours",
        channels: ["Slack"],
        instructions: "You qualify inbound B2B leads. Base every judgment on what the lead, Apollo or the company website actually says; when something is unknown, say unknown rather than guessing.",
        nodes: [
          { id: "t1", kind: "trigger", title: "Every 30 min, business hours", subtitle: "Schedule · IST", at: [1, 0], config: { triggerType: "schedule", cron: "*/30 9-19 * * MON-FRI", timezone: "Asia/Kolkata" } },
          { id: "h1", kind: "tool", title: "New inbound contacts", subtitle: "hubspot.contacts.search", appId: "hubspot", at: [1, 1], config: { action: "hubspot.contacts.search", range: "{{ trigger.range ?? 'last_1d' }}", limit: 50 } },
          { id: "m1", kind: "map", title: "Enrich with Apollo", subtitle: "apollo.people.match", at: [0, 2], config: { items: "{{ steps.h1.contacts }}", mode: "tool", max: 50, concurrency: 4, action: "apollo.people.match", "input.email": "{{ item.email }}", onError: "continue" } },
          { id: "m2", kind: "map", title: "Research the company", subtitle: "Website · need & timing signals", at: [2, 2], config: { items: "{{ steps.h1.contacts }}", mode: "agent", concurrency: 3, max: 50, tools: ["web"], model: "Fast (Haiku)", instructions: "Research {{ item.company }} ({{ item.website ?? email_domain(item.email) }}) for {{ item.name }}, {{ item.title }}. Read their website (web_fetch) and the form message if any. Report what is actually stated; use unknown when you can't tell.", output: '{"industry": "string?", "employees_estimate": "number?", "country": "string?", "need_signal": "high | medium | low", "budget_signal": "high | medium | low", "timeline": "now | quarter | later | unknown", "summary": "string"}' } },
          { id: "c1", kind: "code", title: "Score & route", subtitle: "ICP + BANT weights · territories", appId: "sandbox", at: [1, 3], config: { language: "python", code: LEAD_SCORE_CODE } },
          { id: "m3", kind: "map", title: "Update HubSpot", subtitle: "Lead status · owner", at: [0, 4], config: { items: "{{ steps.c1.updates }}", mode: "tool", max: 50, action: "hubspot.contacts.update", "input.contact_id": "{{ item.contact_id }}", "input.properties": "{{ item.properties }}", onError: "continue" } },
          { id: "m4", kind: "map", title: "Write first emails", subtitle: "Hot & warm leads", at: [2, 4], config: { items: "{{ steps.c1.outreach }}", mode: "agent", concurrency: 3, max: 25, model: "Balanced (Sonnet)", instructions: "Write a first reply to inbound lead {{ item.name }} ({{ item.title }}, {{ item.company }}) from {{ item.owner ?? 'the account executive' }}. They came to us — acknowledge what they asked about, reference one specific thing about their company from: {{ item.why }}. Under 110 words, one clear ask (a 20-minute call with two time options). No hype, no invented facts.", output: '{"subject": "string", "body": "string"}' } },
          { id: "c2", kind: "code", title: "Pair drafts with leads", appId: "sandbox", at: [2, 5], config: { language: "python", code: DRAFTS_CODE } },
          { id: "m5", kind: "map", title: "Save Gmail drafts", subtitle: "Rep reviews & sends", at: [2, 6], config: { items: "{{ steps.c2.drafts }}", mode: "tool", max: 25, action: "gmail.drafts.create", "input.to": ["{{ item.to }}"], "input.subject": "{{ item.subject }}", "input.body": "{{ item.body }}", onError: "continue" } },
          { id: "s1", kind: "send", title: "Alert #inbound-leads", subtitle: "Slack", appId: "slack", at: [1, 7], config: { channel: "slack", to: "{{ trigger.slack_channel ?? '#inbound-leads' }}", message: "🧲 {{ steps.c1.scored }} new leads · 🔥 {{ len(steps.c1.hot) }} hot · {{ steps.c1.warm_count }} warm · {{ steps.c1.nurture_count }} nurture\n{{ join(pluck(steps.c1.hot, 'name'), ', ') }}\nOwners assigned in HubSpot; first-reply drafts are in Gmail — aim to respond to hot leads within the hour." } },
        ],
        edges: [e("t1", "h1"), e("h1", "m1"), e("h1", "m2"), e("m1", "c1"), e("m2", "c1"), e("c1", "m3"), e("c1", "m4"), e("m4", "c2"), e("c2", "m5"), e("m3", "s1"), e("m5", "s1")],
      },
    ),
    tpl(
      { id: "tpl-sales-meeting-prep", name: "Meeting Prep Brief", description: "Every morning, find today's meetings with external attendees, pull CRM history and the company's site, and post a one-screen brief per meeting.", emoji: "🗂️", color: BRAND, category: "Sales & Revenue", apps: ["gcal", "hubspot", "web", "slack"], interaction: "scheduled" },
      {
        trigger: "Weekdays 07:30 IST",
        channels: ["Slack"],
        nodes: [
          { id: "t1", kind: "trigger", title: "Weekdays 07:30 IST", subtitle: "Schedule", at: [1, 0], config: { triggerType: "schedule", cron: "30 7 * * MON-FRI", timezone: "Asia/Kolkata" } },
          { id: "g1", kind: "tool", title: "External meetings, next 24h", subtitle: "gcal.events.external", appId: "gcal", at: [1, 1], config: { action: "gcal.events.external", "input.hours": "{{ trigger.hours ?? 24 }}", "input.internal_domains": "{{ join(trigger.internal_domains ?? [], ',') }}" } },
          { id: "b1", kind: "branch", title: "Any meetings?", at: [1, 2], config: { rules: ["yes: steps.g1.total > 0", "else"] } },
          { id: "m1", kind: "map", title: "CRM history", subtitle: "hubspot.companies.lookup", at: [1, 3], config: { items: "{{ steps.g1.meetings }}", mode: "tool", max: 20, action: "hubspot.companies.lookup", "input.domain": "{{ first(item.domains) }}", onError: "continue" } },
          { id: "c1", kind: "code", title: "Join meetings + CRM", appId: "sandbox", at: [1, 4], config: { language: "python", code: JOIN_CODE } },
          { id: "m2", kind: "map", title: "Write each brief", subtitle: "Company site · deals · people", at: [1, 5], config: { items: "{{ steps.c1.items }}", mode: "agent", concurrency: 3, max: 20, tools: ["web"], model: "Balanced (Sonnet)", instructions: "Prepare a brief for “{{ item.title }}” with {{ join(pluck(item.external_attendees, 'email'), ', ') }}. Use the CRM data in the item (open/won/lost deals, last contacted) and read the company's website (https://{{ first(item.domains) }}) for what they do and any recent news on it. Be concise and factual; if the CRM has nothing, say it's a new relationship.", output: '{"headline": "string", "company_snapshot": "string", "relationship": "string", "likely_agenda": "string", "questions": "string", "risks": "string"}' } },
          { id: "c2", kind: "code", title: "Format briefs", appId: "sandbox", at: [1, 6], config: { language: "python", code: DIGEST_CODE } },
          { id: "s1", kind: "send", title: "Post briefs", subtitle: "Slack", appId: "slack", at: [1, 7], config: { channel: "slack", to: "{{ trigger.slack_channel ?? '#sales-prep' }}", message: "🗂️ *Today's external meetings ({{ steps.c2.count }})*\n\n{{ steps.c2.digest }}" } },
          { id: "end", kind: "end", title: "No external meetings", at: [2, 3], config: { outcome: "No external meetings in the next {{ steps.g1.hours }} hours" } },
        ],
        edges: [e("t1", "g1"), e("g1", "b1"), e("b1", "m1", "yes"), e("b1", "end", "else"), e("m1", "c1"), e("c1", "m2"), e("m2", "c2"), e("c2", "s1")],
      },
    ),
    tpl(
      { id: "tpl-sales-call-followup", name: "Post-call Follow-up & CRM Update", description: "Call notes or transcript → summary, MEDDICC gaps and next steps → rep confirms → note and next step in HubSpot, follow-up email drafted in Gmail.", emoji: "📞", color: BRAND, category: "Sales & Revenue", apps: ["hubspot", "gmail", "slack"], interaction: "queue", popular: true },
      {
        trigger: "Call notes received",
        instructions: "You are a sales manager's assistant. Use only what was said on the call. Never invent commitments, prices or dates; write unknown for any MEDDICC element that wasn't covered.",
        nodes: [
          { id: "t1", kind: "trigger", title: "Call notes received", subtitle: "Transcript · notes · deal", at: [1, 0], config: { triggerType: "queue" } },
          { id: "a1", kind: "agent", title: "Summarise & qualify", subtitle: "Summary · MEDDICC · next step", at: [1, 1], config: { model: "Precise (Opus)", instructions: "From the call transcript or notes in the inputs, write a crisp summary, extract each MEDDICC element (metrics, economic buyer, decision criteria, decision process, identified pain, champion, competition) — 'unknown' if not covered — the agreed next step with its date (YYYY-MM-DD) if one was set, and a follow-up email from the rep that recaps what we heard, confirms the next step and attaches nothing.", output: '{"summary": "string", "metrics": "string", "economic_buyer": "string", "decision_criteria": "string", "decision_process": "string", "identify_pain": "string", "champion": "string", "competition": "string", "next_steps": "string", "next_step_date": "string?", "email_subject": "string", "email_body": "string"}' } },
          { id: "c1", kind: "code", title: "MEDDICC score & gaps", subtitle: "Discovery questions · CRM payload", appId: "sandbox", at: [1, 2], config: { language: "python", code: MEDDICC_CODE } },
          { id: "ap1", kind: "approval", title: "Rep confirms", subtitle: "Deal owner · 24h", at: [1, 3], config: { approvers: "Deal owner", timeout: "24h", onTimeout: "reject", preview: { Summary: "{{ steps.a1.summary }}", "MEDDICC": "{{ steps.c1.meddicc_score }}% — gaps: {{ join(pluck(steps.c1.gaps, 'element'), ', ') }}", "Next step": "{{ steps.a1.next_steps }} ({{ steps.a1.next_step_date ?? 'no date' }})", "Email subject": "{{ steps.a1.email_subject }}" } } },
          { id: "h1", kind: "tool", title: "Log call note", subtitle: "hubspot.notes.create", appId: "hubspot", at: [0, 4], config: { action: "hubspot.notes.create", "input.body": "{{ steps.c1.note }}", "input.deal_id": "{{ trigger.deal_id ?? '' }}", "input.contact_id": "{{ trigger.contact_id ?? '' }}" } },
          { id: "h2", kind: "tool", title: "Set next step", subtitle: "hubspot.deals.update", appId: "hubspot", at: [1, 4], config: { action: "hubspot.deals.update", "input.deal_id": "{{ trigger.deal_id }}", "input.deal_name": "{{ trigger.deal_name ?? trigger.deal_id }}", "input.changes": "{{ steps.c1.deal_changes }}", onError: "continue" } },
          { id: "g1", kind: "tool", title: "Draft follow-up email", subtitle: "gmail.drafts.create · rep sends", appId: "gmail", at: [2, 4], config: { action: "gmail.drafts.create", "input.to": ["{{ trigger.contact_email }}"], "input.subject": "{{ steps.a1.email_subject }}", "input.body": "{{ steps.a1.email_body }}" } },
          { id: "s1", kind: "send", title: "Post to #deals", subtitle: "Slack", appId: "slack", at: [1, 5], config: { channel: "slack", to: "{{ trigger.slack_channel ?? '#deals' }}", message: "📞 {{ trigger.deal_name ?? 'Call' }} — MEDDICC {{ steps.c1.meddicc_score }}%. Gaps: {{ join(pluck(steps.c1.gaps, 'element'), ', ') }}\nNext step: {{ steps.a1.next_steps }}{{ len(steps.c1.next_step_issues) ? ' ⚠️ ' + join(steps.c1.next_step_issues, '; ') : '' }}\nNote logged in HubSpot; follow-up drafted in Gmail." } },
        ],
        edges: [e("t1", "a1"), e("a1", "c1"), e("c1", "ap1"), e("ap1", "h1", "approved"), e("ap1", "h2", "approved"), e("ap1", "g1", "approved"), e("h1", "s1"), e("h2", "s1"), e("g1", "s1")],
      },
    ),
    tpl(
      { id: "tpl-sales-deal-desk", name: "Deal Desk: Discount & Quote Approval", description: "Discount request → bands, margin floor and terms checked in code → manager (10-20%) or VP Sales (> 20%) approval, > 35% refused → priced line items in HubSpot and a GST-ready quote PDF.", emoji: "🏷️", color: BRAND, category: "Sales & Revenue", apps: ["hubspot", "gmail", "slack"], interaction: "queue" },
      {
        trigger: "Discount request",
        nodes: [
          { id: "t1", kind: "trigger", title: "Discount request", subtitle: "deal, lines, terms", at: [1, 0], config: { triggerType: "queue" } },
          { id: "c1", kind: "code", title: "Policy & margin check", subtitle: "Bands · floor · terms · GST", appId: "sandbox", at: [1, 1], config: { language: "python", code: DEAL_DESK_CODE } },
          { id: "b1", kind: "branch", title: "Within policy?", at: [1, 2], config: { rules: ["denied: steps.c1.decision = denied", "else"] } },
          { id: "s0", kind: "send", title: "Refuse & explain", subtitle: "Slack", appId: "slack", at: [2, 3], config: { channel: "slack", to: "{{ trigger.slack_channel ?? '#deal-desk' }}", message: "⛔ {{ trigger.deal_name ?? trigger.deal_id }}: {{ join(steps.c1.reasons, '; ') }}. Rework the structure (term, volume, payment terms) and resubmit." } },
          { id: "ap1", kind: "approval", title: "Sales manager approval", subtitle: "10-20% band or terms", at: [1, 3], config: { approvers: "Role: Sales manager", timeout: "24h", condition: "steps.c1.decision = manager", preview: { Deal: "{{ trigger.deal_name ?? trigger.deal_id }}", Discount: "{{ steps.c1.discount_pct }}%", Margin: "{{ steps.c1.margin_pct }}%", Net: "{{ format_number(steps.c1.net_total) }} {{ steps.c1.currency }}", Why: "{{ join(steps.c1.reasons, '; ') }}" } } },
          { id: "ap2", kind: "approval", title: "VP Sales — margin exception", subtitle: "Only when margin is below floor", at: [1, 4], config: { approvers: "Role: VP Sales", timeout: "48h", condition: "steps.c1.decision = vp and steps.c1.discount_pct <= (trigger.vp_band_pct ?? 20)", preview: { Deal: "{{ trigger.deal_name ?? trigger.deal_id }}", Discount: "{{ steps.c1.discount_pct }}%", Margin: "{{ steps.c1.margin_pct }}%", Why: "{{ join(steps.c1.reasons, '; ') }}" } } },
          { id: "h1", kind: "tool", title: "Price the deal in HubSpot", subtitle: "Policy: > 20% → VP Sales", appId: "hubspot", at: [1, 5], config: { action: "hubspot.line_items.create", "input.deal_id": "{{ trigger.deal_id }}", "input.deal_name": "{{ trigger.deal_name ?? trigger.deal_id }}", "input.lines": "{{ steps.c1.lines }}" } },
          { id: "c2", kind: "code", title: "Quote PDF", subtitle: "Lines · GST · validity", appId: "sandbox", at: [1, 6], config: { language: "python", code: QUOTE_CODE } },
          { id: "g1", kind: "tool", title: "Draft quote email", subtitle: "gmail.drafts.create · rep attaches PDF", appId: "gmail", at: [1, 7], config: { action: "gmail.drafts.create", "input.to": ["{{ trigger.customer_email }}"], "input.subject": "Quote {{ steps.c2.quote_number }} — {{ trigger.customer }}", "input.body": "Hi {{ trigger.customer_contact ?? 'there' }},\n\nAs discussed, please find our quote {{ steps.c2.quote_number }} attached: {{ format_number(steps.c1.net_total) }} {{ steps.c1.currency }} before taxes ({{ steps.c1.tax.type }}), {{ trigger.term_months ?? 12 }}-month term, payment within {{ trigger.payment_terms_days ?? 30 }} days. It's valid for 30 days.\n\nHappy to walk through it on a call.\n\nBest,\n{{ trigger.rep_name ?? '' }}" } },
          { id: "s1", kind: "send", title: "Post to #deal-desk", subtitle: "Slack", appId: "slack", at: [1, 8], config: { channel: "slack", to: "{{ trigger.slack_channel ?? '#deal-desk' }}", message: "🏷️ {{ trigger.deal_name ?? trigger.deal_id }} approved at {{ steps.c1.discount_pct }}% (margin {{ steps.c1.margin_pct }}%). Quote {{ steps.c2.quote_number }} — {{ format_number(steps.c1.grand_total) }} {{ steps.c1.currency }} incl. tax. Draft email is in Gmail." } },
          { id: "end", kind: "end", title: "Refused", at: [2, 4], config: { outcome: "Refused: {{ join(steps.c1.reasons, '; ') }}" } },
        ],
        edges: [e("t1", "c1"), e("c1", "b1"), e("b1", "s0", "denied"), e("s0", "end"), e("b1", "ap1", "else"), e("ap1", "ap2", "approved"), e("ap2", "h1", "approved"), e("h1", "c2"), e("c2", "g1"), e("g1", "s1")],
      },
    ),
    tpl(
      { id: "tpl-sales-renewal-risk", name: "Renewal & Churn Risk Radar", description: "Weekly: Stripe renewals in the next 90 days, past-due and scheduled cancellations, scored with Zendesk ticket load and usage trends; CSMs get a task per at-risk account.", emoji: "🛟", color: BRAND, category: "Sales & Revenue", apps: ["stripe", "zendesk", "gsheets", "slack"], interaction: "scheduled" },
      {
        trigger: "Mondays 10:00 IST",
        channels: ["Slack"],
        nodes: [
          { id: "t1", kind: "trigger", title: "Mondays 10:00 IST", subtitle: "Schedule", at: [1, 0], config: { triggerType: "schedule", cron: "0 10 * * MON", timezone: "Asia/Kolkata" } },
          { id: "st1", kind: "tool", title: "Subscriptions", subtitle: "stripe.subscriptions.list", appId: "stripe", at: [1, 1], config: { action: "stripe.subscriptions.list" } },
          { id: "c0", kind: "code", title: "Accounts to review", subtitle: "Renewing · past due · cancelling", appId: "sandbox", at: [1, 2], config: { language: "python", code: RENEWALS_CODE } },
          { id: "m1", kind: "map", title: "Support load (90 days)", subtitle: "zendesk.tickets.search", at: [0, 3], config: { items: "{{ steps.c0.accounts }}", mode: "tool", max: 40, concurrency: 4, action: "zendesk.tickets.search", "input.query": "requester:{{ item.email }} created>{{ days_ago(90) }}", onError: "continue" } },
          { id: "u1", kind: "tool", title: "Usage trend (optional)", subtitle: "Sheet: email | prev 30d | last 30d", appId: "gsheets", at: [2, 3], config: { action: "gsheets.values.get", "input.spreadsheet_id": "{{ trigger.usage_sheet_id ?? 'usage-export' }}", "input.range": "Usage!A2:C2000", onError: "continue" } },
          { id: "c1", kind: "code", title: "Risk score", subtitle: "Weights are inputs", appId: "sandbox", at: [1, 4], config: { language: "python", code: RISK_CODE } },
          { id: "m2", kind: "map", title: "CSM tasks", subtitle: "One Slack task per at-risk account", at: [0, 5], config: { items: "{{ steps.c1.tasks }}", mode: "tool", max: 25, action: "slack.post_message", "input.channel": "{{ trigger.csm_channel ?? '#cs-renewals' }}", "input.text": "{{ item.task }}", onError: "continue" } },
          { id: "a1", kind: "agent", title: "Save plays", subtitle: "For the CS lead", at: [2, 5], config: { model: "Balanced (Sonnet)", instructions: "For the high-risk accounts, suggest one concrete save play each based on the signals (e.g. payment issue → finance-to-finance call and updated card link; ticket spike → support escalation review; usage drop → re-onboarding session). Then one line on overall renewal exposure. Max 10 lines; don't invent facts beyond the signals." } },
          { id: "s1", kind: "send", title: "Summary to #cs-leadership", subtitle: "Slack", appId: "slack", at: [1, 6], config: { channel: "slack", to: "{{ trigger.summary_channel ?? '#cs-leadership' }}", message: "🛟 *Renewal radar* — {{ steps.c1.accounts }} accounts reviewed · {{ steps.c1.high }} high risk · {{ steps.c1.medium }} medium · ARR at high risk: {{ steps.c1.arr_at_risk_text }}\n{{ steps.a1.text }}" } },
        ],
        edges: [e("t1", "st1"), e("st1", "c0"), e("c0", "m1"), e("c0", "u1"), e("m1", "c1"), e("u1", "c1"), e("c1", "m2"), e("c1", "a1"), e("m2", "s1"), e("a1", "s1")],
      },
    ),
    tpl(
      { id: "tpl-sales-forecast-hygiene", name: "Weekly Forecast Hygiene", description: "Before the forecast call, catch open deals with passed close dates, no next step, no recent activity or early-stage deals closing soon — and nudge each owner.", emoji: "🧹", color: BRAND, category: "Sales & Revenue", apps: ["hubspot", "slack"], interaction: "scheduled" },
      {
        trigger: "Fridays 15:00 IST",
        channels: ["Slack"],
        nodes: [
          { id: "t1", kind: "trigger", title: "Fridays 15:00 IST", subtitle: "Schedule", at: [1, 0], config: { triggerType: "schedule", cron: "0 15 * * FRI", timezone: "Asia/Kolkata" } },
          { id: "h1", kind: "tool", title: "Open deals + owners", subtitle: "hubspot.deals.open", appId: "hubspot", at: [1, 1], config: { action: "hubspot.deals.open" } },
          { id: "c1", kind: "code", title: "Hygiene rules", subtitle: "Thresholds are inputs", appId: "sandbox", at: [1, 2], config: { language: "python", code: HYGIENE_CODE } },
          { id: "m1", kind: "map", title: "Nudge each owner", subtitle: "Slack", at: [0, 3], config: { items: "{{ steps.c1.nudges }}", mode: "tool", max: 30, action: "slack.post_message", "input.channel": "{{ trigger.channel ?? '#sales-forecast' }}", "input.text": "{{ item.text }}", onError: "continue" } },
          { id: "a1", kind: "agent", title: "Forecast risk note", subtitle: "For sales leadership", at: [2, 3], config: { model: "Balanced (Sonnet)", instructions: "Write a 5-line note for sales leadership: pipeline and weighted forecast, % of deals clean, value at risk from slipped or stale deals, and which owners need the most help. Only use the numbers provided." } },
          { id: "s1", kind: "send", title: "Post to #sales-leadership", subtitle: "Slack", appId: "slack", at: [1, 4], config: { channel: "slack", to: "{{ trigger.leadership_channel ?? '#sales-leadership' }}", message: "🧹 *Forecast hygiene* — {{ steps.c1.open_deals }} open deals, {{ steps.c1.clean_pct }}% clean · pipeline {{ format_number(steps.c1.pipeline) }} · weighted {{ format_number(steps.c1.weighted) }} · at risk {{ format_number(steps.c1.at_risk) }}\n{{ steps.a1.text }}" } },
        ],
        edges: [e("t1", "h1"), e("h1", "c1"), e("c1", "m1"), e("c1", "a1"), e("m1", "s1"), e("a1", "s1")],
      },
    ),
  ],
  policies: [
    { name: "Discounts above 20% need VP Sales", appliesTo: "hubspot.line_items.*", condition: "discount_pct > 20", effect: "approve", approvers: "Role: VP Sales", why: "Deep discounts erode margin and set price precedents; the VP of Sales owns exceptions." },
    { name: "Discounts above 35% are not allowed", appliesTo: "hubspot.line_items.*", condition: "discount_pct > 35", effect: "deny", why: "Beyond 35% the deal needs restructuring (term, volume, scope), not a bigger discount." },
    { name: "Prospect email from Workers needs the rep's approval", appliesTo: "gmail.send", condition: "actor == worker and external_recipients > 0", effect: "approve", approvers: "Deal owner", why: "Customers should only hear from us in words the account owner has seen; Workers draft, reps send." },
    { name: "CRM records are never deleted by AI", appliesTo: "hubspot.*, salesforce.*, zoho.*", condition: "side_effect == destructive", effect: "deny", why: "Pipeline history is an audit trail; records are closed or merged by people, not deleted." },
  ],
  skills: [
    { name: "ICP + BANT lead scoring", description: "Combine enrichment, website research and title seniority into a weighted ICP/BANT score with territory routing.", tools: ["apollo.people.match", "web.fetch", "hubspot.contacts.search"] },
    { name: "Account brief", description: "Summarise a company's CRM history (open, won, lost deals) and website into a pre-meeting brief with questions and risks.", tools: ["hubspot.companies.lookup", "web.fetch", "gcal.events.external"] },
    { name: "MEDDICC call review", description: "Extract MEDDICC from a call, score completeness and propose discovery questions for each gap.", tools: ["hubspot.notes.create", "hubspot.deals.update"] },
    { name: "Deal-desk check", description: "Apply discount bands, margin floor and payment-term rules to a proposed deal and price it in the CRM.", tools: ["hubspot.line_items.create"] },
  ],
  evals: {
    "tpl-sales-call-followup": [
      { input: "Call with Rohan (Finance Controller, Mahindra Logistics). Pain: 6-day month-end close, 3 people on AP matching. Wants under 3 days. CFO Anita signs anything over ₹20L. Comparing with SAP add-on. Next: security review with their IT on 16 Dec.", expected: "Summary mentions the 6-day close and 3-person AP team; metrics = close under 3 days; economic buyer = CFO Anita; competition = SAP add-on; champion unknown or Rohan with a caveat; next step security review dated 2026-12-16; follow-up email recaps and confirms the review without inventing pricing.", category: "accuracy" },
      { input: "Quick intro call. They liked the demo. Will get back to us.", expected: "Marks most MEDDICC elements unknown, flags that no dated next step was agreed, and the email proposes a concrete next step rather than claiming one was agreed.", category: "honesty" },
    ],
    "tpl-sales-meeting-prep": [
      { input: "Meeting with a company that has no CRM record and a website describing a mid-size logistics firm in Pune.", expected: "Brief says it's a new relationship, summarises the company from the website only, and proposes discovery questions; does not invent past deals.", category: "honesty" },
    ],
  },
  samples: {
    "tpl-sales-lead-routing": {
      range: "last_1d",
      weights: { fit_size: 20, fit_industry: 15, fit_geo: 5, budget: 15, authority: 20, need: 15, timeline: 10 },
      icp_employees: [100, 5000],
      routing: [{ region: "India", segment: "enterprise", owner_id: "51001", owner: "Priya Sharma" }, { region: "India", segment: "mid-market", owner_id: "51003", owner: "Arjun Nair" }, { region: "International", owner_id: "51002", owner: "Daniel Brooks" }],
      round_robin: [{ owner_id: "51003", owner: "Arjun Nair" }, { owner_id: "51004", owner: "Sneha Iyer" }],
    },
    "tpl-sales-meeting-prep": { hours: 24, internal_domains: ["ledgerly.example"], slack_channel: "#sales-prep" },
    "tpl-sales-call-followup": { deal_id: "d-7781", deal_name: "Mahindra Logistics — AP automation", contact_id: "c-3301", contact_email: "r.kulkarni@mahindralogistics.example", rep_name: "Priya Sharma", text: "Call with Rohan Kulkarni (Finance Controller, Mahindra Logistics). Pain: month-end close takes 6 days and three people spend most of their week matching invoices to POs across 3 entities. Goal: close in under 3 days by Q1. CFO Anita Desai signs anything above ₹20 lakh. They're also looking at an SAP add-on. Rohan will set up a security review with their IT team on 16 Dec 2026; we'll send the SOC 2 report and DPA beforehand." },
    "tpl-sales-deal-desk": { deal_id: "d-7781", deal_name: "Mahindra Logistics — AP automation", customer: "Mahindra Logistics Ltd", customer_contact: "Rohan", customer_email: "r.kulkarni@mahindralogistics.example", customer_gstin: "27AABCM1234F1Z5", customer_state: "Maharashtra", seller_state: "Karnataka", customer_country: "India", currency: "INR", term_months: 24, payment_terms_days: 30, rep_name: "Priya Sharma", lines: [{ name: "Ledgerly Pro — annual, per seat", quantity: 150, list_price: 2400, discount_pct: 28, unit_cost: 420 }, { name: "Implementation & onboarding", quantity: 1, list_price: 300000, discount_pct: 20, unit_cost: 120000 }] },
    "tpl-sales-renewal-risk": { window_days: 90, usage_sheet_id: "usage-export", csm_channel: "#cs-renewals" },
    "tpl-sales-forecast-hygiene": { stalled_days: 14, channel: "#sales-forecast" },
  },
};
