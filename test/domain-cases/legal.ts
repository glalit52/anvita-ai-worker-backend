import { oauth, type Case } from "./types.js";

const ds = { app: "docusign", creds: oauth({ account_id: "acc-123", base_uri: "https://na3.docusign.net" }), origin: "https://na3.docusign.net", auth: ["authorization", "Bearer tok"] as [string, string] };
const drive = { app: "gdrive", creds: oauth(), origin: "https://www.googleapis.com", auth: ["authorization", "Bearer tok"] as [string, string] };
const sent = new Date(Date.now() - 5 * 86400_000).toISOString();

export const legalCases: Case[] = [
  {
    ...ds,
    action: "docusign.envelopes.list",
    input: { from_date: "2026-10-01" },
    path: "/restapi/v2.1/accounts/acc-123/envelopes?from_date=2026-10-01&status=sent%2Cdelivered&include=recipients",
    reply: { resultSetSize: "1", envelopes: [{ envelopeId: "env-1", status: "sent", emailSubject: "Order form — Reliance Retail", sentDateTime: sent, statusChangedDateTime: sent, recipients: { signers: [{ name: "Anand Mehta", email: "anand@ril.example", status: "sent", routingOrder: "1" }, { name: "Sneha Kulkarni", email: "sneha@kesarfoods.in", status: "completed", routingOrder: "2" }] } }] },
    expect: { total: 1, envelopes: [{ id: "env-1", status: "sent", days_pending: 5, signers_total: 2, pending_signers: [{ name: "Anand Mehta", email: "anand@ril.example" }] }] },
  },
  {
    ...ds,
    action: "docusign.envelopes.create",
    input: { subject: "Mutual NDA — Zepto", text: "NDA text /sn1/", file_name: "Mutual NDA.txt", signers: [{ name: "Priyanka Rao", email: "legal@zepto.example" }, { name: "No email" }] },
    path: "/restapi/v2.1/accounts/acc-123/envelopes",
    method: "POST",
    reply: { envelopeId: "env-2", status: "sent", statusDateTime: "2026-12-09T06:00:00Z" },
    expect: { envelope_id: "env-2", status: "sent", signers: 1 },
  },
  {
    ...ds,
    action: "docusign.envelopes.resend",
    input: { envelope_id: "4f1c9a2e-7b3d-4e2a-9c1f-000000000001" },
    path: "/restapi/v2.1/accounts/acc-123/envelopes/4f1c9a2e-7b3d-4e2a-9c1f-000000000001?resend_envelope=true",
    method: "PUT",
    reply: { envelopeId: "4f1c9a2e-7b3d-4e2a-9c1f-000000000001" },
    expect: { resent: true },
  },
  {
    // Without connect-time facts the driver finds the default account via /oauth/userinfo.
    ...ds,
    creds: oauth(),
    action: "docusign.envelopes.list",
    input: { from_date: "2026-11-01", status: "sent" },
    before: [{ origin: "https://account.docusign.com", path: "/oauth/userinfo", reply: { email: "legal@kesarfoods.in", accounts: [{ account_id: "acc-9", base_uri: "https://in.docusign.net", is_default: true }] } }],
    origin: "https://in.docusign.net",
    path: "/restapi/v2.1/accounts/acc-9/envelopes?from_date=2026-11-01&status=sent&include=recipients",
    reply: { envelopes: [] },
    expect: { total: 0, envelopes: [] },
  },
  {
    ...drive,
    action: "gdrive.folder.list",
    input: { folder_id: "1KesarContracts" },
    path: /^\/drive\/v3\/files\?.*includeItemsFromAllDrives=true.*&q=%271KesarContracts%27\+in\+parents\+and\+trashed\+%3D\+false.*&supportsAllDrives=true$/,
    reply: { files: [{ id: "doc1", name: "MSA - Taj Hotels", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-11-02T10:00:00Z", webViewLink: "https://docs.google.com/document/d/doc1/edit", owners: [{ emailAddress: "vikram@kesarfoods.in" }] }] },
    expect: { total: 1, files: [{ id: "doc1", name: "MSA - Taj Hotels", owner: "vikram@kesarfoods.in" }] },
  },
  {
    ...drive,
    action: "gdrive.files.export_text",
    input: { file_id: "1docTaj" },
    before: [{ origin: "https://www.googleapis.com", path: "/drive/v3/files/1docTaj?fields=id,name,mimeType,modifiedTime,webViewLink&supportsAllDrives=true", reply: { id: "doc1", name: "MSA - Taj Hotels", mimeType: "application/vnd.google-apps.document", webViewLink: "https://docs.google.com/document/d/doc1/edit" } }],
    path: "/drive/v3/files/1docTaj/export?mimeType=text%2Fplain",
    reply: "Effective Date: 2025-03-01\nTerm: 24 months",
    expect: { id: "1docTaj", supported: true, text: "Effective Date: 2025-03-01\nTerm: 24 months" },
  },
];
