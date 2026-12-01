import { describe, expect, it } from "vitest";
import { normalizeCompany, normalizeTitle } from "@/lib/dedupe";
import { extractRequirements } from "@/lib/matching/extraction";
import { parseRequirements, requiredYearsIn } from "@/lib/matching/requirements";
import { splitSections } from "@/lib/resume-sections";

describe("hostile text does not stall the text readers", () => {
  it("handles long runs of spaces, tabs and brackets quickly", () => {
    const started = Date.now();
    const spaces = " ".repeat(60_000);
    requiredYearsIn([`experience 5${spaces}x`]);
    extractRequirements({ title: "Developer", description: `Requirements:\n- experience 5${spaces}x` });
    parseRequirements("Developer", `a:${"\t".repeat(60_000)}b`);
    splitSections(`a${"\t:".repeat(30_000)}b`);
    normalizeCompany("(".repeat(60_000));
    normalizeTitle("[".repeat(60_000));
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("still reads years, headings and bracketed names as before", () => {
    expect(requiredYearsIn(["5 +   years of experience", "3 to 5 yrs experience"])).toBe(5);
    expect(parseRequirements("Dev", "Requirements :  \n- SQL\nNice to have:\n- Python").preferred).toEqual(["Python"]);
    expect(normalizeCompany("Acme (Canada) Inc.")).toBe("acme");
    expect(normalizeTitle("Developer [Remote] (Contract)")).toBe("developer");
  });
});
