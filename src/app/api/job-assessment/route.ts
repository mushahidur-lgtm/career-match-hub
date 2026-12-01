import { NextResponse } from "next/server";
import { z } from "zod";
import { assessJob } from "@/lib/ai/deep-assessment";
import { aiMeter } from "@/lib/ai/usage";
import { guard } from "@/lib/cloud/guard";
import { badRequest } from "@/lib/rate-limit";
import { readJson } from "@/lib/request";
import { PreferencesSchema, ProfileSchema } from "@/lib/schemas";
import { toMatchInput } from "@/lib/search/match-input";
import { POSTING_STATUSES, WORK_MODES } from "@/types/job";

export const runtime = "nodejs";
export const maxDuration = 120;

const str = (n: number) => z.string().max(n);

const RequestSchema = z.object({
  job: z.object({
    title: str(500),
    company: str(300),
    location: str(300),
    workMode: z.enum([...WORK_MODES, "Not stated"]),
    description: str(30_000),
    descriptionTruncated: z.boolean(),
    postingStatus: z.enum(POSTING_STATUSES).optional(),
  }),
  resumeText: str(60_000),
  profile: ProfileSchema,
  preferences: PreferencesSchema.optional(),
});

/** Runs only when someone asks for it on one job. The server recomputes the rule findings itself. */
export async function POST(req: Request) {
  const refused = await guard(req, "job-assessment", 6);
  if (refused) return refused;

  const body = await readJson(req, 600_000);
  if (!body.ok) return body.tooLarge ? badRequest("The request is too large.", 413) : badRequest("Send JSON with a job, resumeText and profile.");
  const parsed = RequestSchema.safeParse(body.value);
  if (!parsed.success) return badRequest("The job or resume details were not valid.");
  const { job, resumeText, profile, preferences } = parsed.data;
  if (resumeText.trim().length < 50) return badRequest("Add your resume text first.");

  const input = toMatchInput(profile, resumeText, preferences);
  return NextResponse.json(await assessJob({ ...job, salary: null }, input, aiMeter(req, "job-assessment")));
}
