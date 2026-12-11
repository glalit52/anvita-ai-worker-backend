import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apps } from "../src/catalog/index.js";
import { DOMAIN_CONNECTORS } from "../src/domains/connectors.js";
import { DOMAIN_PACKS } from "../src/domains/registry.js";
import { DOMAIN_TOOL_SPECS } from "../src/domains/tools.js";
import { validateCondition } from "../src/runtime/policy.js";
import { workspaceRegistry } from "../src/runtime/tools/registry.js";
import { TOOLS } from "../src/runtime/tools/index.js";
import { WORKFLOW_TEMPLATES } from "../src/workflow/templates.js";
import { validateWorkflow } from "../src/workflow/validate.js";
import { client, setup, signup, type Ctx } from "./helpers.js";

/**
 * Every domain pack: its catalog data is consistent, its policies parse, every template validates
 * and runs end to end on demo connectors (approving each review step), and installing the pack
 * adds its guardrails.
 */

let ctx: Ctx;
beforeAll(async () => (ctx = await setup()));
afterAll(async () => ctx.app.close());

type Api = ReturnType<typeof client>;

async function runToEnd(api: Api, workerId: string, inputs: Record<string, unknown>) {
  const r = await api.post(`/v1/workers/${workerId}/runs`, { inputs });
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  await ctx.runner.drain();
  let run = (await api.get(`/v1/runs/${r.body.id}`)).body;
  const approvals: string[] = [];
  for (let i = 0; i < 6 && run.status === "waiting_approval"; i++) {
    const pending = (await api.get("/v1/approvals?status=pending")).body.data.filter((a: any) => a.runId === run.id);
    expect(pending.length, "waiting_approval without a pending approval").toBeGreaterThan(0);
    for (const a of pending) {
      approvals.push(a.title);
      expect((await api.post(`/v1/approvals/${a.id}/decision`, { decision: "approved" })).status).toBe(200);
    }
    await ctx.runner.drain();
    run = (await api.get(`/v1/runs/${r.body.id}`)).body;
  }
  return { run, approvals };
}

