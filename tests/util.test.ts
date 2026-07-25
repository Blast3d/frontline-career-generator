import { describe, it, expect } from "vitest";
import { Rng, hashSeed } from "../src/core/util/rng.js";
import { addDays, cmpIso, toDisplayDate, toMissionDate, seasonOf } from "../src/core/util/dates.js";

describe("Rng", () => {
  it("is deterministic for the same seed", () => {
    const a = new Rng(hashSeed("camp", 3, "mission"));
    const b = new Rng(hashSeed("camp", 3, "mission"));
    const seqA = Array.from({ length: 20 }, () => a.float());
    const seqB = Array.from({ length: 20 }, () => b.float());
    expect(seqA).toEqual(seqB);
  });

  it("differs for different purposes and forks independently", () => {
    const a = new Rng(hashSeed("camp", 3, "mission"));
    const b = new Rng(hashSeed("camp", 3, "weather"));
    expect(a.float()).not.toBe(b.float());
    const base = new Rng(123);
    const f1 = base.fork("x").float();
    const f2 = new Rng(123).fork("x").float();
    expect(f1).toBe(f2);
  });

  it("weighted picks respect zero weights", () => {
    const r = new Rng(9);
    for (let i = 0; i < 50; i++) {
      const picked = r.weighted([
        { item: "never", weight: 0 },
        { item: "always", weight: 5 }
      ]);
      expect(picked).toBe("always");
    }
  });
});

describe("dates", () => {
  it("adds days across month boundaries", () => {
    expect(addDays("1942-11-30", 1)).toBe("1942-12-01");
    expect(addDays("1942-12-31", 2)).toBe("1943-01-02");
  });
  it("compares and formats", () => {
    expect(cmpIso("1942-11-19", "1942-11-20")).toBeLessThan(0);
    expect(toMissionDate("1942-11-19")).toBe("19.11.1942");
    expect(toDisplayDate("1942-11-19")).toBe("19 November 1942");
  });
  it("maps months to seasons", () => {
    expect(seasonOf("1942-12-15")).toBe("winter");
    expect(seasonOf("1942-10-05")).toBe("autumn");
  });
});
