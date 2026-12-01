import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rateLimit } from "@/lib/rate-limit";
import { eraseDevice } from "@/lib/storage";
import { memoryStorage } from "./helpers";

const from = (headers: Record<string, string>) => new Request("http://localhost/x", { method: "POST", headers });
const takes = (route: string, headers: (i: number) => Record<string, string>) => Array.from({ length: 3 }, (_, i) => rateLimit(from(headers(i)), route, 2)?.status ?? 200);

afterEach(() => vi.unstubAllEnvs());

describe("forwarded addresses are believed only behind a proxy that sets them", () => {
  it("on Vercel, which overwrites the header, each address has its own count", () => {
    vi.stubEnv("VERCEL", "1");
    expect(takes("on-vercel", (i) => ({ "x-forwarded-for": `10.9.0.${i}` }))).toEqual([200, 200, 200]);
  });

  it("anywhere else, a made-up header does not buy a fresh count", () => {
    vi.stubEnv("VERCEL", "");
    expect(takes("elsewhere", (i) => ({ "x-forwarded-for": `10.9.1.${i}` }))).toEqual([200, 200, 429]);
  });
});

describe("every private POST route checks what it is sent", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-not-real");
    for (const name of ["ADZUNA_APP_ID", "ADZUNA_APP_KEY", "RAPIDAPI_KEY"]) vi.stubEnv(name, "");
  });

  // route, the most it will read
  const ROUTES: [string, number][] = [
    ["analyze-resume", 300_000],
    ["find-recruiter", 64_000],
    ["interview-prep", 600_000],
    ["job-assessment", 600_000],
    ["job-check", 300_000],
    ["job-insights", 600_000],
    ["networking-draft", 800_000],
    ["search-jobs", 600_000],
  ];
  let ip = 0;
  const post = async (route: string, body: string) => {
    const { POST } = (await import(`../src/app/api/${route}/route.ts`)) as { POST: (r: Request) => Promise<Response> };
    return POST(new Request(`http://localhost/api/${route}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `10.8.0.${++ip}` }, body }));
  };

  it.each(ROUTES)("%s answers 400 to broken JSON and to missing fields", async (route) => {
    for (const body of ["{not json", "{}", "null", '"text"']) expect((await post(route, body)).status, body).toBe(400);
  });

  it.each(ROUTES)("%s answers 413 to a body over %i bytes", async (route, max) => {
    expect((await post(route, `{"pad":"${"x".repeat(max)}"}`)).status).toBe(413);
  });
});

describe("the morning run", () => {
  it("limits how often one address may try", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("CRON_SECRET", "a-long-secret-for-tests-only");
    const { POST } = await import("@/app/api/cron/daily/route");
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await POST(new Request("http://localhost/api/cron/daily", { method: "POST", headers: { "x-forwarded-for": "10.7.0.1", authorization: "Bearer wrong" } }))).status);
    expect(statuses).toEqual([...Array(10).fill(401), 429]);
  });
});

describe("erasing this device", () => {
  it("removes everything the app and its sign-in stored, and nothing else", () => {
    const s = memoryStorage({ "cmh:resumes": "[]", "cmh:backup:pre-v2": "{}", "cmh:recovered:cmh:saved": "{}", "sb-abc-auth-token": "{}", "another-app": "keep" });
    expect(eraseDevice(s)).toBe(4);
    expect(Array.from({ length: s.length }, (_, i) => s.key(i))).toEqual(["another-app"]);
  });
});
