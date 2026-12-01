import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

// The real sign-in, limit and usage code, with the database and Anthropic replaced at the network.
vi.unmock("@/lib/cloud/auth");
vi.unmock("@/lib/cloud/shared-limit");
vi.unmock("@/lib/ai/usage");

const OWNER = "11111111-1111-4111-8111-111111111111";
const TOKEN = "owner.owner.sig";

let reservation: { id: number | null; refused: string | null } | "broken";
let finished: Record<string, unknown>[];
let reserved: Record<string, unknown>[];
let anthropicCalls: Record<string, unknown>[];

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const message = (stop_reason = "end_turn") =>
  json({ id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", stop_reason, content: [{ type: "text", text: '{"word":"hi"}' }], usage: { input_tokens: 120, output_tokens: 30 } });

beforeEach(() => {
  reservation = { id: 7, refused: null };
  finished = [];
  reserved = [];
  anthropicCalls = [];
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key-for-tests-only-000000");
  vi.stubEnv("OWNER_USER_ID", OWNER);
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-not-real");
  vi.stubEnv("ANTHROPIC_MODEL", "");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (url.pathname === "/auth/v1/user") return json({ aud: "authenticated", id: OWNER });
    if (url.pathname === "/rest/v1/rpc/take_rate_limit") return json(true);
    if (url.pathname === "/rest/v1/rpc/reserve_ai_call") {
      reserved.push(body);
      return reservation === "broken" ? json({ message: "no such function" }, 404) : json(reservation);
    }
    if (url.pathname === "/rest/v1/rpc/finish_ai_call") {
      finished.push(body);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/rest/v1/rpc/ai_usage_summary") {
      const row = { feature: "job-insights", model: "claude-sonnet-5-5", requests: 2, failed: 1, input_tokens: 1_000_000, output_tokens: 100_000, web_searches: 3, web_fetches: 1 };
      return json({ today: [row], month: [row, { ...row, model: "some-unknown-model" }] });
    }
    if (url.hostname === "api.anthropic.com") {
      anthropicCalls.push(body);
      return message();
    }
    throw new Error(`unexpected outside request to ${url.host}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

const call = async (user = "hello", feature = "job-insights") => {
  const { callStructured } = await import("@/lib/anthropic");
  return callStructured({ schema: z.object({ word: z.string() }), system: "s", user, maxTokens: 100, meter: { feature, token: TOKEN } });
};

describe("every Claude call is metered", () => {
  it("takes a place first, then records what was used", async () => {
    expect((await call()).data).toEqual({ word: "hi" });
    expect(reserved).toEqual([{ p_feature: "job-insights", p_daily_max: 50, p_monthly_max: 600, p_feature_daily_max: null, p_max_concurrent: 4 }]);
    expect(finished).toEqual([{ p_id: 7, p_status: "ok", p_model: "claude-sonnet-5-5", p_input: 120, p_output: 30, p_searches: 0, p_fetches: 0 }]);
  });

  it("takes its limits from the environment, ignoring nonsense", async () => {
    vi.stubEnv("AI_DAILY_LIMIT", "5");
    vi.stubEnv("AI_MONTHLY_LIMIT", "not a number");
    await call();
    expect(reserved[0]).toMatchObject({ p_daily_max: 5, p_monthly_max: 600 });
  });

  it.each(["daily", "monthly", "feature", "busy"])("does not call Claude when the %s limit refuses", async (refused) => {
    reservation = { id: null, refused };
    await expect(call()).rejects.toMatchObject({ name: "AiLimitError", status: 429 });
    expect(anthropicCalls).toEqual([]);
  });

  it("does not call Claude when the limit cannot be checked", async () => {
    reservation = "broken";
    await expect(call()).rejects.toMatchObject({ name: "AiLimitError", status: 503 });
    expect(anthropicCalls).toEqual([]);
  });

  it("records a failed call", async () => {
    vi.stubGlobal("fetch", ((real) => async (input: RequestInfo | URL, init?: RequestInit) => (new URL(input instanceof Request ? input.url : String(input)).hostname === "api.anthropic.com" ? json({ type: "error", error: { type: "invalid_request_error", message: "no" } }, 400) : real(input, init)))(globalThis.fetch));
    await expect(call()).rejects.toThrow();
    expect(finished).toMatchObject([{ p_id: 7, p_status: "failed" }]);
  });

  it("sends an identical request that is already running only once", async () => {
    const [a, b] = await Promise.all([call("same"), call("same")]);
    expect(a).toEqual(b);
    expect(anthropicCalls).toHaveLength(1);
    expect(reserved).toHaveLength(1);
    await call("same");
    expect(anthropicCalls).toHaveLength(2);
  });
});

describe("the model", () => {
  it("defaults to a model Anthropic still serves", async () => {
    await call();
    expect(anthropicCalls[0].model).toBe("claude-sonnet-5-5");
  });
});

describe("cost estimates", () => {
  it("prices known models and searches, and says nothing for unknown ones", async () => {
    const { estimateCost } = await import("@/lib/ai/usage");
    const row = { model: "claude-sonnet-5-5", input_tokens: 1_000_000, output_tokens: 100_000, web_searches: 3 };
    expect(estimateCost(row)).toBeCloseTo(2 + 1 + 0.03);
    expect(estimateCost({ ...row, model: "claude-haiku-4-5-20251001" })).toBeCloseTo(1 + 0.5 + 0.03);
    expect(estimateCost({ ...row, model: "some-unknown-model" })).toBeNull();
    expect(estimateCost({ ...row, model: null })).toBeNull();
  });
});

describe("GET /api/ai-usage", () => {
  const get = async (token: string | null) => {
    const { GET } = await import("@/app/api/ai-usage/route");
    return GET(new Request("http://localhost/api/ai-usage", { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  };

  it("gives the owner totals, limits and estimates, and no secrets", async () => {
    const res = await get(TOKEN);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/sk-test|anon-key/);
    const body = JSON.parse(text);
    expect(body.limits).toEqual({ daily: 50, monthly: 600, recruiterLookupsDaily: 10, concurrent: 4 });
    expect(body.today).toMatchObject({ requests: 2, failed: 1, inputTokens: 1_000_000, outputTokens: 100_000, unpricedRequests: 0 });
    expect(body.today.estimatedUsd).toBeCloseTo(3.03);
    expect(body.month).toMatchObject({ requests: 4, unpricedRequests: 2 });
    expect(body.month.byFeature).toHaveLength(1);
  });

  it("refuses a visitor", async () => {
    expect((await get(null)).status).toBe(401);
  });
});
