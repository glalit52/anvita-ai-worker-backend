/**
 * Security analytics for the Cyber Security AI Employees: CVSS v3.1 scoring, access reviews and
 * phishing indicators. Deterministic so triage decisions are explainable.
 */

// ─── CVSS v3.1 ─────────────────────────────────────────────────────────────────

const W = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  PR: { U: { N: 0.85, L: 0.62, H: 0.27 }, C: { N: 0.85, L: 0.68, H: 0.5 } },
  UI: { N: 0.85, R: 0.62 },
  CIA: { H: 0.56, L: 0.22, N: 0 },
} as const;

/** CVSS v3.1 "round up" to one decimal, per the specification's floating-point-safe definition. */
function roundUp(x: number) {
  const i = Math.round(x * 100_000);
  return i % 10_000 === 0 ? i / 100_000 : (Math.floor(i / 10_000) + 1) / 10;
}

export function cvss31(vector: string) {
  const v = String(vector ?? "").trim().replace(/^CVSS:3\.[01]\//, "");
  const m = Object.fromEntries(v.split("/").map((p) => p.split(":") as [string, string]));
  for (const k of ["AV", "AC", "PR", "UI", "S", "C", "I", "A"]) if (!m[k]) throw new Error(`The vector is missing ${k} (e.g. CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H)`);
  const scope = m.S as "U" | "C";
  const av = W.AV[m.AV as keyof typeof W.AV];
  const ac = W.AC[m.AC as keyof typeof W.AC];
  const pr = W.PR[scope]?.[m.PR as "N" | "L" | "H"];
  const ui = W.UI[m.UI as keyof typeof W.UI];
  const [c, i, a] = [m.C, m.I, m.A].map((x) => W.CIA[x as keyof typeof W.CIA]);
  if ([av, ac, pr, ui, c, i, a].some((x) => x === undefined) || !["U", "C"].includes(scope)) throw new Error("The vector has an invalid metric value");
  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = scope === "U" ? 6.42 * iss : 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15;
  const exploitability = 8.22 * av * ac * pr * ui;
  const base = impact <= 0 ? 0 : scope === "U" ? roundUp(Math.min(impact + exploitability, 10)) : roundUp(Math.min(1.08 * (impact + exploitability), 10));
  const severity = base === 0 ? "None" : base < 4 ? "Low" : base < 7 ? "Medium" : base < 9 ? "High" : "Critical";
  return { vector: `CVSS:3.1/${v}`, baseScore: base, severity, impact: Math.round(impact * 10) / 10, exploitability: Math.round(exploitability * 10) / 10 };
}

/** Patch SLA by severity (days), a common default that teams can override. */
export const PATCH_SLA_DAYS: Record<string, number> = { Critical: 7, High: 30, Medium: 90, Low: 180, None: 365 };

// ─── Access review ─────────────────────────────────────────────────────────────

export interface Account { email: string; name?: string; status?: string; lastLogin?: string | null; mfa?: boolean; isAdmin?: boolean; department?: string; createdAt?: string }

/**
 * Quarterly user access review: leavers still active, dormant accounts, admins without MFA,
 * excessive admins, and accounts outside company domains.
 */
export function accessReview(accounts: Account[], opts: { leavers?: string[]; staleDays?: number; companyDomains?: string[]; asOf?: string } = {}) {
  const asOf = opts.asOf ? new Date(opts.asOf) : new Date();
  const stale = opts.staleDays ?? 90;
  const leavers = new Set((opts.leavers ?? []).map((e) => e.toLowerCase().trim()));
  const domains = (opts.companyDomains ?? []).map((d) => d.toLowerCase());
  const findings: { email: string; severity: "high" | "medium" | "low"; issue: string; action: string }[] = [];
  const active = accounts.filter((a) => !a.status || /active|enabled|provisioned/i.test(a.status));
  for (const a of active) {
    const email = a.email.toLowerCase();
    if (leavers.has(email)) findings.push({ email, severity: "high", issue: "Leaver still has an active account", action: "Deactivate today and transfer ownership of their files" });
    if (a.isAdmin && a.mfa === false) findings.push({ email, severity: "high", issue: "Admin without MFA", action: "Enforce MFA or remove admin rights" });
    else if (a.mfa === false) findings.push({ email, severity: "medium", issue: "MFA not enrolled", action: "Require MFA enrolment" });
    const last = a.lastLogin ? new Date(a.lastLogin) : null;
    const idle = last ? Math.floor((asOf.getTime() - last.getTime()) / 86_400_000) : null;
    if (idle === null) findings.push({ email, severity: "medium", issue: "Never signed in", action: "Confirm the account is needed, otherwise deactivate" });
    else if (idle > stale) findings.push({ email, severity: a.isAdmin ? "high" : "medium", issue: `No sign-in for ${idle} days`, action: "Confirm with the manager, otherwise deactivate" });
    if (domains.length && !domains.some((d) => email.endsWith(`@${d}`))) findings.push({ email, severity: a.isAdmin ? "high" : "low", issue: "Account outside company domains", action: "Confirm it's an approved contractor or guest with an end date" });
  }
  const admins = active.filter((a) => a.isAdmin).length;
  if (active.length >= 10 && admins / active.length > 0.1) findings.push({ email: "*", severity: "medium", issue: `${admins} of ${active.length} active accounts are admins (> 10%)`, action: "Reduce standing admin rights; use just-in-time elevation" });
  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((x, y) => order[x.severity] - order[y.severity]);
  return { accounts: accounts.length, active: active.length, admins, findings: findings.length, high: findings.filter((f) => f.severity === "high").length, items: findings };
}

// ─── Phishing indicators ───────────────────────────────────────────────────────

const URGENCY = /\b(urgent|immediately|asap|within 24 hours|account (will be )?(suspended|locked|closed)|verify your (account|identity)|password (expires|expired)|final notice|wire|gift cards?|kindly)\b/i;
const RISKY_TLD = /\.(zip|mov|top|xyz|click|gq|tk|ml|cf|ga|work|support|rest|country|kim|men)$/i;
const BRANDS = ["microsoft", "office365", "google", "paypal", "amazon", "apple", "docusign", "dhl", "fedex", "hdfc", "icici", "sbi", "axis", "paytm", "phonepe", "razorpay", "incometax", "gst"];

function levenshtein(a: string, b: string) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

const domainOf = (addr: string) => (/@([^>\s]+)/.exec(addr)?.[1] ?? "").toLowerCase().replace(/[>"]/g, "");
const registrable = (host: string) => host.split(".").slice(-2).join(".");

/**
 * Score a reported email for phishing signals (0-100). Signals are explained so analysts and
 * the reporting employee can see why. Doesn't open links or attachments.
 */
export function phishingSignals(mail: { from: string; replyTo?: string; subject?: string; body?: string; links?: { text?: string; url: string }[]; attachments?: string[]; authResults?: string }, opts: { companyDomains?: string[] } = {}) {
  const signals: { signal: string; weight: number }[] = [];
  const add = (signal: string, weight: number) => signals.push({ signal, weight });
  const fromDomain = domainOf(mail.from);
  const company = (opts.companyDomains ?? []).map((d) => d.toLowerCase());
  const displayName = (/^\s*"?([^"<]+?)"?\s*</.exec(mail.from)?.[1] ?? "").toLowerCase();

  if (mail.replyTo && domainOf(mail.replyTo) && domainOf(mail.replyTo) !== fromDomain) add(`Reply-To (${domainOf(mail.replyTo)}) differs from the sender domain (${fromDomain})`, 20);
  for (const d of company) {
    const dist = levenshtein(registrable(fromDomain), registrable(d));
    if (fromDomain !== d && dist > 0 && dist <= 2) add(`Sender domain ${fromDomain} looks like your domain ${d}`, 35);
    if (displayName && company.length && displayName.includes(d.split(".")[0]) && fromDomain !== d) add(`Display name mentions ${d} but the mail comes from ${fromDomain}`, 25);
  }
  for (const b of BRANDS) if (displayName.includes(b) && !fromDomain.includes(b)) add(`Display name claims "${b}" but the sender domain is ${fromDomain}`, 25);
  if (/spf=(fail|softfail)|dkim=fail|dmarc=fail/i.test(mail.authResults ?? "")) add("Sender authentication failed (SPF/DKIM/DMARC)", 30);
  const text = `${mail.subject ?? ""}\n${mail.body ?? ""}`;
  if (URGENCY.test(text)) add("Urgent or threatening language", 15);
  if (/\b(password|otp|one.?time password|pin|cvv|bank details|login credentials)\b/i.test(text)) add("Asks for credentials, OTP or banking details", 25);
  if (/\b(change (of|in) bank|new bank account|updated? (our )?bank details)\b/i.test(text)) add("Requests a change of bank details (invoice fraud pattern)", 30);
  for (const l of mail.links ?? []) {
    let host = "";
    try {
      host = new URL(l.url).hostname.toLowerCase();
    } catch {
      add(`Malformed link: ${l.url}`, 10);
      continue;
    }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) add(`Link goes to a raw IP address (${host})`, 25);
    if (RISKY_TLD.test(host)) add(`Link uses a high-risk domain ending (${host})`, 15);
    if (host.startsWith("xn--") || host.includes(".xn--")) add(`Link uses a look-alike (punycode) domain (${host})`, 25);
    const shown = (/(?:https?:\/\/)?([a-z0-9.-]+\.[a-z]{2,})/i.exec(l.text ?? "")?.[1] ?? "").toLowerCase();
    if (shown && registrable(shown) !== registrable(host)) add(`Link text shows ${shown} but goes to ${host}`, 30);
  }
  for (const a of mail.attachments ?? []) if (/\.(exe|scr|js|vbs|bat|cmd|iso|img|lnk|hta|html?|zip|rar|7z|docm|xlsm)$/i.test(a)) add(`Risky attachment type: ${a}`, 20);
  const score = Math.min(100, signals.reduce((s, x) => s + x.weight, 0));
  const verdict = score >= 60 ? "likely phishing" : score >= 30 ? "suspicious" : "no strong indicators";
  return { score, verdict, signals: signals.sort((a, b) => b.weight - a.weight), recommendation: score >= 60 ? "Quarantine, block the sender and look for other recipients" : score >= 30 ? "Hold and verify with the sender through a known channel" : "Release unless the reporter has other concerns" };
}
