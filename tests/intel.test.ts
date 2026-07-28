import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createCampaign, DEFAULT_PREFS } from "../src/core/campaign/create.js";
import {
  freshIntelSupportsTarget,
  getIntelPictureDto,
  getIntelSubject,
  INTEL_DETAIL_FRESH_DAYS,
  listIntelSubjects,
  listStoredIntelSubjects,
  modifiedAiReconSuccessChance,
  operationalAiReconAssets,
  recordPlayerReconAar,
  revealIntelSubject,
  simulateDailyAiRecon,
  upsertIntelSubject
} from "../src/core/campaign/intel.js";
import { scoreMissionOutcome } from "../src/core/campaign/logistics.js";
import { getCampaign, savePrefs } from "../src/core/campaign/state.js";
import { resolveTurn } from "../src/core/campaign/turn.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { addDays } from "../src/core/util/dates.js";
import { Rng } from "../src/core/util/rng.js";
import { rollWeather } from "../src/core/mission/weather.js";
import { currentDraft, generateMission, refreshDraftPlan } from "../src/core/mission/service.js";
import {
  AppContext,
  createRouter,
  type Dialogs
} from "../electron/router.js";
import type {
  CampaignMapDto,
  Dashboard,
  IntelPictureDto,
  MissionDraft
} from "../src/renderer/api.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");
const START_DATE = "1942-11-05";

function createTestCampaign(db: Db, world: World, seed = 801): string {
  return createCampaign(db, world, {
    name: `Intel ${seed}`,
    datasetId: "base",
    mapId: "stalingrad",
    startDate: START_DATE,
    playerName: "Intel Pilot",
    squadronId: "vvs_237iap",
    seed
  });
}

