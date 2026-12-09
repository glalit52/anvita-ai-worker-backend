/**
 * Export domain-pack catalog data (packs, their templates and new apps) as JSON for the web app's
 * mock store: `npx tsx scripts/export-packs.ts > ../anvita-ai-workers/apps/web/src/lib/mock/packs.json`
 */
import { DOMAIN_APPS } from "../src/domains/connectors.js";
import { DOMAIN_PACKS } from "../src/domains/registry.js";

const out = {
  apps: DOMAIN_APPS,
  packs: DOMAIN_PACKS.map((p) => ({
    id: p.id,
    name: p.name,
    tagline: p.tagline,
    description: p.description,
    emoji: p.emoji,
    color: p.color,
    buyers: p.buyers,
    frameworks: p.frameworks,
    guardrails: p.guardrails,
    policies: p.policies,
    skills: p.skills,
    templates: p.templates.map((t) => ({ ...t.meta, trigger: t.trigger, channels: t.channels, instructions: t.instructions, nodes: t.nodes, edges: t.edges, evals: p.evals[t.meta.id] ?? [], sample: p.samples[t.meta.id] ?? {} })),
  })),
};
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
