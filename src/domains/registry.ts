import type { DomainPack } from "./types.js";
import { healthcarePack } from "./healthcare/index.js";
import { securityPack } from "./security/index.js";
import { compliancePack } from "./compliance/index.js";
import { taxPack } from "./tax/index.js";
import { financePack } from "./finance/index.js";
import { hrPack } from "./hr/index.js";
import { legalPack } from "./legal/index.js";
import { marketingPack } from "./marketing/index.js";
import { salesPack } from "./sales/index.js";

/** Every domain pack shipped with the product, in catalog order. */
export const DOMAIN_PACKS: DomainPack[] = [
  securityPack,
  compliancePack,
  financePack,
  taxPack,
  hrPack,
  legalPack,
  salesPack,
  marketingPack,
  healthcarePack,
];

export const domainPackById = Object.fromEntries(DOMAIN_PACKS.map((p) => [p.id, p])) as Record<string, DomainPack>;

/** The pack that ships a template, if any. */
export const packForTemplate = (templateId: string) => DOMAIN_PACKS.find((p) => p.templates.some((t) => t.meta.id === templateId));
