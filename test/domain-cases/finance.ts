import { key, oauth, type Case } from "./types.js";

const tallyCreds = key({ url: "https://tally.kesar.in", company: "Kesar Foods", username: "u", password: "p" });
const tally = { app: "tally", creds: tallyCreds, origin: "https://tally.kesar.in", path: "/", method: "POST", xml: true, auth: ["authorization", `Basic ${Buffer.from("u:p").toString("base64")}`] as [string, string] };
const zoho = { app: "zoho", creds: oauth({ apiDomain: "https://www.zohoapis.in" }), origin: "https://www.zohoapis.in", auth: ["authorization", "Zoho-oauthtoken tok"] as [string, string] };
const rzp = { app: "razorpay", creds: key({ key_id: "rzp", key_secret: "s" }), origin: "https://api.razorpay.com", auth: ["authorization", `Basic ${Buffer.from("rzp:s").toString("base64")}`] as [string, string] };

// Day Book: a bank payment (cheque) and a journal that doesn't touch the bank.
const dayBook = `<ENVELOPE><BODY><DATA>
<TALLYMESSAGE><VOUCHER VCHTYPE="Payment" ACTION="Create"><DATE>20261106</DATE><GUID>g-1</GUID><VOUCHERTYPENAME>Payment</VOUCHERTYPENAME><VOUCHERNUMBER>P/1102</VOUCHERNUMBER><PARTYLEDGERNAME>Sharma Packaging Pvt Ltd</PARTYLEDGERNAME><NARRATION>Chq 004512 &amp; TDS</NARRATION><ENTEREDBY>priya</ENTEREDBY>
<ALLLEDGERENTRIES.LIST><LEDGERNAME>Sharma Packaging Pvt Ltd</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-184320.00</AMOUNT></ALLLEDGERENTRIES.LIST><ALLLEDGERENTRIES.LIST><LEDGERNAME>HDFC Bank</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>184320.00</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER></TALLYMESSAGE>
<TALLYMESSAGE><VOUCHER VCHTYPE="Journal"><DATE>20261129</DATE><VOUCHERTYPENAME>Journal</VOUCHERTYPENAME><VOUCHERNUMBER>JV/2611/101</VOUCHERNUMBER><NARRATION>adj</NARRATION><ENTEREDBY>admin</ENTEREDBY>
<ALLLEDGERENTRIES.LIST><LEDGERNAME>Suspense A/c</LEDGERNAME><AMOUNT>-500000</AMOUNT></ALLLEDGERENTRIES.LIST><ALLLEDGERENTRIES.LIST><LEDGERNAME>Sundry Income</LEDGERNAME><AMOUNT>500000</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER></TALLYMESSAGE>
</DATA></BODY></ENVELOPE>`;

const ledgers = `<ENVELOPE><BODY><DATA><COLLECTION><LEDGER NAME="HDFC Bank"><PARENT>Bank Accounts</PARENT><CLOSINGBALANCE>-3850000.00</CLOSINGBALANCE></LEDGER><LEDGER NAME="Sales @5%"><PARENT>Sales Accounts</PARENT><CLOSINGBALANCE>29600000.00</CLOSINGBALANCE></LEDGER><LEDGER NAME="Unused"><PARENT>Indirect Expenses</PARENT><CLOSINGBALANCE>0</CLOSINGBALANCE></LEDGER></COLLECTION></DATA></BODY></ENVELOPE>`;

