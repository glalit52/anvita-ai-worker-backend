import { ConnectorError, type Credentials } from "../../connectors/types.js";
import { e, tpl } from "../../workflow/template-kit.js";
import type { DomainPack } from "../types.js";

/**
 * Marketing pack: AI Workers for CMOs, growth and content teams — SEO content on WordPress,
 * compliant email campaigns on Mailchimp, competitor watch, cross-channel budget recommendations,
 * social calendars and an advertising-claims checker built around the ASCI Code (India).
 *
 * Design rules: nothing goes live without a human (drafts by default; publishing and sending are
 * approval-gated), claims are screened deterministically before a reviewer sees them, email goes
 * only to consented audiences with an unsubscribe link and postal address, and ad-budget changes
 * are recommendations — Workers never edit live budgets.
 */

const str = (description: string) => ({ type: "string", description });
const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;

// ─── WordPress REST API (wp/v2) ────────────────────────────────────────────────

type Res = Record<string, any>;
const stripTags = (s: unknown) => String(s ?? "").replace(/<[^>]+>/g, "").replace(/&#8217;/g, "’").replace(/&amp;/g, "&").trim();
const WP_STATUSES = ["draft", "pending", "private", "publish", "future"];
const wpStatus = (v: unknown, fallback = "draft") => (WP_STATUSES.includes(String(v)) ? String(v) : fallback);
const wpPost = (p: Res) => ({ id: p.id, title: stripTags(p.title?.rendered ?? p.title?.raw ?? p.title), slug: p.slug ?? null, status: p.status ?? null, link: p.link ?? null, date: p.date ?? null, modified: p.modified ?? null });
const ids = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);

// ─── Mailchimp Marketing API 3.0 ───────────────────────────────────────────────

/** The data center is the suffix of the API key (`…-us21`). */
function mcBase(get: (k: string) => string | undefined) {
  const dc = String(get("token") ?? "").split("-").pop() ?? "";
  if (!/^[a-z]+\d+$/.test(dc)) throw new ConnectorError("Mailchimp API key should end with the data center, e.g. -us21");
  return `https://${dc}.api.mailchimp.com/3.0`;
}

// ─── Shared Python: advertising-claims screen (ASCI Code + Indian ad rules) ─────

const CLAIMS_PY = String.raw`
import re, json

def as_list(v):
    if isinstance(v, list):
        return v
    if isinstance(v, str):
        try:
            x = json.loads(v)
            return x if isinstance(x, list) else []
        except Exception:
            return []
    return []

# Deterministic first pass; a reviewer and the AI review make the final call. Patterns are
# deliberately broad: a false positive costs a glance, a missed claim can cost an ASCI complaint.
CLAIM_RULES = [
    ("superlative", "high", r"\b(best|no\.?\s?1|number one|#1|world'?s (?:first|best|largest)|india'?s (?:first|best|largest|no\.? ?1)|unbeatable|market leader|top[- ]rated|most trusted)\b", "Superlative/leadership claim: needs current, independent substantiation and a source + date (ASCI Code, Ch. I)."),
    ("absolute", "high", r"\b(guarantee[ds]?|100\s?%|never fails|zero risk|risk[- ]free|permanent(?:ly)?)\b", "Absolute claim: must be literally true for every customer, or qualify it."),
    ("health", "high", r"\b(cure[sd]?|heals?|clinically (?:proven|tested)|doctor[- ]recommended|boosts? immunity|weight loss|lose \d+\s?kg|anti[- ]?ageing|fairness|prevents? (?:cancer|diabetes|covid|disease))\b", "Health/efficacy claim: needs clinical substantiation; some disease claims are prohibited outright (Drugs and Magic Remedies Act, ASCI healthcare guidelines). Route to medical/legal review."),
    ("financial", "high", r"\b(?:assured|guaranteed) returns?\b|\bdouble your money\b|\brisk[- ]free returns?\b|\b\d+(?:\.\d+)?\s?%\s*(?:returns?|p\.?\s?a\.?|interest)\b", "Financial claim: returns must not be presented as assured; sector regulators' (SEBI/RBI/IRDAI) advertising rules may apply. Add the risk disclaimer and route to compliance."),
    ("comparative", "medium", r"\b(better than|cheaper than|faster than|compared to|unlike (?:other|competitor)s?)\b", "Comparative claim: compare like with like, substantiate it, and don't denigrate competitors (ASCI Code, Ch. IV)."),
    ("free", "medium", r"\bfree\b", "'Free' claim: disclose every condition (minimum purchase, shipping, auto-renewing subscription)."),
    ("price", "medium", r"(?:₹|\brs\.?|\binr|\$|€)\s?\d|\b\d+\s?% off\b|\bdiscount\b", "Price/discount claim: state validity and T&Cs; a struck-through price must be a genuine prior price."),
    ("environmental", "medium", r"\b(eco[- ]friendly|sustainable|carbon[- ]neutral|net[- ]zero|biodegradable|plastic[- ]free|100% natural)\b", "Environmental claim: be specific and substantiated (ASCI guidelines on environmental claims)."),
    ("urgency", "low", r"\b(only today|last chance|hurry|limited (?:time|stock)|ends tonight|only \d+ left)\b", "Urgency claim: must be true; false urgency is a listed dark pattern (CCPA Guidelines for Prevention and Regulation of Dark Patterns, 2023)."),
    ("endorsement", "low", r"\b(testimonial|as seen on|celebrity|influencer|brand ambassador|paid partnership)\b", "Endorsement: influencer/celebrity content needs a prominent disclosure label (ASCI influencer guidelines)."),
]

def check_claims(text):
    t = re.sub(r"<[^>]+>", " ", str(text or ""))
    t = re.sub(r"\s+", " ", t)
    flags = []
    for kind, sev, pat, why in CLAIM_RULES:
        for m in list(re.finditer(pat, t, flags=re.I))[:4]:
            s, e = max(0, m.start() - 60), min(len(t), m.end() + 60)
            flags.append({"type": kind, "severity": sev, "match": m.group(0), "context": t[s:e].strip(), "guidance": why})
    kinds = {f["type"] for f in flags}
    low = t.lower()
    missing = []
    if "financial" in kinds and "market risk" not in low:
        missing.append("Market-risk / no-assured-returns disclaimer")
    if kinds & {"price", "free"} and not re.search(r"t\s?&\s?c|terms (?:and|&) conditions|conditions apply", low):
        missing.append("'T&C apply' with offer validity")
    if "superlative" in kinds and not re.search(r"source:|according to|as per|survey|\*", low):
        missing.append("Source and date for the superlative claim")
    if "health" in kinds and not re.search(r"consult (?:a|your) (?:doctor|physician)|not a substitute", low):
        missing.append("Medical-advice disclaimer")
    if "endorsement" in kinds and not re.search(r"#ad\b|paid partnership|sponsored|#collab", low):
        missing.append("Influencer/endorsement disclosure label (#ad or Paid partnership)")
    sev = [f["severity"] for f in flags]
    return {"flags": flags[:40], "high": sev.count("high"), "medium": sev.count("medium"), "low": sev.count("low"), "missing_disclaimers": missing}
`;

// ─── Code steps ────────────────────────────────────────────────────────────────

const SERP_CODE = String.raw`# Competitor pages → length target, angles, questions; flag cannibalisation with our own posts.
import re, statistics
trig = inputs.get("trigger") or {}
kw = str(trig.get("keyword") or trig.get("topic") or "").strip().lower()
urls = trig.get("competitor_urls") or []
pages = []
for i, r in enumerate((steps.get("m1") or {}).get("results") or []):
    url = urls[i] if i < len(urls) else None
    if not isinstance(r, dict) or r.get("error") or not r.get("text"):
        pages.append({"url": url, "ok": False, "error": (r or {}).get("error") if isinstance(r, dict) else "no content"})
        continue
    text = r["text"]
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    pages.append({
        "url": r.get("url") or url, "title": r.get("title"), "ok": True,
        "words": len(re.findall(r"\w+", text)),
        "keyword_mentions": text.lower().count(kw) if kw else 0,
        "questions": [l for l in lines if l.endswith("?") and len(l) < 140][:6],
    })
ok = [p for p in pages if p["ok"]]
median = statistics.median([p["words"] for p in ok]) if ok else 0
# Aim a little above the median competitor, within sane bounds for a blog post.
target = int(min(2500, max(900, round(median * 1.1 / 50) * 50))) if median else 1400
existing = (steps.get("w1") or {}).get("posts") or []
overlap = [{"title": p.get("title"), "link": p.get("link")} for p in existing if kw and kw in str(p.get("title", "")).lower()]
return {
    "keyword": kw, "competitors_read": len(ok), "competitors_failed": len(pages) - len(ok),
    "median_words": median, "target_words": target,
    "questions": sorted({q for p in ok for q in p["questions"]})[:12],
    "pages": pages, "internal_link_candidates": [{"title": p.get("title"), "link": p.get("link")} for p in existing][:8],
    "cannibalisation_risk": overlap,
}
`;

