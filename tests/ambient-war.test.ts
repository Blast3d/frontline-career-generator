import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createCampaign, DEFAULT_PREFS } from "../src/core/campaign/create.js";
import { savePrefs } from "../src/core/campaign/state.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { previewMissionText, generateMission, type MissionDraft } from "../src/core/mission/service.js";
import { buildMissionFile } from "../src/core/mission/export/missionfile.js";
import {
  airfieldMovementClearance,
  RUNWAY_SCENERY_CLEARANCE_M,
  TAXI_SCENERY_CLEARANCE_M
} from "../src/core/mission/airfieldGeometry.js";
import { dist, distToPolyline } from "../src/core/util/geo.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

async function campaign(world: World, seed = 881): Promise<{ db: Db; id: string }> {
  const db = await Db.open(null);
  const id = createCampaign(db, world, {
    name: "Ambient War Test",
    datasetId: "base",
    mapId: "rheinland",
    startDate: "1944-12-15",
    playerName: "A. Pilot",
    squadronId: "us_352fg",
    seed
  });
  // Ambient-layer tests force profiles that require the advanced Mustang and bomb authorization.
  db.run("UPDATE pilots SET career_points=30 WHERE campaign_id=? AND is_player=1", [id]);
  return { db, id };
}

function findDraft(
  db: Db,
  world: World,
  campaignId: string,
  predicate: (draft: MissionDraft) => boolean
): MissionDraft {
  for (let reroll = 0; reroll < 80; reroll++) {
    const draft = generateMission(db, world, campaignId, {
      forceTemplateId: "t_patrol",
      reroll
    });
    if (predicate(draft)) return draft;
  }
  throw new Error("No deterministic reroll produced the requested ambient activity.");
}

