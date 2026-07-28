import { describe, it, expect, beforeAll } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { getCampaign, pilotsOf, aircraftOf } from "../src/core/campaign/state.js";
import { generateMission, previewMissionText, currentDraft } from "../src/core/mission/service.js";
import { selectMission } from "../src/core/mission/select.js";
import { rollWeather } from "../src/core/mission/weather.js";
import { Rng, hashSeed } from "../src/core/util/rng.js";
import { dist } from "../src/core/util/geo.js";
import { validatePlan } from "../src/core/mission/export/validate.js";
import { writeLanguageFiles } from "../src/core/mission/export/localization.js";
import fs from "node:fs";
import os from "node:os";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

function newCampaign(db: Db, world: World, seed = 42): string {
  return createCampaign(db, world, {
    name: "Test Campaign", datasetId: "base", mapId: "stalingrad",
    startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed
  });
}

describe("campaign + mission pipeline", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("seeds every squadron on the map with pilots and aircraft", async () => {
    const db = await Db.open(null);
    const id = newCampaign(db, world);
    const camp = getCampaign(db, id);
    expect(camp.currentDate).toBe("1942-11-05");
    const pilots = pilotsOf(db, id);
    const aircraft = aircraftOf(db, id);
    expect(pilots.length).toBeGreaterThan(60);
    expect(aircraft.length).toBeGreaterThan(40);
    expect(pilots.some((p) => p.isPlayer)).toBe(true);
    expect(pilots.some((p) => p.aceRef)).toBe(true);
  });

  it("generates a deterministic draft for the same seed and reroll", async () => {
    const dbA = await Db.open(null);
    const dbB = await Db.open(null);
    const idA = newCampaign(dbA, world, 7);
    const idB = newCampaign(dbB, world, 7);
    const a = generateMission(dbA, world, idA, { reroll: 0 });
    const b = generateMission(dbB, world, idB, { reroll: 0 });
    expect(a.templateId).toBe(b.templateId);
    expect(a.plan.timeHHMM).toBe(b.plan.timeHHMM);
    expect(a.plan.target.x).toBeCloseTo(b.plan.target.x, 5);
    const c = generateMission(dbA, world, idA, { reroll: 1 });
    expect([c.templateId, c.plan.target.x]).not.toEqual([a.templateId, a.plan.target.x]);
  });

  it("rotates away from the last completed profile when another assignment is valid", async () => {
    const db = await Db.open(null);
    const id = newCampaign(db, world, 13);
    const first = generateMission(db, world, id);
    db.run("UPDATE missions SET status='resolved' WHERE id=?", [first.id]);

    const second = generateMission(db, world, id);
    expect(second.templateId).not.toBe(first.templateId);
    expect(second.rationale.some((item) => item.factor === "Mission rotation")).toBe(true);
  });

  it("mirrors related completed routes on the following sortie", async () => {
    const db = await Db.open(null);
    const id = newCampaign(db, world, 14);
    const first = generateMission(db, world, id, {
      forceTemplateId: "t_patrol",
      reroll: 0
    });
    db.run("UPDATE missions SET status='resolved' WHERE id=?", [first.id]);
    const second = generateMission(db, world, id, {
      forceTemplateId: "t_sector_sweep",
      reroll: 1
    });

    expect(first.plan.routeHandedness).toMatch(/left|right/);
    expect(second.plan.routeHandedness).toBe(
      first.plan.routeHandedness === "left" ? "right" : "left"
    );
    const ingressSide = (draft: typeof first): number => {
      const ingress = draft.plan.waypoints.find((waypoint) => waypoint.action === "ingress")!;
      const outboundX = draft.plan.target.x - draft.plan.homeField.x;
      const outboundZ = draft.plan.target.z - draft.plan.homeField.z;
      const ingressX = ingress.x - draft.plan.homeField.x;
      const ingressZ = ingress.z - draft.plan.homeField.z;
      return outboundX * ingressZ - outboundZ * ingressX;
    };
    expect(Math.sign(ingressSide(second))).toBe(-Math.sign(ingressSide(first)));
    expect(second.plan.waypoints.some((waypoint) => waypoint.label === "Return corridor")).toBe(true);
  });

  it("replaces a rerolled request with a fresh recommended draft", async () => {
    const db = await Db.open(null);
    const id = newCampaign(db, world, 17);
    db.run(
      `UPDATE pilots
       SET flight_position='squadron_commander'
       WHERE id=(SELECT pilot_id FROM personas WHERE campaign_id=? AND is_primary=1)`,
      [id]
    );

    const recommended = generateMission(db, world, id);
    const requested = generateMission(db, world, id, { requestedTemplateId: "t_patrol" });
    expect(requested.templateId).toBe("t_patrol");
    const recommendedAgain = generateMission(db, world, id);

    const rows = db.all(
      "SELECT id, seed, status FROM missions WHERE campaign_id=? ORDER BY rowid",
      [id]
    );
    expect(rows.map((row) => String(row.status))).toEqual(["scrubbed", "scrubbed", "draft"]);
    expect(new Set(rows.map((row) => Number(row.seed))).size).toBe(3);
    expect(recommendedAgain.id).not.toBe(requested.id);
    expect(recommendedAgain.id).not.toBe(recommended.id);
    expect(currentDraft(db, id)?.id).toBe(recommendedAgain.id);
    expect(recommendedAgain.rationale.some((item) =>
      item.factor === "Pilot request" ||
      item.factor === "Request granted" ||
      item.factor === "Request not granted"
    )).toBe(false);

    expect(() =>
      generateMission(db, world, id, { requestedTemplateId: "t_recon" })
    ).toThrow(/unavailable/);
    expect(currentDraft(db, id)?.id).toBe(recommendedAgain.id);
  });

  it("selection excludes templates the ceiling forbids and honors force override", async () => {
    const db = await Db.open(null);
    const id = newCampaign(db, world, 5);
    const camp = getCampaign(db, id);
    const badWeather = {
      ...rollWeather(world, camp.mapId, camp.currentDate, new Rng(1)),
      ceilingM: 450, visibilityM: 2600
    };
    const sel = selectMission(db, world, id, "vvs_237iap", badWeather, new Rng(hashSeed(5, "sel")));
    const t = world.ds.missionTemplates.find((x) => x.id === sel.template.id)!;
    expect(t.minCeilingM).toBeLessThanOrEqual(450);
    expect(sel.rationale.some((r) => r.effect === 0)).toBe(true);

    const forced = selectMission(db, world, id, "vvs_237iap", badWeather, new Rng(1), "t_patrol");
    expect(forced.template.id).toBe("t_patrol");
    expect(() =>
      selectMission(db, world, id, "vvs_237iap", badWeather, new Rng(1), "t_recon")
    ).toThrow(/unavailable/);
  });

  it("draft plan validates and the mission text has the required blocks", async () => {
    const db = await Db.open(null);
    const id = newCampaign(db, world, 11);
    const draft = generateMission(db, world, id, {});
    const issues = validatePlan(world, draft.plan, "stalingrad", ["BOS", "COLLECTOR"]);
    expect(issues.filter((i) => i.level === "error")).toEqual([]);

    const text = previewMissionText(world, draft, "stalingrad");
    expect(text).toContain("# Mission File Version = 1.0;");
    expect(text).toContain('GuiMap = "stalingrad-1942"');
    expect(text).toContain("MissionType = 0;");
    expect(text).not.toContain("MissionType = 1151;");
    expect(text).toContain("MCU_TR_MissionBegin");
    expect(text).toContain("MCU_Icon");
    expect(text).toContain("IconId = 901;");
    expect(text).toContain("IconId = 902;");
    expect(text).toContain("IconId = 904;");
    expect(text.match(/IconId = 902;/g)?.length).toBe(1);
    expect(text).toContain("LineType = 14;");
    expect(text).toContain("LineType = 15;");
    expect(text).toContain("LineType = 13;");
    expect(text).toContain("MCU_TR_Subtitle");
    expect(text).toContain("Plane\r\n{");
    expect(text).not.toContain("Airplane\r\n{");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(text).not.toMatch(/[^\x09\x0a\x0d\x20-\x7e]/);
    expect(text).not.toContain("Airfield\r\n{");
    expect(text.includes("Vehicle\r\n{")).toBe(
      draft.plan.groundObjects.some((object) => object.y !== undefined)
    );
    expect(text).toContain("Time = 5;");
    expect(text).not.toContain("Timer = 5;");
    expect(text).toContain("Haze = 0.6;");
    expect(text).toContain("LayerFog = 1;");
    expect(text).toContain("TaskType = 0;");
    expect(text).toContain("IconType = 902;");
    // Service vehicles may use AI level 0; exactly one plane is player-controlled.
    const planeBlocks = text.match(/^Plane\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    expect(planeBlocks.filter((candidate) => candidate.includes("AILevel = 0;"))).toHaveLength(1);
    // Waypoints control the appointed commander, with the new player linked as a wingman.
    expect(draft.plan.crew[0].isPlayerSeat).toBe(false);
    expect(draft.plan.crew[0].flightPosition).toBe("squadron_commander");
    const commandSlot = draft.plan.crew[0];
    const leaderPlane = planeBlocks.find((candidate) =>
      candidate.includes(`Name = "${commandSlot.pilotName} ${commandSlot.marking}";`)
    )!;
    const leaderPlaneId = Number(leaderPlane.match(/^\s*Index = (\d+);$/m)?.[1]);
    const leaderEntityId = Number(leaderPlane.match(/^\s*LinkTrId = (\d+);$/m)?.[1]);
    const playerPlane = planeBlocks.find((candidate) => candidate.includes("AILevel = 0;"))!;
    const playerPlaneId = Number(playerPlane.match(/^\s*Index = (\d+);$/m)?.[1]);
    const playerEntityId = Number(playerPlane.match(/^\s*LinkTrId = (\d+);$/m)?.[1]);
    const entityBlocks = text.match(/^MCU_TR_Entity\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const leaderEntity = entityBlocks.find((candidate) =>
      candidate.includes(`Index = ${leaderEntityId};`)
    )!;
    expect(leaderEntity).toContain("Targets = [];");
    expect(leaderEntity).toContain(`MisObjID = ${leaderPlaneId};`);
    const playerEntity = entityBlocks.find((candidate) =>
      candidate.includes(`Index = ${playerEntityId};`)
    )!;
    expect(playerEntity).toContain(`Targets = [${leaderEntityId}];`);
    expect(playerEntity).toContain(`MisObjID = ${playerPlaneId};`);
    expect(text).toMatch(new RegExp(`MCU_Waypoint[\\s\\S]*?Objects = \\[${leaderEntityId}\\];`));
    const waypointBlocks = text.match(/^MCU_Waypoint\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const missionNumber = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(3);
    for (const waypoint of draft.plan.waypoints.slice(1)) {
      const waypointBlock = waypointBlocks.find((candidate) =>
        candidate.includes(`Name = "${waypoint.label}";`)
      );
      expect(waypointBlock, `exported waypoint ${waypoint.label}`).toBeDefined();
      expect(waypointBlock).toContain(`XPos = ${missionNumber(waypoint.x)};`);
      expect(waypointBlock).toContain(`YPos = ${missionNumber(waypoint.altM)};`);
      expect(waypointBlock).toContain(`ZPos = ${missionNumber(waypoint.z)};`);
    }
    const approach = draft.plan.waypoints.at(-2)!;
    const landing = draft.plan.waypoints.at(-1)!;
    expect(approach.label).toBe(`Approach ${draft.plan.landingField?.name}`);
    expect(dist(approach, landing)).toBeGreaterThanOrEqual(3000);
    expect(dist(approach, landing)).toBeLessThanOrEqual(6500);
    const playerAiLandBlocks = (
      text.match(/^MCU_CMD_Land\r?\n\{[\s\S]*?^\}\r?$/gm) ?? []
    ).filter((block) => block.includes('Name = "Player AI '));
    const playerAiGuardBlocks = (
      text.match(/^MCU_CheckZone\r?\n\{[\s\S]*?^\}\r?$/gm) ?? []
    ).filter((block) => block.includes("home-field guard"));
    const playerAiForceCompleteBlocks = (
      text.match(/^MCU_CMD_ForceComplete\r?\n\{[\s\S]*?^\}\r?$/gm) ?? []
    ).filter((block) => block.includes("stop combat near home"));
    const aiCrewCount = draft.plan.crew.filter((slot) => !slot.isPlayerSeat).length;
    expect(playerAiLandBlocks).toHaveLength(aiCrewCount);
    expect(playerAiGuardBlocks).toHaveLength(aiCrewCount);
    expect(playerAiForceCompleteBlocks).toHaveLength(aiCrewCount);
    expect(playerAiLandBlocks.every((block) =>
      block.includes("Priority = 1;") &&
      !new RegExp(`Objects = \\[[^\\]]*\\b${playerEntityId}\\b`).test(block)
    )).toBe(true);
    expect(playerAiForceCompleteBlocks.every((block) =>
      !new RegExp(`Objects = \\[[^\\]]*\\b${playerEntityId}\\b`).test(block)
    )).toBe(true);
    const playerAiApproaches = waypointBlocks.filter((block) =>
      block.includes('Name = "Player AI ') && block.includes("landing approach")
    );
    expect(playerAiApproaches).toHaveLength(aiCrewCount);
    for (const approachBlock of playerAiApproaches) {
      const landingId = Number(approachBlock.match(/Targets = \[(\d+)\];/)?.[1]);
      expect(playerAiLandBlocks.some((block) =>
        block.includes(`Index = ${landingId};`)
      )).toBe(true);
    }
    // The date uses the game's DD.MM.YYYY format.
    expect(text).toContain("Date = 05.11.1942;");
    const assignedTypes = draft.plan.crew.map((slot) =>
      world.aircraftType(slot.aircraftTypeId ?? draft.plan.aircraftTypeId)
    );
    const limitingType = [...assignedTypes].sort((a, b) =>
      a.climbRateMps - b.climbRateMps ||
      a.bestClimbKph - b.bestClimbKph ||
      a.id.localeCompare(b.id)
    )[0];
    const climbWaypoint = draft.plan.waypoints.find((waypoint) => waypoint.action === "climb")!;
    expect(draft.plan.climbPlan).toMatchObject({
      referenceTypeId: limitingType.id,
      bestClimbKph: Math.min(...assignedTypes.map((aircraft) => aircraft.bestClimbKph)),
      climbRateMps: limitingType.climbRateMps,
      targetAltitudeM: climbWaypoint.altM
    });
    expect(climbWaypoint.speedKph).toBe(draft.plan.climbPlan!.bestClimbKph);
    expect(draft.plan.climbPlan!.estimatedDistanceM).toBeCloseTo(
      Math.hypot(
        climbWaypoint.x - draft.plan.waypoints[0].x,
        climbWaypoint.z - draft.plan.waypoints[0].z
      ),
      5
    );
    expect(draft.briefing).toContain("\nORDERS\n");
    expect(draft.briefing).toContain("\nROUTE\n");
    expect(draft.briefing).toContain("\nCLIMB PLAN\n");
    expect(draft.briefing).toContain("best-climb (Vx) planning profile");
    expect(draft.briefing).toContain(limitingType.name);
    expect(draft.briefing).toContain("\nTHREATS\n");
    const invalidClimbPlan = structuredClone(draft.plan);
    invalidClimbPlan.climbPlan!.bestClimbKph = 0;
    expect(validatePlan(
      world,
      invalidClimbPlan,
      "stalingrad",
      ["BOS", "COLLECTOR"]
    ).map((issue) => issue.code)).toContain("climb-plan-invalid");
    const persisted = currentDraft(db, id);
    expect(persisted?.id).toBe(draft.id);
  });

  it("localization files are UTF-16LE with BOM and cover all languages", () => {
    const base = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fcg-")), "FCG_Test_T001");
    const written = writeLanguageFiles(base, ["Title", "Brief", "Author"]);
    const langs = written.map((f) => f.split(".").pop());
    for (const l of ["eng", "ger", "rus", "fra", "spa", "pol", "chs"]) expect(langs).toContain(l);
    const eng = fs.readFileSync(written.find((f) => f.endsWith(".eng"))!);
    expect(eng[0]).toBe(0xff);
    expect(eng[1]).toBe(0xfe);
    expect(eng.toString("utf16le")).toContain("0:Title");
  });
});
