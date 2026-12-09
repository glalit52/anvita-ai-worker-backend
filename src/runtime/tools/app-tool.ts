import { hasLiveDriver, runLive } from "../../connectors/index.js";
import type { Facts } from "../policy.js";
import { demoData } from "./demo-data.js";
import type { ToolContext, ToolDef, ToolResult } from "./types.js";

/**
 * Run an app action through the connector layer: the live driver when the connection has
 * credentials, otherwise the clearly-labelled demo driver (so flows work before apps are set up).
 */
export async function runConnector(appId: string, action: string, input: Record<string, unknown>, ctx: ToolContext, summarize: (out: Record<string, any>) => string): Promise<ToolResult> {
  const live = ctx.connection && hasLiveDriver(action);
  const output = live ? await runLive(appId, action, input, ctx.connection!) : demoData(action, input);
  return { output, summary: `${summarize(output)}${live ? "" : " · demo data"}`, credits: 2 };
}

/** Declarative description of an app action; `appTool` turns it into a ToolDef. */
export interface AppToolSpec {
  /** Model-facing name, `^[a-zA-Z0-9_-]{1,64}$`. */
  name: string;
  /** Dotted action used by policies, drivers and audit, e.g. `fhir.appointments.search`. */
  action: string;
  appId: string;
  description: string;
  properties: Record<string, unknown>;
  required?: string[];
  label: string | ((i: any) => string);
  summary: (out: Record<string, any>) => string;
  /** none = read; write = changes data in the app; external = reaches people outside; destructive = irreversible. */
  sideEffect?: ToolDef["sideEffect"];
  /** Extra policy facts (e.g. `amount`, `contains_phi`, `severity`). */
  facts?: (input: any, ctx: ToolContext) => Facts;
  approval?: ToolDef["approval"];
}

export function appTool(o: AppToolSpec): ToolDef {
  return {
    name: o.name,
    action: o.action,
    appId: o.appId,
    kind: "tool",
    description: o.description,
    inputSchema: { type: "object", properties: o.properties, required: o.required ?? [] },
    sideEffect: o.sideEffect ?? "none",
    needsConnection: true,
    label: typeof o.label === "string" ? () => o.label as string : o.label,
    ...(o.facts ? { facts: o.facts } : {}),
    ...(o.approval ? { approval: o.approval } : {}),
    execute: (input, ctx) => runConnector(o.appId, o.action, input, ctx, o.summary),
  };
}
