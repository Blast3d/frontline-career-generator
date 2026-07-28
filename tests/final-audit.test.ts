import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  addPersona,
  createCampaign,
  DEFAULT_PREFS
} from "../src/core/campaign/create.js";
import {
  consumeFreshIntelForTarget,
  listStoredIntelSubjects,
  revealIntelSubject
} from "../src/core/campaign/intel.js";
import { appendPilotHistory, pilotHistoryOf } from "../src/core/campaign/history.js";
import { getCampaign, savePrefs } from "../src/core/campaign/state.js";
import { resolveTurn } from "../src/core/campaign/turn.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { buildBriefing } from "../src/core/mission/brief.js";
import { validateMcuGraph } from "../src/core/mission/export/validate.js";
import { generateMission, previewMissionText } from "../src/core/mission/service.js";
import { addDays } from "../src/core/util/dates.js";
import {
  AppContext,
  createRouter,
  type Dialogs
} from "../electron/router.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");
const START_DATE = "1942-11-05";
const OWNED_PACKS = ["BOS", "BOBP", "BON"];

function campaign(db: Db, world: World, seed: number): string {
  return createCampaign(db, world, {
    name: `Final Audit ${seed}`,
    datasetId: "base",
    mapId: "stalingrad",
    startDate: START_DATE,
    playerName: "Audit Pilot",
    squadronId: "vvs_237iap",
    seed
  });
}

function router(db: Db, world: World, campaignId: string) {
  const ctx = new AppContext({
    configPath: path.join(process.cwd(), ".test-final-audit-config.json"),
    dbPath: path.join(process.cwd(), ".test-final-audit.sqlite"),
    backupDir: process.cwd(),
    datasetRoots: [path.join(process.cwd(), "resources", "data")]
  });
  ctx.db = db;
  ctx.world = world;
  ctx.packId = "base";
  ctx.config = {
    il2Root: null,
    ownedPacks: OWNED_PACKS,
    activeCampaignId: campaignId,
    wizardDone: true
  };
  const dialogs: Dialogs = {
    pickFolder: async () => null,
    pickFiles: async () => [],
    pickSaveDir: async () => null,
    openPath: async () => {}
  };
  return createRouter(ctx, dialogs);
}

