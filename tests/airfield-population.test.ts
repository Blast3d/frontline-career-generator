import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createCampaign } from "../src/core/campaign/create.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import {
  AIRFIELD_AO_ROUTE_RADIUS_M,
  AIRFIELD_AO_TARGET_RADIUS_M,
  airfieldStaticBudget,
  buildAirfieldPopulations,
  buildPreparedParkingSlots,
  PreparedParkingManager,
  type AirfieldOperationalState,
  type ParkingSize,
  type PreparedParkingSlot
} from "../src/core/mission/airfieldPopulation.js";
import {
  airfieldMovementClearance,
  RUNWAY_SCENERY_CLEARANCE_M,
  TAXI_SCENERY_CLEARANCE_M
} from "../src/core/mission/airfieldGeometry.js";
import { validatePlan } from "../src/core/mission/export/validate.js";
import { generateMission, previewMissionText } from "../src/core/mission/service.js";
import { dist, distToPolyline } from "../src/core/util/geo.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");
const SIZE_RANK: Record<ParkingSize, number> = { small: 0, medium: 1, large: 2 };

async function campaign(world: World, seed = 990): Promise<{ db: Db; id: string }> {
  const db = await Db.open(null);
  const id = createCampaign(db, world, {
    name: "Airfield Population Test",
    datasetId: "base",
    mapId: "rheinland",
    startDate: "1944-12-15",
    playerName: "A. Pilot",
    squadronId: "us_352fg",
    seed
  });
  // Airfield-strike scenery tests require the advanced Mustang and bomb load authorization.
  db.run("UPDATE pilots SET career_points=30 WHERE campaign_id=? AND is_player=1", [id]);
  return { db, id };
}

function slot(id: string, maxSize: ParkingSize): PreparedParkingSlot {
  return {
    id,
    x: 100,
    y: 0,
    z: 100,
    heading: 0,
    maxSize,
    source: "apron"
  };
}