export const financeCases: Case[] = [
  {
    ...tally,
    action: "tally.daybook.entries",
    input: { period: "2026-11", ledger: "HDFC Bank" },
    reply: dayBook,
    expect: { period: { from: "20261101", to: "20261130" }, total: 1, vouchers: [{ type: "Payment", number: "P/1102", date: "2026-11-06", party: "Sharma Packaging Pvt Ltd", narration: "Chq 004512 & TDS", entered_by: "priya", amount: 184320, ledger_debit: 0, ledger_credit: 184320, entries: [{ ledger: "Sharma Packaging Pvt Ltd", debit: 184320, credit: 0 }, { ledger: "HDFC Bank", debit: 0, credit: 184320 }] }] },
  },
  {
    ...tally,
    action: "tally.daybook.entries",
    input: { period: "2026-11", voucher_types: "Journal" },
    reply: dayBook,
    expect: { total: 1, vouchers: [{ number: "JV/2611/101", date: "2026-11-29", narration: "adj", entered_by: "admin", amount: 500000 }] },
  },
  {
    ...tally,
    action: "tally.ledgers.balances",
    input: { period: "2026-11", compare_months: 2 },
    times: 3,
    reply: ledgers,
    expect: { periods: ["2026-11", "2026-10", "2026-09"], fy_start_month: 4, totals: { "2026-11": { debit: 3850000, credit: 29600000, difference: -25750000 } }, ledgers: [{ name: "HDFC Bank", group: "Bank Accounts", balances: { "2026-11": 3850000, "2026-10": 3850000 } }, { name: "Sales @5%", group: "Sales Accounts", balances: { "2026-11": -29600000 } }] },
  },
  {
    app: "quickbooks",
    action: "quickbooks.reports.trial_balance",
    input: { start_date: "2026-04-01", end_date: "2026-11-30" },
    creds: oauth({ realmId: "9130" }),
    origin: "https://quickbooks.api.intuit.com",
    path: "/v3/company/9130/reports/TrialBalance?start_date=2026-04-01&end_date=2026-11-30&minorversion=75",
    auth: ["authorization", "Bearer tok"],
    reply: { Header: { Currency: "INR" }, Rows: { Row: [{ ColData: [{ value: "HDFC Bank", id: "35" }, { value: "3850000.00" }, { value: "" }] }, { ColData: [{ value: "Sales", id: "79" }, { value: "" }, { value: "3850000.00" }] }, { type: "Section", Summary: { ColData: [{ value: "TOTAL" }, { value: "3850000.00" }, { value: "3850000.00" }] } }] } },
    expect: { currency: "INR", total_debit: 3850000, total_credit: 3850000, difference: 0, accounts: [{ account: "HDFC Bank", account_id: "35", debit: 3850000, credit: 0, balance: 3850000 }, { account: "Sales", credit: 3850000, balance: -3850000 }] },
  },
  {
    ...zoho,
    action: "zoho.books.bills.list",
    input: { status: "open", organization_id: "600" },
    path: "/books/v3/bills?organization_id=600&per_page=200&status=open",
    reply: { bills: [{ bill_id: "b-101", bill_number: "SPP/0912", vendor_id: "v1", vendor_name: "Sharma Packaging Pvt Ltd", status: "open", reference_number: "PO-26-0141", date: "2026-11-20", due_date: "2026-12-12", total: 184320, balance: 184320, currency_code: "INR" }] },
    expect: { total: 1, outstanding: 184320, bills: [{ bill_id: "b-101", bill_number: "SPP/0912", vendor_name: "Sharma Packaging Pvt Ltd", reference_number: "PO-26-0141", due_date: "2026-12-12", balance: 184320 }] },
  },
  {
    ...zoho,
    action: "zoho.books.purchaseorders.list",
    input: { organization_id: "600" },
    path: "/books/v3/purchaseorders?organization_id=600&per_page=200",
    reply: { purchaseorders: [{ purchaseorder_id: "po1", purchaseorder_number: "PO-26-0141", vendor_name: "Sharma Packaging Pvt Ltd", status: "billed", date: "2026-11-02", delivery_date: "2026-11-15", total: 184320, currency_code: "INR" }] },
    expect: { total: 1, purchase_orders: [{ id: "po1", number: "PO-26-0141", vendor_name: "Sharma Packaging Pvt Ltd", status: "billed", total: 184320 }] },
  },
  {
    ...zoho,
    action: "zoho.books.bankaccounts.list",
    input: { organization_id: "600" },
    path: "/books/v3/bankaccounts?organization_id=600",
    reply: { bankaccounts: [{ account_id: "ba1", account_name: "HDFC Current A/c", account_type: "bank", bank_name: "HDFC Bank", balance: 5240000, currency_code: "INR", is_active: true }, { account_id: "cc1", account_name: "Corporate card", account_type: "credit_card", balance: -125000, is_active: true }, { account_id: "old", account_name: "Closed", account_type: "bank", balance: 99, is_active: false }] },
    expect: { bank_balance: 5240000, accounts: [{ id: "ba1", name: "HDFC Current A/c", type: "bank", balance: 5240000 }, { id: "cc1", type: "credit_card", balance: -125000 }] },
  },
  {
    ...rzp,
    action: "razorpay.settlements.list",
    input: { since: "2026-11-01" },
    path: /^\/v1\/settlements\?count=100&from=\d+$/,
    reply: { count: 2, items: [{ id: "setl_1", amount: 18450000, fees: 36900, tax: 6642, status: "processed", utr: "UTR1", created_at: 1793750400 }, { id: "setl_2", amount: 500000, status: "created", created_at: 1793836800 }] },
    expect: { count: 2, total_inr: 184500, settlements: [{ id: "setl_1", amount_inr: 184500, fees_inr: 369, tax_inr: 66.42, status: "processed", utr: "UTR1" }, { id: "setl_2", amount_inr: 5000, utr: null }] },
  },
  {
    ...rzp,
    action: "razorpay.payouts.create",
    input: { account_number: "7878780080316316", fund_account_id: "fa_00HjHue1q6U4ky", amount_inr: 184320, mode: "RTGS", payee: "Sharma Packaging Pvt Ltd", reference: "SPP/0912", narration: "Kesar Foods SPP/0912" },
    path: "/v1/payouts",
    method: "POST",
    reply: { id: "pout_1", entity: "payout", status: "processing", amount: 18432000, mode: "RTGS", utr: null, reference_id: "SPP/0912" },
    expect: { id: "pout_1", status: "processing", amount_inr: 184320, mode: "RTGS", reference_id: "SPP/0912", idempotency_key: "anvita-fa_00HjHue1q6U4ky-SPP-0912-18432000" },
  },
];
