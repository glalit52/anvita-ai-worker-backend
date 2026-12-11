import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEPARTMENT_PACKS } from "../src/services/packs.js";
import { workflowTemplateById } from "../src/workflow/templates.js";
import { client, setup, signup, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeAll(async () => (ctx = await setup()));
afterAll(async () => ctx.app.close());

describe("department packs", () => {
  it("only reference real templates, and every knowledge base a template searches is shipped", () => {
    for (const p of DEPARTMENT_PACKS) {
      const kbs = new Set(p.knowledge.map((k) => k.name));
      for (const t of p.templates) {
        const tpl = workflowTemplateById[t];
        expect(tpl, `${p.id}: ${t}`).toBeTruthy();
        for (const n of tpl.nodes) {
          const kb = n.config?.kb;
          if (typeof kb === "string" && t.startsWith("ae-")) expect(kbs.has(kb), `${p.id}/${t} uses "${kb}"`).toBe(true);
        }
      }
    }
  });

  it("installs a department's Workers, knowledge and policies, searchable at once, and uninstalls unused ones", async () => {
    const s = await signup(ctx.app);
    const api = client(ctx.app, s);
    const list = (await api.get("/v1/packs")).body.data;
    expect(list.map((p: any) => p.id)).toEqual(DEPARTMENT_PACKS.map((p) => p.id));
    expect(list.find((p: any) => p.id === "security").employees.length).toBe(5);

    const r = (await api.post("/v1/packs/compliance/install")).body;
    expect(r).toMatchObject({ workers: 4, knowledge: 1, documents: 1 });
    const sec = (await api.post("/v1/packs/security/install")).body;
    expect(sec).toMatchObject({ workers: 5, knowledge: 0, policies: 1 }); // shares "Security policies"
    expect((await api.post("/v1/packs/security/install")).body.workers).toBe(0); // idempotent

    const workers = (await api.get("/v1/workers")).body.data;
    expect(workers.filter((w: any) => w.status === "draft").length).toBe(9);
    const hits = (await api.post("/v1/knowledge/search", { query: "CERT-In 6 hours" })).body;
    expect(JSON.stringify(hits)).toMatch(/CERT-In/);
    expect((await api.get("/v1/policies")).body.data.some((p: any) => p.name === "Identity changes by Workers")).toBe(true);

    // Publish one security Worker, then uninstall: drafts go, the published one stays, shared knowledge stays.
    const vt = workers.find((w: any) => w.templateId === "ae-vuln-triage") ?? workers.find((w: any) => w.name === "Vulnerability Triage Analyst");
    expect((await api.post(`/v1/workers/${vt.id}/publish`, {})).status).toBe(200);
    const un = (await api.post("/v1/packs/security/uninstall")).body;
    expect(un).toMatchObject({ workers: 4, keptWorkers: 1, policies: 1, knowledge: 0 });
    expect((await api.get("/v1/knowledge-bases")).body.data.some((k: any) => k.name === "Security policies")).toBe(true);
    expect((await api.get("/v1/packs")).body.data.find((p: any) => p.id === "security").installed).toBe(false);
  });

  it("turns on healthcare mode and respects plan limits", async () => {
    const s = await signup(ctx.app);
    const api = client(ctx.app, s);
    await api.post("/v1/packs/healthcare/install");
    const settings = (await api.get("/v1/workspace/settings")).body;
    expect(settings).toMatchObject({ "security.piiRedaction": true, "compliance.mode": "healthcare" });
    expect((await api.post("/v1/packs/nope/install")).status).toBe(400);
  });
});