describe("airfield population planning", () => {
  let world: World;

  beforeAll(() => {
    world = new World(loadDatasetPack(PACK_DIR));
  });

  it("reserves each prepared slot once and enforces aircraft footprint limits", () => {
    const manager = new PreparedParkingManager([
      slot("small", "small"),
      slot("medium", "medium"),
      slot("large", "large")
    ]);

    expect(manager.reserve("he111h6", "large")?.id).toBe("large");
    expect(manager.reserve("p47d28", "medium")?.id).toBe("medium");
    expect(manager.reserve("p51d15", "small")?.id).toBe("small");
    expect(manager.reserve("another-p51", "small")).toBeUndefined();
    expect(manager.slots.filter((candidate) => candidate.occupiedByTypeId)).toHaveLength(3);
  });

  it("populates the active fields from budgeted, size-compatible prepared slots", async () => {
    const { db, id } = await campaign(world);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_patrol",
      reroll: 0
    });
    const populations = draft.plan.airfieldPopulations ?? [];
    const friendlyFields = world.ds.airfields.filter((field) =>
      field.mapId === "rheinland" && field.side === "allied"
    );
    const enemyFields = world.ds.airfields.filter((field) =>
      field.mapId === "rheinland" && field.side === "axis"
    );
    const home = populations.find((field) => field.role === "home")!;

    expect(populations.filter((field) => field.side === "allied").length).toBeLessThan(friendlyFields.length);
    expect(populations.filter((field) => field.side === "axis").length).toBeLessThan(enemyFields.length);
    expect(populations.some((field) => field.side === "allied")).toBe(true);
    const route = draft.plan.waypoints.map((waypoint) => ({ x: waypoint.x, z: waypoint.z }));
    expect(populations.every((population) => {
      if (
        population.airfieldId === draft.plan.homeField.id ||
        population.airfieldId === draft.plan.landingField?.id ||
        population.airfieldId === draft.plan.target.siteId
      ) return true;
      const field = world.airfield(population.airfieldId);
      return distToPolyline(field, route).d <= AIRFIELD_AO_ROUTE_RADIUS_M ||
        dist(field, draft.plan.target) <= AIRFIELD_AO_TARGET_RADIUS_M;
    })).toBe(true);
    expect(home.airfieldId).toBe("af_y29_asch");
    expect(home.staticAircraft).toHaveLength(home.staticBudget);
    expect(home.staticAircraft.length).toBeGreaterThanOrEqual(18);
    expect(home.parkingSlots.some((slot) => slot.source === "taxi_dispersal")).toBe(true);
    expect(new Set(home.staticAircraft.map((aircraft) => aircraft.slotId)).size)
      .toBe(home.staticAircraft.length);
    const supportKinds = home.support.map((item) => item.kind);
    expect(supportKinds).toEqual(expect.arrayContaining([
      "parking_composition",
      "control_tower",
      "maintenance",
      "fuel",
      "ammunition",
      "operations",
      "staff_vehicle",
      "windsock",
      "searchlight"
    ]));
    expect(home.support.filter((item) => item.kind === "ammunition").length).toBeGreaterThanOrEqual(3);
    expect(home.support.filter((item) => item.label.startsWith("defensive "))).toHaveLength(4);
    const homeField = world.airfield(home.airfieldId);
    const homeParking = homeField.parking!;
    const generatedHomeSupport = home.support.filter((item) => !item.verifiedPlacement);
    expect(Math.max(...generatedHomeSupport.map((item) =>
      Math.hypot(item.x - homeParking.x, item.z - homeParking.z)
    ))).toBeLessThan(720);
    expect(Math.max(...home.staticAircraft.map((aircraft) =>
      Math.hypot(aircraft.x - homeParking.x, aircraft.z - homeParking.z)
    ))).toBeLessThanOrEqual(900);

    for (const population of populations) {
      const field = world.airfield(population.airfieldId);
      for (const aircraft of population.staticAircraft) {
        const prepared = population.parkingSlots.find((candidate) => candidate.id === aircraft.slotId)!;
        expect(prepared.occupiedByTypeId).toBe(aircraft.typeId);
        expect(SIZE_RANK[prepared.maxSize]).toBeGreaterThanOrEqual(SIZE_RANK[aircraft.size]);
      }
      for (const prepared of population.parkingSlots) {
        const clearance = airfieldMovementClearance(field, prepared);
        expect(clearance.runwayM).toBeGreaterThanOrEqual(RUNWAY_SCENERY_CLEARANCE_M);
        expect(clearance.taxiM).toBeGreaterThanOrEqual(TAXI_SCENERY_CLEARANCE_M);
      }
      for (const support of population.support) {
        const clearance = airfieldMovementClearance(field, support);
        const runwayClearanceM = support.verifiedPlacement ? 15 : RUNWAY_SCENERY_CLEARANCE_M;
        const taxiClearanceM = support.verifiedPlacement ? 15 : TAXI_SCENERY_CLEARANCE_M;
        expect(clearance.runwayM, `${field.name} ${support.label}`)
          .toBeGreaterThanOrEqual(runwayClearanceM);
        expect(clearance.taxiM, `${field.name} ${support.label}`)
          .toBeGreaterThanOrEqual(taxiClearanceM);
      }
    }

    const defenses = draft.plan.groundObjects.filter((object) => object.role === "airfield_defense");
    for (const population of populations) {
      expect(defenses.filter((object) => object.defenseId === population.airfieldId))
        .toHaveLength(population.approachAaaPairs * 2);
      expect(defenses.filter((object) => object.defenseId === population.airfieldId)
        .every((object) => object.side === population.side)).toBe(true);
    }
    expect(home.approachAaaPairs).toBe(3);
    const homeDefenses = defenses.filter((object) => object.defenseId === home.airfieldId);
    expect(homeDefenses).toHaveLength(6);
    expect(homeDefenses.every((object) =>
      Math.hypot(object.x - homeParking.x, object.z - homeParking.z) <= 450
    )).toBe(true);
    expect(validatePlan(
      world,
      draft.plan,
      "rheinland",
      ["BOS", "BOM", "BOK", "BOBP", "BON", "COLLECTOR"],
      "imperial"
    ).filter((issue) => issue.level === "error")).toHaveLength(0);
    expect(draft.briefing).toContain("AIRFIELD OPERATIONS");
    expect(draft.briefing).toContain("guns defending the field perimeter");
    const populatedEnemyFields = populations.filter((field) => field.side === "axis");
    if (populatedEnemyFields.length) {
      expect(draft.briefing).toContain(`${populatedEnemyFields.length} populated enemy fields`);
      expect(draft.briefing).toContain("inside the mission AO");
    }
    for (const population of populations.filter((field) => field.side === "axis")) {
      expect(population.staticAircraft.length).toBeGreaterThan(0);
      expect(population.staticAircraft.every((aircraft) =>
        world.aircraftType(aircraft.typeId).side === "axis"
      )).toBe(true);
      expect(population.support.some((item) =>
        item.kind === "staff_vehicle" &&
        item.asset.type === "block" &&
        item.asset.base === "static_opel"
      )).toBe(true);
    }
  });

  it("compacts home apron slots without reducing runway or taxi clearance", () => {
    const field = world.airfield("af_y29_asch");
    const regular = buildPreparedParkingSlots(field);
    const compact = buildPreparedParkingSlots(field, true);
    const parking = field.parking!;
    const maxApronDistance = (slots: PreparedParkingSlot[]) => Math.max(
      ...slots
        .filter((candidate) => candidate.source === "apron")
        .map((candidate) => Math.hypot(candidate.x - parking.x, candidate.z - parking.z))
    );

    expect(maxApronDistance(compact)).toBeLessThan(maxApronDistance(regular) * 0.9);
    for (const prepared of compact) {
      const clearance = airfieldMovementClearance(field, prepared);
      expect(clearance.runwayM).toBeGreaterThanOrEqual(RUNWAY_SCENERY_CLEARANCE_M);
      expect(clearance.taxiM).toBeGreaterThanOrEqual(TAXI_SCENERY_CLEARANCE_M);
    }
  });

  it("scales static budgets and keeps damage scenery bounded outside movement areas", () => {
    expect(airfieldStaticBudget("home", 36, 1, "active", 30))
      .toBeGreaterThan(airfieldStaticBudget("home", 36, 0, "active", 30));
    expect(airfieldStaticBudget("home", 36, 1, "damaged", 30))
      .toBeLessThan(airfieldStaticBudget("home", 36, 1, "active", 30));
    expect(airfieldStaticBudget("operational", 18, 1, "active", 30))
      .toBeGreaterThan(airfieldStaticBudget("satellite", 0, 1, "active", 30));

    const asch = world.airfield("af_y29_asch");
    const closeFront = [
      { x: asch.x - 20_000, z: asch.z },
      { x: asch.x + 20_000, z: asch.z }
    ];
    const found = new Map<AirfieldOperationalState, ReturnType<typeof buildAirfieldPopulations>[number]>();
    for (let seed = 1; seed <= 500 && (!found.has("damaged") || !found.has("recently_attacked")); seed++) {
      const population = buildAirfieldPopulations(world, {
        mapId: "rheinland",
        date: "1944-12-15",
        timeHHMM: "07:30",
        friendlySide: "allied",
        homeFieldId: asch.id,
        landingFieldId: asch.id,
        missionTarget: { x: asch.x + 20_000, z: asch.z },
        frontLine: closeFront,
        missionRoute: [asch, { x: asch.x + 20_000, z: asch.z }],
        airfieldDensity: 0.75,
        aaaDensity: 0.5,
        campaignSeed: seed,
        fallbackTypeId: "p51d15",
        fallbackService: "usaaf"
      }).find((field) => field.airfieldId === asch.id)!;
      found.set(population.state, population);
    }

    for (const state of ["damaged", "recently_attacked"] as const) {
      const population = found.get(state)!;
      expect(population).toBeDefined();
      expect(population.damageEffects.length).toBeGreaterThan(0);
      expect(population.damageEffects.length).toBeLessThanOrEqual(3);
      for (const effect of population.damageEffects) {
        const clearance = airfieldMovementClearance(asch, effect);
        expect(clearance.runwayM).toBeGreaterThanOrEqual(RUNWAY_SCENERY_CLEARANCE_M);
        expect(clearance.taxiM).toBeGreaterThanOrEqual(TAXI_SCENERY_CLEARANCE_M);
      }
    }

    const relocating = buildAirfieldPopulations(world, {
      mapId: "rheinland",
      date: "1944-12-15",
      timeHHMM: "07:30",
      friendlySide: "allied",
      homeFieldId: asch.id,
      landingFieldId: "af_y32_ophoven",
      missionTarget: world.airfield("af_y32_ophoven"),
      frontLine: world.frontLine("rheinland", "1944-12-15"),
      missionRoute: [asch, world.airfield("af_y32_ophoven")],
      airfieldDensity: 0.75,
      aaaDensity: 0.5,
      campaignSeed: 1,
      fallbackTypeId: "p51d15",
      fallbackService: "usaaf"
    }).find((field) => field.airfieldId === "af_y32_ophoven")!;
    expect(relocating.role).toBe("destination");
    expect(relocating.state).toBe("relocating");
    expect(relocating.damageEffects).toHaveLength(0);
  });

  it("uses the opposing field's dated aircraft and country for airfield-strike scenery", async () => {
    const { db, id } = await campaign(world, 991);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_airfield",
      reroll: 0
    });
    const targetPopulation = draft.plan.airfieldPopulations?.find(
      (field) => field.airfieldId === draft.plan.target.siteId
    )!;

    expect(targetPopulation.role).toBe("target");
    expect(targetPopulation.side).toBe("axis");
    expect(targetPopulation.staticAircraft.length).toBeGreaterThan(0);
    expect(targetPopulation.staticAircraft.every((aircraft) =>
      world.aircraftType(aircraft.typeId).side === "axis"
    )).toBe(true);

    const text = previewMissionText(world, draft, "rheinland");
    const exportedFieldName = targetPopulation.name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    const parkedBlock = (text.match(/^Block\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [])
      .find((block) => block.includes(`${exportedFieldName} parked`))!;
    expect(parkedBlock).toContain("Country = 201;");
  });
});
