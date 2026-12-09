import { healthcareCases } from "./healthcare.js";
import { securityCases } from "./security.js";
import { complianceCases } from "./compliance.js";
import type { Case } from "./types.js";

/** Live-driver cases for every domain pack; each pack adds its own file here. */
export const DOMAIN_CASES: Case[] = [...healthcareCases, ...securityCases, ...complianceCases];
