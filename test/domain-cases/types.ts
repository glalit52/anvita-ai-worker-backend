import type { Credentials } from "../../src/connectors/types.js";

export interface Step { origin: string; path: string | RegExp; method?: string; reply: unknown; xml?: boolean }
/** One live driver against a mocked provider (see test/drivers.test.ts). */
export interface Case { times?: number; app: string; action: string; input: Record<string, unknown>; creds: Credentials; origin: string; path: string | RegExp; method?: string; auth: [string, string | RegExp]; reply: unknown; expect: Record<string, unknown>; xml?: boolean; before?: Step[] }

export const oauth = (extra: Record<string, string> = {}): Credentials => ({ kind: "oauth", accessToken: "tok", expiresAt: Date.now() + 3600_000, extra });
export const key = (fields: Record<string, string>): Credentials => ({ kind: "api_key", fields });
