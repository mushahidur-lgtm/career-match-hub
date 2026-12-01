import { describe, expect, it } from "vitest";
import { checkEligibility } from "@/lib/eligibility/engine";
import type { CandidateFacts } from "@/types/job";

const check = (line: string, facts: CandidateFacts = {}) => checkEligibility("Data Engineer", `${line}\nRequirements:\n- SQL`, facts);
const status = (line: string, facts?: CandidateFacts) => check(line, facts).status;

const englishOnly: CandidateFacts = { languages: [{ language: "English", level: "native" }] };
const citizen: CandidateFacts = { workAuthorization: "citizen" };

describe("an employer describing itself as bilingual asks nothing of you", () => {
  it.each([
    "We are a bilingual organization serving Canadians.",
    "Acme is a proudly bilingual company.",
    "Join a bilingual institution at the heart of the National Capital Region.",
    "We are committed to bilingualism and diversity.",
  ])("%s", (line) => {
    expect(status(line)).toBe("not_applicable");
    expect(status(line, englishOnly)).toBe("not_applicable");
  });

  it.each([
    "Bilingual (English and French).",
    "Bilingualism is essential.",
    "This position is bilingual.",
    "The successful candidate must be bilingual.",
    "As a bilingual organization, we require fluency in English and French.",
    "We are a bilingual company and you will need to serve clients in both languages; French is required.",
    "Bilingual organization seeks a bilingual analyst.",
  ])("still reads a real demand: %s", (line) => {
    expect(status(line, englishOnly)).toBe("not_eligible");
  });
});

describe("the word 'us' is not the United States", () => {
  it.each([
    "Applicants must be citizens to join us.",
    "Citizenship is required, so contact us.",
    "You must be a citizen. ABOUT US",
  ])("%s", (line) => {
    expect(status(line, citizen)).toBe("eligible");
  });

  it.each([
    "Applicants must be US citizens.",
    "Applicants must be U.S. citizens.",
    "Applicants must be u.s. citizens.",
    "US citizenship is required.",
    "Applicants must be American citizens.",
    "You must be authorized to work in the US.",
    "You must be authorized to work in the us.",
    "Only UK citizens may apply.",
    "Only EU citizens may apply.",
  ])("still reads another country: %s", (line) => {
    expect(status(line, citizen)).toBe("needs_verification");
  });
});
