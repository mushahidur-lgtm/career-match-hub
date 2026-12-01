import { describe, expect, it } from "vitest";
import { isDue } from "@/lib/cloud/schedule";

/** The workflow starts at 12:00, 13:00 and 15:00 UTC. Exactly one start per season is the first at or after 8:00 in Toronto. */
const at = (iso: string) => isDue(new Date(iso), false);

describe("the 8:00 AM Toronto morning run across daylight saving time", () => {
  it("in summer (UTC-4), 12:00 UTC is 8:00 and due; nothing earlier is", () => {
    expect(at("2026-07-15T11:59:00Z")).toBe(false);
    expect(at("2026-07-15T12:00:00Z")).toBe(true);
    expect(at("2026-07-15T13:00:00Z")).toBe(true);
  });

  it("in winter (UTC-5), 12:00 UTC is only 7:00 and not due; 13:00 UTC is", () => {
    expect(at("2026-12-15T12:00:00Z")).toBe(false);
    expect(at("2026-12-15T13:00:00Z")).toBe(true);
  });

  it("on the days the clocks change, the same rule holds", () => {
    expect(at("2027-03-14T12:00:00Z")).toBe(true); // 8:00 EDT, the first morning after the change
    expect(at("2026-11-01T12:00:00Z")).toBe(false); // 7:00 EST, the morning the clocks went back
    expect(at("2026-11-01T13:00:00Z")).toBe(true);
  });

  it("does not run twice in a day", () => {
    expect(isDue(new Date("2026-12-15T15:00:00Z"), true)).toBe(false);
  });
});