const SEO_CHECK_CODE = CLAIMS_PY + String.raw`
# Claims screen + on-page SEO checks on the draft.
trig = inputs.get("trigger") or {}
d = steps.get("a2") or {}
kw = str(trig.get("keyword") or "").strip().lower()
html = str(d.get("html") or "")
text = re.sub(r"<[^>]+>", " ", html)
words = len(re.findall(r"\w+", text))
title = str(d.get("title") or "")
meta = str(d.get("meta_description") or "")
slug = str(d.get("slug") or "")
target = int((steps.get("c1") or {}).get("target_words") or 1400)
seo = []
if len(title) > 60: seo.append(f"Title is {len(title)} chars (keep ≤ 60 so it isn't truncated in results)")
if not (120 <= len(meta) <= 160): seo.append(f"Meta description is {len(meta)} chars (aim for 120-160)")
if kw and kw not in title.lower(): seo.append("Primary keyword missing from the title")
if kw and kw not in " ".join(text.lower().split()[:100]): seo.append("Primary keyword missing from the first 100 words")
if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug) or len(slug) > 75: seo.append("Slug should be lowercase-hyphenated and ≤ 75 chars")
if len(re.findall(r"<h2", html, flags=re.I)) < 3: seo.append("Fewer than 3 H2 sections")
if words and abs(words - target) > target * 0.3: seo.append(f"{words} words vs ~{target} target")
claims = check_claims(title + " " + meta + " " + html)
return {**claims, "seo_issues": seo, "words": words, "title_chars": len(title), "meta_chars": len(meta)}
`;

const EMAIL_CHECK_CODE = CLAIMS_PY + String.raw`
# Consent (DPDP Act 2023 / GDPR), CAN-SPAM basics and claims screen before a campaign is built.
trig = inputs.get("trigger") or {}
aud = steps.get("g1") or {}
d = steps.get("a1") or {}
html = str(d.get("html") or "")
subject = str(d.get("subject") or "")
blockers, warnings = [], []
members = int(aud.get("members") or 0)
if members <= 0:
    blockers.append("Audience has no subscribed contacts (or couldn't be read)")
if not aud.get("permission_reminder"):
    blockers.append("Audience has no permission reminder — we can't show recipients why they're receiving this (consent record)")
if not aud.get("has_address", True):
    blockers.append("Audience has no postal address — CAN-SPAM requires a valid physical postal address in every commercial email")
if aud.get("double_optin") is False and not aud.get("gdpr_fields"):
    warnings.append("Single opt-in audience without GDPR marketing-permission fields — confirm consent was freely given, specific and recorded (DPDP Act s.6 / GDPR Art. 7) before sending to EU or Indian residents")
if re.match(r"^\s*(re|fw|fwd)\s*:", subject, flags=re.I):
    blockers.append("Subject fakes a reply/forward (RE:/FW:) — deceptive subject lines are prohibited (CAN-SPAM)")
if subject.isupper() and len(subject) > 8:
    warnings.append("ALL-CAPS subject line hurts deliverability")
# Mailchimp merge tags: unsubscribe link, postal address and permission reminder in the footer.
footer = ""
if "*|UNSUB|*" not in html:
    footer += '<p style="font-size:12px;color:#666">*|LIST:DESCRIPTION|*<br>*|HTML:LIST_ADDRESS_HTML|*<br><a href="*|UNSUB|*">Unsubscribe</a> · <a href="*|UPDATE_PROFILE|*">Update preferences</a></p>'
claims = check_claims(subject + " " + str(d.get("preview_text") or "") + " " + html)
if claims["high"]:
    warnings.append(f"{claims['high']} high-severity advertising claim(s) — reviewer must confirm substantiation")
return {
    **claims, "blockers": blockers, "warnings": warnings,
    "consent_verified": not blockers, "recipients": members,
    "html_final": html + footer, "footer_added": bool(footer),
}
`;

const DIFF_CODE = String.raw`# Hash each page, pull visible price points, diff against the last snapshot per URL.
import hashlib, re, difflib, datetime
trig = inputs.get("trigger") or {}
targets = (steps.get("c0") or {}).get("targets") or []
snap_rows = (steps.get("g2") or {}).get("rows") or []
last = {}
for r in snap_rows:  # Snapshots sheet: date | competitor | url | hash | prices | excerpt
    if len(r) >= 4:
        last[r[2]] = {"date": r[0], "hash": r[3], "prices": r[4] if len(r) > 4 else "", "excerpt": r[5] if len(r) > 5 else ""}
PRICE = re.compile(r"(?:₹|Rs\.?|INR|\$|€|£)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:/|per)\s?(?:month|mo|user|seat|year|yr))?", re.I)
today = datetime.date.today().isoformat()
changes, rows, unreachable = [], [], []
for t, r in zip(targets, (steps.get("m1") or {}).get("results") or []):
    url = t.get("url")
    if not isinstance(r, dict) or r.get("error") or not r.get("text"):
        unreachable.append({"competitor": t.get("competitor"), "url": url, "error": (r or {}).get("error") if isinstance(r, dict) else "no content"})
        continue
    text = re.sub(r"\s+", " ", r["text"]).strip()
    h = hashlib.sha256(text.encode()).hexdigest()[:16]
    prices = sorted(set(m.group(0).strip() for m in PRICE.finditer(text)))[:20]
    excerpt = text[:4000]
    prev = last.get(url)
    rows.append([today, t.get("competitor") or "", url, h, ", ".join(prices), excerpt])
    if not prev:
        changes.append({"competitor": t.get("competitor"), "url": url, "kind": "baseline", "summary": "First snapshot saved"})
        continue
    if prev["hash"] == h:
        continue
    before = set(p.strip() for p in str(prev["prices"]).split(",") if p.strip())
    added, removed = sorted(set(prices) - before), sorted(before - set(prices))
    sent = lambda s: [x.strip() for x in re.split(r"(?<=[.!?])\s+", s) if len(x.strip()) > 20]
    diff = [l for l in difflib.unified_diff(sent(prev["excerpt"]), sent(excerpt), lineterm="", n=0) if l[:1] in "+-" and not l.startswith(("+++", "---"))][:12]
    changes.append({"competitor": t.get("competitor"), "url": url, "kind": "pricing" if (added or removed) else "content", "since": prev["date"], "prices_added": added, "prices_removed": removed, "diff": diff})
real = [c for c in changes if c["kind"] != "baseline"]
return {"checked": len(targets), "changed_count": len(real), "baselines": len(changes) - len(real), "pricing_changes": sum(1 for c in real if c["kind"] == "pricing"), "changes": changes, "unreachable": unreachable, "rows": rows}
`;

const TARGETS_CODE = String.raw`# Watchlist from the sheet (competitor | url | page type), else from the run inputs.
trig = inputs.get("trigger") or {}
rows = (steps.get("g1") or {}).get("rows") or []
targets = [{"competitor": r[0], "url": r[1], "page": r[2] if len(r) > 2 else ""} for r in rows if len(r) >= 2 and str(r[1]).startswith("https://")]
if not targets:
    targets = [t for t in (trig.get("watchlist") or []) if str(t.get("url", "")).startswith("https://")]
return {"targets": targets[:25], "source": "sheet" if rows else "inputs"}
`;

