import { and, eq, lt } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import { config } from "../config.js";
import { db, withoutTenant } from "../db/client.js";
import { platformAudit, platformStaff, supportGrants, users, workspaces } from "../db/schema.js";

/**
 * Platform operator (super admin) primitives: staff roles, the platform audit trail, tenant
 * lifecycle status and read-only support sessions. Platform tables are revoked from the tenant
 * database role, so these always run with the service role, outside tenant transactions.
 */

export type StaffRole = "superadmin" | "support" | "billing";
const RANK: Record<StaffRole, number> = { support: 1, billing: 1, superadmin: 2 };

const bootstrapEmails = () => new Set(config.PLATFORM_ADMIN_EMAILS.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));

/** The staff role of a user, creating the super admin row for bootstrap emails on first use. */
export async function staffRole(userId: string, email: string | null): Promise<StaffRole | null> {
  const [row] = await db.select().from(platformStaff).where(eq(platformStaff.userId, userId));
  if (row) return row.role;
  if (email && bootstrapEmails().has(email.toLowerCase())) {
    await db.insert(platformStaff).values({ userId, role: "superadmin", createdBy: "bootstrap" }).onConflictDoNothing();
    return "superadmin";
  }
  return null;
}

/** Billing staff can do billing actions; support staff support actions; super admins everything. */
export function staffCan(role: StaffRole, need: StaffRole | "any") {
  if (need === "any" || role === "superadmin") return true;
  return role === need && RANK[role] >= RANK[need];
}

export async function platformLog(e: { actorUserId: string | null; actorEmail: string | null; action: string; workspaceId?: string | null; target?: string; payload?: unknown; ip?: string }) {
  // Written outside the tenant's transaction: the platform log isn't visible to tenants, and it must survive a rollback.
  await withoutTenant(() => db.insert(platformAudit).values({ actorUserId: e.actorUserId, actorEmail: e.actorEmail, action: e.action, targetWorkspaceId: e.workspaceId ?? null, target: e.target ?? "", payload: (e.payload ?? null) as object, ip: e.ip ?? null }));
}

// ─── Tenant status ─────────────────────────────────────────────────────────────

const statusCache = new Map<string, { at: number; status: string; reason: string | null }>();

export async function workspaceStatus(workspaceId: string) {
  const hit = statusCache.get(workspaceId);
  if (hit && Date.now() - hit.at < 10_000) return hit;
  const [w] = await db.select({ status: workspaces.status, reason: workspaces.statusReason }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const v = { at: Date.now(), status: w?.status ?? "active", reason: w?.reason ?? null };
  statusCache.set(workspaceId, v);
  return v;
}

export const forgetWorkspaceStatus = (workspaceId: string) => statusCache.delete(workspaceId);

// ─── Support sessions ──────────────────────────────────────────────────────────

const secret = new TextEncoder().encode(`${config.JWT_SECRET}:support-sessions`);

export async function signSupportToken(o: { staffUserId: string; workspaceId: string; grantId: string; expiresAt: Date }) {
  const ttl = Math.min(Math.floor((o.expiresAt.getTime() - Date.now()) / 1000), 2 * 3600);
  return new SignJWT({ typ: "support", ws: o.workspaceId, grant: o.grantId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(o.staffUserId)
    .setIssuer("anvita")
    .setIssuedAt()
    .setExpirationTime(`${Math.max(60, ttl)}s`)
    .sign(secret);
}

/** A valid support token for an active, unexpired grant — or null. */
export async function readSupportToken(token: string) {
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(token, secret, { issuer: "anvita", algorithms: ["HS256"] }));
  } catch {
    return null;
  }
  if (payload.typ !== "support" || typeof payload.sub !== "string") return null;
  const [g] = await db.select().from(supportGrants).where(and(eq(supportGrants.id, String(payload.grant)), eq(supportGrants.workspaceId, String(payload.ws))));
  if (!g || g.status !== "active" || !g.expiresAt || g.expiresAt < new Date() || g.staffUserId !== payload.sub) return null;
  const [u] = await db.select({ name: users.name, email: users.email, blockedAt: users.blockedAt }).from(users).where(eq(users.id, payload.sub));
  if (!u || u.blockedAt) return null;
  return { staffUserId: payload.sub, workspaceId: g.workspaceId, grantId: g.id, staffName: u.name, staffEmail: u.email };
}

/** Daily: delete workspaces whose 30-day deletion window has passed (cascades to all their data). */
export async function purgeDeletedWorkspaces(now = new Date()) {
  const due = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(and(eq(workspaces.status, "pending_deletion"), lt(workspaces.deletionScheduledAt, now)));
  for (const w of due) {
    await db.delete(workspaces).where(eq(workspaces.id, w.id));
    await platformLog({ actorUserId: null, actorEmail: "system", action: "tenant.purged", workspaceId: w.id, target: w.name });
  }
  return due.length;
}
