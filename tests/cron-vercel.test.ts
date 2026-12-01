import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

describe("Vercel Cron as the morning scheduler", () => {
  const config = JSON.parse(readFileSync(fileURLToPath(new URL("../vercel.json", import.meta.url)), "utf8")) as { crons: { path: string; schedule: string }[] };

  it("calls the endpoint daily at 12:00 and 13:00 UTC, which is 8:00 Toronto in summer and in winter", () => {
    expect(config.crons.map((c) => c.schedule).sort()).toEqual(["0 12 * * *", "0 13 * * *"]);
    expect(new Set(config.crons.map((c) => c.path))).toEqual(new Set(["/api/cron/daily"]));
  });

  it("answers Vercel's GET only with the secret it sends", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("CRON_SECRET", "a-long-secret-for-tests-only");
    const { GET } = await import("@/app/api/cron/daily/route");
    const call = (authorization?: string) => GET(new Request("http://localhost/api/cron/daily", { headers: { "x-forwarded-for": "10.6.0.1", ...(authorization ? { authorization } : {}) } }));
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong-secret-wrong-secret")).status).toBe(401);
    // With the right secret it gets past authorization; this test environment has no database, so it stops there.
    expect((await call("Bearer a-long-secret-for-tests-only")).status).toBe(503);
  });
});
