import { key, oauth, type Case } from "./types.js";

const hs = { app: "hubspot", creds: key({ token: "pat-1" }), origin: "https://api.hubapi.com", auth: ["authorization", "Bearer pat-1"] as [string, string] };
const inDays = (d: number) => Math.floor(Date.now() / 1000) + d * 86400;

export const salesCases: Case[] = [
  { app: "apollo", action: "apollo.people.match", input: { email: "rohan@mahindralogistics.example" }, creds: key({ api_key: "ap_1" }), origin: "https://api.apollo.io", path: "/api/v1/people/match?reveal_personal_emails=false&email=rohan%40mahindralogistics.example", method: "POST", auth: ["x-api-key", "ap_1"], reply: { person: { name: "Rohan Kulkarni", title: "Finance Controller", seniority: "manager", country: "India", organization: { name: "Mahindra Logistics", primary_domain: "mahindralogistics.example", industry: "logistics & supply chain", estimated_num_employees: 4200 } } }, expect: { found: true, title: "Finance Controller", country: "India", company: { name: "Mahindra Logistics", employees: 4200, industry: "logistics & supply chain" } } },
  {
    ...hs,
    action: "hubspot.companies.lookup",
    input: { domain: "https://www.MahindraLogistics.example/about" },
    before: [
      { origin: "https://api.hubapi.com", path: "/crm/v3/objects/companies/search", method: "POST", reply: { results: [{ id: "c1", properties: { name: "Mahindra Logistics", domain: "mahindralogistics.example", numberofemployees: "4200" } }] } },
      { origin: "https://api.hubapi.com", path: "/crm/v3/objects/companies/c1?associations=deals", reply: { id: "c1", associations: { deals: { results: [{ id: "d1", type: "company_to_deal" }, { id: "d2", type: "company_to_deal" }] } } } },
    ],
    path: "/crm/v3/objects/deals/batch/read",
    method: "POST",
    reply: { results: [{ id: "d1", properties: { dealname: "AP automation", amount: "2400000", dealstage: "contractsent", hs_is_closed: "false", hs_is_closed_won: "false" } }, { id: "d2", properties: { dealname: "Pilot", amount: "450000", dealstage: "closedwon", hs_is_closed: "true", hs_is_closed_won: "true" } }] },
    expect: { found: true, company: { id: "c1", employees: 4200 }, open_pipeline: 2400000, won_value: 450000 },
  },
  {
    ...hs,
    action: "hubspot.deals.open",
    input: {},
    before: [{ origin: "https://api.hubapi.com", path: "/crm/v3/owners?limit=100", reply: { results: [{ id: "51001", email: "priya@ledgerly.example", firstName: "Priya", lastName: "Sharma" }] } }],
    path: "/crm/v3/objects/deals/search",
    method: "POST",
    reply: { total: 1, results: [{ id: "d1", properties: { dealname: "Tata AutoComp", amount: "3600000", closedate: "2026-12-01T00:00:00Z", hubspot_owner_id: "51001", hs_next_step: "", hs_deal_stage_probability: "0.6" } }] },
    expect: { total: 1, deals: [{ id: "d1", owner: "Priya Sharma", owner_email: "priya@ledgerly.example", amount: 3600000, probability: 0.6 }] },
  },
  { ...hs, action: "hubspot.notes.create", input: { body: "Call summary", deal_id: "d1", contact_id: "c9" }, path: "/crm/v3/objects/notes", method: "POST", reply: { id: "n1" }, expect: { id: "n1", associated: 2 } },
  { ...hs, action: "hubspot.line_items.create", input: { deal_id: "d1", lines: [{ name: "Pro seats", quantity: 150, unit_price: 2400, discount_pct: 28 }] }, path: "/crm/v3/objects/line_items", method: "POST", reply: { id: "li1" }, expect: { created: 1, ids: ["li1"], list_total: 360000, net_total: 259200, discount_pct: 28 } },
  {
    app: "gcal",
    action: "gcal.events.external",
    input: { hours: 24, internal_domains: "ledgerly.in" },
    creds: oauth(),
    origin: "https://www.googleapis.com",
    path: /^\/calendar\/v3\/calendars\/primary\/events\?maxResults=100&orderBy=startTime&singleEvents=true&timeMax=.*&timeMin=/,
    auth: ["authorization", "Bearer tok"],
    reply: {
      items: [
        { id: "e1", summary: "Commercial review", start: { dateTime: "2026-12-10T11:00:00+05:30" }, end: { dateTime: "2026-12-10T11:45:00+05:30" }, attendees: [{ email: "priya@ledgerly.example", self: true, responseStatus: "accepted" }, { email: "arjun@ledgerly.in" }, { email: "rohan@mahindralogistics.example", displayName: "Rohan" }, { email: "room-blr@resource.calendar.google.com", resource: true }] },
        { id: "e2", summary: "Team standup", start: { dateTime: "2026-12-10T10:00:00+05:30" }, end: { dateTime: "2026-12-10T10:15:00+05:30" }, attendees: [{ email: "priya@ledgerly.example", self: true }, { email: "daniel@ledgerly.example" }] },
        { id: "e3", summary: "Declined demo", start: { dateTime: "2026-12-10T15:00:00+05:30" }, end: { dateTime: "2026-12-10T15:30:00+05:30" }, attendees: [{ email: "priya@ledgerly.example", self: true, responseStatus: "declined" }, { email: "x@acme.example" }] },
      ],
    },
    expect: { total: 1, meetings: [{ id: "e1", title: "Commercial review", external_attendees: [{ email: "rohan@mahindralogistics.example", name: "Rohan", domain: "mahindralogistics.example" }], domains: ["mahindralogistics.example"] }] },
  },
  {
    app: "stripe",
    action: "stripe.subscriptions.list",
    input: {},
    creds: key({ token: "sk_1" }),
    origin: "https://api.stripe.com",
    path: "/v1/subscriptions?status=all&limit=100&expand%5B%5D=data.customer",
    auth: ["authorization", "Bearer sk_1"],
    reply: {
      data: [
        { id: "sub_1", status: "active", currency: "inr", cancel_at_period_end: true, customer: { id: "cus_1", name: "Kaveri Pharma", email: "finance@kaveri.example" }, items: { data: [{ quantity: 10, current_period_end: inDays(21), price: { unit_amount: 2400000, currency: "inr", recurring: { interval: "year", interval_count: 1 }, nickname: "Enterprise annual" } }] } },
        { id: "sub_2", status: "past_due", currency: "usd", current_period_end: inDays(5), cancel_at_period_end: false, customer: "cus_2", items: { data: [{ quantity: 1, price: { unit_amount: 240000, currency: "usd", recurring: { interval: "month", interval_count: 1 } } }] } },
        { id: "sub_3", status: "canceled", currency: "usd", customer: "cus_3", items: { data: [] } },
      ],
    },
    expect: { total: 2, subscriptions: [{ id: "sub_1", email: "finance@kaveri.example", mrr: 20000, days_to_renewal: 21, cancel_at_period_end: true, plan: "Enterprise annual" }, { id: "sub_2", customer_id: "cus_2", status: "past_due", mrr: 2400, days_to_renewal: 5 }] },
  },
];
