import { NextResponse } from "next/server";
import { z } from "zod";
import { aiLimits, estimateCost, PRICES_AS_OF } from "@/lib/ai/usage";
import { userClient } from "@/lib/cloud/auth";
import { authenticate, takeLimit } from "@/lib/cloud/guard";
import { badRequest } from "@/lib/rate-limit";
import type { AiPeriodUsage, AiUsageResponse } from "@/types/job";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Row = z.object({
  feature: z.string(),
  model: z.string().nullable(),
  requests: z.number(),
  failed: z.number(),
  input_tokens: z.number(),
  output_tokens: z.number(),
  web_searches: z.number(),
  web_fetches: z.number(),
});
const Summary = z.object({ today: z.array(Row), month: z.array(Row) });

function total(rows: z.infer<typeof Row>[]): AiPeriodUsage {
  const out: AiPeriodUsage = { requests: 0, failed: 0, inputTokens: 0, outputTokens: 0, webSearches: 0, estimatedUsd: 0, unpricedRequests: 0, byFeature: [] };
  const features = new Map<string, number>();
  for (const r of rows) {
    out.requests += r.requests;
    out.failed += r.failed;
    out.inputTokens += r.input_tokens;
    out.outputTokens += r.output_tokens;
    out.webSearches += r.web_searches;
    const cost = estimateCost(r);
    if (cost === null) out.unpricedRequests += r.requests;
    else out.estimatedUsd += cost;
    features.set(r.feature, (features.get(r.feature) ?? 0) + r.requests);
  }
  out.byFeature = [...features].map(([feature, requests]) => ({ feature, requests }));
  return out;
}

/** What the paid Claude features have used. For the signed-in owner only; holds no keys and no content. */
export async function GET(req: Request) {
  const owner = await authenticate(req);
  if (owner instanceof NextResponse) return owner;
  const limited = await takeLimit(req, owner, { name: "ai-usage", max: 30, windowSeconds: 60 });
  if (limited) return limited;

  const res = await userClient(owner.token)?.rpc("ai_usage_summary");
  const parsed = res && !res.error ? Summary.safeParse(res.data) : null;
  if (!parsed?.success) return badRequest("The usage record could not be read. Check that the database migrations have been applied.", 503);

  const body: AiUsageResponse = { limits: aiLimits(), today: total(parsed.data.today), month: total(parsed.data.month), pricesAsOf: PRICES_AS_OF };
  return NextResponse.json(body);
}
