import { and, eq, inArray, sql } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { appById } from "../catalog/index.js";
import { db } from "../db/client.js";
import { policies, skills, workspaces } from "../db/schema.js";
import { DOMAIN_PACKS, domainPackById } from "../domains/registry.js";
import type { DomainPack } from "../domains/types.js";
import { assertFound } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { auth } from "../plugins/auth.js";
import { audit } from "../services/audit.js";

/**
 * Department library (`/v1/departments`): the deep, connector-backed catalog behind each
 * department. Complements the one-click bundles at `/v1/packs` (services/packs.ts).
 * Domain packs ("hire a department"): browse the AI Employee bundles for security, compliance,
 * tax, HR, finance and audit, healthcare, marketing, sales and legal, then install one to add its
 * guardrail policies and skills. Workers are created from the pack's templates with
 * `POST /v1/workers {from: "template"}` so builders choose which ones to hire.
 */

const installKey = (p: DomainPack) => `domain:${p.id}`;
const policyName = (p: DomainPack, name: string) => `${p.name}: ${name}`;

function summary(p: DomainPack, installed: boolean) {
  return {
    id: p.id,
    name: p.name,
    tagline: p.tagline,
    description: p.description,
    emoji: p.emoji,
    color: p.color,
    buyers: p.buyers,
    frameworks: p.frameworks,
    workers: p.templates.length,
    apps: [...new Set(p.templates.flatMap((t) => t.meta.apps))],
    installed,
  };
}

function detail(p: DomainPack, installed: boolean) {
  return {
    ...summary(p, installed),
    guardrails: p.guardrails,
    templates: p.templates.map((t) => ({ ...t.meta, trigger: t.trigger, steps: t.nodes.length, evals: p.evals[t.meta.id]?.length ?? 0, sample: p.samples[t.meta.id] ?? {} })),
    policies: p.policies,
    skills: p.skills,
    appDetails: [...new Set(p.templates.flatMap((t) => t.meta.apps))].map((id) => appById[id]).filter(Boolean),
  };
}

async function installedSet(workspaceId: string) {
  const [ws] = await db.select({ installed: workspaces.installedPacks }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return new Set(ws?.installed ?? []);
}

export const departmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ["departments"];
  const idParam = z.object({ id: z.string() });

  app.get("/departments", { preHandler: app.authorize("workspace:read"), schema: { tags } }, async (req) => {
    const inst = await installedSet(auth(req).workspaceId);
    return { data: DOMAIN_PACKS.map((p) => summary(p, inst.has(installKey(p)))) };
  });

  app.get("/departments/:id", { preHandler: app.authorize("workspace:read"), schema: { tags, params: idParam } }, async (req) => {
    const p = assertFound(domainPackById[req.params.id], "Pack");
    return detail(p, (await installedSet(auth(req).workspaceId)).has(installKey(p)));
  });

  /** Install adds the pack's guardrail policies (skipping ones already present) and its skills. Idempotent. */
  app.post("/departments/:id/install", { preHandler: app.authorize("policies:manage"), schema: { tags, params: idParam } }, async (req) => {
    const a = auth(req);
    const p = assertFound(domainPackById[req.params.id], "Pack");
    const names = p.policies.map((x) => policyName(p, x.name));
    const result = await db.transaction(async (tx) => {
      const existing = new Set((await tx.select({ name: policies.name }).from(policies).where(and(eq(policies.workspaceId, a.workspaceId), inArray(policies.name, names)))).map((r) => r.name));
      const fresh = p.policies.filter((x) => !existing.has(policyName(p, x.name)));
      if (fresh.length) await tx.insert(policies).values(fresh.map((x) => ({ id: newId("pol"), workspaceId: a.workspaceId, name: policyName(p, x.name), appliesTo: x.appliesTo, condition: x.condition, effect: x.effect, approvers: x.approvers ?? null, enabled: true })));
      await tx.delete(skills).where(and(eq(skills.workspaceId, a.workspaceId), eq(skills.pack, installKey(p))));
      if (p.skills.length) await tx.insert(skills).values(p.skills.map((s) => ({ id: newId("skl"), workspaceId: a.workspaceId, ...s, author: "pack" as const, pack: installKey(p) })));
      await tx.update(workspaces).set({ installedPacks: sql`array_append(array_remove(${workspaces.installedPacks}, ${installKey(p)}), ${installKey(p)})` }).where(eq(workspaces.id, a.workspaceId));
      return { policiesAdded: fresh.length, skillsAdded: p.skills.length };
    });
    await audit({ workspaceId: a.workspaceId, actor: a.userName, actorId: a.userId, action: "department.installed", target: p.name, ip: req.ip, payload: result });
    return { ...detail(p, true), ...result };
  });

  /** Uninstall removes the pack's skills and the policies it added (matched by name). Workers stay. */
  app.post("/departments/:id/uninstall", { preHandler: app.authorize("policies:manage"), schema: { tags, params: idParam } }, async (req) => {
    const a = auth(req);
    const p = assertFound(domainPackById[req.params.id], "Pack");
    await db.transaction(async (tx) => {
      await tx.delete(policies).where(and(eq(policies.workspaceId, a.workspaceId), inArray(policies.name, p.policies.map((x) => policyName(p, x.name)))));
      await tx.delete(skills).where(and(eq(skills.workspaceId, a.workspaceId), eq(skills.pack, installKey(p))));
      await tx.update(workspaces).set({ installedPacks: sql`array_remove(${workspaces.installedPacks}, ${installKey(p)})` }).where(eq(workspaces.id, a.workspaceId));
    });
    await audit({ workspaceId: a.workspaceId, actor: a.userName, actorId: a.userId, action: "department.uninstalled", target: p.name, ip: req.ip });
    return detail(p, false);
  });
};
