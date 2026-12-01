import { NextResponse } from "next/server";
import { z } from "zod";
import { guard } from "@/lib/cloud/guard";
import { checkJob } from "@/lib/jobs/check";
import { logFailure } from "@/lib/log";
import { badRequest } from "@/lib/rate-limit";
import { readJson } from "@/lib/request";

export const runtime = "nodejs";
export const maxDuration = 30;

const str = (n: number) => z.string().max(n);

const RequestSchema = z.object({
  job: z.object({
    id: str(300),
    title: str(500),
    company: str(300),
    source: z.enum(["adzuna", "jsearch", "demo", "manual"]),
    applyUrl: str(2000).nullable(),
    description: str(60_000),
    descriptionTruncated: z.boolean(),
    postedAt: str(40).nullable(),
  }),
});

/** Checks one job the user opened. No resume or profile is sent here. */
export async function POST(req: Request) {
  // This route can spend job-source quota and make the server read pages.
  const refused = await guard(req, "job-check", 15);
  if (refused) return refused;

  const body = await readJson(req, 300_000);
  if (!body.ok) return body.tooLarge ? badRequest("The request is too large.", 413) : badRequest("Send JSON with a job.");
  const parsed = RequestSchema.safeParse(body.value);
  if (!parsed.success) return badRequest("The job details were not valid.");

  try {
    return NextResponse.json(await checkJob(parsed.data.job));
  } catch (err) {
    logFailure("job-check", err);
    return badRequest("The posting could not be checked. Try again later.", 502);
  }
}
