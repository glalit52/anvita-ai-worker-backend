import { DOMAIN_PACKS } from "./registry.js";

export const DOMAIN_TEMPLATES = DOMAIN_PACKS.flatMap((p) => p.templates);
