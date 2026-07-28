import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createCampaign } from "../src/core/campaign/create.js";
import {
  activeSquadronConversion,
  squadronOperationalViability,
  synchronizeSquadronConversions
} from "../src/core/campaign/viability.js";
import { pilotHistoryOf } from "../src/core/campaign/history.js";
import { getCampaign, pilotsOf } from "../src/core/campaign/state.js";
import {
  deliverReplacements,
  requestReplacements,
  resolveTurn
} from "../src/core/campaign/turn.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { generateMission } from "../src/core/mission/service.js";
import { Rng } from "../src/core/util/rng.js";
import {
  AppContext,
  createRouter,
  type Dialogs
} from "../electron/router.js";
import { appendPilotHistory } from "../src/core/campaign/history.js";
import type { PilotRow } from "../src/core/campaign/state.js";
import type { PilotHistoryRecord } from "../src/core/campaign/history.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

function createStalingradCampaign(
  db: Db,
  world: World,
  squadronId = "vvs_237iap",
  startDate = "1942-11-05",
  seed = 920
): string {
  return createCampaign(db, world, {
    name: `Campaign depth ${seed}`,
    datasetId: "base",
    mapId: "stalingrad",
    startDate,
    playerName: "Depth Pilot",
    squadronId,
    seed
  });
}