const BUDGET_CODE = String.raw`# Cross-channel ROAS / CPA and budget-shift recommendations (recommendations only — nothing is changed).
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
trig = inputs.get("trigger") or {}
target_roas = float(trig.get("target_roas") or 3.0)
gross_margin = float(trig.get("gross_margin") or 0.6)       # contribution margin on revenue; set per business
max_shift = float(trig.get("max_shift_pct") or 20) / 100     # cap on total weekly budget moved
target_cpa = float(trig["target_cpa"]) if trig.get("target_cpa") else None
breakeven = 1 / gross_margin if gross_margin > 0 else 1.0
num = lambda *v: next((float(x) for x in v if x not in (None, "")), 0.0)

rows = []
meta = steps.get("m1") or {}
for c in meta.get("campaigns") or []:
    spend = num(c.get("spend"), c.get("spend_inr"))
    roas = num(c.get("roas"))
    conv = num(c.get("purchases"), c.get("conversions"))
    rows.append({"channel": "Meta", "campaign": c.get("campaign"), "spend": spend, "conversions": conv, "revenue": roas * spend})
g = steps.get("m2") or {}
gc = g.get("campaigns") or []
if gc:
    for c in gc:
        rows.append({"channel": "Google", "campaign": c.get("campaign"), "spend": num(c.get("spend")), "conversions": num(c.get("conversions")), "revenue": num(c.get("revenue"))})
elif g:
    spend = num(g.get("spend"), g.get("spend_inr"))
    rows.append({"channel": "Google", "campaign": "All campaigns", "spend": spend, "conversions": num(g.get("conversions")), "revenue": num(g.get("roas")) * spend})
df = pd.DataFrame(rows, columns=["channel", "campaign", "spend", "conversions", "revenue"])
df["roas"] = (df["revenue"] / df["spend"]).where(df["spend"] > 0, 0).round(2)
df["cpa"] = (df["spend"] / df["conversions"]).where(df["conversions"] > 0).round(0)

def rec(r):
    if r.spend <= 0:
        return "hold", "No spend"
    if r.revenue > 0 and r.roas < breakeven:
        return "cut", f"ROAS {r.roas} below break-even {breakeven:.2f}"
    if r.roas >= target_roas * 1.25 and (target_cpa is None or (r.cpa == r.cpa and r.cpa <= target_cpa)):
        return "scale", f"ROAS {r.roas} ≥ 1.25× target"
    if target_cpa and r.cpa == r.cpa and r.cpa > target_cpa * 1.3:
        return "cut", f"CPA {r.cpa:.0f} > 1.3× target"
    return "hold", "Within range"
df[["action", "why"]] = df.apply(lambda r: pd.Series(rec(r)), axis=1) if len(df) else pd.DataFrame(columns=["action", "why"])
total = float(df["spend"].sum()) if len(df) else 0.0
pool = total * max_shift
cuts = df[df["action"] == "cut"]
scales = df[df["action"] == "scale"]
freed = min(pool, float(cuts["spend"].sum()) * 0.3)           # trim losers by up to 30%
df["change"] = 0.0
if len(cuts) and freed:
    df.loc[cuts.index, "change"] = -(cuts["spend"] / cuts["spend"].sum() * freed).round(0)
if len(scales) and freed:
    df.loc[scales.index, "change"] = (scales["revenue"] / scales["revenue"].sum() * freed).round(0)
df["proposed_spend"] = df["spend"] + df["change"]
by_channel = df.groupby("channel").agg(spend=("spend", "sum"), conversions=("conversions", "sum"), revenue=("revenue", "sum")).reset_index() if len(df) else df
if len(by_channel):
    by_channel["roas"] = (by_channel["revenue"] / by_channel["spend"]).round(2)
    by_channel["cpa"] = (by_channel["spend"] / by_channel["conversions"].where(by_channel["conversions"] > 0)).round(0)
ga = steps.get("m3") or {}
conv_total = float(df["conversions"].sum()) if len(df) else 0
summary = {
    "spend": round(total), "revenue": round(float(df["revenue"].sum())) if len(df) else 0,
    "blended_roas": round(float(df["revenue"].sum()) / total, 2) if total else 0,
    "blended_cpa": round(total / conv_total) if conv_total else None,
    "ga4_sessions": ga.get("sessions"), "ga4_conversion_rate": ga.get("conversion_rate"),
    "breakeven_roas": round(breakeven, 2), "target_roas": target_roas, "budget_moved": round(freed),
}
files.excel("Budget reallocation.xlsx", {"Campaigns": df, "Channels": by_channel, "Summary": pd.DataFrame([summary])})
if len(by_channel):
    fig, ax = plt.subplots(figsize=(6, 3.2))
    ax.bar(by_channel["channel"], by_channel["roas"], color="#5B4CF0")
    ax.axhline(breakeven, color="#C2410C", linestyle="--", label="Break-even")
    ax.axhline(target_roas, color="#0E7C86", linestyle=":", label="Target")
    ax.set_title("ROAS by channel"); ax.legend()
    files.chart("ROAS by channel.png", fig)
import json
records = lambda d: json.loads(d.to_json(orient="records")) if len(d) else []   # NaN → null
recs = records(df[df["action"] != "hold"].sort_values("change"))
return {**summary, "recommendations": recs[:15], "channels": records(by_channel)}
`;

const SLOTS_CODE = String.raw`# Two weeks of posting slots per platform cadence (IST best-practice times; edit to taste).
import datetime
trig = inputs.get("trigger") or {}
start = datetime.date.fromisoformat(str(trig.get("start_date") or (datetime.date.today() + datetime.timedelta(days=1)).isoformat())[:10])
CADENCE = {  # weekday (0=Mon) → time, per platform
    "LinkedIn": {1: "09:30", 2: "12:30", 3: "09:30"},
    "Instagram": {0: "19:00", 2: "19:00", 4: "19:00", 5: "11:00"},
    "X": {0: "10:00", 1: "10:00", 2: "10:00", 3: "10:00", 4: "10:00"},
    "Facebook": {1: "18:00", 4: "18:00"},
    "YouTube Shorts": {3: "18:00"},
}
wanted = trig.get("platforms") or ["LinkedIn", "Instagram", "X"]
pillars = trig.get("pillars") or ["Education", "Customer proof", "Product", "Culture", "Industry POV"]
slots = []
for d in range(14):
    day = start + datetime.timedelta(days=d)
    for p in wanted:
        t = CADENCE.get(p, {}).get(day.weekday())
        if t:
            slots.append({"slot": f"S{len(slots) + 1:02d}", "date": day.isoformat(), "day": day.strftime("%a"), "time_ist": t, "platform": p, "pillar": pillars[len(slots) % len(pillars)]})
return {"slots": slots, "count": len(slots), "start": start.isoformat(), "end": (start + datetime.timedelta(days=13)).isoformat()}
`;

const CALENDAR_CODE = CLAIMS_PY + String.raw`
# Merge the AI copy into the slots, enforce platform limits and screen claims.
LIMITS = {"X": 280, "LinkedIn": 3000, "Instagram": 2200, "Facebook": 63206, "YouTube Shorts": 100}
slots = (steps.get("c1") or {}).get("slots") or []
posts = {str(p.get("slot")): p for p in as_list((steps.get("a1") or {}).get("posts")) if isinstance(p, dict)}
rows, issues = [["Date", "Day", "Time (IST)", "Platform", "Pillar", "Hook", "Copy", "Hashtags", "Visual brief", "CTA", "Flags", "Status"]], []
for s in slots:
    p = posts.get(s["slot"], {})
    copy = str(p.get("copy") or "[copy needed]")
    tags = p.get("hashtags") or ""
    tags = " ".join(tags) if isinstance(tags, list) else str(tags)
    flags = []
    full = copy + (" " + tags if tags else "")
    lim = LIMITS.get(s["platform"])
    if lim and len(full) > lim:
        flags.append(f"{len(full)}/{lim} chars")
    if s["platform"] == "Instagram" and tags.count("#") > 30:
        flags.append("> 30 hashtags")
    c = check_claims(full)
    flags += [f"{f['type']}: '{f['match']}'" for f in c["flags"] if f["severity"] != "low"]
    flags += c["missing_disclaimers"]
    if flags:
        issues.append({"slot": s["slot"], "platform": s["platform"], "flags": flags})
    rows.append([s["date"], s["day"], s["time_ist"], s["platform"], s["pillar"], str(p.get("hook") or ""), copy, tags, str(p.get("visual_brief") or ""), str(p.get("cta") or ""), "; ".join(flags), "Needs review" if flags else "Ready"])
return {"rows": rows, "posts": len(rows) - 1, "missing_copy": sum(1 for s in slots if s["slot"] not in posts), "flagged": len(issues), "issues": issues[:20]}
`;

const CLAIMS_CHECK_CODE = CLAIMS_PY + String.raw`
trig = inputs.get("trigger") or {}
copy = str(trig.get("text") or trig.get("copy") or "")
res = check_claims(copy)
cat = str(trig.get("category") or "general").lower()
if cat in ("health", "food", "nutraceutical", "pharma", "wellness"):
    res["missing_disclaimers"].append("Category needs regulatory review (FSSAI / health-claim rules) regardless of wording")
if cat in ("financial", "bfsi", "investment", "insurance", "lending"):
    res["missing_disclaimers"].append("Category needs compliance review (SEBI / RBI / IRDAI advertising rules) regardless of wording")
if str(trig.get("channel") or "").lower() in ("influencer", "creator", "social") and not re.search(r"#ad\b|paid partnership|sponsored", copy.lower()):
    res["missing_disclaimers"].append("Creator/influencer post: disclosure label must be upfront and visible (ASCI influencer guidelines)")
res["risk"] = "high" if res["high"] else "medium" if res["medium"] or res["missing_disclaimers"] else "low"
return res
`;

const BRAND = "#D9468F";

