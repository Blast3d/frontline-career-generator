import { describe, it, expect } from "vitest";
import { crewPlaneName, foldCrewName, matchCrewName } from "../src/core/logs/identity.js";

describe("crew plane identity", () => {
  it("round-trips the canonical exporter name", () => {
    expect(matchCrewName(crewPlaneName("Carl Perry", "34"), "Carl Perry", "34")).toBe("full");
    expect(matchCrewName(crewPlaneName("H. Vogel", "K"), "H. Vogel", "K")).toBe("full");
  });

  it("accepts legacy dash separators and whitespace drift", () => {
    expect(matchCrewName("Carl Perry — 34", "Carl Perry", "34")).toBe("full");
    expect(matchCrewName("Carl Perry – 34", "Carl Perry", "34")).toBe("full");
    expect(matchCrewName("Carl Perry - 34", "Carl Perry", "34")).toBe("full");
    expect(matchCrewName("  Carl  Perry   34 ", "Carl Perry", "34")).toBe("full");
  });

  it("matches names the exporter ASCII-scrubbed", () => {
    // The .Mission writer strips diacritics, so logs echo the scrubbed name.
    expect(matchCrewName("Gunther Muller K", "Günther Müller", "K")).toBe("full");
  });

  it("tolerates log-side truncation of the canonical name", () => {
    expect(matchCrewName("Carl Perry", "Carl Perry", "34")).toBe("full");
  });

  it("requires whole-token markings so 1 does not match 11", () => {
    expect(matchCrewName("Carl Perry 11", "Carl Perry", "1")).toBe("name_only");
  });

  it("does not cross-match pilots sharing a name prefix", () => {
    expect(matchCrewName("Carl Perryman 34", "Carl Perry", "34")).toBe("marking_only");
  });

  it("reports wrong markings as name_only for mismatch diagnostics", () => {
    expect(matchCrewName("Carl Perry 99", "Carl Perry", "34")).toBe("name_only");
  });

  it("returns none for unrelated names", () => {
    expect(matchCrewName("Bf 109 F-4", "Carl Perry", "34")).toBe("none");
    expect(matchCrewName("", "Carl Perry", "34")).toBe("none");
  });

  it("folds dashes, case, and diacritics identically on both sides", () => {
    expect(foldCrewName("Günther—Müller")).toBe(foldCrewName("gunther muller"));
  });
});