function testRouter(db: Db, world: World, campaignId: string) {
  const ctx = new AppContext({
    configPath: path.join(process.cwd(), ".test-depth-config.json"),
    dbPath: path.join(process.cwd(), ".test-depth.sqlite"),
    backupDir: process.cwd(),
    datasetRoots: [path.join(process.cwd(), "resources", "data")]
  });
  ctx.db = db;
  ctx.world = world;
  ctx.packId = "base";
  ctx.config = {
    il2Root: null,
    ownedPacks: ["BOS", "BOBP", "BON"],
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

describe("campaign operational depth", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("installs normalized history and conversion persistence", async () => {
    const db = await Db.open(null);
    expect(Number(db.get(
      "SELECT COUNT(*) AS n FROM schema_migrations WHERE version=10"
    )?.n ?? 0)).toBe(1);
    expect(db.get(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='pilot_history'"
    )?.name).toBe("pilot_history");
    expect(db.get(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='squadron_conversions'"
    )?.name).toBe("squadron_conversions");
  });

  it("treats an implicit later aircraft allocation as a replacement, not a mixed flight", () => {
    const squadron = world.squadron("vvs_237iap");
    expect(world.squadronAircraftAllocations(squadron, "1943-01-04").map(
      (entry) => entry.typeId
    )).toEqual(["lagg3s29"]);
    expect(world.squadronAircraftAllocations(squadron, "1943-01-05").map(
      (entry) => entry.typeId
    )).toEqual(["la5s8"]);
    expect(world.squadronAircraftAllocations(
      world.squadron("us_352fg"),
      "1944-12-15"
    ).map((entry) => entry.typeId).sort()).toEqual(["p51b5", "p51d15"]);
  });

  it("grounds both mission generation and simulation during an unfunded conversion", async () => {
    const db = await Db.open(null);
    const campaignId = createStalingradCampaign(
      db,
      world,
      "vvs_237iap",
      "1943-01-04",
      921
    );
    const before = pilotsOf(db, campaignId, "vvs_237iap")
      .reduce((sum, pilot) => sum + pilot.simulatedSorties, 0);

    resolveTurn(db, world, campaignId);

    const conversion = activeSquadronConversion(db, campaignId, "vvs_237iap");
    const viability = squadronOperationalViability(
      db,
      world,
      campaignId,
      "vvs_237iap",
      "1943-01-05"
    );
    const after = pilotsOf(db, campaignId, "vvs_237iap")
      .reduce((sum, pilot) => sum + pilot.simulatedSorties, 0);
    expect(conversion).toMatchObject({
      effectiveDate: "1943-01-05",
      fromTypeIds: ["lagg3s29"],
      toTypeIds: ["la5s8"],
      status: "active"
    });
    expect(db.all(
      `SELECT * FROM aircraft
       WHERE campaign_id=? AND squadron_id='vvs_237iap'
         AND type_id='lagg3s29' AND status!='withdrawn'`,
      [campaignId]
    )).toEqual([]);
    expect(viability).toMatchObject({
      viable: false,
      readyAirframes: 0,
      state: "grounded"
    });
    expect(after).toBe(before);
    expect(() => generateMission(db, world, campaignId)).toThrow(/Grounded/);
  });

  it("recovers conversion only after dated depot deliveries supply enough current airframes", async () => {
    const db = await Db.open(null);
    const campaignId = createStalingradCampaign(
      db,
      world,
      "vvs_237iap",
      "1943-01-04",
      922
    );
    resolveTurn(db, world, campaignId);
    const conversion = activeSquadronConversion(db, campaignId, "vvs_237iap")!;
    const squadron = world.squadron("vvs_237iap");
    const threshold = Math.max(2, Math.ceil(squadron.establishment * 0.5));

    for (let attempt = 0; attempt < 6; attempt++) {
      const pending = Number(db.get(
        `SELECT COUNT(*) AS n FROM replacements
         WHERE campaign_id=? AND squadron_id='vvs_237iap'
           AND kind='aircraft' AND stage!='arrived'`,
        [campaignId]
      )?.n ?? 0);
      if (pending >= threshold) break;
      requestReplacements(
        db,
        world,
        getCampaign(db, campaignId),
        new Rng(100 + attempt)
      );
    }
    db.run(
      `UPDATE replacements
       SET stage='depot', eta_date=?
       WHERE campaign_id=? AND squadron_id='vvs_237iap'
         AND kind='aircraft' AND stage!='arrived'`,
      [conversion.expectedEndDate, campaignId]
    );
    deliverReplacements(
      db,
      world,
      getCampaign(db, campaignId),
      conversion.expectedEndDate,
      new Rng(200),
      []
    );
    synchronizeSquadronConversions(
      db,
      world,
      campaignId,
      "stalingrad",
      conversion.expectedEndDate,
      conversion.expectedEndDate,
      2
    );

    const completed = db.get(
      `SELECT * FROM squadron_conversions
       WHERE campaign_id=? AND squadron_id='vvs_237iap'`,
      [campaignId]
    )!;
    const viability = squadronOperationalViability(
      db,
      world,
      campaignId,
      "vvs_237iap",
      conversion.expectedEndDate
    );
    expect(completed.status).toBe("completed");
    expect(completed.completed_date).toBe(conversion.expectedEndDate);
    expect(viability.readyAirframes).toBeGreaterThanOrEqual(threshold);
    expect(viability.conversion).toBeNull();
    expect(viability.viable).toBe(true);
    expect(db.all(
      `SELECT DISTINCT type_id FROM aircraft
       WHERE campaign_id=? AND squadron_id='vvs_237iap' AND status='ready'`,
      [campaignId]
    ).map((row) => row.type_id)).toEqual(["la5s8"]);
  });

  it("records every simulated sortie in append-only normalized history", async () => {
    const db = await Db.open(null);
    const campaignId = createStalingradCampaign(db, world, undefined, undefined, 923);
    resolveTurn(db, world, campaignId);

    const simulatedSorties = pilotsOf(db, campaignId)
      .reduce((sum, pilot) => sum + pilot.simulatedSorties, 0);
    const simulatedHistory = Number(db.get(
      `SELECT COUNT(*) AS n FROM pilot_history
       WHERE campaign_id=? AND kind='mission_outcome' AND source='simulated'`,
      [campaignId]
    )?.n ?? 0);
    expect(simulatedSorties).toBeGreaterThan(0);
    expect(simulatedHistory).toBe(simulatedSorties);
  });

  it("records promotion, award, and appointment changes while aggregates remain current", async () => {
    const db = await Db.open(null);
    const campaignId = createStalingradCampaign(db, world, undefined, undefined, 924);
    const player = pilotsOf(db, campaignId).find((pilot) => pilot.isPlayer)!;
    db.run(
      `UPDATE pilots
       SET sorties=40, victories=12, career_points=200, flight_position='wingman'
       WHERE id=?`,
      [player.id]
    );

    resolveTurn(db, world, campaignId);

    const current = pilotsOf(db, campaignId).find((pilot) => pilot.id === player.id)!;
    const history = pilotHistoryOf(db, campaignId, player.id);
    expect(current.sorties).toBe(40);
    expect(current.victories).toBe(12);
    expect(history.map((entry) => entry.kind)).toEqual(expect.arrayContaining([
      "promotion",
      "appointment",
      "award"
    ]));
  });

  it("returns friendly pilot histories through the roster API without enemy roster leakage", async () => {
    const db = await Db.open(null);
    const campaignId = createStalingradCampaign(db, world, undefined, undefined, 925);
    const friendly = pilotsOf(db, campaignId).find((pilot) =>
      world.squadron(pilot.squadronId).side === "allied"
    )!;
    const enemy = pilotsOf(db, campaignId).find((pilot) =>
      world.squadron(pilot.squadronId).side === "axis"
    )!;
    appendPilotHistory(db, {
      campaignId,
      pilotId: friendly.id,
      squadronId: friendly.squadronId,
      date: "1942-11-05",
      turn: 0,
      kind: "award",
      source: "career",
      summary: "Friendly test history."
    });
    appendPilotHistory(db, {
      campaignId,
      pilotId: enemy.id,
      squadronId: enemy.squadronId,
      date: "1942-11-05",
      turn: 0,
      kind: "victory",
      source: "simulated",
      summary: "Enemy secret history."
    });
    const roster = await testRouter(db, world, campaignId)(
      "campaign.roster",
      {}
    ) as Array<PilotRow & { history: PilotHistoryRecord[] }>;

    expect(roster.length).toBeGreaterThan(0);
    expect(roster.every((pilot) =>
      world.squadron(pilot.squadronId).side === "allied"
    )).toBe(true);
    expect(roster.find((pilot) => pilot.id === friendly.id)?.history[0]?.summary)
      .toBe("Friendly test history.");
    expect(roster.some((pilot) => pilot.id === enemy.id)).toBe(false);
    expect(JSON.stringify(roster)).not.toContain("Enemy secret history.");
  });
});
