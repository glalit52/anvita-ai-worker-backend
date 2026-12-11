import { DOMAIN_PACKS } from "./registry.js";
import type { DemoHelpers } from "./types.js";

/** Sample data for domain-pack actions; undefined when no pack owns the action. */
export function domainDemo(action: string, input: Record<string, unknown>, h: DemoHelpers): Record<string, unknown> | undefined {
  for (const p of DOMAIN_PACKS) {
    const out = p.demo?.(action, input, h);
    if (out) return out;
  }
  return undefined;
}