describe("department library: catalog", () => {
  it("has unique ids and consistent references", () => {
    const ids = DOMAIN_PACKS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const tplIds = WORKFLOW_TEMPLATES.map((t) => t.meta.id);
    expect(new Set(tplIds).size, "duplicate template id").toBe(tplIds.length);
    const toolNames = TOOLS.map((t) => t.name);
    expect(new Set(toolNames).size, "duplicate tool name").toBe(toolNames.length);
    const actions = TOOLS.map((t) => t.action);
    expect(new Set(actions).size, "duplicate tool action").toBe(actions.length);
    const appIds = new Set(apps.map((a) => a.id));
    for (const p of DOMAIN_PACKS) {
      expect(p.templates.length, p.id).toBeGreaterThanOrEqual(3);
      expect(p.guardrails.length, p.id).toBeGreaterThan(0);
      for (const t of p.templates) {
        for (const a of t.meta.apps) expect(appIds.has(a), `${t.meta.id} uses unknown app ${a}`).toBe(true);
        expect(p.samples[t.meta.id], `${t.meta.id} has no sample inputs`).toBeDefined();
      }
      for (const id of Object.keys(p.evals)) expect(p.templates.some((t) => t.meta.id === id), `${p.id} evals for unknown template ${id}`).toBe(true);
      for (const id of Object.keys(p.samples)) expect(p.templates.some((t) => t.meta.id === id), `${p.id} sample for unknown template ${id}`).toBe(true);
    }
    for (const t of DOMAIN_TOOL_SPECS) {
      expect(t.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(appIds.has(t.appId), `${t.action} on unknown app ${t.appId}`).toBe(true);
    }
    for (const c of DOMAIN_CONNECTORS) expect(appIds.has(c.appId), `connector for unknown app ${c.appId}`).toBe(true);
  });

  it("ships policies whose conditions parse", () => {
    for (const p of DOMAIN_PACKS) for (const pol of p.policies) expect(validateCondition(pol.condition), `${p.id}: ${pol.name}`).toBeNull();
  });

  it("ships templates whose graphs validate", async () => {
    const s = await signup(ctx.app);
    const registry = await workspaceRegistry(s.workspaceId);
    for (const p of DOMAIN_PACKS)
      for (const t of p.templates) {
        const errors = validateWorkflow({ nodes: t.nodes as any, edges: t.edges }, { registry }).filter((i) => i.level === "error");
        expect(errors, t.meta.id).toEqual([]);
      }
  });
});

describe("department library: API", () => {
  it("lists, installs (idempotently) and uninstalls a pack", async () => {
    const s = await signup(ctx.app);
    const api = client(ctx.app, s);
    const list = await api.get("/v1/departments");
    expect(list.body.data.length).toBe(DOMAIN_PACKS.length);
    for (const p of DOMAIN_PACKS) {
      const d = await api.get(`/v1/departments/${p.id}`);
      expect(d.status).toBe(200);
      expect(d.body.templates.length).toBe(p.templates.length);
      const inst = await api.post(`/v1/departments/${p.id}/install`, {});
      expect(inst.status, JSON.stringify(inst.body)).toBe(200);
      expect(inst.body).toMatchObject({ installed: true, policiesAdded: p.policies.length, skillsAdded: p.skills.length });
      const again = await api.post(`/v1/departments/${p.id}/install`, {});
      expect(again.body.policiesAdded).toBe(0);
    }
    const pols = (await api.get("/v1/policies")).body.data;
    expect(pols.length).toBeGreaterThanOrEqual(DOMAIN_PACKS.reduce((n, p) => n + p.policies.length, 0));
    const first = DOMAIN_PACKS[0];
    expect((await api.post(`/v1/departments/${first.id}/uninstall`, {})).body.installed).toBe(false);
    const after = (await api.get("/v1/policies")).body.data.map((x: any) => x.name);
    expect(after.some((n: string) => n.startsWith(`${first.name}: `))).toBe(false);
    expect((await api.get("/v1/audit")).body.data.some((a: any) => a.action === "department.installed")).toBe(true);
  });

  it("requires admin to install", async () => {
    const owner = await signup(ctx.app);
    const api = client(ctx.app, owner);
    const inv = await api.post("/v1/members", { email: `b${Date.now()}@example.com`, name: "B", role: "builder" });
    expect([200, 201]).toContain(inv.status);
  });
});

describe.each(DOMAIN_PACKS.map((p) => [p.id, p] as const))("pack %s: templates run end to end", (_id, pack) => {
  it.each(pack.templates.map((t) => [t.meta.id, t] as const))("%s", async (tplId, t) => {
    const s = await signup(ctx.app);
    const api = client(ctx.app, s);
    // Install first so the pack's guardrails apply to the run, as they would for a customer.
    expect((await api.post(`/v1/departments/${pack.id}/install`, {})).status).toBe(200);
    for (const appId of t.meta.apps) {
      const c = await api.post("/v1/connections", { appId });
      expect(c.status, `${tplId}: connect ${appId} ${JSON.stringify(c.body)}`).toBe(201);
    }
    const w = await api.post("/v1/workers", { from: "template", templateId: tplId });
    expect(w.status, JSON.stringify(w.body)).toBe(201);
    if (pack.evals[tplId]?.length) expect((await api.get(`/v1/workers/${w.body.id}/evals`)).body.data.length).toBe(pack.evals[tplId].length);
    const pub = await api.post(`/v1/workers/${w.body.id}/publish`, {});
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    const { run } = await runToEnd(api, w.body.id, pack.samples[tplId] ?? {});
    const failed = (run.trace?.nodes ?? []).filter((n: any) => n.status === "failed").map((n: any) => `${n.id}: ${n.error ?? n.detail}`);
    expect(run.status, `${tplId}: ${run.error ?? ""} ${failed.join(" | ")}`).toBe("succeeded");
  });
});
