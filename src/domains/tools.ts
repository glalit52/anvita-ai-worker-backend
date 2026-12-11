import { DOMAIN_PACKS } from "./registry.js";

export const DOMAIN_TOOL_SPECS = DOMAIN_PACKS.flatMap((p) => p.tools);
