import { key, type Case } from "./types.js";

const gh = { app: "github", creds: key({ token: "ghp" }), origin: "https://api.github.com", auth: ["authorization", "Bearer ghp"] as [string, string] };
const hs = { app: "hubspot", creds: key({ token: "pat-1" }), origin: "https://api.hubapi.com", auth: ["authorization", "Bearer pat-1"] as [string, string] };
const zd = { app: "zendesk", creds: key({ subdomain: "kesar", email: "a@b.com", token: "zd" }), origin: "https://kesar.zendesk.com", auth: ["authorization", `Basic ${Buffer.from("a@b.com/token:zd").toString("base64")}`] as [string, string] };
const zdUser = { origin: "https://kesar.zendesk.com", path: "/api/v2/users/search.json?query=meera%40example.com", reply: { users: [{ id: 99, name: "Other", email: "meera.other@example.com" }, { id: 381, name: "Meera Iyer", email: "Meera@Example.com", role: "end-user", tags: ["vip"], created_at: "2024-03-02T10:00:00Z" }] } };

export const complianceCases: Case[] = [
  {
    ...gh,
    action: "github.branch_protection.audit",
    input: { org: "kesar" },
    before: [{ origin: "https://api.github.com", path: "/orgs/kesar/repos?type=all&sort=pushed&per_page=100", reply: [{ full_name: "kesar/api", default_branch: "main", private: true }, { full_name: "kesar/old", default_branch: "master", archived: true }] }],
    path: "/repos/kesar/api/branches/main/protection",
    reply: { required_pull_request_reviews: { required_approving_review_count: 2, require_code_owner_reviews: true, dismiss_stale_reviews: true }, required_status_checks: { strict: true, contexts: ["ci"] }, enforce_admins: { enabled: true }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false }, required_signatures: { enabled: false } },
    expect: { summary: { repos: 1, protected: 1, unprotected: 0, with_required_reviews: 1, force_pushes_allowed: 0 }, repos: [{ repo: "kesar/api", branch: "main", protected: true, source: "branch_protection", required_reviews: 2, code_owner_reviews: true, enforce_admins: true, force_pushes_allowed: false }] },
  },
  {
    ...hs,
    action: "hubspot.contacts.export",
    input: { email: "Meera@Example.com" },
    before: [{ origin: "https://api.hubapi.com", path: "/crm/v3/properties/contacts?archived=false", reply: { results: [{ name: "email", label: "Email" }, { name: "firstname", label: "First Name" }, { name: "phone", label: "Phone Number" }] } }],
    path: "/crm/v3/objects/contacts/batch/read",
    method: "POST",
    reply: { status: "COMPLETE", results: [{ id: "501", properties: { email: "meera@example.com", firstname: "Meera", phone: null, hs_object_id: "501" }, createdAt: "2024-02-11T09:12:00Z" }] },
    expect: { found: true, contact_id: "501", field_count: 2, fields: [{ property: "email", label: "Email", value: "meera@example.com" }, { property: "firstname", label: "First Name", value: "Meera" }] },
  },
  { ...hs, action: "hubspot.contacts.gdpr_delete", input: { email: "meera@example.com", request_id: "DSR-1" }, path: "/crm/v3/objects/contacts/gdpr-delete", method: "POST", reply: "", expect: { erased: true, system: "hubspot", email: "meera@example.com" } },
  {
    ...zd,
    action: "zendesk.users.export",
    input: { email: "meera@example.com" },
    before: [zdUser],
    path: "/api/v2/users/381/tickets/requested.json",
    reply: { count: 1, tickets: [{ id: 48211, subject: "Order arrived damaged", status: "solved", created_at: "2026-10-01T00:00:00Z", via: { channel: "email" } }] },
    expect: { found: true, user: { id: 381, name: "Meera Iyer", tags: ["vip"] }, ticket_count: 1, tickets: [{ id: 48211, status: "solved", channel: "email" }] },
  },
  {
    ...zd,
    action: "zendesk.users.erase",
    input: { email: "meera@example.com" },
    before: [zdUser, { origin: "https://kesar.zendesk.com", path: "/api/v2/users/381.json", method: "DELETE", reply: { user: { id: 381, active: false } } }],
    path: "/api/v2/deleted_users/381.json",
    method: "DELETE",
    reply: "",
    expect: { erased: true, system: "zendesk", user_id: "381" },
  },
];
