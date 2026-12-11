import { key, type Case } from "./types.js";

const creds = key({ company: "kesarfoods", token: "bhrkey" });
const base = { app: "bamboohr", creds, origin: "https://api.bamboohr.com", auth: ["authorization", `Basic ${Buffer.from("bhrkey:x").toString("base64")}`] as [string, string] };
const okta = { app: "okta", creds: key({ domain: "kesar.okta.com", token: "o" }), origin: "https://kesar.okta.com", auth: ["authorization", "SSWS o"] as [string, string] };

export const hrCases: Case[] = [
  {
    ...base,
    action: "bamboohr.employees.directory",
    input: { department: "Sales" },
    path: "/api/gateway.php/kesarfoods/v1/employees/directory",
    reply: { fields: [], employees: [{ id: "4102", displayName: "Arjun Nair", workEmail: "arjun@kesarfoods.in", jobTitle: "Sales Manager", department: "Sales", location: "Mumbai", supervisor: "Vikram Shah" }, { id: "4103", displayName: "Divya Menon", department: "Finance" }] },
    expect: { total: 1, employees: [{ id: "4102", name: "Arjun Nair", email: "arjun@kesarfoods.in", supervisor: "Vikram Shah" }] },
  },
  {
    ...base,
    action: "bamboohr.employees.get",
    input: { employee_id: "4104" },
    path: "/api/gateway.php/kesarfoods/v1/employees/4104/?fields=firstName,lastName,displayName,workEmail,jobTitle,department,location,hireDate,terminationDate,status,supervisor,employeeNumber",
    reply: { id: "4104", firstName: "Rohit", lastName: "Deshmukh", workEmail: "rohit@kesarfoods.in", hireDate: "2021-03-15", terminationDate: "0000-00-00", status: "Active" },
    expect: { id: "4104", name: "Rohit Deshmukh", work_email: "rohit@kesarfoods.in", hire_date: "2021-03-15", termination_date: null, status: "Active" },
  },
  {
    ...base,
    action: "bamboohr.time_off.requests",
    input: { start: "2026-09-01", end: "2026-12-31", status: "requested" },
    path: "/api/gateway.php/kesarfoods/v1/time_off/requests/?start=2026-09-01&end=2026-12-31&status=requested",
    reply: [{ id: "77", employeeId: "4104", name: "Rohit Deshmukh", status: { status: "requested", lastChanged: "2026-12-04" }, start: "2026-12-15", end: "2026-12-16", created: "2026-12-04", type: { id: "1", name: "Casual leave" }, amount: { unit: "days", amount: "2" }, notes: { employee: "family function" } }],
    expect: { total: 1, requests: [{ id: "77", employee_id: "4104", status: "requested", type: "Casual leave", amount: 2, unit: "days" }] },
  },
  {
    ...base,
    action: "bamboohr.time_off.whos_out",
    input: { start: "2026-12-01", end: "2026-12-31" },
    path: "/api/gateway.php/kesarfoods/v1/time_off/whos_out/?start=2026-12-01&end=2026-12-31",
    reply: [{ id: 1, type: "holiday", name: "Christmas", start: "2026-12-25", end: "2026-12-25" }, { id: 2, type: "timeOff", employeeId: 4102, name: "Arjun Nair", start: "2026-12-11", end: "2026-12-13" }],
    expect: { total: 2, holidays: 1, entries: [{ type: "holiday", name: "Christmas" }, { type: "timeOff", employee_id: "4102" }] },
  },
  {
    ...okta,
    action: "okta.users.deactivate",
    input: { user: "rohit@kesarfoods.in" },
    before: [{ origin: "https://kesar.okta.com", path: "/api/v1/users/rohit%40kesarfoods.in", reply: { id: "00u1", status: "ACTIVE", profile: { login: "rohit@kesarfoods.in" } } }],
    path: "/api/v1/users/00u1/lifecycle/deactivate?sendEmail=false",
    method: "POST",
    reply: {},
    expect: { deactivated: true, user: "rohit@kesarfoods.in", status: "DEPROVISIONED" },
  },
];
