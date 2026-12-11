import type { InteractionType, Template, WorkerEdge, WorkerNode } from "../contracts/web.js";

/** Helpers for declaring executable workflow templates (shared by templates.ts and employees.ts). */

export interface WorkflowTemplate {
  meta: Template;
  description: string;
  instructions: string;
  channels: string[];
  trigger: string;
  nodes: WorkerNode[];
  edges: WorkerEdge[];
}

export type N = Omit<WorkerNode, "x" | "y"> & { at: [number, number] };
export const node = (n: N): WorkerNode => {
  const { at, ...rest } = n;
  return { ...rest, x: 260 + at[0] * 250, y: at[1] * 130 };
};
export const e = (source: string, target: string, label?: string): WorkerEdge => ({ id: `${source}-${target}`, source, target, ...(label ? { label } : {}) });

export function tpl(meta: Omit<Template, "installs"> & { installs?: string }, o: { instructions?: string; channels?: string[]; trigger: string; nodes: N[]; edges: WorkerEdge[] }): WorkflowTemplate {
  return { meta: { installs: "new", ...meta }, description: meta.description, instructions: o.instructions ?? "", channels: o.channels ?? [], trigger: o.trigger, nodes: o.nodes.map(node), edges: o.edges };
}

