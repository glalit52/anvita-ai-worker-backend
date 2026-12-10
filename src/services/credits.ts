import { and, eq, gte, sql } from "drizzle-orm";
import { db, withoutTenant, type Tx } from "../db/client.js";
import { creditLedger } from "../db/schema.js";
import { AppError, paymentRequired } from "../lib/errors.js";

export interface Balance { creditsTotal: number; creditsUsed: number; remaining: number }

export async function getBalance(workspaceId: string, tx: Tx = db): Promise<Balance> {
  const [row] = await tx
    .select({
      granted: sql<number>`coalesce(sum(case when ${creditLedger.delta} > 0 then ${creditLedger.delta} else 0 end), 0)::int`,
      used: sql<number>`coalesce(-sum(case when ${creditLedger.delta} < 0 then ${creditLedger.delta} else 0 end), 0)::int`,
    })
    .from(creditLedger)
    .where(eq(creditLedger.workspaceId, workspaceId));
  const creditsTotal = Number(row?.granted ?? 0);
  const creditsUsed = Number(row?.used ?? 0);
  return { creditsTotal, creditsUsed, remaining: creditsTotal - creditsUsed };
}

export async function grant(workspaceId: string, credits: number, reason: "plan_grant" | "topup" | "adjustment" | "refund", meta?: Record<string, unknown>, tx: Tx = db) {
  await tx.insert(creditLedger).values({ workspaceId, delta: Math.round(credits), reason, meta: meta ?? null });
}

/** Record usage. Usage is always recorded (work already happened); quota is enforced before work starts. */
export async function charge(workspaceId: string, credits: number, ref: { type: string; id: string }, meta?: Record<string, unknown>, tx: Tx = db) {
  if (credits <= 0) return;
  await tx.insert(creditLedger).values({ workspaceId, delta: -Math.round(credits), reason: "usage", refType: ref.type, refId: ref.id, meta: meta ?? null });
}

export async function assertCredits(workspaceId: string, needed = 1) {
  const b = await getBalance(workspaceId);
  if (b.remaining < needed) throw paymentRequired(`This workspace is out of credits (${b.remaining} left). Top up in Settings → Billing.`);
  await assertWithinCap(workspaceId, needed);
}

export async function usageByDay(workspaceId: string, days = 30) {
  const since = new Date(Date.now() - days * 86400_000);
  return db
    .select({ day: sql<string>`to_char(date_trunc('day', ${creditLedger.createdAt}), 'YYYY-MM-DD')`, credits: sql<number>`(-sum(${creditLedger.delta}))::int` })
    .from(creditLedger)
    .where(and(eq(creditLedger.workspaceId, workspaceId), eq(creditLedger.reason, "usage"), gte(creditLedger.createdAt, since)))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
}

/** Credits per 1M tokens (1 credit = $0.001). Unknown models fall back to the act tier price. */
const MODEL_PRICES: Record<string, { in: number; out: number }> = {
  "claude-opus-5-5": { in: 4000, out: 20000 },
  "claude-sonnet-5-5": { in: 2000, out: 10000 },
  "claude-haiku-5-5": { in: 100, out: 500 },
  scripted: { in: 2000, out: 10000 },
};

export function tokenCredits(model: string, usage: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  const p = MODEL_PRICES[model] ?? MODEL_PRICES["claude-sonnet-5-5"];
  const input = (usage.input_tokens ?? 0) + 1.25 * (usage.cache_creation_input_tokens ?? 0) + 0.1 * (usage.cache_read_input_tokens ?? 0);
  return Math.max(1, Math.ceil((input * p.in + (usage.output_tokens ?? 0) * p.out) / 1_000_000));
}

const THRESHOLDS = [0.5, 0.8, 1];

/**
 * After a run: if its usage pushed the workspace past 50 / 80 / 100 % of its credits, emit the
 * `usage.threshold` webhook and (unless billing alerts are off) notify admins. Checked per run,
 * not per charge, to keep the ledger sum off the hot path.
 */
