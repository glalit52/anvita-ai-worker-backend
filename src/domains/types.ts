import type { AppDef } from "../contracts/web.js";
import type { AppConnector, Driver } from "../connectors/types.js";
import type { AppToolSpec } from "../runtime/tools/app-tool.js";
import type { WorkflowTemplate } from "../workflow/template-kit.js";

/**
 * A domain pack is a ready-to-hire department of AI Workers (an "AI Employee" bundle): the apps
 * it needs, the actions it can take, executable Worker templates, guardrail policies installed
 * alongside it, skills, eval cases and sample inputs. Packs are product data shared by every
 * workspace; installing one adds its policies and skills to the workspace.
 *
 * Packs must only import types and the template kit: the registry is loaded by the tool layer,
 * the connector layer and the catalog, so a runtime import back into those would be a cycle.
 */

export interface DemoHelpers {
  /** Deterministic 0..1 generator seeded by action + input. */
  r: () => number;
  n: (min: number, max: number) => number;
  pick: <T>(xs: T[]) => T;
  base: { demo: true; note: string };
}

export interface PackPolicy {
  name: string;
  /** Action glob, e.g. `fhir.*`, `*.send`, `gstn.returns.file`. */
  appliesTo: string;
  /** Condition language of src/runtime/policy.ts (`always`, `amount > 50000`, `contains_phi == true`). */
  condition: string;
  effect: "allow" | "approve" | "deny";
  approvers?: string;
  /** Why the guardrail exists (shown in the pack page). */
  why: string;
}

export interface PackSkill {
  name: string;
  description: string;
  tools: string[];
}

export interface EvalSeed {
  input: string;
  expected: string;
  category?: string;
}

export interface DomainPack {
  id: string;
  name: string;
  tagline: string;
  description: string;
  emoji: string;
  color: string;
  /** Who buys and uses it, e.g. ["CISO", "SOC analyst"]. */
  buyers: string[];
  /** Frameworks and laws the pack is designed around, e.g. ["HIPAA", "DPDP Act 2023"]. */
  frameworks: string[];
  /** Plain-language safety commitments enforced by policies or step design. */
  guardrails: string[];
  /** New catalog apps this pack introduces (apps already in the catalog are referenced by id only). */
  apps: AppDef[];
  /** How the new apps authenticate. */
  connectors: AppConnector[];
  /** New app actions. */
  tools: AppToolSpec[];
  /** Live drivers keyed by action. */
  drivers: Record<string, Driver>;
  /** Deterministic sample data for this pack's actions (return undefined for actions it doesn't own). */
  demo?: (action: string, input: Record<string, unknown>, h: DemoHelpers) => Record<string, unknown> | undefined;
  templates: WorkflowTemplate[];
  policies: PackPolicy[];
  skills: PackSkill[];
  /** Eval cases seeded onto a Worker created from the template, keyed by template id. */
  evals: Record<string, EvalSeed[]>;
  /** Example run inputs per template id (used by tests, demos and the "Try it" button). */
  samples: Record<string, Record<string, unknown>>;
}