describe("final audit boundaries", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("normalizes every server preference and exposes only friendly aircraft", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 9101);
    savePrefs(db, id, {
      enemyDensity: 3,
      aaaDensity: Number.NaN,
      enemySkill: -2,
      airfieldDensity: 0.25,
      daysPerTurn: 99,
      aiReconSuccessChance: "invalid",
      airStart: "yes",
      autoResave: false,
      unitSystem: "invalid",
      lengthPreset: "long"
    });
    expect(getCampaign(db, id).prefs).toEqual({
      ...DEFAULT_PREFS,
      enemyDensity: 1,
      enemySkill: 0,
      airfieldDensity: 0.25,
      daysPerTurn: 7,
      autoResave: false
    });

    const aircraft = await router(db, world, id)("campaign.aircraft", undefined) as Array<{
      squadronId: string;
    }>;
    expect(aircraft.length).toBeGreaterThan(0);
    expect(aircraft.every((airframe) =>
      world.squadron(airframe.squadronId).side === "allied"
    )).toBe(true);
  });

  it("seeds the initial enemy picture for pre-intelligence campaigns on first access", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 91011);
    db.run("DELETE FROM intel_subjects WHERE campaign_id=?", [id]);

    const picture = await router(db, world, id)("campaign.intel", undefined) as {
      subjects: Array<{ friendly: boolean; identity: { id: string } }>;
    };
    const enemies = picture.subjects.filter((subject) => !subject.friendly);

    expect(enemies.length).toBeGreaterThanOrEqual(1);
    expect(enemies.length).toBeLessThanOrEqual(2);
    expect(db.all(
      `SELECT * FROM intel_subjects
       WHERE campaign_id=? AND identity_known=1`,
      [id]
    )).toHaveLength(enemies.length);
  });

  it("rejects AI-only and enemy-side persona squadrons", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 9102);
    const aiOnly = world.ds.squadrons
      .find((squadron) => !squadron.playerSelectable)!;
    const enemy = world.squadronsOnMap("stalingrad")
      .find((squadron) => squadron.side === "axis" && squadron.playerSelectable)!;

    expect(() => addPersona(db, world, id, "AI", "Wrong Unit", aiOnly.id))
      .toThrow(/AI-only/);
    expect(() => addPersona(db, world, id, "Enemy", "Wrong Side", enemy.id))
      .toThrow(/enemy side/);
  });

  it("does not promote identity for a detail-only reveal", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 9103);
    const known = new Set(listStoredIntelSubjects(db, id, "allied")
      .map((subject) => subject.subjectId));
    const hidden = world.squadronsOnMap("stalingrad")
      .find((squadron) => squadron.side === "axis" && !known.has(squadron.id))!;

    expect(() => revealIntelSubject(
      db, world, id, "allied", "squadron", hidden.id, START_DATE, ["base"]
    )).toThrow(/identity is not known/);
    const stored = listStoredIntelSubjects(db, id, "allied")
      .find((subject) => subject.subjectId === hidden.id)!;
    expect(stored.identityKnown).toBe(false);
    expect(stored.knownFields.baseId).toBeDefined();
  });

  it("consumes one intel observation once and refreshes atomically", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 9104);
    const enemy = world.squadronsOnMap("stalingrad")
      .find((squadron) => squadron.side === "axis")!;
    const field = world.squadronAirfield(enemy, START_DATE);
    revealIntelSubject(
      db, world, id, "allied", "squadron", enemy.id, START_DATE,
      ["identity", "base", "type", "strength"]
    );

    expect(consumeFreshIntelForTarget(
      db, world, id, "allied", START_DATE, field, "mission-one"
    )).toBe(true);
    expect(consumeFreshIntelForTarget(
      db, world, id, "allied", START_DATE, field, "mission-two"
    )).toBe(false);

    const refreshedDate = addDays(START_DATE, 1);
    revealIntelSubject(
      db, world, id, "allied", "squadron", enemy.id, refreshedDate, ["base"]
    );
    expect(() => db.transaction(() => {
      expect(consumeFreshIntelForTarget(
        db, world, id, "allied", refreshedDate, field, "rolled-back"
      )).toBe(true);
      throw new Error("rollback");
    })).toThrow("rollback");
    expect(consumeFreshIntelForTarget(
      db, world, id, "allied", refreshedDate, field, "mission-two"
    )).toBe(true);
    expect(db.all(
      "SELECT * FROM intel_exploitation_uses WHERE campaign_id=?",
      [id]
    )).toHaveLength(2);
  });

  it("simulates every day of a multi-day turn deterministically", async () => {
    const firstDb = await Db.open(null);
    const secondDb = await Db.open(null);
    const firstId = campaign(firstDb, world, 9105);
    const secondId = campaign(secondDb, world, 9105);
    savePrefs(firstDb, firstId, { ...DEFAULT_PREFS, daysPerTurn: 3 });
    savePrefs(secondDb, secondId, { ...DEFAULT_PREFS, daysPerTurn: 3 });

    const firstReport = resolveTurn(firstDb, world, firstId);
    const secondReport = resolveTurn(secondDb, world, secondId);
    const history = firstDb.all(
      `SELECT date, pilot_id, details_json FROM pilot_history
       WHERE campaign_id=? AND source='simulated' AND kind='mission_outcome'
       ORDER BY date, pilot_id, rowid`,
      [firstId]
    );
    const secondHistory = secondDb.all(
      `SELECT date, pilot_id, details_json FROM pilot_history
       WHERE campaign_id=? AND source='simulated' AND kind='mission_outcome'
       ORDER BY date, pilot_id, rowid`,
      [secondId]
    );

    expect([...new Set(history.map((row) => row.date))]).toEqual([
      "1942-11-06", "1942-11-07", "1942-11-08"
    ]);
    expect(history.map((row) => ({
      date: row.date,
      details_json: row.details_json
    }))).toEqual(secondHistory.map((row) => ({
      date: row.date,
      details_json: row.details_json
    })));
    expect(firstReport).toEqual(secondReport);
  });

  it("fully masks enemy sector activity and renderer mission previews", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 9106);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_intercept",
      ownedPacks: OWNED_PACKS
    });
    const template = world.templates().find((item) => item.id === draft.templateId)!;
    const masked = buildBriefing(
      world, draft.plan, template, "metric", { maskUnconfirmedEnemyTruth: true }
    );
    expect(masked).toContain("Enemy response strength, aircraft type, and route are unconfirmed.");
    expect(masked).not.toMatch(
      /enemy fighters in|enemy airfield alert|enemy bombers|Interception package:|populated enemy fields/i
    );

    const preview = await router(db, world, id)("mission.previewText", undefined) as string;
    expect(preview).not.toContain('Name = "Enemy flight');
    expect(preview).not.toContain("REPORTED ENEMY BOMBER ROUTE");
  });

  it("routes ground hunts through every objective pocket before egress", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 9107);
    db.run("UPDATE pilots SET career_points=100 WHERE campaign_id=? AND is_player=1", [id]);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_ground_hunt",
      ownedPacks: OWNED_PACKS
    });
    const egressIndex = draft.plan.waypoints.findIndex((waypoint) =>
      waypoint.action === "egress"
    );
    for (const pocket of draft.plan.objectivePockets ?? []) {
      const waypointIndex = draft.plan.waypoints.findIndex((waypoint) =>
        waypoint.action === "target" &&
        Math.hypot(waypoint.x - pocket.x, waypoint.z - pocket.z) < 1
      );
      expect(waypointIndex).toBeGreaterThan(0);
      expect(waypointIndex).toBeLessThan(egressIndex);
    }
  });

  it("validates representative MCU graphs and scoped attack targets", async () => {
    for (const [index, templateId] of [
      "t_ground_hunt", "t_escort", "t_intercept"
    ].entries()) {
      const db = await Db.open(null);
      const id = campaign(db, world, 9110 + index);
      db.run("UPDATE pilots SET career_points=100 WHERE campaign_id=? AND is_player=1", [id]);
      const draft = generateMission(db, world, id, {
        forceTemplateId: templateId,
        ownedPacks: OWNED_PACKS
      });
      const text = previewMissionText(world, draft, "stalingrad");
      expect(validateMcuGraph(text)).toEqual([]);
    }
  });

  it("fails unresolved player cover exports and closes RTB timers before redirect", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 9118);
    db.run("UPDATE pilots SET career_points=100 WHERE campaign_id=? AND is_player=1", [id]);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_escort",
      ownedPacks: OWNED_PACKS
    });
    const invalid = structuredClone(draft);
    invalid.plan.playerCover!.targetFlightId = "missing-cover-flight";
    expect(() => previewMissionText(world, invalid, "stalingrad"))
      .toThrow(/Player cover export references could not resolve/);

    const intercept = generateMission(db, world, id, {
      forceTemplateId: "t_intercept",
      ownedPacks: OWNED_PACKS,
      reroll: 20
    });
    const text = previewMissionText(world, intercept, "stalingrad");
    const deactivateBlocks = text.match(/^MCU_Deactivate\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const targetCount = (block: string): number =>
      (block.match(/^\s*Targets = \[([^\]]*)\];$/m)?.[1] ?? "")
        .split(",")
        .filter((value) => value.trim()).length;
    const bomberRtb = deactivateBlocks.find((block) =>
      block.includes("Bombing raid close home-field guard")
    )!;
    const escortRtb = deactivateBlocks.find((block) =>
      block.includes("Bomber escort close home-field guard")
    )!;
    expect(targetCount(bomberRtb)).toBeGreaterThanOrEqual(5);
    expect(targetCount(escortRtb)).toBeGreaterThanOrEqual(2);
  });

  it("scopes ground-hunt AttackArea targets to one objective pocket", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 9119);
    db.run("UPDATE pilots SET career_points=100 WHERE campaign_id=? AND is_player=1", [id]);
    let matched:
      | { draft: ReturnType<typeof generateMission>; text: string }
      | undefined;
    for (let reroll = 0; reroll < 80; reroll++) {
      const draft = generateMission(db, world, id, {
        forceTemplateId: "t_ground_hunt",
        ownedPacks: OWNED_PACKS,
        reroll
      });
      const text = previewMissionText(world, draft, "stalingrad");
      const attack = (text.match(/^MCU_CMD_AttackArea\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [])
        .find((block) =>
          block.includes('Name = "Bomb assigned area";') &&
          !block.includes("Targets = [];")
        );
      if (attack) {
        matched = { draft, text };
        break;
      }
    }
    expect(matched).toBeDefined();
    const attack = (matched!.text.match(/^MCU_CMD_AttackArea\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [])
      .find((block) =>
        block.includes('Name = "Bomb assigned area";') &&
        !block.includes("Targets = [];")
      )!;
    const targetIds = (attack.match(/^\s*Targets = \[([^\]]*)\];$/m)?.[1] ?? "")
      .split(",")
      .map(Number);
    const vehicleBlocks = matched!.text.match(/^Vehicle\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const targetedPockets = new Set(vehicleBlocks.flatMap((block) => {
      const entityId = Number(block.match(/^\s*LinkTrId = (\d+);$/m)?.[1]);
      if (!targetIds.includes(entityId)) return [];
      const name = block.match(/^\s*Name = "([^"]+)";$/m)?.[1] ?? "";
      return (matched!.draft.plan.objectivePockets ?? [])
        .filter((pocket) => name.endsWith(` ${pocket.id}`))
        .map((pocket) => pocket.id);
    }));
    expect(targetedPockets.size).toBe(1);
  });

  it("documents that history_json had no legacy record format to backfill", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 9120);
    const pilot = db.get(
      "SELECT * FROM pilots WHERE campaign_id=? AND is_player=1",
      [id]
    )!;
    expect(pilot.history_json).toBe("[]");
    appendPilotHistory(db, {
      campaignId: id,
      pilotId: String(pilot.id),
      squadronId: String(pilot.squadron_id),
      date: START_DATE,
      turn: 0,
      kind: "appointment",
      source: "career",
      summary: "History uses the normalized pilot_history table."
    });
    expect(db.get("SELECT history_json FROM pilots WHERE id=?", [pilot.id])?.history_json)
      .toBe("[]");
    expect(pilotHistoryOf(db, id, String(pilot.id))).toHaveLength(1);
  });
});
