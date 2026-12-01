"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import type { AiPeriodUsage, AiUsageResponse } from "@/types/job";
import { Notice, secondaryButton } from "./ui";

function Period({ title, usage, limit }: { title: string; usage: AiPeriodUsage; limit: number }) {
  return (
    <div>
      <h3 className="font-semibold">{title}</h3>
      <p>
        {usage.requests} of {limit} requests, {usage.failed} failed
      </p>
      <p className="text-muted">
        {usage.inputTokens.toLocaleString()} tokens in, {usage.outputTokens.toLocaleString()} out, {usage.webSearches} web searches
      </p>
      <p className="text-muted">
        About ${usage.estimatedUsd.toFixed(2)}
        {usage.unpricedRequests ? `, not counting ${usage.unpricedRequests} requests with no known price` : ""}
      </p>
      {usage.byFeature.length > 0 && <p className="text-muted">{usage.byFeature.map((f) => `${f.feature}: ${f.requests}`).join(" · ")}</p>}
    </div>
  );
}

/** What the paid Claude features have used. Loaded only when asked, so opening Settings calls nothing. */
export function AiUsageCard() {
  const [usage, setUsage] = useState<AiUsageResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/ai-usage", { cache: "no-store" });
      const body = await res.json();
      if (res.ok) setUsage(body as AiUsageResponse);
      else setError((body as { error?: string }).error ?? "The usage record could not be read.");
    } catch {
      setError("The usage record could not be read.");
    }
    setBusy(false);
  }

  return (
    <section aria-labelledby="ai-usage-heading" className="space-y-3 rounded-xl border border-line bg-surface p-4 text-sm">
      <h2 id="ai-usage-heading" className="font-display text-xl font-semibold">
        Claude usage
      </h2>
      <button type="button" className={secondaryButton} onClick={() => void load()} disabled={busy}>
        {busy ? "Loading" : "Show usage"}
      </button>
      {error && <Notice tone="error">{error}</Notice>}
      {usage && (
        <>
          <Period title="Today" usage={usage.today} limit={usage.limits.daily} />
          <Period title="This month" usage={usage.month} limit={usage.limits.monthly} />
          <p className="text-muted">Costs are estimates from list prices read on {usage.pricesAsOf}. Your Anthropic invoice is what counts.</p>
        </>
      )}
    </section>
  );
}