function testRouter(db: Db, world: World, campaignId: string) {
  const ctx = new AppContext({
    configPath: path.join(process.cwd(), ".test-intel-config.json"),
    dbPath: path.join(process.cwd(), ".test-intel.sqlite"),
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

describe("persistent campaign intelligence", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("creates the v8 intel tables and deterministic identity-only baseline", async () => {
    const firstDb = await Db.open(null);
    const secondDb = await Db.open(null);
    const firstId = createTestCampaign(firstDb, world, 802);
    const secondId = createTestCampaign(secondDb, world, 802);

    expect(Number(firstDb.get(
      "SELECT COUNT(*) AS n FROM schema_migrations WHERE version=8"
    )!.n)).toBe(1);
    expect(firstDb.get(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='intel_recon_sorties'"
    )?.name).toBe("intel_recon_sorties");

    const first = listStoredIntelSubjects(firstDb, firstId, "allied");
    const second = listStoredIntelSubjects(secondDb, secondId, "allied");
    expect(first.length).toBeGreaterThanOrEqual(1);
    expect(first.length).toBeLessThanOrEqual(2);
    expect(first.map((subject) => subject.subjectId)).toEqual(
      second.map((subject) => subject.subjectId)
    );
    expect(first.every((subject) =>
      subject.subjectType === "squadron" &&
      subject.identityKnown &&
      Object.keys(subject.knownFields).length === 0 &&
      world.squadron(subject.subjectId).side === "axis"
    )).toBe(true);
    const initial = getIntelSubject(
      firstDb, world, firstId, "allied", "squadron", first[0].subjectId
    )!;
    expect(initial.position).toBeNull();
    expect(initial.base.known).toBe(false);
    expect(initial.aircraftType.known).toBe(false);
    expect(initial.strength.known).toBe(false);
    expect(initial.aces.known).toBe(false);
  });

  it("projects all friendly truth without persisting redundant friendly rows", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 803);
    const picture = listIntelSubjects(db, world, campaignId, "allied");
    const friendlySquadrons = world.squadronsOnMap("stalingrad")
      .filter((squadron) => squadron.side === "allied");
    const friendlyAirfields = world.ds.airfields
      .filter((airfield) => airfield.mapId === "stalingrad" && airfield.side === "allied");

    expect(picture.filter((subject) =>
      subject.friendly && subject.subjectType === "squadron"
    )).toHaveLength(friendlySquadrons.length);
    expect(picture.filter((subject) =>
      subject.friendly && subject.subjectType === "airfield"
    )).toHaveLength(friendlyAirfields.length);
    expect(picture.filter((subject) => subject.friendly).every((subject) =>
      subject.subjectType === "airfield" ||
      (
        subject.base.known &&
        subject.aircraftType.known &&
        subject.strength.known &&
        subject.aces.known
      )
    )).toBe(true);
    expect(listStoredIntelSubjects(db, campaignId, "allied").every((subject) =>
      world.squadron(subject.subjectId).side === "axis"
    )).toBe(true);
  });

  it("builds player DTOs with 1-2 identity-only enemies and complete friendly rows", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 812);
    const picture = getIntelPictureDto(db, world, campaignId, "allied");
    const enemy = picture.subjects.filter(
      (subject) => !subject.friendly && subject.subjectType === "squadron"
    );
    const friendly = picture.subjects.filter(
      (subject) => subject.friendly && subject.subjectType === "squadron"
    );

    expect(enemy.length).toBeGreaterThanOrEqual(1);
    expect(enemy.length).toBeLessThanOrEqual(2);
    expect(enemy.every((subject) =>
      subject.base.display === "?" &&
      subject.aircraftType.display === "?" &&
      subject.strength.display === "?" &&
      subject.aces.display === "?"
    )).toBe(true);
    expect(friendly.length).toBeGreaterThan(0);
    expect(friendly.every((subject) =>
      subject.base.display !== "?" &&
      subject.aircraftType.display !== "?" &&
      subject.strength.display !== "?" &&
      subject.aces.display !== "?" &&
      subject.confidence === 1 &&
      subject.source === "friendly"
    )).toBe(true);
  });

  it("reveals selected truth and decays operational detail while identities persist", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 804);
    const seeded = listStoredIntelSubjects(db, campaignId, "allied")[0];

    const revealed = revealIntelSubject(
      db,
      world,
      campaignId,
      "allied",
      "squadron",
      seeded.subjectId,
      START_DATE,
      ["identity", "base", "type", "strength", "aces"],
      "recon",
      0.9
    );
    expect(revealed.base.known).toBe(true);
    expect(revealed.aircraftType.known).toBe(true);
    expect(revealed.strength.value).toBeGreaterThan(0);
    expect(revealed.aces.known).toBe(true);

    const stillFresh = getIntelSubject(
      db,
      world,
      campaignId,
      "allied",
      "squadron",
      seeded.subjectId,
      addDays(START_DATE, INTEL_DETAIL_FRESH_DAYS)
    )!;
    expect(stillFresh.base.known).toBe(true);

    const stale = getIntelSubject(
      db,
      world,
      campaignId,
      "allied",
      "squadron",
      seeded.subjectId,
      addDays(START_DATE, INTEL_DETAIL_FRESH_DAYS + 1)
    )!;
    expect(stale.identity.id).toBe(seeded.subjectId);
    expect(stale.base).toMatchObject({ known: false, stale: true, value: null });
    expect(stale.aircraftType).toMatchObject({ known: false, stale: true, value: null });
    expect(stale.strength).toMatchObject({ known: false, stale: true, value: null });
    expect(stale.position).toBeNull();
    expect(stale.aces.known).toBe(true);

    const staleDto = getIntelPictureDto(
      db,
      world,
      campaignId,
      "allied",
      addDays(START_DATE, INTEL_DETAIL_FRESH_DAYS + 1)
    ).subjects.find((subject) => subject.subjectId === seeded.subjectId)!;
    expect(staleDto.base.display).toBe("?");
    expect(staleDto.aircraftType.display).toBe("?");
    expect(staleDto.strength.display).toBe("?");
    expect(staleDto.base).toMatchObject({ stale: true, value: null });
  });

  it("discovers enemy aces progressively without exposing the undiscovered remainder", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 814);
    const enemy = world.squadronsOnMap("stalingrad")
      .find((squadron) => squadron.side === "axis")!;
    const pilots = db.all(
      `SELECT id FROM pilots
       WHERE campaign_id=? AND squadron_id=? AND status='active'
       ORDER BY id LIMIT 2`,
      [campaignId, enemy.id]
    );
    expect(pilots).toHaveLength(2);
    db.run("UPDATE pilots SET ace_ref='test_ace_alpha' WHERE id=?", [pilots[0].id]);
    db.run("UPDATE pilots SET ace_ref='test_ace_bravo' WHERE id=?", [pilots[1].id]);

    revealIntelSubject(
      db, world, campaignId, "allied", "squadron", enemy.id, START_DATE, ["identity"]
    );
    const unknown = getIntelPictureDto(db, world, campaignId, "allied")
      .subjects.find((subject) => subject.subjectId === enemy.id)!;
    expect(unknown.aces.display).toBe("?");

    revealIntelSubject(
      db, world, campaignId, "allied", "squadron", enemy.id, START_DATE, ["aces"]
    );
    const first = getIntelSubject(
      db, world, campaignId, "allied", "squadron", enemy.id
    )!;
    expect(first.aces.value).toHaveLength(1);

    revealIntelSubject(
      db, world, campaignId, "allied", "squadron", enemy.id, START_DATE, ["aces"]
    );
    const second = getIntelSubject(
      db, world, campaignId, "allied", "squadron", enemy.id
    )!;
    expect(second.aces.value).toHaveLength(2);
  });

  it("merges partial observations without forgetting earlier discoveries", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 805);
    const seeded = listStoredIntelSubjects(db, campaignId, "allied")[0];
    const squadron = world.squadron(seeded.subjectId);

    upsertIntelSubject(db, {
      campaignId,
      observerSide: "allied",
      subjectType: "squadron",
      subjectId: seeded.subjectId,
      observedDate: START_DATE,
      source: "signals",
      confidence: 0.6,
      fields: { baseId: world.squadronAirfield(squadron, START_DATE).id }
    });
    upsertIntelSubject(db, {
      campaignId,
      observerSide: "allied",
      subjectType: "squadron",
      subjectId: seeded.subjectId,
      observedDate: addDays(START_DATE, 1),
      source: "combat",
      confidence: 0.8,
      fields: { aircraftTypeId: world.squadronAircraftType(squadron, START_DATE).id }
    });

    const stored = listStoredIntelSubjects(db, campaignId, "allied")[0];
    expect(stored.identityKnown).toBe(true);
    expect(stored.knownFields.baseId?.source).toBe("signals");
    expect(stored.knownFields.aircraftTypeId?.source).toBe("combat");
  });

  it("projects dashboard and map APIs without exposing enemy draft truth after updates", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 813);
    db.run(
      `UPDATE pilots SET flight_position='squadron_commander'
       WHERE id=(
         SELECT pilot_id FROM personas
         WHERE campaign_id=? AND is_primary=1
       )`,
      [campaignId]
    );
    const generated = generateMission(db, world, campaignId);
    const enemySquadron = world.squadronsOnMap("stalingrad")
      .find((squadron) => squadron.side === "axis")!;
    const enemyType = world.squadronAircraftType(enemySquadron, START_DATE);
    const secretX = 12345.678901;
    generated.plan.enemyFlights = [{
      squadronId: enemySquadron.id,
      typeId: enemyType.id,
      count: 7,
      skill: 0.91,
      route: [
        { x: secretX, z: 23456.789012, altM: 4321, speedKph: 543 },
        { x: 22345.678901, z: 33456.789012, altM: 4321, speedKph: 543 }
      ]
    }];
    db.run("UPDATE missions SET plan_json=? WHERE id=?", [
      JSON.stringify(generated.plan),
      generated.id
    ]);

    const route = testRouter(db, world, campaignId);
    const picture = await route("campaign.intel", undefined) as IntelPictureDto;
    const dashboard = await route("campaign.dashboard", undefined) as Dashboard;
    const firstMap = await route("campaign.map", undefined) as CampaignMapDto;
    const enemyBoards = dashboard.boards.filter((board) => !board.friendly);
    const friendlyBoards = dashboard.boards.filter((board) => board.friendly);

    expect(picture.subjects.filter((subject) =>
      !subject.friendly && subject.subjectType === "squadron"
    )).toHaveLength(enemyBoards.length);
    expect(enemyBoards.length).toBeGreaterThanOrEqual(1);
    expect(enemyBoards.length).toBeLessThanOrEqual(2);
    expect(enemyBoards.every((board) =>
      board.airfieldName === "?" &&
      board.typeName === "?" &&
      board.strength === "?" &&
      board.ready === null &&
      board.morale === null
    )).toBe(true);
    expect(friendlyBoards.length).toBeGreaterThan(0);
    expect(friendlyBoards.every((board) =>
      board.airfieldName !== "?" &&
      board.typeName !== "?" &&
      board.ready !== null &&
      board.morale !== null
    )).toBe(true);

    const expectProjectedMap = (map: CampaignMapDto) => {
      expect(map.draft).not.toBeNull();
      expect(map.draft!.plan.enemyFlights).toEqual([]);
      expect(map.draft!.plan.ambientFlights?.every(
        (flight) => flight.side === "allied"
      )).toBe(true);
      expect(map.draft!.plan.groundObjects.every(
        (object) => object.side === "allied"
      )).toBe(true);
      expect(map.draft!.plan.airfieldPopulations?.every(
        (field) => field.side === "allied"
      )).toBe(true);
      expect(JSON.stringify(map)).not.toContain(String(secretX));
      expect(map.draft!.briefing).toContain(
        "Enemy response strength, aircraft type, and route are unconfirmed."
      );
      expect(map.draft!.briefing).not.toContain(`7 x ${enemyType.name}`);
    };
    expectProjectedMap(firstMap);

    const updated = await route("mission.updatePlan", {
      missionId: generated.id,
      plan: firstMap.draft!.plan
    }) as MissionDraft;
    expect(updated.plan.enemyFlights).toEqual([]);
    expect(currentDraft(db, campaignId)!.plan.enemyFlights[0].route[0].x).toBe(secretX);
    expectProjectedMap(await route("campaign.map", undefined) as CampaignMapDto);

    refreshDraftPlan(db, world, campaignId, generated.id);
    expect(currentDraft(db, campaignId)!.plan.enemyFlights[0].route[0].x).toBe(secretX);
    expectProjectedMap(await route("campaign.map", undefined) as CampaignMapDto);
  });

  it("runs deterministic AI reconnaissance on every advanced campaign day", async () => {
    const firstDb = await Db.open(null);
    const secondDb = await Db.open(null);
    const firstId = createTestCampaign(firstDb, world, 806);
    const secondId = createTestCampaign(secondDb, world, 806);
    savePrefs(firstDb, firstId, {
      ...DEFAULT_PREFS,
      daysPerTurn: 3,
      aiReconSuccessChance: 0.75
    });
    savePrefs(secondDb, secondId, {
      ...DEFAULT_PREFS,
      daysPerTurn: 3,
      aiReconSuccessChance: 0.75
    });
    for (const side of ["allied", "axis"] as const) {
      const assets = operationalAiReconAssets(
        firstDb, world, firstId, "stalingrad", side, START_DATE
      );
      expect(assets.length).toBeGreaterThan(0);
      expect(assets.some((asset) =>
        asset.mode === "native_camera" && asset.cameraCapable
      )).toBe(true);
    }

    resolveTurn(firstDb, world, firstId);
    resolveTurn(secondDb, world, secondId);
    const readSorties = (db: Db, campaignId: string) => db.all(
      `SELECT observer_side, date, recon_squadron_id, target_type, target_id,
              success_chance, successful, returned, details_json
       FROM intel_recon_sorties
       WHERE campaign_id=? AND mission_id IS NULL
       ORDER BY date, observer_side`,
      [campaignId]
    );
    const first = readSorties(firstDb, firstId);
    const second = readSorties(secondDb, secondId);

    expect(first).toHaveLength(6);
    expect([...new Set(first.map((row) => String(row.date)))]).toEqual([
      "1942-11-06",
      "1942-11-07",
      "1942-11-08"
    ]);
    expect(first).toEqual(second);
  });

  it("runs clearly abstracted Allied and Axis reconnaissance on Rheinland", async () => {
    const db = await Db.open(null);
    const date = "1944-12-16";
    const campaignId = createCampaign(db, world, {
      name: "Rheinland Recon",
      datasetId: "base",
      mapId: "rheinland",
      startDate: date,
      playerName: "Recon Pilot",
      squadronId: "us_352fg",
      seed: 816
    });
    const camp = getCampaign(db, campaignId);
    const allied = operationalAiReconAssets(
      db, world, campaignId, "rheinland", "allied", date
    );
    const axis = operationalAiReconAssets(
      db, world, campaignId, "rheinland", "axis", date
    );

    expect(allied.map((asset) => asset.squadron.id)).toContain("us_10prg");
    expect(axis.map((asset) => asset.squadron.id)).toContain("lw_nagr13_1");
    for (const id of ["us_10prg", "lw_nagr13_1"]) {
      const asset = [...allied, ...axis].find((candidate) => candidate.squadron.id === id)!;
      expect(asset).toMatchObject({
        mode: "offscreen_abstract",
        cameraCapable: false
      });
      expect(asset.squadron.missionExportable).toBe(false);
    }

    simulateDailyAiRecon(db, world, {
      id: campaignId,
      mapId: camp.mapId,
      seed: camp.seed,
      aiReconSuccessChance: 1,
      supplyAllied: camp.supplyAllied,
      supplyAxis: camp.supplyAxis,
      fuelAllied: camp.fuelAllied,
      fuelAxis: camp.fuelAxis
    }, date, 1);
    const sorties = db.all(
      `SELECT observer_side, recon_squadron_id, details_json
       FROM intel_recon_sorties
       WHERE campaign_id=? AND mission_id IS NULL
       ORDER BY observer_side`,
      [campaignId]
    );

    expect(sorties.map((sortie) => String(sortie.observer_side))).toEqual(["allied", "axis"]);
    expect(sorties.map((sortie) => String(sortie.recon_squadron_id))).toContain("us_10prg");
    expect(["lw_kg66_i", "lw_nagr13_1"]).toContain(String(
      sorties.find((sortie) => sortie.observer_side === "axis")!.recon_squadron_id
    ));
    const alliedDetails = JSON.parse(String(
      sorties.find((sortie) => sortie.observer_side === "allied")!.details_json
    ));
    expect(alliedDetails).toMatchObject({
      capabilityMode: "offscreen_abstract",
      abstract: true
    });
    expect(String(alliedDetails.capabilityNote)).toContain("unavailable");
    expect(sorties.every((sortie) => {
      const details = JSON.parse(String(sortie.details_json));
      return ["native_camera", "offscreen_abstract"].includes(details.capabilityMode) &&
        typeof details.abstract === "boolean" &&
        Array.isArray(details.aircraftTypeIds);
    })).toBe(true);
  });

  it("bounds the AI recon preference and applies its value to daily odds", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 807);
    expect(getCampaign(db, campaignId).prefs.aiReconSuccessChance).toBe(0.65);

    savePrefs(db, campaignId, { ...DEFAULT_PREFS, aiReconSuccessChance: -2 });
    expect(getCampaign(db, campaignId).prefs.aiReconSuccessChance).toBe(0);
    savePrefs(db, campaignId, { ...DEFAULT_PREFS, aiReconSuccessChance: 4 });
    expect(getCampaign(db, campaignId).prefs.aiReconSuccessChance).toBe(1);

    const weather = rollWeather(world, "stalingrad", START_DATE, new Rng(7));
    const common = {
      weather,
      supply: 0.7,
      fuel: 0.74,
      squadronQuality: 0.6,
      cameraCapable: true,
      reconRole: false
    };
    expect(modifiedAiReconSuccessChance({ ...common, baseChance: 0 })).toBe(0);
    expect(modifiedAiReconSuccessChance({ ...common, baseChance: 1 }))
      .toBeGreaterThan(modifiedAiReconSuccessChance({ ...common, baseChance: 0.25 }));
  });

  it("logs failed AI sorties without revealing their target as known intelligence", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 811);
    savePrefs(db, campaignId, { ...DEFAULT_PREFS, aiReconSuccessChance: 0 });

    resolveTurn(db, world, campaignId);

    const sorties = db.all(
      "SELECT * FROM intel_recon_sorties WHERE campaign_id=? AND mission_id IS NULL",
      [campaignId]
    );
    expect(sorties.length).toBeGreaterThan(0);
    expect(sorties.every((sortie) => Number(sortie.successful) === 0)).toBe(true);
    expect(db.all(
      `SELECT * FROM intel_subjects
       WHERE campaign_id=? AND source='recon' AND known_fields_json!='{}'`,
      [campaignId]
    )).toEqual([]);
    expect(db.all(
      "SELECT * FROM events WHERE campaign_id=? AND kind='intel'",
      [campaignId]
    )).toEqual([]);
  });

  it("reveals logged player recon once, refreshes stale coverage, and resists farming", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 808);
    const enemy = world.squadronsOnMap("stalingrad")
      .find((squadron) => squadron.side === "axis")!;
    const objective = world.squadronAirfield(enemy, START_DATE);
    const mission = {
      campaignId,
      missionId: "recon-mission-1",
      turn: 1,
      date: START_DATE,
      observerSide: "allied" as const,
      target: { kind: "recon_area", x: objective.x, z: objective.z },
      cameraMission: true,
      objectiveSucceeded: true,
      returned: true,
      configurationValid: true
    };

    const first = recordPlayerReconAar(db, world, mission);
    const repeated = recordPlayerReconAar(db, world, {
      ...mission,
      missionId: "recon-mission-2"
    });
    const staleDate = addDays(START_DATE, INTEL_DETAIL_FRESH_DAYS + 1);
    const refreshed = recordPlayerReconAar(db, world, {
      ...mission,
      missionId: "recon-mission-3",
      turn: 2,
      date: staleDate
    });

    expect(first).toMatchObject({ newlyRevealed: 1, staleRefreshed: 0 });
    expect(repeated).toMatchObject({ newlyRevealed: 0, staleRefreshed: 0 });
    expect(refreshed).toMatchObject({ newlyRevealed: 0, staleRefreshed: 1 });
    expect(db.all(
      "SELECT * FROM intel_recon_sorties WHERE campaign_id=? AND mission_id IS NOT NULL",
      [campaignId]
    )).toHaveLength(3);
    expect(db.all(
      "SELECT * FROM events WHERE campaign_id=? AND kind='intel'",
      [campaignId]
    )).toHaveLength(3);
    expect(freshIntelSupportsTarget(
      db,
      world,
      campaignId,
      "allied",
      staleDate,
      mission.target
    )).toBe(true);
  });

  it("rolls player recon intelligence back with its enclosing AAR transaction", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 810);
    const before = listStoredIntelSubjects(db, campaignId, "allied");
    const enemy = world.squadronsOnMap("stalingrad")
      .find((squadron) => squadron.side === "axis")!;
    const objective = world.squadronAirfield(enemy, START_DATE);

    expect(() => db.transaction(() => {
      recordPlayerReconAar(db, world, {
        campaignId,
        missionId: "rolled-back-recon",
        turn: 1,
        date: START_DATE,
        observerSide: "allied",
        target: { kind: "recon_area", x: objective.x, z: objective.z },
        cameraMission: true,
        objectiveSucceeded: true,
        returned: true,
        configurationValid: true
      });
      throw new Error("fail the AAR");
    })).toThrow("fail the AAR");

    expect(listStoredIntelSubjects(db, campaignId, "allied")).toEqual(before);
    expect(db.get(
      "SELECT * FROM intel_recon_sorties WHERE mission_id='rolled-back-recon'"
    )).toBeUndefined();
    expect(db.get(
      "SELECT * FROM events WHERE campaign_id=? AND kind='intel'",
      [campaignId]
    )).toBeUndefined();
  });

  it("caps discovery, refresh, and later exploitation score without changing legacy scores", () => {
    const aar = {
      matchedMissionFile: "intel-test",
      durationMin: 30,
      crew: [{
        pilotId: "pilot",
        pilotName: "Pilot",
        marking: "1",
        isPlayerSeat: true,
        tookOff: true,
        landed: true,
        bailedOut: false,
        bailedOverEnemy: false,
        planeLost: false,
        planeDamaged: 0,
        pilotDied: false,
        airKills: [],
        groundKills: []
      }],
      friendlyEvents: [],
      objectiveResults: [{ success: true, coalition: 1 }],
      enemyAircraftDowned: 0,
      groundTargetsDestroyed: 0
    };
    const baseInput = {
      side: "allied" as const,
      targetKind: "recon_area",
      payloadKind: "camera",
      morale: 0.5,
      aar
    };
    expect(scoreMissionOutcome(baseInput)).toEqual(scoreMissionOutcome({
      ...baseInput,
      intel: { newlyRevealed: 0, staleRefreshed: 0, exploitedFreshIntel: false }
    }));

    const report = scoreMissionOutcome({
      ...baseInput,
      intel: { newlyRevealed: 99, staleRefreshed: 99, exploitedFreshIntel: true }
    });
    expect(report.breakdown.find((item) => item.key === "intel_discovery")?.points).toBe(6);
    expect(report.breakdown.find((item) => item.key === "intel_refresh")?.points).toBe(2);
    expect(report.breakdown.find((item) => item.key === "intel_exploitation")?.points).toBe(2);
  });

  it("never grants pilot career score for AI reconnaissance", async () => {
    const db = await Db.open(null);
    const campaignId = createTestCampaign(db, world, 809);
    const before = db.all(
      "SELECT id, career_points FROM pilots WHERE campaign_id=? ORDER BY id",
      [campaignId]
    );
    const camp = getCampaign(db, campaignId);

    simulateDailyAiRecon(db, world, {
      id: campaignId,
      mapId: camp.mapId,
      seed: camp.seed,
      aiReconSuccessChance: 1,
      supplyAllied: camp.supplyAllied,
      supplyAxis: camp.supplyAxis,
      fuelAllied: camp.fuelAllied,
      fuelAxis: camp.fuelAxis
    }, addDays(START_DATE, 1), 1);

    expect(db.all(
      "SELECT id, career_points FROM pilots WHERE campaign_id=? ORDER BY id",
      [campaignId]
    )).toEqual(before);
  });
});
