import { healthcareCases } from "./healthcare.js";
import { hrCases } from "./hr.js";
import { legalCases } from "./legal.js";
import type { Case } from "./types.js";

/** Live-driver cases for every domain pack; each pack adds its own file here. */
export const DOMAIN_CASES: Case[] = [...healthcareCases, ...hrCases, ...legalCases];
