import { key, oauth, type Case } from "./types.js";

const cs = { app: "crowdstrike", creds: key({ domain: "api.crowdstrike.com", client_id: "cid", client_secret: "csec" }), origin: "https://api.crowdstrike.com", auth: ["authorization", "Bearer cstok"] as [string, string] };
const okta = { app: "okta", creds: key({ domain: "kesar.okta.com", token: "o" }), origin: "https://kesar.okta.com", auth: ["authorization", "SSWS o"] as [string, string] };
const oktaUser = { origin: "https://kesar.okta.com", path: "/api/v1/users/f%40k.in", reply: { id: "u1", status: "ACTIVE", profile: { login: "f@k.in" } } };
const vtUrl = Buffer.from("https://evil.example/login").toString("base64url");

export const securityCases: Case[] = [
  // The first Falcon case also exchanges the client credentials for a token (cached for the rest).
  {
    ...cs,
    action: "crowdstrike.alerts.list",
    input: { since: "2026-12-09T00:00:00Z", status: "new" },
    before: [
      { origin: "https://api.crowdstrike.com", path: "/oauth2/token", method: "POST", reply: { access_token: "cstok", expires_in: 1799, token_type: "bearer" } },
      { origin: "https://api.crowdstrike.com", path: "/alerts/queries/alerts/v2?filter=created_timestamp%3A%3E%272026-12-09T00%3A00%3A00Z%27%2Bstatus%3A%27new%27&sort=created_timestamp.desc&limit=50", reply: { resources: ["ind:d1:1"] } },
    ],
    path: "/alerts/entities/alerts/v2",
    method: "POST",
    reply: { resources: [{ composite_id: "ind:d1:1", display_name: "LSASS memory access", severity: 70, severity_name: "High", status: "new", tactic: "Credential Access", technique_id: "T1003.001", technique: "LSASS Memory", sha256: "a".repeat(64), device: { hostname: "FIN-LT-0142", device_id: "d1", external_ip: "185.220.101.47", platform_name: "Windows" } }] },
    expect: { total: 1, alerts: [{ id: "ind:d1:1", source: "crowdstrike", severity: "high", hostname: "FIN-LT-0142", device_id: "d1", techniques: ["T1003.001"], indicators: { ips: ["185.220.101.47"], hashes: ["a".repeat(64)] } }], by_severity: { high: 1 } },
  },
  { ...cs, action: "crowdstrike.hosts.contain", input: { device_ids: ["d1"], hostname: "FIN-LT-0142", reason: "LSASS dump" }, path: "/devices/entities/devices-actions/v2?action_name=contain", method: "POST", reply: { resources: [{ id: "d1", path: "/devices/entities/devices/v1?ids=d1" }], errors: [] }, expect: { requested: true, device_ids: ["d1"], status: "containment_pending" } },
  { ...cs, action: "crowdstrike.hosts.lift_containment", input: { device_ids: "d1" }, path: "/devices/entities/devices-actions/v2?action_name=lift_containment", method: "POST", reply: { resources: [{ id: "d1" }], errors: [] }, expect: { requested: true, device_ids: ["d1"] } },
  {
    app: "msdefender",
    action: "msdefender.alerts.list",
    input: { since: "2026-12-09T00:00:00Z" },
    creds: oauth(),
    origin: "https://graph.microsoft.com",
    path: "/v1.0/security/alerts_v2?$filter=createdDateTime%20ge%202026-12-09T00%3A00%3A00Z%20and%20status%20eq%20'new'&$top=50",
    auth: ["authorization", "Bearer tok"],
    reply: { value: [{ id: "da1", title: "Suspicious inbox forwarding rule", severity: "medium", status: "new", createdDateTime: "2026-12-09T05:00:00Z", mitreTechniques: ["T1114.003"], alertWebUrl: "https://security.microsoft.com/alerts/da1", evidence: [{ "@odata.type": "#microsoft.graph.security.ipEvidence", ipAddress: "45.95.147.236" }, { "@odata.type": "#microsoft.graph.security.deviceEvidence", deviceDnsName: "SALES-LT-0211", mdeDeviceId: "m1", osPlatform: "Windows11" }, { "@odata.type": "#microsoft.graph.security.userEvidence", userAccount: { userPrincipalName: "a@k.in" } }, { "@odata.type": "#microsoft.graph.security.fileEvidence", fileDetails: { sha256: "b".repeat(64) } }] }] },
    expect: { total: 1, alerts: [{ id: "da1", source: "msdefender", severity: "medium", hostname: "SALES-LT-0211", device_id: "m1", user: "a@k.in", techniques: ["T1114.003"], indicators: { ips: ["45.95.147.236"], hashes: ["b".repeat(64)] } }] },
  },
  { app: "msdefender", action: "msdefender.alerts.update", input: { alert_id: "da1", status: "resolved", classification: "falsePositive" }, creds: oauth(), origin: "https://graph.microsoft.com", path: "/v1.0/security/alerts_v2/da1", method: "PATCH", auth: ["authorization", "Bearer tok"], reply: { id: "da1", status: "resolved", classification: "falsePositive" }, expect: { id: "da1", status: "resolved", classification: "falsePositive" } },
  { app: "virustotal", action: "virustotal.lookup", input: { indicator: "hxxps://evil[.]example/login" }, creds: key({ token: "vt" }), origin: "https://www.virustotal.com", path: `/api/v3/urls/${vtUrl}`, auth: ["x-apikey", "vt"], reply: { data: { id: "u-123", attributes: { last_analysis_stats: { malicious: 7, suspicious: 1, harmless: 60, undetected: 10 }, reputation: -30, last_analysis_date: 1765238400 } } }, expect: { indicator: "https://evil.example/login", type: "url", found: true, verdict: "malicious", malicious: 7, link: "https://www.virustotal.com/gui/url/u-123" } },
  { app: "abuseipdb", action: "abuseipdb.check", input: { ip: "185.220.101.47" }, creds: key({ token: "ab" }), origin: "https://api.abuseipdb.com", path: "/api/v2/check?ipAddress=185.220.101.47&maxAgeInDays=90", auth: ["key", "ab"], reply: { data: { ipAddress: "185.220.101.47", isPublic: true, abuseConfidenceScore: 100, countryCode: "DE", usageType: "Data Center/Web Hosting/Transit", isp: "Tor", totalReports: 1500, isTor: true, isWhitelisted: false } }, expect: { ip: "185.220.101.47", abuse_score: 100, verdict: "malicious", reports: 1500, tor: true } },
  {
    app: "nvd",
    action: "nvd.cves.get",
    input: { cve_ids: ["CVE-2021-44228", "cve-2023-44487", "not-a-cve"] },
    creds: key({ url: "https://services.nvd.nist.gov/rest/json/cves/2.0", token: "nvdkey" }),
    origin: "https://services.nvd.nist.gov",
    path: /^\/rest\/json\/cves\/2\.0\?cveId=CVE-20(21-44228|23-44487)$/,
    times: 2,
    auth: ["apikey", "nvdkey"],
    reply: { totalResults: 1, vulnerabilities: [{ cve: { id: "CVE-2021-44228", vulnStatus: "Analyzed", descriptions: [{ lang: "en", value: "Log4Shell" }], metrics: { cvssMetricV31: [{ source: "nvd@nist.gov", type: "Primary", cvssData: { version: "3.1", baseScore: 10, baseSeverity: "CRITICAL", vectorString: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H" } }] }, weaknesses: [{ description: [{ lang: "en", value: "CWE-502" }] }], cisaExploitAdd: "2021-12-10", cisaActionDue: "2021-12-24", cisaRequiredAction: "Apply updates" } }] },
    expect: { total: 2, cves: [{ id: "CVE-2021-44228", cvss: 10, severity: "critical", cvss_version: "3.1", cwes: ["CWE-502"], kev: { added: "2021-12-10", due: "2021-12-24" } }, { id: "CVE-2021-44228" }] },
  },
  { app: "cisa_kev", action: "cisa_kev.lookup", input: { cve_ids: ["CVE-2021-44228", "CVE-2024-29180"], added_since: "2026-12-01" }, creds: key({ url: "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json" }), origin: "https://www.cisa.gov", path: "/sites/default/files/feeds/known_exploited_vulnerabilities.json", auth: ["accept", "application/json"], reply: { title: "CISA Catalog of Known Exploited Vulnerabilities", catalogVersion: "2026.12.08", dateReleased: "2026-12-08T17:00:00.000Z", count: 2, vulnerabilities: [{ cveID: "CVE-2021-44228", vendorProject: "Apache", product: "Log4j2", vulnerabilityName: "Apache Log4j2 Remote Code Execution Vulnerability", dateAdded: "2021-12-10", shortDescription: "…", requiredAction: "Apply updates per vendor instructions.", dueDate: "2021-12-24", knownRansomwareCampaignUse: "Known", notes: "" }, { cveID: "CVE-2026-1111", vendorProject: "Acme", product: "Gateway", vulnerabilityName: "Acme Gateway RCE", dateAdded: "2026-12-05", dueDate: "2026-12-26", knownRansomwareCampaignUse: "Unknown" }] }, expect: { catalog_version: "2026.12.08", checked: 2, matches: [{ cve: "CVE-2021-44228", ransomware: true, due_date: "2021-12-24" }], not_listed: ["CVE-2024-29180"], recent: [{ cve: "CVE-2026-1111", ransomware: false }] } },
  {
    app: "github",
    action: "github.dependabot.alerts",
    input: { org: "kesar", severity: "critical, high" },
    creds: key({ token: "ghp" }),
    origin: "https://api.github.com",
    path: "/orgs/kesar/dependabot/alerts?state=open&per_page=100&sort=created&direction=desc&severity=critical%2Chigh",
    auth: ["authorization", "Bearer ghp"],
    reply: [{ number: 11, state: "open", dependency: { package: { ecosystem: "maven", name: "org.apache.logging.log4j:log4j-core" }, manifest_path: "pom.xml", scope: "runtime" }, security_advisory: { ghsa_id: "GHSA-jfh8-c2jp-5v3q", cve_id: "CVE-2021-44228", summary: "Log4Shell", severity: "critical", cvss: { score: 10, vector_string: "CVSS:3.1/…" } }, security_vulnerability: { severity: "critical", vulnerable_version_range: "< 2.15.0", first_patched_version: { identifier: "2.15.0" } }, html_url: "https://github.com/kesar/order-service/security/dependabot/11", created_at: "2026-10-30T00:00:00Z", repository: { full_name: "kesar/order-service" } }],
    expect: { total: 1, alerts: [{ number: 11, repo: "kesar/order-service", package: "org.apache.logging.log4j:log4j-core", scope: "runtime", severity: "critical", cvss: 10, cve: "CVE-2021-44228", ghsa: "GHSA-jfh8-c2jp-5v3q", patched_version: "2.15.0" }] },
  },
  {
    ...okta,
    action: "okta.users.audit",
    input: { dormant_days: 90 },
    before: [
      { origin: "https://kesar.okta.com", path: "/api/v1/users?limit=200&search=status%20eq%20%22ACTIVE%22", reply: [{ id: "u1", status: "ACTIVE", created: "2020-01-01T00:00:00.000Z", lastLogin: "2021-01-01T00:00:00.000Z", profile: { login: "deepak@k.in", email: "deepak@k.in", firstName: "Deepak", lastName: "Iyer", department: "IT", manager: "Sara Thomas" } }] },
      { origin: "https://kesar.okta.com", path: "/api/v1/users/u1/factors", reply: [{ id: "f1", factorType: "sms", provider: "OKTA", status: "ACTIVE" }, { id: "f2", factorType: "webauthn", provider: "FIDO", status: "PENDING_ACTIVATION" }] },
    ],
    path: "/api/v1/users/u1/roles",
    reply: [{ id: "r1", type: "ORG_ADMIN", label: "Organization Administrator", status: "ACTIVE" }],
    expect: { dormant_days: 90, truncated: false, summary: { users: 1, mfa_coverage_pct: 100, dormant: 1, admins: 1, admins_without_mfa: 0 }, users: [{ id: "u1", login: "deepak@k.in", name: "Deepak Iyer", factors: ["sms"], mfa_enrolled: true, phishing_resistant: false, weak_mfa_only: true, admin_roles: ["ORG_ADMIN"] }] },
  },
  { ...okta, action: "okta.users.deactivate", input: { user: "f@k.in", reason: "Dormant 142 days" }, before: [oktaUser], path: "/api/v1/users/u1/lifecycle/deactivate?sendEmail=false", method: "POST", reply: {}, expect: { deactivated: true, user: "f@k.in", id: "u1", previous_status: "ACTIVE" } },
  { ...okta, action: "okta.users.suspend", input: { user: "f@k.in", reason: "Suspected compromise" }, before: [oktaUser], path: "/api/v1/users/u1/lifecycle/suspend", method: "POST", reply: {}, expect: { suspended: true, user: "f@k.in", id: "u1" } },
];
