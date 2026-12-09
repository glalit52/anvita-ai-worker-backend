import type { DomainPack } from "./types.js";
import { healthcarePack } from "./healthcare/index.js";
import { marketingPack } from "./marketing/index.js";
import { salesPack } from "./sales/index.js";

/** Every domain pack shipped with the product, in catalog order. */
export const DOMAIN_PACKS: DomainPack[] = [healthcarePack, marketingPack, salesPack];

export const domainPackById = Object.fromEntries(DOMAIN_PACKS.map((p) => [p.id, p])) as Record<string, DomainPack>;

/** The pack that ships a template, if any. */
export const packForTemplate = (templateId: string) => DOMAIN_PACKS.find((p) => p.templates.some((t) => t.meta.id === templateId));
