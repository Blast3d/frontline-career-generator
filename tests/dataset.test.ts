import { describe, it, expect } from "vitest";
import path from "node:path";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { DatasetSchema } from "../src/core/data/types.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

describe("sample dataset", () => {
  const ds = loadDatasetPack(PACK_DIR);
  const world = new World(ds);

  it("validates against the schema and has core collections", () => {
    expect(ds.maps.length).toBeGreaterThan(0);
    expect(ds.squadrons.length).toBeGreaterThanOrEqual(6);
    expect(ds.missionTemplates.length).toBeGreaterThanOrEqual(13);
    expect(ds.aircraft.length).toBeGreaterThanOrEqual(10);
  });

  it("every squadron resolves airfield and aircraft on its own activation date", () => {
    for (const sq of ds.squadrons) {
      const d = sq.basing[0].from;
      const field = world.squadronAirfield(sq, d);
      const type = world.squadronAircraftType(sq, d);
      expect(field.mapId).toBe(sq.mapId);
      expect(type.side).toBe(sq.side);
    }
  });

  it("classifies aircraft footprints for prepared parking", () => {
    expect(ds.aircraft.every((type) => ["small", "medium", "large"].includes(type.parkingSize))).toBe(true);
    expect(world.aircraftType("p51d15").parkingSize).toBe("small");
    expect(world.aircraftType("p47d28").parkingSize).toBe("medium");
    expect(world.aircraftType("he111h6").parkingSize).toBe("large");
  });

  it("each service has ranks and a name pool", () => {
    const services = [...new Set(
      ds.squadrons.filter((squadron) => squadron.playerSelectable).map((s) => s.service)
    )];
    expect(services).toContain("usaaf");
    for (const svc of services) {
      expect(world.ranksFor(svc).ranks.length).toBeGreaterThanOrEqual(5);
      expect(world.namesFor(svc).first.length).toBeGreaterThanOrEqual(5);
    }
  });

  it("front line picks the latest set not after the date and shifts over the campaign", () => {
    const early = world.frontLine("stalingrad", "1942-11-10");
    const late = world.frontLine("stalingrad", "1942-12-31");
    expect(early.length).toBeGreaterThan(3);
    expect(late).not.toEqual(early);
  });

  it("weather tables cover winter with sane entries", () => {
    const wt = world.weatherTable("stalingrad");
    expect(wt.seasons.winter.length).toBeGreaterThanOrEqual(4);
    for (const e of wt.seasons.winter) {
      expect(e.visibilityM).toBeGreaterThan(1000);
      expect(e.windMs[0]).toBeLessThanOrEqual(e.windMs[1]);
    }
  });

  it("template placeholders only use supported tokens", () => {
    const supported = new Set(["squadron", "aircraft", "target", "distance", "grid", "field", "count", "alt"]);
    for (const t of ds.missionTemplates) {
      for (const m of t.briefTemplate.matchAll(/\{(\w+)\}/g)) {
        expect(supported.has(m[1]), `template ${t.id} uses {${m[1]}}`).toBe(true);
      }
    }
  });

  it("loads dated target preferences and defaults legacy packs when absent", () => {
    expect(ds.targetPreferences.length).toBeGreaterThan(0);
    expect(new Set(ds.targetPreferences.map((preference) => preference.mapId)))
      .toEqual(new Set(["stalingrad", "rheinland"]));
    expect(ds.targetPreferences.every((preference) =>
      ds.maps.some((map) => map.id === preference.mapId) &&
      ds.missionTemplates.some((template) => template.targetKind === preference.targetKind)
    )).toBe(true);

    const legacy = structuredClone(ds) as Partial<typeof ds>;
    delete legacy.targetPreferences;
    expect(DatasetSchema.parse(legacy).targetPreferences).toEqual([]);
  });
});