describe("ambient war layer", () => {
  let world: World;

  beforeAll(() => {
    world = new World(loadDatasetPack(PACK_DIR));
  });

  it("builds a persistent two-sided ground engagement for visible tracer fire", async () => {
    const { db, id } = await campaign(world, 882);
    const sherman = world.ds.vehicles.find((vehicle) => vehicle.id === "us_sherman")!;
    expect(sherman.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\_m4a2.txt");
    expect(sherman.model).toBe("graphics\\vehicles\\_m4a2\\_m4a2.mgm");

    const draft = findDraft(
      db,
      world,
      id,
      (candidate) => candidate.plan.groundObjects.some((object) => object.role === "ambient_combat")
    );
    const combatants = draft.plan.groundObjects.filter((object) => object.role === "ambient_combat");
    const engagementIds = new Set(combatants.map((object) => object.engagementId));

    expect(combatants).toHaveLength(12);
    expect(engagementIds.size).toBe(2);
    expect(combatants.filter((object) => object.side === "allied")).toHaveLength(6);
    expect(combatants.filter((object) => object.side === "axis")).toHaveLength(6);
    expect(combatants.every((object) => Number.isFinite(object.y))).toBe(true);
    const route = draft.plan.waypoints.map((waypoint) => ({ x: waypoint.x, z: waypoint.z }));
    const friendlyFields = world.ds.airfields.filter((field) =>
      field.mapId === "rheinland" && field.side === "allied"
    );
    expect(combatants.every((object) => distToPolyline(object, route).d < 7000)).toBe(true);
    expect(combatants.every((object) =>
      friendlyFields.every((field) => dist(object, field) > 5800)
    )).toBe(true);

    const text = previewMissionText(world, draft, "rheinland");
    expect(text).toContain('Name = "Allied ground fire";');
    expect(text).toContain('Name = "Axis ground fire";');
    expect(text).toContain("AttackGTargets = 1;");
    expect(text).toContain("Time = 59940;");
    expect(text).toContain('Name = "Ambient ground battle start";');
    const frontlineFlak = draft.plan.groundObjects.filter((object) => object.role === "frontline_aaa");
    expect(frontlineFlak).toHaveLength(4);
    expect(new Set(frontlineFlak.map((object) => object.activityId))).toEqual(engagementIds);
    expect(text.match(/persistent flak";/g)).toHaveLength(2);
    expect(text).toContain("AttackArea = 10000;");
  });

  it("places several stock smoke and fire emitters at validated front-line terrain elevations", async () => {
    const { db, id } = await campaign(world, 883);
    const draft = findDraft(db, world, id, (candidate) => (candidate.plan.ambientEffects?.length ?? 0) > 0);
    const effects = draft.plan.ambientEffects ?? [];
    const smokeColumns = effects.filter((effect) => effect.kind === "village_smoke");
    const fires = effects.filter((effect) => effect.kind === "small_fire");

    expect(smokeColumns.length).toBeGreaterThanOrEqual(5);
    expect(smokeColumns.length).toBeLessThanOrEqual(8);
    expect(fires.length).toBeGreaterThanOrEqual(smokeColumns.length);
    expect(effects.every((effect) => Number.isFinite(effect.y))).toBe(true);
    const route = draft.plan.waypoints.map((waypoint) => ({ x: waypoint.x, z: waypoint.z }));
    const friendlyFields = world.ds.airfields.filter((field) =>
      field.mapId === "rheinland" && field.side === "allied"
    );
    expect(effects.every((effect) => distToPolyline(effect, route).d < 10700)).toBe(true);
    expect(effects.every((effect) => distToPolyline(effect, draft.plan.frontLine!).d < 18200)).toBe(true);
    expect(effects.every((effect) =>
      friendlyFields.every((field) => dist(effect, field) > 6300)
    )).toBe(true);

    const text = previewMissionText(world, draft, "rheinland");
    expect(text).toContain("VillageSmoke_loop.txt");
    expect(text).toContain("city_firesmall_loop.txt");
    expect(draft.briefing).toContain(`${smokeColumns.length} smoke columns`);
  });

  it("moves categorized logistics, personnel, and armored columns with mobile AA", async () => {
    const { db, id } = await campaign(world, 886);
    const draft = findDraft(
      db,
      world,
      id,
      (candidate) => candidate.plan.groundObjects.some((object) => object.role === "ambient_convoy")
    );
    const convoyObjects = draft.plan.groundObjects.filter((object) => object.role === "ambient_convoy");
    const convoyIds = new Set(convoyObjects.map((object) => object.movement?.convoyId));
    const route = draft.plan.waypoints.map((waypoint) => ({ x: waypoint.x, z: waypoint.z }));

    expect(convoyIds.size).toBeGreaterThanOrEqual(1);
    expect(convoyIds.size).toBeLessThanOrEqual(3);
    expect(convoyObjects.every((object) => distToPolyline(object, route).d < 11000)).toBe(true);
    expect(new Set(convoyObjects.map((object) => object.movement?.category)))
      .toContain("armored_detachment");

    for (const convoyId of convoyIds) {
      const members = convoyObjects.filter((object) => object.movement?.convoyId === convoyId);
      const category = members[0].movement?.category;
      const kinds = members.map((object) =>
        world.ds.vehicles.find((vehicle) => vehicle.id === object.vehicleTypeId)!.kind
      );
      expect(members.length).toBeGreaterThanOrEqual(5);
      expect(members.length).toBeLessThanOrEqual(9);
      expect(kinds).toContain("truck");
      expect(kinds).toContain("aaa");
      expect(members.every((object) =>
        object.movement?.speed === (
          category === "armored_detachment" ? 8 :
          category === "personnel" ? 12 : 10
        )
      )).toBe(true);
      if (category === "armored_detachment") {
        expect(kinds.filter((kind) => kind === "armor").length).toBeGreaterThanOrEqual(5);
        expect(members
          .filter((object) =>
            world.ds.vehicles.find((vehicle) => vehicle.id === object.vehicleTypeId)!.kind === "armor"
          )
          .every((object) =>
            object.vehicleTypeId === (object.side === "allied" ? "us_m4a3" : "ger_pziv_h")
          )).toBe(true);
      }
      expect(members.map((object) => object.movement?.formationPosition)).toEqual(
        members.map((_, index) => index)
      );
    }

    const cckw = world.ds.vehicles.find((vehicle) => vehicle.id === "us_cckw")!;
    const opel = world.ds.vehicles.find((vehicle) => vehicle.id === "opel_blitz")!;
    const m4a3 = world.ds.vehicles.find((vehicle) => vehicle.id === "us_m4a3")!;
    const panzerIv = world.ds.vehicles.find((vehicle) => vehicle.id === "ger_pziv_h")!;
    const mobelwagen = world.ds.vehicles.find((vehicle) => vehicle.id === "axis_mobelwagen")!;
    expect(cckw.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\GMC-CCKW.txt");
    expect(cckw.model).toBe("graphics\\vehicles\\GMC-CCKW\\GMC-CCKW.mgm");
    expect(opel.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\Opel-Blitz.txt");
    expect(opel.model).toBe("graphics\\vehicles\\Opel\\Opel-Blitz.mgm");
    expect(m4a3.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\M4A3.txt");
    expect(m4a3.model).toBe("graphics\\vehicles\\M4A3\\M4A3.mgm");
    expect(panzerIv.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\PzIV-H.txt");
    expect(panzerIv.model).toBe("graphics\\vehicles\\PzIV-H\\PzIV-H.mgm");
    expect(mobelwagen.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\PzIV-Mobelwagen.txt");
    expect(mobelwagen.model).toBe("graphics\\vehicles\\PzIV-Mobelwagen\\PzIV-Mobelwagen.mgm");

    const text = previewMissionText(world, draft, "rheinland");
    const built = buildMissionFile(world, draft.plan, "rheinland", "Convoy Map Test", draft.briefing);
    expect(text).toContain("MCU_CMD_Formation");
    expect(text).toContain("FormationType = 4;");
    expect(text).toContain("FormationDensity = 1;");
    expect(built.lcStrings).toContain("MOVING ARMORED BATTALION DETACHMENT");
    expect(text).toContain('Script = "LuaScripts\\WorldObjects\\Vehicles\\');
    expect(text).toMatch(/Name = "(?:GMC CCKW|Opel Blitz) truck ambient_convoy"/);
    expect(text).toContain("mobile AA destination defense");
    expect(text).toContain("AttackArea = 6500;");
    expect(draft.briefing).toContain("armored battalion detachment");
    const convoyVehicleBlocks = (text.match(/^Vehicle\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [])
      .filter((block) => block.includes("ambient_convoy"));
    expect(convoyVehicleBlocks.length).toBe(convoyObjects.length);
    expect(convoyVehicleBlocks.every((block) => block.includes("DeleteAfterDeath = 0;"))).toBe(true);
    const convoyEntityIds = convoyVehicleBlocks.map((block) =>
      Number(block.match(/LinkTrId = (\d+);/)?.[1])
    );
    const deleteBlocks = text.match(/^MCU_Delete\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    expect(deleteBlocks.every((block) => {
      const objects = block.match(/Objects = \[([^\]]*)\];/)?.[1] ?? "";
      const deletedIds = objects.split(",").map(Number);
      return convoyEntityIds.every((entityId) => !deletedIds.includes(entityId));
    })).toBe(true);
    expect(draft.briefing).toContain("road convoy");
  });

  it("adds independent patrols and keeps bombing raids near a ten-percent occurrence", async () => {
    const { db, id } = await campaign(world, 884);
    let raidCount = 0;
    let raidDraft: MissionDraft | null = null;
    let combinedPatrolDraft: MissionDraft | null = null;

    for (let reroll = 0; reroll < 200; reroll++) {
      const draft = generateMission(db, world, id, {
        forceTemplateId: "t_patrol",
        reroll
      });
      const ambient = draft.plan.ambientFlights ?? [];
      if (ambient.some((flight) => flight.purpose === "enemy_bombing_raid")) {
        raidCount++;
        raidDraft ??= draft;
      }
      if (
        ambient.some((flight) => flight.purpose === "friendly_patrol") &&
        ambient.some((flight) =>
          flight.purpose === "enemy_fighter_sortie" || flight.purpose === "enemy_scramble"
        )
      ) {
        combinedPatrolDraft ??= draft;
      }
    }

    expect(raidCount).toBeGreaterThanOrEqual(10);
    expect(raidCount).toBeLessThanOrEqual(30);
    expect(combinedPatrolDraft).not.toBeNull();
    expect(combinedPatrolDraft!.plan.ambientFlights?.filter(
      (flight) => flight.purpose === "friendly_patrol"
    )).toHaveLength(3);
    expect(combinedPatrolDraft!.briefing).toContain("friendly fighters");
    expect(combinedPatrolDraft!.briefing).toContain("enemy fighters in");
    const scramble = combinedPatrolDraft!.plan.ambientFlights?.find(
      (flight) => flight.purpose === "enemy_scramble"
    )!;
    expect(scramble).toBeDefined();
    expect(scramble.groundStart).toBeDefined();
    expect(scramble.count).toBe(2);
    expect(scramble.route[0].altM).toBe(world.airfield(scramble.groundStart!.airfieldId).y);

    const raid = raidDraft!.plan.ambientFlights!.find((flight) => flight.purpose === "enemy_bombing_raid")!;
    const escort = raidDraft!.plan.ambientFlights!.find(
      (flight) => flight.purpose === "enemy_bomber_escort"
    )!;
    const raidType = world.aircraftType(raid.typeId);
    const payload = raidType.payloads.find((candidate) => candidate.id === raid.payloadId)!;
    const escortType = world.aircraftType(escort.typeId);
    const escortPayload = escortType.payloads.find((candidate) => candidate.id === escort.payloadId)!;
    const homeField = world.airfield(raidDraft!.plan.homeField.id);

    expect(raid.typeId).toBe("ju88a4");
    expect(["bombs", "mixed"]).toContain(payload.kind);
    expect(raid.attack.mode).toBe("ground");
    expect(raid.attack.routeIndex).toBe(1);
    expect(raid.route).toHaveLength(5);
    expect(raid.count).toBe(6);
    expect(raid.attack.x).toBe(homeField.x);
    expect(raid.attack.z).toBe(homeField.z);
    expect(escort).toBeDefined();
    expect(escort.coverTargetFlightId).toBe(raid.flightId);
    expect(escort.startDelaySec).toBe(raid.startDelaySec);
    expect(escort.coverDurationSec).toBeGreaterThan(raid.attack.durationSec);
    expect(escort.coverUntilRouteIndex).toBe(3);
    expect(escort.route).toHaveLength(raid.route.length);
    expect(escort.count).toBe(2);
    expect(escortPayload.kind).toBe("guns");

    const text = previewMissionText(world, raidDraft!, "rheinland");
    const built = buildMissionFile(
      world,
      raidDraft!.plan,
      "rheinland",
      "Raid Map Test",
      raidDraft!.briefing
    );
    expect(text).toContain("Bombing raid");
    expect(text).toContain("Bomber escort");
    expect(text).toContain('Name = "Bomb assigned area";');
    expect(text).toContain("MCU_CMD_Cover");
    expect(text).toContain('Name = "Cover bomber formation";');
    expect(text).toContain("CoverGroup = 1;");
    expect(text).toContain("MCU_CMD_ForceComplete");
    expect(text).toContain('Name = "Bomber formation bingo bombs";');
    expect(text).toContain("Type = 9;");
    expect(text).toContain('Name = "Bomber attack complete";');
    expect(text).toContain("EmergencyOrdnanceDrop = 1;");
    expect(text).toContain('Name = "Bomber escort egress timer";');
    const ambientFlights = raidDraft!.plan.ambientFlights!;
    const bomberNumber = ambientFlights.indexOf(raid) + 1;
    const escortNumber = ambientFlights.indexOf(escort) + 1;
    const planeBlocks = text.match(/^Plane\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const bomberLeader = planeBlocks.find((block) =>
      block.includes(`Name = "Bombing raid ${bomberNumber}-1";`)
    )!;
    const escortLeader = planeBlocks.find((block) =>
      block.includes(`Name = "Bomber escort ${escortNumber}-1";`)
    )!;
    const bomberEntity = Number(bomberLeader.match(/LinkTrId = (\d+);/)?.[1]);
    const escortEntity = Number(escortLeader.match(/LinkTrId = (\d+);/)?.[1]);
    const coverBlock = (text.match(/^MCU_CMD_Cover\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [])[0];
    const forceCompleteBlock = (
      text.match(/^MCU_CMD_ForceComplete\r?\n\{[\s\S]*?^\}\r?$/gm) ?? []
    ).find((block) => block.includes('Name = "Bomber escort cover complete";'))!;
    expect(coverBlock).toContain(`Targets = [${bomberEntity}];`);
    expect(coverBlock).toContain(`Objects = [${escortEntity}];`);
    expect(forceCompleteBlock).toContain(`Objects = [${escortEntity}];`);
    expect(built.lcStrings.some((label) => label.startsWith("FRIENDLY PATROL AREA |"))).toBe(true);
    expect(built.lcStrings.some(
      (label) => label.startsWith(`REPORTED ENEMY BOMBER ROUTE | ${raid.count} BOMBERS / ${escort.count} ESCORTS`)
    )).toBe(true);
    expect(text).toContain("AttackGround = 1;");
    expect(text).toContain("MCU_Delete");
    expect(raidDraft!.briefing).toContain(`enemy bombers with ${escort.count} fighter escorts inbound to Y-29 Asch`);

    const observationText = buildMissionFile(
      world,
      { ...raidDraft!.plan, playerInvulnerable: true },
      "rheinland",
      "Invulnerable Raid Observation",
      raidDraft!.briefing
    ).missionText;
    const player = raidDraft!.plan.crew.find((slot) => slot.isPlayerSeat)!;
    const observationPlaneBlocks = observationText.match(/^Plane\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const playerBlock = observationPlaneBlocks
      .find((block) => block.includes(`Name = "${player.pilotName} ${player.marking}"`))!;
    expect(playerBlock).toContain("Vulnerable = 0;");
    expect(observationPlaneBlocks.filter((block) => block.includes("Vulnerable = 0;")))
      .toHaveLength(1);
  });

  it("builds max-activity fighter packages, runway scrambles, and a ten-bomber raid", async () => {
    const { db, id } = await campaign(world, 889);
    savePrefs(db, id, { ...DEFAULT_PREFS, enemyDensity: 1 });
    const draft = findDraft(
      db,
      world,
      id,
      (candidate) => candidate.plan.ambientFlights?.some(
        (flight) => flight.purpose === "enemy_bombing_raid"
      ) ?? false
    );
    const ambient = draft.plan.ambientFlights ?? [];
    const friendlyPatrols = ambient.filter((flight) => flight.purpose === "friendly_patrol");
    const enemyPatrols = ambient.filter((flight) =>
      flight.purpose === "enemy_fighter_sortie" || flight.purpose === "enemy_scramble"
    );
    const scrambles = ambient.filter((flight) => flight.purpose === "enemy_scramble");
    const bombers = ambient.find((flight) => flight.purpose === "enemy_bombing_raid")!;
    const escort = ambient.find((flight) => flight.purpose === "enemy_bomber_escort")!;

    expect(friendlyPatrols).toHaveLength(4);
    expect(enemyPatrols).toHaveLength(4);
    expect(friendlyPatrols.every((flight) => flight.count === 8)).toBe(true);
    expect(enemyPatrols.every((flight) => flight.count === 8)).toBe(true);
    expect(scrambles).toHaveLength(2);
    expect(new Set(scrambles.map((flight) => flight.groundStart?.airfieldId)).size).toBe(2);
    expect(scrambles.some((flight) => flight.groundStart?.trigger === "random")).toBe(true);
    expect(bombers.count).toBe(10);
    expect(escort.count).toBe(8);

    let proximityDraft: MissionDraft | undefined;
    for (let reroll = 0; reroll < 80; reroll++) {
      const candidate = generateMission(db, world, id, {
        forceTemplateId: "t_airfield",
        reroll
      });
      if (candidate.plan.ambientFlights?.some(
        (flight) =>
          flight.purpose === "enemy_scramble" &&
          flight.groundStart?.trigger === "proximity"
      )) {
        proximityDraft = candidate;
        break;
      }
    }
    expect(proximityDraft).toBeDefined();
    const text = previewMissionText(world, proximityDraft!, "rheinland");
    const takeoffBlocks = text.match(/^MCU_CMD_TakeOff\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const checkZoneBlocks = text.match(/^MCU_CheckZone\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const scramblePlaneBlocks = (text.match(/^Plane\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [])
      .filter((block) => block.includes('Name = "Airfield alert scramble'));

    expect(takeoffBlocks).toHaveLength(2);
    expect(checkZoneBlocks.length).toBeGreaterThanOrEqual(1);
    expect(checkZoneBlocks[0]).toContain("PlaneCoalitions = [1];");
    expect(text).toContain("OnMessages");
    expect(text).toContain("Type = 6;");
    expect(scramblePlaneBlocks).toHaveLength(16);
    expect(scramblePlaneBlocks.every((block) => block.includes("StartInAir = 1;"))).toBe(true);
  });

  it("populates and defends friendly airfields, services the home field, and marks the contested front", async () => {
    const { db, id } = await campaign(world, 885);
    const bofors = world.ds.vehicles.find((vehicle) => vehicle.id === "us_bofors")!;
    const m16 = world.ds.vehicles.find((vehicle) => vehicle.id === "us_m16")!;
    const flak37 = world.ds.vehicles.find((vehicle) => vehicle.id === "flak37")!;
    const flak38 = world.ds.vehicles.find((vehicle) => vehicle.id === "flak38")!;
    expect(bofors.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\BoforsL60.txt");
    expect(bofors.model).toBe("graphics\\Artillery\\BoforsL60\\BoforsL60.mgm");
    expect(m16.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\M16.txt");
    expect(m16.model).toBe("graphics\\vehicles\\M16\\M16.mgm");
    expect(flak37.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\Flak37.txt");
    expect(flak37.model).toBe("graphics\\Artillery\\Flak37\\Flak37.mgm");
    expect(flak38.script).toBe("LuaScripts\\WorldObjects\\Vehicles\\flak38-39.txt");
    expect(flak38.model).toBe("graphics\\Artillery\\flak38-39\\flak38-39.mgm");

    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_patrol",
      reroll: 0
    });
    const friendlyFields = world.ds.airfields.filter((field) =>
      field.mapId === "rheinland" && field.side === "allied"
    );
    const defenses = draft.plan.groundObjects.filter((object) => object.role === "airfield_defense");
    const populations = draft.plan.airfieldPopulations ?? [];
    const friendlyPopulations = populations.filter((field) => field.side === "allied");
    const homePopulation = populations.find((field) => field.airfieldId === "af_y29_asch")!;

    expect(friendlyFields.every((field) => field.parking)).toBe(true);
    expect(friendlyPopulations).toHaveLength(friendlyFields.length);
    expect(friendlyPopulations.every((field) => field.parkingSlots.length > 0)).toBe(true);
    expect(defenses).toHaveLength(
      populations.reduce((sum, field) => sum + field.approachAaaPairs * 2, 0)
    );
    expect(new Set(defenses.map((object) => object.defenseId))).toEqual(
      new Set(populations.map((field) => field.airfieldId))
    );
    for (const population of populations) {
      const fieldDefenses = defenses.filter((object) => object.defenseId === population.airfieldId);
      const lightIds = population.side === "allied"
        ? ["us_m16"]
        : ["axis_mobelwagen"];
      const mediumIds = population.side === "allied"
        ? ["us_bofors"]
        : ["flak37"];
      expect(fieldDefenses.some((object) => lightIds.includes(object.vehicleTypeId))).toBe(true);
      if (fieldDefenses.length >= 2) {
        expect(fieldDefenses.some((object) => mediumIds.includes(object.vehicleTypeId))).toBe(true);
      }
    }
    expect(draft.plan.frontLine).toHaveLength(world.frontLine("rheinland", draft.plan.date).length);

    const built = buildMissionFile(
      world,
      draft.plan,
      "rheinland",
      "Ambient Airfield Test",
      draft.briefing
    );
    const text = built.missionText;
    expect(text).toContain('Name = "Y-29 Asch parking composition 1";');
    expect(text).toContain("XPos = 156514.548;");
    expect(text).toContain("arf_caponiers_4_r_6.txt");
    expect(text).toContain('Name = "Y-29 Asch parked P-51D-15');
    expect(text.match(/Name = "Y-29 Asch parked /g)).toHaveLength(homePopulation.staticAircraft.length);
    expect(text).toContain("static_p51d15.txt");
    expect(homePopulation.staticAircraft.every((aircraft) =>
      ["p51d15", "p47d28"].includes(aircraft.typeId)
    )).toBe(true);
    expect(text).toContain('Name = "Y-29 Asch control tower";');
    expect(text).toContain("XPos = 156850.409;");
    expect(text).toContain("ZPos = 172162.034;");
    expect(text).toContain("arf_tower_2.txt");
    expect(text).toContain('Name = "Y-29 Asch maintenance hangar 1";');
    expect(text).toContain('Name = "Y-29 Asch maintenance hangar 2";');
    expect(text).toContain("arf_hangars_3.txt");
    expect(text).toContain("arf_hangarbox.txt");
    expect(text).toContain('Name = "Y-29 Asch fuel stores";');
    expect(text).toContain('Name = "Y-29 Asch ammunition stores";');
    expect(text).toContain('Name = "Y-29 Asch operations dugouts";');
    expect(text).toContain('Name = "Y-29 Asch staff vehicle";');
    expect(text).toContain('Name = "Y-29 Asch windsock";');
    expect(text).toContain('Model = "graphics\\flag\\windsock.mgm";');
    expect(text).toContain('Script = "LuaScripts\\WorldObjects\\Flags\\windsock.txt";');
    expect(text).toContain('Name = "Y-29 Asch searchlight";');
    expect(text).toContain('Script = "LuaScripts\\WorldObjects\\Vehicles\\searchlightus.txt";');
    expect(text).toContain('Model = "graphics\\artillery\\searchlightus\\searchlightus.mgm";');
    expect(text).toContain('Name = "Y-29 Asch repair rearm refuel service";');
    expect(text.match(/RepairFriendlies = 1;/g)).toHaveLength(1);
    expect(text.match(/RearmFriendlies = 1;/g)).toHaveLength(1);
    expect(text.match(/RefuelFriendlies = 1;/g)).toHaveLength(1);
    expect(text).toContain("MaintenanceRadius = 300;");
    expect(text).toContain('Name = "Y-29 Asch air defense";');
    expect(text).toContain('Name = "B-78 Eindhoven air defense";');
    expect(text).toContain('Script = "LuaScripts\\WorldObjects\\Vehicles\\BoforsL60.txt";');
    expect(text).toContain('Model = "graphics\\Artillery\\BoforsL60\\BoforsL60.mgm";');
    expect(text).toContain(
      'Script = "LuaScripts\\WorldObjects\\Vehicles\\PzIV-Mobelwagen.txt";'
    );
    expect(text).toContain("AttackAir = 1;");
    expect(text).toContain("Time = 59940;");
    expect(text).not.toContain('WorldObjects\\vehicles\\bofors.txt');
    expect(text).not.toContain('WorldObjects\\vehicles\\flak38.txt');

    const asch = world.airfield("af_y29_asch");
    const aschObjects = [
      ...(text.match(/^Block\r?\n\{[\s\S]*?^\}\r?$/gm) ?? []),
      ...(text.match(/^Vehicle\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [])
    ].filter((candidate) => candidate.includes('Name = "Y-29 Asch '));
    expect(aschObjects.length).toBeGreaterThan(15);
    for (const object of aschObjects) {
      const point = {
        x: Number(object.match(/XPos = ([-\d.]+);/)?.[1]),
        z: Number(object.match(/ZPos = ([-\d.]+);/)?.[1])
      };
      const clearance = airfieldMovementClearance(asch, point);
      expect(clearance.runwayM, object.match(/Name = "([^"]+)"/)?.[1])
        .toBeGreaterThanOrEqual(RUNWAY_SCENERY_CLEARANCE_M);
      expect(clearance.taxiM, object.match(/Name = "([^"]+)"/)?.[1])
        .toBeGreaterThanOrEqual(TAXI_SCENERY_CLEARANCE_M);
    }
    expect(defenses.filter((object) => object.defenseId === asch.id).every((object) => {
      const clearance = airfieldMovementClearance(asch, object);
      return clearance.runwayM >= RUNWAY_SCENERY_CLEARANCE_M &&
        clearance.taxiM >= TAXI_SCENERY_CLEARANCE_M;
    })).toBe(true);
    expect(homePopulation.parkingSlots.filter((slot) => slot.occupiedByTypeId)).toHaveLength(
      homePopulation.staticAircraft.length
    );

    expect(built.lcStrings).toContain('FIELD SERVICE | REPAIR / REHEAL / REARM / REFUEL');
    expect(built.lcStrings).toContain('FRIENDLY EDGE | CONTESTED FRONT');
    expect(built.lcStrings).toContain('ENEMY EDGE | CONTESTED FRONT');
    expect(built.lcStrings).toContain('ACTIVE GROUND BATTLE');
    expect(built.lcStrings).toContain('FRONT-LINE SMOKE 1');
    expect(text).toContain(`LineType = 13;`);
  });
});