export async function checkUsageThresholds(workspaceId: string, justUsed: number) {
  if (justUsed <= 0) return;
  const b = await getBalance(workspaceId);
  if (b.creditsTotal <= 0) return;
  const now = b.creditsUsed / b.creditsTotal;
  const before = (b.creditsUsed - justUsed) / b.creditsTotal;
  const crossed = THRESHOLDS.filter((t) => before < t && now >= t);
  if (!crossed.length) return;
  const pct = Math.round(Math.max(...crossed) * 100);
  const { emitWebhook } = await import("./webhooks.js");
  await emitWebhook(workspaceId, "usage.threshold", { threshold: pct, creditsUsed: b.creditsUsed, creditsTotal: b.creditsTotal, remaining: b.remaining });
  const { workspaces } = await import("../db/schema.js");
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  if (ws?.settings?.["billing.alerts"] === false) return;
  const { notify } = await import("./notifications.js");
  await notify({ workspaceId, appId: "anvita", title: pct >= 100 ? "Your workspace has used all of its credits — top up to keep Workers running" : `Your workspace has used ${pct}% of its credits`, meta: `${b.remaining.toLocaleString("en-IN")} credits left`, href: "/settings/billing", minRole: "admin" });
}

// ─── Spend limits ──────────────────────────────────────────────────────────────
// Workspace settings: `billing.monthlyCap` (credits per calendar month, IST; 0 = none) and
// `billing.runCap` (credits one run may use; 0 = none). Checked before work starts and between steps.

export interface SpendLimits { monthlyCap: number; runCap: number }

export async function spendLimits(workspaceId: string): Promise<SpendLimits> {
  const { workspaces } = await import("../db/schema.js");
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const s = (ws?.settings ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
  return { monthlyCap: n(s["billing.monthlyCap"]), runCap: n(s["billing.runCap"]) };
}

/** Credits used this calendar month (India time). */
export async function monthUsage(workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ used: sql<number>`coalesce(-sum(${creditLedger.delta}), 0)::int` })
    .from(creditLedger)
    .where(and(eq(creditLedger.workspaceId, workspaceId), eq(creditLedger.reason, "usage"), sql`${creditLedger.createdAt} >= (date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`));
  return Number(row?.used ?? 0);
}

const capWarned = new Map<string, string>();

/** Refuse new work once the monthly cap is reached (the same check as running out of credits). */
export async function assertWithinCap(workspaceId: string, needed = 0) {
  const { monthlyCap } = await spendLimits(workspaceId);
  if (!monthlyCap) return;
  const used = await monthUsage(workspaceId);
  if (used + needed > monthlyCap) {
    await warnCapReached(workspaceId, used, monthlyCap);
    throw new AppError(402, "spend_cap_reached", `This workspace has reached its monthly spend limit (${monthlyCap.toLocaleString("en-IN")} credits). An admin can raise it in Settings → Billing.`);
  }
}

/** Between steps of a run: stop it if it went past its own limit or the monthly cap. */
export async function enforceRunBudget(workspaceId: string, runId: string) {
  const { monthlyCap, runCap } = await spendLimits(workspaceId);
  if (runCap) {
    const [row] = await db.select({ used: sql<number>`coalesce(-sum(${creditLedger.delta}), 0)::int` }).from(creditLedger).where(and(eq(creditLedger.workspaceId, workspaceId), eq(creditLedger.refType, "run"), eq(creditLedger.refId, runId)));
    const used = Number(row?.used ?? 0);
    if (used >= runCap) throw new BudgetExceeded(`Stopped: this run used ${used.toLocaleString("en-IN")} credits, over the workspace's per-run limit of ${runCap.toLocaleString("en-IN")}`);
  }
  if (monthlyCap) {
    const used = await monthUsage(workspaceId);
    if (used >= monthlyCap) {
      await warnCapReached(workspaceId, used, monthlyCap);
      throw new BudgetExceeded(`Stopped: the workspace reached its monthly spend limit of ${monthlyCap.toLocaleString("en-IN")} credits`);
    }
  }
}

export class BudgetExceeded extends Error {}

async function warnCapReached(workspaceId: string, used: number, cap: number) {
  const month = new Date().toISOString().slice(0, 7);
  if (capWarned.get(workspaceId) === month) return;
  capWarned.set(workspaceId, month);
  const { notify } = await import("./notifications.js");
  // Outside the request's transaction: the request that hit the cap is refused and rolled back.
  await withoutTenant(() => notify({ workspaceId, appId: "anvita", title: "Monthly spend limit reached — Workers are paused until next month or until the limit is raised", meta: `${used.toLocaleString("en-IN")} of ${cap.toLocaleString("en-IN")} credits used`, href: "/settings/billing", minRole: "admin" })).catch(() => {});
}
