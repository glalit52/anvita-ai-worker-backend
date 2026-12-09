import { healthcareCases } from "./healthcare.js";
import { securityCases } from "./security.js";
import { complianceCases } from "./compliance.js";
import { taxCases } from "./tax.js";
import { financeCases } from "./finance.js";
import { hrCases } from "./hr.js";
import { legalCases } from "./legal.js";
import { marketingCases } from "./marketing.js";
import { salesCases } from "./sales.js";
import type { Case } from "./types.js";

/** Live-driver cases for every domain pack; each pack adds its own file here. */
export const DOMAIN_CASES: Case[] = [
  ...healthcareCases,
  ...securityCases,
  ...complianceCases,
  ...taxCases,
  ...financeCases,
  ...hrCases,
  ...legalCases,
  ...marketingCases,
  ...salesCases,
];
