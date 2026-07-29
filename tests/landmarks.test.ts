import { describe, it, expect, beforeAll } from "vitest";
import path from "node:path";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { resolveLocationPhrase, locationGrid } from "../src/core/mission/landmarks.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

describe("landmark phrases", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("prefers the nearest town within range", () => {
    const town = world.map("rheinland").towns.find((candidate) => candidate.name === "Liège")!;
    const resolved = resolveLocationPhrase(world, {
      mapId: "rheinland", x: town.x + 4000, z: town.z - 2500, kind: "bridge"
    });
    expect(resolved.source).toBe("nearest_town");
    expect(resolved.short).toBe("Liège");
    expect(resolved.phrase).toBe("the bridge crossing near Liège");
    expect(resolved.grid).toBe(locationGrid(town.x + 4000, town.z - 2500));
  });

  it("honors curated briefName/briefHint overrides", () => {
    const ds = structuredClone(loadDatasetPack(PACK_DIR));
    const site = ds.strategicLocations.find(
      (candidate) => candidate.mapId === "rheinland" && candidate.kinds.includes("bridge")
    )!;
    site.briefName = "the Meuse crossing";
    site.briefHint = "the Meuse crossing west of Liège";
    const curated = new World(ds);
    const resolved = resolveLocationPhrase(curated, {
      mapId: "rheinland", x: site.x, z: site.z, kind: "bridge", strategicLocationId: site.id
    });
    expect(resolved.source).toBe("curated");
    expect(resolved.short).toBe("the Meuse crossing");
    expect(resolved.phrase).toBe("the Meuse crossing west of Liège");
  });

  it("falls back to the nearest airfield, then to grid only", () => {
    const ds = structuredClone(loadDatasetPack(PACK_DIR));
    ds.maps.find((map) => map.id === "stalingrad")!.towns = [];
    const strippedTowns = new World(ds);
    const field = ds.airfields.find((candidate) => candidate.mapId === "stalingrad")!;
    const nearField = resolveLocationPhrase(strippedTowns, {
      mapId: "stalingrad", x: field.x + 1500, z: field.z + 1500, kind: "rail"
    });
    expect(nearField.source).toBe("airfield");
    expect(nearField.phrase).toMatch(/^the rail objective near .+ airfield$/);

    const bare = structuredClone(loadDatasetPack(PACK_DIR));
    bare.maps.find((map) => map.id === "stalingrad")!.towns = [];
    bare.airfields = bare.airfields.filter((candidate) => candidate.mapId !== "stalingrad");
    const gridOnly = new World(bare);
    const resolved = resolveLocationPhrase(gridOnly, {
      mapId: "stalingrad", x: 123456, z: 234567, kind: "rail"
    });
    expect(resolved.source).toBe("grid");
    expect(resolved.grid).toBe("1223");
    expect(resolved.phrase).toBe("the rail objective in grid 1223");
  });

  it("never leaks inventory names or the words strategic area", () => {
    for (const site of world.ds.strategicLocations) {
      const resolved = resolveLocationPhrase(world, {
        mapId: site.mapId, x: site.x, z: site.z,
        kind: site.kinds[0], strategicLocationId: site.id
      });
      expect(resolved.phrase).not.toMatch(/strategic area/i);
      expect(resolved.phrase).not.toContain(site.name);
    }
  });
});
