import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

describe("the browser calls this app's private routes as the signed-in owner", () => {
  it("never with a plain fetch, which sends no sign-in", () => {
    const offenders = files(SRC)
      .filter((f) => /\.tsx?$/.test(f) && /(?<![A-Za-z.])fetch\(\s*[`"']\/api\//.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});