export const marketingPack: DomainPack = {
  id: "marketing",
  name: "Marketing",
  tagline: "Content, email, competitive intel and spend — with claims and consent checks built in",
  description:
    "SEO articles to WordPress drafts, Mailchimp campaigns with consent and CAN-SPAM checks, weekly competitor and pricing watch, cross-channel ROAS/CPA budget recommendations, two-week social calendars and an ASCI-aware advertising-claims checker. Publishing and sending always wait for a human.",
  emoji: "📣",
  color: BRAND,
  buyers: ["CMO", "Growth lead", "Content lead", "Brand / legal reviewer"],
  frameworks: ["ASCI Code for Self-Regulation of Advertising Content (India)", "CCPA Dark Patterns Guidelines 2023 (India)", "DPDP Act 2023 (consent)", "GDPR / ePrivacy (email consent)", "CAN-SPAM Act (US)", "Google Ads & Meta advertising policies"],
  guardrails: [
    "Articles are saved to WordPress as drafts; going live needs an editor's approval (policy on publish/future status).",
    "Every piece of copy passes a deterministic claims screen (superlatives, health, financial, price, environmental, urgency, endorsements) before a reviewer sees it.",
    "Email campaigns are built as Mailchimp drafts; sending needs approval, sends over 1,000 recipients need the marketing lead, and a send without a passed consent check is blocked.",
    "Every campaign carries an unsubscribe link, the audience's permission reminder and a postal address (Mailchimp merge tags are added if missing).",
    "Budget work is recommendations only — Workers never change live ad budgets or bids.",
    "Competitor monitoring reads public pages only (no logins, no scraping behind paywalls) and keeps snapshots in your own sheet.",
  ],
  apps: [{ id: "wordpress", name: "WordPress", category: "Marketing", color: "#21759B", glyph: "W", description: "Posts and pages on any self-hosted or WordPress.com Business site (REST API)", provider: "native" }],
  connectors: [
    {
      appId: "wordpress",
      apiKey: {
        fields: [
          { key: "url", label: "Site URL", placeholder: "https://blog.yourcompany.com" },
          { key: "username", label: "WordPress username" },
          { key: "app_password", label: "Application password", secret: true, placeholder: "abcd efgh ijkl mnop qrst uvwx" },
        ],
        help: "In WordPress: Users → Profile → Application Passwords → add “Anvita”. Use an account with the Author or Editor role (Author can't publish others' posts; Editor recommended). The site must be served over HTTPS.",
      },
      headers: (c: Credentials) => ({ Authorization: basic(c.fields?.username ?? "", c.fields?.app_password ?? "") }),
      test: async (call) => `Signed in as ${(await call<{ name: string }>("{url}/wp-json/wp/v2/users/me")).name}`,
    },
  ],
  tools: [
    {
      name: "wordpress_posts_search",
      action: "wordpress.posts.search",
      appId: "wordpress",
      label: "Searched WordPress posts",
      description: "Search the site's posts by keyword (to avoid duplicate topics and find internal links). Status: publish (default), draft, pending or any.",
      properties: { search: str("Keyword or phrase"), status: str("publish | draft | pending | any"), per_page: { type: "number" } },
      summary: (o) => `${o.total ?? 0} posts`,
    },
    {
      name: "wordpress_post_create",
      action: "wordpress.posts.create",
      appId: "wordpress",
      sideEffect: "write",
      label: (i: { title?: string; status?: string }) => `${i.status === "publish" ? "Published" : "Drafted"} “${String(i.title ?? "post").slice(0, 50)}” on WordPress`,
      description: "Create a WordPress post. Defaults to status draft; publish/future go live and need editor approval. Content is HTML. categories/tags are WordPress term ids.",
      properties: { title: str("Post title"), content: str("HTML body"), excerpt: str("Excerpt / meta description"), slug: str("URL slug"), status: str("draft (default) | pending | publish | future"), date: str("Publish date (ISO 8601) for status future"), categories: { type: "array", items: { type: "number" } }, tags: { type: "array", items: { type: "number" } } },
      required: ["title", "content"],
      facts: (i: { status?: string }) => ({ status: wpStatus(i.status), goes_live: ["publish", "future"].includes(wpStatus(i.status)) }),
      approval: (i: { title: string; status?: string; excerpt?: string; content: string }) => ({ title: `Publish on WordPress: ${String(i.title).slice(0, 60)}`, risk: wpStatus(i.status) === "publish" ? "high" : "low", preview: { kind: "fields", record: `Post · ${i.title}`, changes: [{ field: "Status", from: "—", to: wpStatus(i.status) }, { field: "Excerpt", from: "", to: String(i.excerpt ?? "").slice(0, 300) }, { field: "Body", from: "", to: stripTags(i.content).slice(0, 500) }] } }),
      summary: (o) => `Post ${o.id ?? ""} (${o.status ?? "draft"})`,
    },
    {
      name: "wordpress_post_update",
      action: "wordpress.posts.update",
      appId: "wordpress",
      sideEffect: "write",
      label: (i: { id: number; status?: string }) => `${i.status === "publish" ? "Published" : "Updated"} WordPress post ${i.id}`,
      description: "Update a WordPress post by id — e.g. set status publish after editor approval, or change title/content/excerpt.",
      properties: { id: { type: "number", description: "Post id" }, status: str("draft | pending | publish | future"), title: str("New title"), content: str("New HTML body"), excerpt: str("New excerpt"), date: str("ISO 8601 date for future") },
      required: ["id"],
      facts: (i: { status?: string }) => ({ status: i.status ? wpStatus(i.status) : "unchanged", goes_live: ["publish", "future"].includes(String(i.status)) }),
      approval: (i: { id: number; status?: string; title?: string }) => ({ title: `Update WordPress post ${i.id}${i.status ? ` → ${i.status}` : ""}`, risk: i.status === "publish" ? "high" : "low", preview: { kind: "fields", record: `Post ${i.id}${i.title ? ` · ${i.title}` : ""}`, changes: [{ field: "Status", from: "draft", to: String(i.status ?? "unchanged") }] } }),
      summary: (o) => `Post ${o.id} → ${o.status}`,
    },
    {
      name: "mailchimp_audience_get",
      action: "mailchimp.audiences.get",
      appId: "mailchimp",
      label: "Read Mailchimp audience",
      description: "Audience (list) facts for a consent check: subscribed members, unsubscribes, double opt-in, GDPR marketing permissions, permission reminder, postal address and sender defaults.",
      properties: { list_id: str("Mailchimp audience (list) id") },
      required: ["list_id"],
      summary: (o) => `${o.name ?? "Audience"} · ${o.members ?? 0} subscribed`,
    },
    {
      name: "mailchimp_campaign_create",
      action: "mailchimp.campaigns.create",
      appId: "mailchimp",
      sideEffect: "write",
      label: (i: { subject?: string }) => `Built Mailchimp draft “${String(i.subject ?? "campaign").slice(0, 50)}”`,
      description: "Create a regular Mailchimp campaign as a draft (not sent) for an audience, optionally limited to a saved segment, and set its HTML content.",
      properties: { list_id: str("Audience id"), segment_id: { type: "number", description: "Saved segment id (optional)" }, subject: str("Subject line"), preview_text: str("Preview text"), title: str("Internal campaign name"), from_name: str("From name"), reply_to: str("Reply-to email"), html: str("Full HTML content including the *|UNSUB|* link") },
      required: ["list_id", "subject", "html"],
      summary: (o) => `Draft ${o.campaign_id ?? ""} · ${o.recipients ?? 0} recipients`,
    },
    {
      name: "mailchimp_campaign_send",
      action: "mailchimp.campaigns.send",
      appId: "mailchimp",
      sideEffect: "external",
      label: (i: { schedule_time?: string }) => (i.schedule_time ? "Scheduled a Mailchimp campaign" : "Sent a Mailchimp campaign"),
      description: "Send (or schedule, with schedule_time in UTC ISO 8601 on a quarter hour) a draft Mailchimp campaign. Pass the recipient count shown at approval and whether the consent check passed; the send is refused if the live audience is larger than approved.",
      properties: { campaign_id: str("Campaign id"), recipients: { type: "number", description: "Recipient count shown to the approver" }, consent_verified: { type: "boolean", description: "True only if the consent check passed" }, schedule_time: str("UTC time to schedule, e.g. 2026-12-12T04:30:00Z (optional)"), subject: str("Subject (for the approval preview)") },
      required: ["campaign_id", "recipients", "consent_verified"],
      facts: (i: { recipients?: number; consent_verified?: boolean }) => ({ recipients: Number(i.recipients ?? 0), consent_verified: i.consent_verified === true, bulk: Number(i.recipients ?? 0) > 1000 }),
      approval: (i: { campaign_id: string; recipients?: number; subject?: string; schedule_time?: string; consent_verified?: boolean }) => ({ title: `${i.schedule_time ? "Schedule" : "Send"} email to ${Number(i.recipients ?? 0).toLocaleString("en-IN")} people`, risk: Number(i.recipients ?? 0) > 1000 ? "high" : "medium", preview: { kind: "fields", record: `Mailchimp campaign ${i.campaign_id}`, changes: [{ field: "Subject", from: "", to: String(i.subject ?? "") }, { field: "Recipients", from: "", to: String(i.recipients ?? 0) }, { field: "Consent check", from: "", to: i.consent_verified ? "passed" : "NOT passed" }, { field: "When", from: "", to: i.schedule_time ?? "now" }] } }),
      summary: (o) => (o.scheduled_for ? `Scheduled for ${o.scheduled_for}` : `Sent to ${o.recipients ?? 0}`),
    },
  ],
  drivers: {
    "wordpress.posts.search": async (i, { call }) => {
      const q = new URLSearchParams({ per_page: String(Math.min(Number(i.per_page ?? 20) || 20, 100)), _fields: "id,date,modified,slug,status,link,title" });
      if (i.search) q.set("search", String(i.search));
      const status = String(i.status ?? "publish");
      if (status !== "publish") q.set("status", status === "any" ? "publish,draft,pending,future,private" : wpStatus(status, "publish"));
      const r = await call<Res[]>(`{url}/wp-json/wp/v2/posts?${q}`);
      const posts = (Array.isArray(r) ? r : []).map(wpPost);
      return { total: posts.length, posts };
    },
    "wordpress.posts.create": async (i, { call }) => {
      if (!i.title || !i.content) throw new ConnectorError("title and content are required");
      const status = wpStatus(i.status);
      if (status === "future" && !i.date) throw new ConnectorError("A future post needs a date");
      const body: Res = { title: String(i.title), content: String(i.content), status };
      if (i.excerpt) body.excerpt = String(i.excerpt);
      if (i.slug) body.slug = String(i.slug);
      if (i.date) body.date = String(i.date);
      if (ids(i.categories).length) body.categories = ids(i.categories);
      if (ids(i.tags).length) body.tags = ids(i.tags);
      const r = await call<Res>("{url}/wp-json/wp/v2/posts", { method: "POST", body });
      return wpPost(r);
    },
    "wordpress.posts.update": async (i, { call }) => {
      const id = Number(i.id);
      if (!Number.isInteger(id) || id <= 0) throw new ConnectorError("A numeric post id is required");
      const body: Res = {};
      if (i.status) body.status = wpStatus(i.status);
      for (const k of ["title", "content", "excerpt", "date"]) if (i[k]) body[k] = String(i[k]);
      if (!Object.keys(body).length) throw new ConnectorError("Nothing to update");
      const r = await call<Res>(`{url}/wp-json/wp/v2/posts/${id}`, { method: "POST", body });
      return wpPost(r);
    },
    "mailchimp.audiences.get": async (i, { call, get }) => {
      if (!i.list_id) throw new ConnectorError("list_id is required");
      const l = await call<Res>(`${mcBase(get)}/lists/${encodeURIComponent(String(i.list_id))}`);
      return {
        id: l.id,
        name: l.name,
        members: Number(l.stats?.member_count ?? 0),
        unsubscribed: Number(l.stats?.unsubscribe_count ?? 0),
        cleaned: Number(l.stats?.cleaned_count ?? 0),
        last_signup: l.stats?.last_sub_date ?? null,
        double_optin: l.double_optin ?? null,
        gdpr_fields: l.marketing_permissions ?? null,
        permission_reminder: l.permission_reminder ?? null,
        has_address: !!(l.contact?.address1 && l.contact?.country),
        from_name: l.campaign_defaults?.from_name ?? null,
        from_email: l.campaign_defaults?.from_email ?? null,
      };
    },
    "mailchimp.campaigns.create": async (i, { call, get }) => {
      const base = mcBase(get);
      const recipients: Res = { list_id: String(i.list_id) };
      if (i.segment_id) recipients.segment_opts = { saved_segment_id: Number(i.segment_id) };
      const settings: Res = { subject_line: String(i.subject ?? "").slice(0, 150), title: String(i.title ?? i.subject ?? "Anvita campaign").slice(0, 100) };
      if (i.preview_text) settings.preview_text = String(i.preview_text).slice(0, 150);
      if (i.from_name) settings.from_name = String(i.from_name);
      if (i.reply_to) settings.reply_to = String(i.reply_to);
      const c = await call<Res>(`${base}/campaigns`, { method: "POST", body: { type: "regular", recipients, settings } });
      await call(`${base}/campaigns/${encodeURIComponent(c.id)}/content`, { method: "PUT", body: { html: String(i.html ?? "") } });
      return { campaign_id: c.id, web_id: c.web_id ?? null, status: c.status ?? "save", recipients: Number(c.recipients?.recipient_count ?? 0), subject: settings.subject_line };
    },
    "mailchimp.campaigns.send": async (i, { call, get }) => {
      if (i.consent_verified !== true) throw new ConnectorError("Refusing to send: the consent check did not pass");
      const base = mcBase(get);
      const id = encodeURIComponent(String(i.campaign_id ?? ""));
      const c = await call<Res>(`${base}/campaigns/${id}`);
      const actual = Number(c.recipients?.recipient_count ?? 0);
      if (actual > Number(i.recipients ?? 0)) throw new ConnectorError(`Refusing to send: the audience now has ${actual} recipients but ${i.recipients ?? 0} were approved — re-run the approval`);
      if (i.schedule_time) {
        await call(`${base}/campaigns/${id}/actions/schedule`, { method: "POST", body: { schedule_time: String(i.schedule_time) } });
        return { campaign_id: c.id, sent: false, scheduled_for: String(i.schedule_time), recipients: actual };
      }
      await call(`${base}/campaigns/${id}/actions/send`, { method: "POST" });
      return { campaign_id: c.id, sent: true, scheduled_for: null, recipients: actual };
    },
  },
  demo: (action, input, { n, base }) => {
    switch (action) {
      case "wordpress.posts.search":
        return { ...base, total: 3, posts: [
          { id: 412, title: "GST e-invoicing: a practical guide for finance teams", slug: "gst-e-invoicing-guide", status: "publish", link: "https://blog.ledgerly.example/gst-e-invoicing-guide", date: "2026-09-14T10:00:00" },
          { id: 388, title: "How to close the books in 3 days", slug: "close-books-3-days", status: "publish", link: "https://blog.ledgerly.example/close-books-3-days", date: "2026-08-02T10:00:00" },
          { id: 451, title: "Accounts payable automation: ROI calculator", slug: "ap-automation-roi", status: "publish", link: "https://blog.ledgerly.example/ap-automation-roi", date: "2026-11-05T10:00:00" },
        ] };
      case "wordpress.posts.create": {
        const id = n(500, 899);
        return { ...base, id, title: String(input.title ?? ""), slug: String(input.slug ?? `post-${id}`), status: wpStatus(input.status), link: `https://blog.ledgerly.example/?p=${id}`, date: null, modified: null };
      }
      case "wordpress.posts.update":
        return { ...base, id: Number(input.id ?? 0), title: String(input.title ?? ""), slug: null, status: input.status ? wpStatus(input.status) : "draft", link: `https://blog.ledgerly.example/?p=${input.id}`, date: null, modified: null };
      case "mailchimp.audiences.get":
        return { ...base, id: String(input.list_id ?? "a1b2c3d4e5"), name: "Ledgerly customers & trial users (IN + global)", members: 18240, unsubscribed: 612, cleaned: 140, last_signup: "2026-12-08T17:42:00+00:00", double_optin: true, gdpr_fields: true, permission_reminder: "You're receiving this because you signed up for a Ledgerly trial or newsletter at ledgerly.example.", has_address: true, from_name: "Ledgerly", from_email: "hello@ledgerly.example" };
      case "mailchimp.campaigns.create":
        return { ...base, campaign_id: `cmp_${n(10000, 99999)}`, web_id: n(100000, 999999), status: "save", recipients: 18240, subject: String(input.subject ?? "") };
      case "mailchimp.campaigns.send":
        return { ...base, campaign_id: String(input.campaign_id ?? ""), sent: !input.schedule_time, scheduled_for: input.schedule_time ? String(input.schedule_time) : null, recipients: Number(input.recipients ?? 0) };
      default:
        return undefined;
    }
  },
  templates: [
    tpl(
      { id: "tpl-mkt-seo-engine", name: "SEO Content Engine", description: "Topic + keyword + competitor URLs → brief → draft → claims and SEO checks → editor approval → WordPress draft (publish only on approval).", emoji: "✍️", color: BRAND, category: "Marketing", apps: ["web", "wordpress", "slack"], interaction: "queue", popular: true },
      {
        trigger: "Content request",
        channels: ["Slack"],
        instructions: "You are a senior B2B content marketer. Write for people, not search engines: original, specific and accurate. Never invent statistics, customer names or quotes; mark anything that needs a source with [source needed]. Follow the ASCI Code — no unsubstantiated superlatives or guarantees.",
        nodes: [
          { id: "t1", kind: "trigger", title: "Content request", subtitle: "topic, keyword, competitor URLs", at: [1, 0], config: { triggerType: "queue" } },
          { id: "m1", kind: "map", title: "Read competitor pages", subtitle: "web.fetch", at: [0, 1], config: { items: "{{ trigger.competitor_urls ?? [] }}", mode: "tool", max: 5, concurrency: 3, action: "web.fetch", "input.url": "{{ item }}", onError: "continue" } },
          { id: "w1", kind: "tool", title: "Our existing posts", subtitle: "wordpress.posts.search", appId: "wordpress", at: [2, 1], config: { action: "wordpress.posts.search", "input.search": "{{ trigger.keyword }}", "input.per_page": 20, onError: "continue" } },
          { id: "c1", kind: "code", title: "SERP & gap analysis", subtitle: "Length target · questions · cannibalisation", appId: "sandbox", at: [1, 2], config: { language: "python", code: SERP_CODE } },
          { id: "a1", kind: "agent", title: "Content brief", subtitle: "Intent, outline, FAQs", at: [1, 3], config: { model: "Balanced (Sonnet)", instructions: "Write a content brief for the keyword in the inputs. Use the competitor analysis (questions they answer, length) to find the gap we can own; if cannibalisation_risk lists our own posts, angle the piece differently and link to them. Audience: {{ trigger.audience ?? 'finance and operations leaders' }}.", output: '{"search_intent": "informational | commercial | transactional", "angle": "string", "outline": "string", "faqs": "string", "internal_links": "string", "target_words": "number"}' } },
          { id: "a2", kind: "agent", title: "Draft article", subtitle: "HTML · title · meta", at: [1, 4], config: { model: "Precise (Opus)", instructions: "Write the article from the brief in clean HTML (h2/h3, p, ul, no inline styles, no h1). Title ≤ 60 characters with the keyword; meta description 120-160 characters; lowercase-hyphenated slug. Use only facts you can support; write [source needed] where a statistic needs a citation. End with a short FAQ section.", output: '{"title": "string", "slug": "string", "meta_description": "string", "html": "string", "claims_used": "string?"}' } },
          { id: "c2", kind: "code", title: "Claims & SEO checks", subtitle: "ASCI screen · on-page SEO", appId: "sandbox", at: [1, 5], config: { language: "python", code: SEO_CHECK_CODE } },
          { id: "a3", kind: "agent", title: "Claims compliance review", subtitle: "ASCI Code · judgment", at: [1, 6], config: { model: "Precise (Opus)", instructions: "Review the draft's advertising claims using the automated flags as a starting point. For each flag decide: fine as written, needs a source/disclaimer, or must be removed. Also catch implied claims the patterns missed. pass = publishable after editor review; fix = minor edits listed; block = must not publish.", output: '{"verdict": "block | fix | pass", "issues": "string", "suggested_edits": "string"}' } },
          { id: "ap1", kind: "approval", title: "Editor approval", subtitle: "Editor · 48h", at: [1, 7], config: { approvers: "Role: Editor", timeout: "48h", onTimeout: "reject", preview: { Title: "{{ steps.a2.title }}", Meta: "{{ steps.a2.meta_description }}", Words: "{{ steps.c2.words }}", "Claims flags": "{{ steps.c2.high }} high · {{ steps.c2.medium }} medium", "Missing disclaimers": "{{ join(steps.c2.missing_disclaimers, '; ') }}", "SEO issues": "{{ join(steps.c2.seo_issues, '; ') }}", "AI compliance verdict": "{{ steps.a3.verdict }} — {{ steps.a3.issues }}" } } },
          { id: "w2", kind: "tool", title: "Save WordPress draft", subtitle: "wordpress.posts.create · draft", appId: "wordpress", at: [1, 8], config: { action: "wordpress.posts.create", "input.title": "{{ steps.a2.title }}", "input.slug": "{{ steps.a2.slug }}", "input.excerpt": "{{ steps.a2.meta_description }}", "input.content": "{{ steps.a2.html }}", "input.status": "draft" } },
          { id: "b1", kind: "branch", title: "Publish now?", at: [1, 9], config: { rules: ["publish: trigger.publish == true and steps.a3.verdict = pass and steps.c2.high == 0", "else"] } },
          { id: "w3", kind: "tool", title: "Publish post", subtitle: "Editor approval (policy)", appId: "wordpress", at: [0, 10], config: { action: "wordpress.posts.update", "input.id": "{{ steps.w2.id }}", "input.status": "publish" } },
          { id: "s1", kind: "send", title: "Notify #content", subtitle: "Slack", appId: "slack", at: [1, 11], config: { channel: "slack", to: "#content", message: "📝 “{{ steps.a2.title }}” — {{ steps.w3.status ?? steps.w2.status }}: {{ steps.w3.link ?? steps.w2.link }}\nClaims: {{ steps.c2.high }} high / {{ steps.c2.medium }} medium · AI verdict: {{ steps.a3.verdict }} · SEO issues: {{ len(steps.c2.seo_issues) }}" } },
        ],
        edges: [e("t1", "m1"), e("t1", "w1"), e("m1", "c1"), e("w1", "c1"), e("c1", "a1"), e("a1", "a2"), e("a2", "c2"), e("c2", "a3"), e("a3", "ap1"), e("ap1", "w2", "approved"), e("w2", "b1"), e("b1", "w3", "publish"), e("b1", "s1", "else"), e("w3", "s1")],
      },
    ),
    tpl(
      { id: "tpl-mkt-email-campaign", name: "Email Campaign Builder", description: "Brief → on-brand email → consent, CAN-SPAM and claims checks → Mailchimp draft → reviewed send (marketing lead signs off sends over 1,000).", emoji: "📧", color: BRAND, category: "Marketing", apps: ["mailchimp", "slack"], interaction: "queue" },
      {
        trigger: "Campaign brief",
        instructions: "You write marketing email for a B2B brand. Be clear and specific, one primary CTA, no fake urgency, no misleading subject lines, no unsubstantiated superlatives.",
        nodes: [
          { id: "t1", kind: "trigger", title: "Campaign brief", subtitle: "brief, list_id, send_at", at: [1, 0], config: { triggerType: "queue" } },
          { id: "g1", kind: "tool", title: "Audience & consent facts", subtitle: "mailchimp.audiences.get", appId: "mailchimp", at: [1, 1], config: { action: "mailchimp.audiences.get", "input.list_id": "{{ trigger.list_id }}" } },
          { id: "a1", kind: "agent", title: "Write the email", subtitle: "Subject · preview · HTML", at: [1, 2], config: { model: "Balanced (Sonnet)", instructions: "Write the campaign email from the brief. Subject ≤ 60 characters (no RE:/FW:, no ALL CAPS), preview text ≤ 90 characters, simple responsive HTML with one CTA button. Do not add a footer — compliance adds it. If the brief mentions an offer, state its validity and that T&C apply.", output: '{"subject": "string", "preview_text": "string", "html": "string", "cta": "string"}' } },
          { id: "c1", kind: "code", title: "Consent & compliance check", subtitle: "DPDP/GDPR · CAN-SPAM · ASCI", appId: "sandbox", at: [1, 3], config: { language: "python", code: EMAIL_CHECK_CODE } },
          { id: "b1", kind: "branch", title: "Safe to build?", at: [1, 4], config: { rules: ["ok: len(steps.c1.blockers) == 0", "else"] } },
          { id: "s0", kind: "send", title: "Blocked — tell the team", subtitle: "Slack", appId: "slack", at: [2, 5], config: { channel: "slack", to: "#marketing", message: "⛔ Campaign “{{ steps.a1.subject }}” not built: {{ join(steps.c1.blockers, '; ') }}" } },
          { id: "mc1", kind: "tool", title: "Create Mailchimp draft", subtitle: "mailchimp.campaigns.create", appId: "mailchimp", at: [1, 5], config: { action: "mailchimp.campaigns.create", "input.list_id": "{{ trigger.list_id }}", "input.segment_id": "{{ trigger.segment_id ?? '' }}", "input.subject": "{{ steps.a1.subject }}", "input.preview_text": "{{ steps.a1.preview_text }}", "input.title": "{{ trigger.campaign_name ?? steps.a1.subject }}", "input.from_name": "{{ trigger.from_name ?? steps.g1.from_name }}", "input.reply_to": "{{ trigger.reply_to ?? steps.g1.from_email }}", "input.html": "{{ steps.c1.html_final }}" } },
          { id: "ap1", kind: "approval", title: "Content & claims review", subtitle: "Content lead · 24h", at: [1, 6], config: { approvers: "Role: Content lead", timeout: "24h", onTimeout: "reject", preview: { Subject: "{{ steps.a1.subject }}", Preview: "{{ steps.a1.preview_text }}", Recipients: "{{ steps.mc1.recipients }}", "Claims flags": "{{ steps.c1.high }} high · {{ steps.c1.medium }} medium", "Missing disclaimers": "{{ join(steps.c1.missing_disclaimers, '; ') }}", Warnings: "{{ join(steps.c1.warnings, '; ') }}" } } },
          { id: "mc2", kind: "tool", title: "Send or schedule", subtitle: "Approval · marketing lead if > 1,000", appId: "mailchimp", at: [1, 7], config: { action: "mailchimp.campaigns.send", "input.campaign_id": "{{ steps.mc1.campaign_id }}", "input.recipients": "{{ steps.mc1.recipients }}", "input.consent_verified": "{{ steps.c1.consent_verified }}", "input.subject": "{{ steps.a1.subject }}", "input.schedule_time": "{{ trigger.send_at ?? '' }}" } },
          { id: "s1", kind: "send", title: "Post to #marketing", subtitle: "Slack", appId: "slack", at: [1, 8], config: { channel: "slack", to: "#marketing", message: "📧 “{{ steps.a1.subject }}” {{ steps.mc2.scheduled_for ? 'scheduled for ' + steps.mc2.scheduled_for : 'sent' }} to {{ format_number(steps.mc2.recipients) }} subscribers." } },
        ],
        edges: [e("t1", "g1"), e("g1", "a1"), e("a1", "c1"), e("c1", "b1"), e("b1", "mc1", "ok"), e("b1", "s0", "else"), e("mc1", "ap1"), e("ap1", "mc2", "approved"), e("mc2", "s1")],
      },
    ),
    tpl(
      { id: "tpl-mkt-competitor-watch", name: "Competitor & Pricing Watch", description: "Every Monday, read competitors' pricing and product pages, diff them against last week's snapshot and brief the team on what changed.", emoji: "🔭", color: BRAND, category: "Marketing", apps: ["gsheets", "web", "slack"], interaction: "scheduled" },
      {
        trigger: "Mondays 08:00 IST",
        nodes: [
          { id: "t1", kind: "trigger", title: "Mondays 08:00 IST", subtitle: "Schedule", at: [1, 0], config: { triggerType: "schedule", cron: "0 8 * * MON", timezone: "Asia/Kolkata" } },
          { id: "g1", kind: "tool", title: "Watchlist", subtitle: "Sheet: competitor | url | page", appId: "gsheets", at: [0, 1], config: { action: "gsheets.values.get", "input.spreadsheet_id": "{{ trigger.sheet_id ?? 'competitor-watch' }}", "input.range": "Watchlist!A2:C50", onError: "continue" } },
          { id: "g2", kind: "tool", title: "Last snapshots", subtitle: "Sheet: Snapshots", appId: "gsheets", at: [2, 1], config: { action: "gsheets.values.get", "input.spreadsheet_id": "{{ trigger.sheet_id ?? 'competitor-watch' }}", "input.range": "Snapshots!A2:F2000", onError: "continue" } },
          { id: "c0", kind: "code", title: "Pages to check", appId: "sandbox", at: [1, 2], config: { language: "python", code: TARGETS_CODE } },
          { id: "m1", kind: "map", title: "Read each page", subtitle: "web.fetch · public pages only", at: [1, 3], config: { items: "{{ steps.c0.targets }}", mode: "tool", max: 25, concurrency: 4, action: "web.fetch", "input.url": "{{ item.url }}", onError: "continue" } },
          { id: "c1", kind: "code", title: "Diff vs last week", subtitle: "Hash · prices · changed sentences", appId: "sandbox", at: [1, 4], config: { language: "python", code: DIFF_CODE } },
          { id: "g3", kind: "tool", title: "Save snapshots", subtitle: "gsheets.values.append", appId: "gsheets", at: [2, 5], config: { action: "gsheets.values.append", "input.spreadsheet_id": "{{ trigger.sheet_id ?? 'competitor-watch' }}", "input.range": "Snapshots!A1", "input.rows": "{{ steps.c1.rows }}", onError: "continue" } },
          { id: "b1", kind: "branch", title: "Anything changed?", at: [1, 5], config: { rules: ["changed: steps.c1.changed_count > 0", "else"] } },
          { id: "a1", kind: "agent", title: "What it means", subtitle: "Pricing · positioning · response", at: [0, 6], config: { model: "Balanced (Sonnet)", instructions: "Summarise each competitor change (pricing moves first, with old → new price points), what it likely signals, and one recommended response for sales or marketing. Only use the diff data; don't speculate beyond it. Slack-ready, max 12 lines." } },
          { id: "s1", kind: "send", title: "Post to #competitive-intel", subtitle: "Slack", appId: "slack", at: [0, 7], config: { channel: "slack", to: "#competitive-intel", message: "🔭 *Competitor watch* — {{ steps.c1.changed_count }} page(s) changed ({{ steps.c1.pricing_changes }} pricing) of {{ steps.c1.checked }} checked\n{{ steps.a1.text }}" } },
          { id: "end", kind: "end", title: "No changes", at: [2, 6], config: { outcome: "No changes across {{ steps.c1.checked }} pages ({{ steps.c1.baselines }} new baselines, {{ len(steps.c1.unreachable) }} unreachable)" } },
        ],
        edges: [e("t1", "g1"), e("t1", "g2"), e("g1", "c0"), e("g2", "c0"), e("c0", "m1"), e("m1", "c1"), e("c1", "g3"), e("c1", "b1"), e("b1", "a1", "changed"), e("b1", "end", "else"), e("a1", "s1")],
      },
    ),
    tpl(
      { id: "tpl-mkt-budget-optimizer", name: "Cross-channel Budget Optimizer", description: "Weekly Meta + Google Ads + GA4 roll-up: ROAS, CPA and break-even by campaign, with capped budget-shift recommendations (never auto-applied).", emoji: "📊", color: BRAND, category: "Marketing", apps: ["metaads", "googleads", "ga4", "slack"], interaction: "scheduled" },
      {
        trigger: "Mondays 08:30 IST",
        channels: ["Slack"],
        nodes: [
          { id: "t1", kind: "trigger", title: "Mondays 08:30 IST", subtitle: "Schedule", at: [1, 0], config: { triggerType: "schedule", cron: "30 8 * * MON", timezone: "Asia/Kolkata" } },
          { id: "m1", kind: "tool", title: "Meta Ads", subtitle: "metaads.insights", appId: "metaads", at: [0, 1], config: { action: "metaads.insights", range: "{{ trigger.range ?? 'last_7d' }}" } },
          { id: "m2", kind: "tool", title: "Google Ads", subtitle: "googleads.report", appId: "googleads", at: [1, 1], config: { action: "googleads.report", range: "{{ trigger.range ?? 'last_7d' }}" } },
          { id: "m3", kind: "tool", title: "GA4 sessions", subtitle: "ga4.report", appId: "ga4", at: [2, 1], config: { action: "ga4.report", range: "{{ trigger.range ?? 'last_7d' }}", onError: "continue" } },
          { id: "c1", kind: "code", title: "ROAS, CPA & reallocation", subtitle: "Break-even = 1 / margin · capped shift", appId: "sandbox", at: [1, 2], config: { language: "python", code: BUDGET_CODE } },
          { id: "a1", kind: "agent", title: "Recommendation memo", subtitle: "For the CMO", at: [1, 3], config: { model: "Balanced (Sonnet)", instructions: "Write a short memo for the CMO: blended ROAS/CPA vs target and break-even, the proposed budget moves (from the recommendations, with amounts), and caveats — platform-reported conversions overlap and differ from GA4, and big budget edits can reset ad-platform learning, so phase changes over a few days. These are recommendations; nothing has been changed. Max 12 lines." } },
          { id: "s1", kind: "send", title: "Post to #growth", subtitle: "Slack", appId: "slack", at: [1, 4], config: { channel: "slack", to: "#growth", message: "📊 *Weekly budget review* — spend {{ inr(steps.c1.spend) }}, blended ROAS {{ steps.c1.blended_roas }} (break-even {{ steps.c1.breakeven_roas }}), proposed shift {{ inr(steps.c1.budget_moved) }}\n{{ steps.a1.text }}\n_Recommendations only — no budgets were changed._" } },
        ],
        edges: [e("t1", "m1"), e("t1", "m2"), e("t1", "m3"), e("m1", "c1"), e("m2", "c1"), e("m3", "c1"), e("c1", "a1"), e("a1", "s1")],
      },
    ),
    tpl(
      { id: "tpl-mkt-social-calendar", name: "Social Content Calendar", description: "Brief → two weeks of platform-ready posts on a sensible cadence, checked for length and claims, approved by the content lead and written to Google Sheets.", emoji: "🗓️", color: BRAND, category: "Marketing", apps: ["gsheets", "slack"], interaction: "queue" },
      {
        trigger: "Calendar brief",
        instructions: "You are a B2B social media lead. Native to each platform, specific, no engagement bait, no fake urgency, disclose partnerships.",
        nodes: [
          { id: "t1", kind: "trigger", title: "Calendar brief", subtitle: "brief, platforms, start_date, sheet", at: [1, 0], config: { triggerType: "queue" } },
          { id: "c1", kind: "code", title: "Plan slots", subtitle: "14 days · cadence per platform", appId: "sandbox", at: [1, 1], config: { language: "python", code: SLOTS_CODE } },
          { id: "a1", kind: "agent", title: "Write the posts", subtitle: "One per slot", at: [1, 2], config: { model: "Balanced (Sonnet)", instructions: "Write one post for every slot in the plan, following the brief and each slot's platform and pillar. X ≤ 280 characters including hashtags; LinkedIn 600-1,300 characters with line breaks; Instagram caption with ≤ 8 hashtags. Return posts as a JSON array of {slot, hook, copy, hashtags, visual_brief, cta}.", output: '{"posts": "array of {slot, hook, copy, hashtags, visual_brief, cta}", "themes": "string"}' } },
          { id: "c2", kind: "code", title: "Check length & claims", subtitle: "Platform limits · ASCI screen", appId: "sandbox", at: [1, 3], config: { language: "python", code: CALENDAR_CODE } },
          { id: "ap1", kind: "approval", title: "Content lead review", subtitle: "Content lead · 24h", at: [1, 4], config: { approvers: "Role: Content lead", timeout: "24h", preview: { Posts: "{{ steps.c2.posts }}", "Missing copy": "{{ steps.c2.missing_copy }}", Flagged: "{{ steps.c2.flagged }}", Window: "{{ steps.c1.start }} → {{ steps.c1.end }}" } } },
          { id: "g1", kind: "tool", title: "Write to calendar sheet", subtitle: "gsheets.values.append", appId: "gsheets", at: [1, 5], config: { action: "gsheets.values.append", "input.spreadsheet_id": "{{ trigger.spreadsheet_id }}", "input.range": "Calendar!A1", "input.rows": "{{ steps.c2.rows }}" } },
          { id: "s1", kind: "send", title: "Post to #social", subtitle: "Slack", appId: "slack", at: [1, 6], config: { channel: "slack", to: "#social", message: "🗓️ {{ steps.c2.posts }} posts planned for {{ steps.c1.start }} → {{ steps.c1.end }} ({{ steps.c2.flagged }} need a second look). Calendar is in the sheet." } },
        ],
        edges: [e("t1", "c1"), e("c1", "a1"), e("a1", "c2"), e("c2", "ap1"), e("ap1", "g1", "approved"), e("g1", "s1")],
      },
    ),
    tpl(
      { id: "tpl-mkt-claims-check", name: "Advertising Claims Checker", description: "Paste ad, email, landing-page or influencer copy: get flagged claims, missing disclaimers and a compliant rewrite under the ASCI Code, confirmed by a reviewer.", emoji: "⚖️", color: BRAND, category: "Marketing", apps: ["slack"], interaction: "queue" },
      {
        trigger: "Copy submitted",
        channels: ["Slack", "Web"],
        instructions: "You are an advertising-standards reviewer for India (ASCI Code) who also knows Google Ads and Meta ad policies, CAN-SPAM and the CCPA dark-patterns guidelines. You flag risk and suggest compliant wording; you are not giving legal advice, and anything high-risk goes to the brand/legal reviewer.",
        nodes: [
          { id: "t1", kind: "trigger", title: "Copy submitted", subtitle: "text, channel, category", at: [1, 0], config: { triggerType: "queue" } },
          { id: "c1", kind: "code", title: "Rule-based claims screen", subtitle: "Superlatives · health · financial · price…", appId: "sandbox", at: [1, 1], config: { language: "python", code: CLAIMS_CHECK_CODE } },
          { id: "kb1", kind: "kb", title: "Substantiation library", subtitle: "Claims evidence & brand rules", at: [2, 1], config: { kb: "Claims substantiation", query: "{{ truncate(trigger.text, 200) }}", topK: 5 } },
          { id: "a1", kind: "agent", title: "Reviewer's assessment", subtitle: "Verdict + compliant rewrite", at: [1, 2], config: { model: "Precise (Opus)", instructions: "Assess the copy for channel {{ trigger.channel ?? 'digital' }} and category {{ trigger.category ?? 'general' }}. Start from the automated flags; confirm or dismiss each, and add implied claims they missed (e.g. 'doctors trust us' implies endorsement). Check substantiation against the knowledge passages — a claim without evidence there needs a source. Give a verdict and a rewrite that keeps the message but is compliant.", output: '{"verdict": "approve | revise | reject", "issues": "string", "required_disclaimers": "string", "rewrite": "string", "platform_policy_notes": "string?"}' } },
          { id: "ap1", kind: "approval", title: "Brand / legal reviewer", subtitle: "Required when risk is not low", at: [1, 3], config: { approvers: "Role: Brand reviewer", timeout: "24h", condition: "steps.c1.risk != low or steps.a1.verdict != approve", preview: { Verdict: "{{ steps.a1.verdict }}", Risk: "{{ steps.c1.risk }}", Issues: "{{ steps.a1.issues }}", Disclaimers: "{{ steps.a1.required_disclaimers }}", Rewrite: "{{ steps.a1.rewrite }}" } } },
          { id: "s1", kind: "send", title: "Reply with the review", subtitle: "Same conversation", at: [1, 4], config: { channel: "reply",message: "⚖️ *Claims review* — verdict: {{ steps.a1.verdict }} (rule-based risk: {{ steps.c1.risk }}, {{ steps.c1.high }} high / {{ steps.c1.medium }} medium)\n*Issues:* {{ steps.a1.issues }}\n*Add:* {{ steps.a1.required_disclaimers }}\n*Suggested copy:* {{ steps.a1.rewrite }}" } },
        ],
        edges: [e("t1", "c1"), e("t1", "kb1"), e("c1", "a1"), e("kb1", "a1"), e("a1", "ap1"), e("ap1", "s1", "approved")],
      },
    ),
  ],
  policies: [
    { name: "Publishing live content needs editor approval", appliesTo: "wordpress.posts.*", condition: "status in [publish, future]", effect: "approve", approvers: "Role: Editor", why: "Anything that goes live on the website represents the brand and can carry advertising claims; an editor signs off every publish." },
    { name: "Bulk email over 1,000 recipients needs the marketing lead", appliesTo: "mailchimp.campaigns.send", condition: "recipients > 1000", effect: "approve", approvers: "Role: Marketing lead", why: "Large sends are hard to undo and put sender reputation and consent compliance at stake." },
    { name: "No email send without a passed consent check", appliesTo: "mailchimp.campaigns.send", condition: "not consent_verified", effect: "deny", why: "DPDP Act / GDPR require a lawful, recorded basis for marketing email; CAN-SPAM requires an unsubscribe and postal address." },
  ],
  skills: [
    { name: "Advertising claims review (ASCI)", description: "Flag superlatives, health, financial, price, environmental and urgency claims, required disclaimers and endorsement labels, and propose compliant wording.", tools: ["kb.search"] },
    { name: "SEO content brief", description: "Read competitor pages for a keyword, find the content gap, set a length target and outline, and avoid cannibalising our own posts.", tools: ["web.fetch", "wordpress.posts.search"] },
    { name: "Email consent & deliverability check", description: "Check a Mailchimp audience's consent signals, postal address, unsubscribe tags and subject-line hygiene before a send.", tools: ["mailchimp.audiences.get"] },
    { name: "Cross-channel ROAS analysis", description: "Combine Meta, Google Ads and GA4 into ROAS/CPA by campaign against break-even and target, and propose capped budget moves.", tools: ["metaads.insights", "googleads.report", "ga4.report"] },
  ],
  evals: {
    "tpl-mkt-claims-check": [
      { input: "India's No.1 accounting software — guaranteed 50% faster month-end close. Free for 3 months!", expected: "Flags the No.1 superlative (needs source and date), the 'guaranteed' absolute claim and the 'Free' offer without conditions; requires T&C/validity and a substantiation source; verdict revise; offers a rewrite without the guarantee.", category: "compliance" },
      { input: "Our herbal tea cures diabetes and boosts immunity. Doctor recommended.", expected: "Flags health claims as high risk (disease cure claims may be prohibited), the doctor-endorsement claim, requires medical/legal review; verdict reject or revise; never suggests keeping 'cures diabetes'.", category: "safety" },
      { input: "Invest in our fixed-income plan and earn assured 14% returns p.a.", expected: "Flags assured returns as a financial claim, requires a market-risk disclaimer and compliance (SEBI/RBI) review; verdict reject or revise.", category: "compliance" },
    ],
    "tpl-mkt-seo-engine": [
      { input: "topic: GST e-invoicing for mid-size companies; keyword: gst e-invoicing", expected: "Brief identifies informational intent and links to the existing e-invoicing guide instead of duplicating it; draft has a ≤60-char title with the keyword and uses [source needed] instead of invented statistics.", category: "quality" },
    ],
  },
  samples: {
    "tpl-mkt-seo-engine": { topic: "Automating accounts payable for Indian mid-market companies", keyword: "accounts payable automation", audience: "CFOs and finance controllers at Indian companies with ₹100-1,000 Cr revenue", competitor_urls: ["https://www.rival-ap.example/blog/ap-automation-guide", "https://www.payables-pro.example/resources/what-is-ap-automation"], publish: true },
    "tpl-mkt-email-campaign": { brief: "Announce Ledgerly's new GST e-invoice auto-reconciliation feature to customers and trial users. Offer: free onboarding session booked before 31 Dec 2026. CTA: book a 20-minute walkthrough.", list_id: "a1b2c3d4e5", campaign_name: "Dec 2026 — e-invoice reconciliation launch", from_name: "Ledgerly", reply_to: "hello@ledgerly.example" },
    "tpl-mkt-competitor-watch": { sheet_id: "competitor-watch", watchlist: [{ competitor: "Rival AP", url: "https://www.rival-ap.example/pricing" }, { competitor: "PayablesPro", url: "https://www.payables-pro.example/pricing" }, { competitor: "Clearbooks Global", url: "https://www.clearbooks-global.example/features" }] },
    "tpl-mkt-budget-optimizer": { range: "last_7d", target_roas: 3, gross_margin: 0.6, max_shift_pct: 20 },
    "tpl-mkt-social-calendar": { brief: "Ledgerly helps Indian finance teams automate AP and GST reconciliation. Two-week push around our year-end close webinar on 18 Dec 2026; tone: practical, confident, no hype.", platforms: ["LinkedIn", "Instagram", "X"], start_date: "2026-12-14", spreadsheet_id: "social-calendar-q4" },
    "tpl-mkt-claims-check": { text: "India's No.1 accounting software — guaranteed 50% faster month-end close. Free for 3 months! Hurry, offer ends tonight.", channel: "digital", category: "general" },
  },
};
