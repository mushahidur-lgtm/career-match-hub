import "server-only";
import { userClient } from "@/lib/cloud/auth";
import { logFailure } from "@/lib/log";

/**
 * Limits and records for paid Claude calls, kept in the database (supabase/migrations/0003_ai_usage.sql) so every server
 * instance counts against the same totals. A call that cannot be counted is not made.
 */

export interface AiMeter {
  /** Lower-case letters, digits and hyphens. */
  feature: string;
  /** The signed-in owner's session token: the database functions run as that person. */
  token: string;
}

/** For a route that has already passed guard(). */
export const aiMeter = (req: Request, feature: string): AiMeter => ({ feature, token: (req.headers.get("authorization") ?? "").replace(/^Bearer /, "") });

export const RECRUITER_FEATURE = "recruiter-search";

const setting = (name: string, fallback: number, max: number) => {
  const raw = process.env[name]?.trim();
  const n = raw ? Number(raw) : Number.NaN;
  return Number.isInteger(n) && n >= 0 && n <= max ? n : fallback;
};

export function aiLimits() {
  return {
    daily: setting("AI_DAILY_LIMIT", 50, 10_000),
    monthly: setting("AI_MONTHLY_LIMIT", 600, 100_000),
    recruiterLookupsDaily: setting("AI_DAILY_RECRUITER_LOOKUPS", 10, 10_000),
    concurrent: Math.max(1, setting("AI_MAX_CONCURRENT", 4, 100)),
  };
}

export class AiLimitError extends Error {
  constructor(
    message: string,
    readonly status: 429 | 503,
  ) {
    super(message);
    this.name = "AiLimitError";
  }
}

export const aiStatus = (err: unknown): number => (err instanceof AiLimitError ? err.status : 502);

const REFUSALS: Record<string, string> = {
  daily: "Today's limit for Claude calls has been reached.",
  monthly: "This month's limit for Claude calls has been reached.",
  feature: "Today's limit for this Claude feature has been reached.",
  busy: "Too many Claude calls are already running. Try again in a minute.",
};
const UNCHECKED = "The AI usage limit could not be checked, so Claude was not called. Check that the database migrations have been applied.";

export interface CallUsage {
  model: string | null;
  inputTokens?: number;
  outputTokens?: number;
  searches?: number;
  fetches?: number;
}
type Reply = { id?: unknown; refused?: unknown };
export type FinishCall = (ok: boolean, usage: CallUsage) => Promise<void>;

/** Takes a place before a paid call. Throws AiLimitError instead of allowing a call that is over a limit or uncountable. */
export async function reserveAi(meter: AiMeter): Promise<FinishCall> {
  const limits = aiLimits();
  const sb = userClient(meter.token);
  let reply = null as Reply | null;
  try {
    const res = await sb?.rpc("reserve_ai_call", {
      p_feature: meter.feature,
      p_daily_max: limits.daily,
      p_monthly_max: limits.monthly,
      p_feature_daily_max: meter.feature === RECRUITER_FEATURE ? limits.recruiterLookupsDaily : null,
      p_max_concurrent: limits.concurrent,
    });
    if (res && !res.error) reply = res.data as Reply | null;
  } catch {
    /* handled below: no reply means no call */
  }
  if (reply && typeof reply.refused === "string") throw new AiLimitError(REFUSALS[reply.refused] ?? UNCHECKED, 429);
  if (!sb || !reply || typeof reply.id !== "number") throw new AiLimitError(UNCHECKED, 503);

  const id = reply.id;
  return async (ok, usage) => {
    try {
      const { error } = await sb.rpc("finish_ai_call", {
        p_id: id,
        p_status: ok ? "ok" : "failed",
        p_model: usage.model,
        p_input: usage.inputTokens ?? 0,
        p_output: usage.outputTokens ?? 0,
        p_searches: usage.searches ?? 0,
        p_fetches: usage.fetches ?? 0,
      });
      if (error) logFailure("ai usage record", error);
    } catch (err) {
      // The place was already counted, so the limits hold even without the details.
      logFailure("ai usage record", err);
    }
  };
}

/** US dollars per million tokens, input and output, from Anthropic's pricing page as read on 2026-12-01. */
const PRICES: Record<string, [number, number]> = {
  "claude-sonnet-5-5": [2, 10],
  "claude-sonnet-5": [2, 10],
  "claude-sonnet-4-6": [3, 15],
  "claude-opus-5-5": [4, 20],
  "claude-opus-5": [5, 25],
  "claude-opus-4-8": [5, 25],
  "claude-haiku-4-5": [1, 5],
};
export const PRICES_AS_OF = "2026-12-01";
const USD_PER_SEARCH = 10 / 1000;

/** An estimate from list prices, or null when this app does not know the model's price. */
export function estimateCost(row: { model: string | null; input_tokens: number; output_tokens: number; web_searches: number }): number | null {
  const price = row.model ? PRICES[row.model.replace(/-\d{8}$/, "")] : undefined;
  if (!price) return null;
  return (row.input_tokens * price[0] + row.output_tokens * price[1]) / 1_000_000 + row.web_searches * USD_PER_SEARCH;
}
