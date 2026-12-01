import "server-only";
import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { AiLimitError, reserveAi, type AiMeter, type CallUsage } from "@/lib/ai/usage";

/** Sonnet 4.5, the previous default, was retired on 2026-11-30. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";
/** Used when the model named in ANTHROPIC_MODEL has been retired. */
export const FALLBACK_MODEL = DEFAULT_MODEL;

let retiredModel: string | null = null;

const configuredModel = () => process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_MODEL;

export function activeModel(): string {
  const model = configuredModel();
  return model === retiredModel ? FALLBACK_MODEL : model;
}

export function isAiConfigured(): boolean {
  // Paid, so a key on its own does nothing: it also has to be switched on.
  return process.env.AI_ENABLED?.trim() === "1" && Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

let client: Anthropic | null = null;
function getClient(): Anthropic {
  // Two attempts at 50 seconds each stay inside the routes' 120 second limit.
  client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY?.trim(), timeout: 50_000, maxRetries: 1 });
  return client;
}

/**
 * A client for calls that bill per web search. It never retries: a retry would run, and charge for, the searches again.
 * The timeout leaves room inside a 120 second route limit.
 */
let searchClient: Anthropic | null = null;
export function getSearchClient(): Anthropic {
  searchClient ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY?.trim(), timeout: 110_000, maxRetries: 0 });
  return searchClient;
}

/** Runs a call on the active model, and once more on the fallback if that model has been retired. */
export async function withModelFallback<T>(call: (model: string) => Promise<T>): Promise<T> {
  const model = activeModel();
  try {
    return await call(model);
  } catch (err) {
    if (err instanceof Anthropic.NotFoundError && model !== FALLBACK_MODEL) {
      retiredModel = model;
      return call(FALLBACK_MODEL);
    }
    throw err;
  }
}

/** The 4.5 generation and older reject the effort setting. */
const supportsEffort = (model: string) => !/(?:sonnet|haiku)-4-5|-4-1|-4-0|-4-20|claude-3/.test(model);

interface StructuredCall<S extends z.ZodType> {
  schema: S;
  system: string;
  user: string;
  maxTokens?: number;
  /** Who is calling and for what, so the call is counted against the limits before it is made. */
  meter: AiMeter;
}

/** Calls running now, so a double click or a repeated request is paid for once (per server instance). */
const running = new Map<string, Promise<{ data: unknown; model: string }>>();

export function callStructured<S extends z.ZodType>(
  call: StructuredCall<S>,
): Promise<{ data: z.infer<S>; model: string }> {
  const key = createHash("sha256").update(JSON.stringify([call.meter.feature, call.system, call.user])).digest("hex");
  let work = running.get(key);
  if (!work) {
    work = metered(call).finally(() => running.delete(key));
    running.set(key, work);
  }
  return work as Promise<{ data: z.infer<S>; model: string }>;
}

async function metered<S extends z.ZodType>(call: StructuredCall<S>): Promise<{ data: z.infer<S>; model: string }> {
  const finish = await reserveAi(call.meter);
  const usage: CallUsage = { model: null };
  let ok = false;
  try {
    const result = await withRetiredFallback(call, usage);
    ok = true;
    return result;
  } finally {
    await finish(ok, usage);
  }
}

async function withRetiredFallback<S extends z.ZodType>(call: StructuredCall<S>, usage: CallUsage) {
  const model = activeModel();
  try {
    return await run(model, call, usage);
  } catch (err) {
    if (err instanceof Anthropic.NotFoundError && model !== FALLBACK_MODEL) {
      retiredModel = model;
      return run(FALLBACK_MODEL, call, usage);
    }
    throw err;
  }
}

async function run<S extends z.ZodType>(model: string, { schema, system, user, maxTokens = 8000 }: StructuredCall<S>, usage: CallUsage) {
  usage.model = model;
  const message = await getClient().messages.parse({
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content: user }],
    output_config: {
      format: zodOutputFormat(schema),
      ...(supportsEffort(model) ? { effort: "low" as const } : {}),
    },
  });
  usage.model = message.model;
  usage.inputTokens = message.usage.input_tokens;
  usage.outputTokens = message.usage.output_tokens;
  if (message.stop_reason === "refusal") throw new Error("Claude declined this request.");
  if (message.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off.");
  if (!message.parsed_output) throw new Error("Claude returned an unreadable answer.");
  return { data: message.parsed_output as z.infer<S>, model: message.model };
}

/** A message that is safe and useful to show in the UI. */
export function describeAiError(err: unknown): string {
  if (err instanceof AiLimitError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.";
  if (err instanceof Anthropic.PermissionDeniedError) return "This Anthropic API key cannot use the configured model.";
  if (err instanceof Anthropic.RateLimitError) return "The Anthropic rate limit was reached. Try again in a minute.";
  if (err instanceof Anthropic.APIConnectionError) return "Claude could not be reached.";
  if (err instanceof Anthropic.BadRequestError && /credit balance/i.test(err.message)) return "The Anthropic account is out of credits.";
  if (err instanceof Anthropic.APIError) return `Claude returned an error${err.status ? ` (${err.status})` : ""}.`;
  return "Claude's answer could not be used.";
}
