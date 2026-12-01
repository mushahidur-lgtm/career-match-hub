import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const API = join(ROOT, "src", "app", "api");
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

describe("the API security matrix", () => {
  it("lists every route", () => {
    const doc = readFileSync(join(ROOT, "docs", "security", "API_SECURITY_MATRIX.md"), "utf8");
    const missing = files(API)
      .filter((f) => f.endsWith(`${sep}route.ts`))
      .map((f) => `/api/${relative(API, f).split(sep).slice(0, -1).join("/")}`)
      .filter((route) => !doc.includes(`\`${route}\``));
    expect(missing).toEqual([]);
  });
});
