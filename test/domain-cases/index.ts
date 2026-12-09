import { healthcareCases } from "./healthcare.js";
import { taxCases } from "./tax.js";
import { financeCases } from "./finance.js";
import type { Case } from "./types.js";

/** Live-driver cases for every domain pack; each pack adds its own file here. */
export const DOMAIN_CASES: Case[] = [...healthcareCases, ...taxCases, ...financeCases];
