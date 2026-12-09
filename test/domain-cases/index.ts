import { healthcareCases } from "./healthcare.js";
import { marketingCases } from "./marketing.js";
import { salesCases } from "./sales.js";
import type { Case } from "./types.js";

/** Live-driver cases for every domain pack; each pack adds its own file here. */
export const DOMAIN_CASES: Case[] = [...healthcareCases, ...marketingCases, ...salesCases];
