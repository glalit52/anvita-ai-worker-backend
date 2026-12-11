import { DOMAIN_PACKS } from "./registry.js";

export const DOMAIN_APPS = DOMAIN_PACKS.flatMap((p) => p.apps);
export const DOMAIN_CONNECTORS = DOMAIN_PACKS.flatMap((p) => p.connectors);
export const DOMAIN_DRIVERS = Object.assign({}, ...DOMAIN_PACKS.map((p) => p.drivers));
