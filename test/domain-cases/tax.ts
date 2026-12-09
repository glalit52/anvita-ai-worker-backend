import { key, type Case } from "./types.js";

const creds = key({ url: "https://tally.kesar.in", company: "Kesar Foods", username: "u", password: "p" });
const base = { app: "tally", creds, origin: "https://tally.kesar.in", path: "/", method: "POST", xml: true, auth: ["authorization", `Basic ${Buffer.from("u:p").toString("base64")}`] as [string, string] };

// Day Book export: an item-invoice sale (inventory + party/tax ledgers), an accounting-mode purchase and a receipt (filtered out).
const dayBook = `<ENVELOPE><BODY><DATA>
<TALLYMESSAGE><VOUCHER VCHTYPE="Sales" ACTION="Create"><DATE>20261103</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>INV/26-27/0841</VOUCHERNUMBER><PARTYLEDGERNAME>Swaad Retail Pvt Ltd</PARTYLEDGERNAME><PARTYGSTIN>29AADCS7731P1ZM</PARTYGSTIN><PLACEOFSUPPLY>Karnataka</PLACEOFSUPPLY><ISCANCELLED>No</ISCANCELLED>
<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Kaju Katli 500g</STOCKITEMNAME><BILLEDQTY> 1200 Box</BILLEDQTY><AMOUNT>420000.00</AMOUNT><ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>Sales @5%</LEDGERNAME><AMOUNT>420000.00</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>
<LEDGERENTRIES.LIST><LEDGERNAME>Swaad Retail Pvt Ltd</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-441000.00</AMOUNT><BILLALLOCATIONS.LIST><NAME>INV/26-27/0841</NAME><AMOUNT>-441000.00</AMOUNT></BILLALLOCATIONS.LIST></LEDGERENTRIES.LIST>
<LEDGERENTRIES.LIST><LEDGERNAME>Output IGST</LEDGERNAME><AMOUNT>21000.00</AMOUNT></LEDGERENTRIES.LIST></VOUCHER></TALLYMESSAGE>
<TALLYMESSAGE><VOUCHER VCHTYPE="Purchase"><DATE>20261104</DATE><VOUCHERTYPENAME>Purchase</VOUCHERTYPENAME><VOUCHERNUMBER>PUR/1101</VOUCHERNUMBER><REFERENCE>TP/2611/0456</REFERENCE><REFERENCEDATE>20261102</REFERENCEDATE><PARTYLEDGERNAME>Tamil Packaging Pvt Ltd</PARTYLEDGERNAME><PARTYGSTIN>33AAGCT8890F1Z0</PARTYGSTIN>
<ALLLEDGERENTRIES.LIST><LEDGERNAME>Tamil Packaging Pvt Ltd</LEDGERNAME><AMOUNT>184320.00</AMOUNT></ALLLEDGERENTRIES.LIST><ALLLEDGERENTRIES.LIST><LEDGERNAME>Purchase @18%</LEDGERNAME><AMOUNT>-156203.00</AMOUNT></ALLLEDGERENTRIES.LIST><ALLLEDGERENTRIES.LIST><LEDGERNAME>Input IGST</LEDGERNAME><AMOUNT>-28117.00</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER></TALLYMESSAGE>
<TALLYMESSAGE><VOUCHER VCHTYPE="Receipt"><DATE>20261105</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>R-9</VOUCHERNUMBER><ALLLEDGERENTRIES.LIST><LEDGERNAME>HDFC Bank</LEDGERNAME><AMOUNT>-5000</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER></TALLYMESSAGE>
</DATA></BODY></ENVELOPE>`;

export const taxCases: Case[] = [
  {
    ...base,
    action: "tally.vouchers.gst_register",
    input: { period: "2026-11", voucher_types: "Sales, Credit Note" },
    reply: dayBook,
    expect: { period: { from: "20261101", to: "20261130" }, total: 1, taxable_value: 420000, igst: 21000, vouchers: [{ type: "Sales", number: "INV/26-27/0841", date: "2026-11-03", party: "Swaad Retail Pvt Ltd", gstin: "29AADCS7731P1ZM", place_of_supply: "Karnataka", taxable_value: 420000, igst: 21000, cgst: 0, invoice_value: 441000, cancelled: false, items: [{ name: "Kaju Katli 500g", qty: 1200, amount: 420000 }] }] },
  },
  {
    ...base,
    action: "tally.vouchers.gst_register",
    input: { period: "2026-11-01..2026-11-30", voucher_types: ["Purchase"] },
    reply: dayBook,
    expect: { total: 1, vouchers: [{ type: "Purchase", number: "PUR/1101", reference: "TP/2611/0456", reference_date: "2026-11-02", gstin: "33AAGCT8890F1Z0", taxable_value: 156203, igst: 28117, invoice_value: 184320 }] },
  },
];
