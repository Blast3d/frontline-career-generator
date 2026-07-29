import { describe, it, expect, beforeAll } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { shiftedCampaignFront } from "../src/core/campaign/frontline.js";
import { getCampaign } from "../src/core/campaign/state.js";
import { generateMission, importAar } from "../src/core/mission/service.js";
import { parseLogText } from "../src/core/logs/parse.js";
import { buildAar, mergeLogSets } from "../src/core/logs/aar.js";
import { crewPlaneName } from "../src/core/logs/identity.js";
import { adjudicateClaims } from "../src/core/claims/claims.js";
import { Rng } from "../src/core/util/rng.js";
import { addDays } from "../src/core/util/dates.js";
import type { LogSet } from "../src/core/logs/parse.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

/** Build a synthetic missionReport log for the generated plan: the player takes off,
 *  shoots down one enemy plane, destroys a truck, and lands. Plane NAMEs use the
 *  canonical exporter formatter so the fixture round-trips real exports. */
function syntheticLog(
  playerName: string,
  marking: string,
  missionFile: string,
  configuration: {
    aircraftType: string;
    payloadId: number;
    fuel: number;
    wmMask: number;
  }
): string {
  const player = crewPlaneName(playerName, marking);
  return [
    `T:0 AType:15 VER:17`,
    `T:0 AType:0 GDate:1942.11.5 GTime:11:0:0 MFile:${missionFile} MID: GType:2 CNTRS:0:0,101:101,201:201 SETTS:1111 MODS:0 PRESET:0 AQMID:0 ROUNDS: 1 POINTS: 100`,
    `T:1 AType:12 ID:100 TYPE:${configuration.aircraftType} COUNTRY:101 NAME:${player} PID:-1 POS(120000.0,80.0,280000.0)`,
    `T:1 AType:12 ID:101 TYPE:BotPilot_LaGG3 COUNTRY:101 NAME:BotPilot PID:100 POS(120000.0,80.0,280000.0)`,
    `T:2 AType:10 PLID:100 PID:101 BUL:600 SH:0 BOMB:0 RCT:0 (120000.0,80.0,280000.0) IDS:00000000-0000-0000-0000-000000000000 LOGIN:00000000-0000-0000-0000-000000000000 NAME:Player TYPE:${configuration.aircraftType} COUNTRY:101 FORM:0 FIELD:0 INAIR:1 PARENT:-1 ISPL:1 ISTSTART:1 PAYLOAD:${configuration.payloadId} FUEL:${configuration.fuel.toFixed(3)} SKIN: WM:${configuration.wmMask}`,
    `T:100 AType:5 PID:100 POS(120010.0,120.0,280010.0)`,
    `T:2000 AType:12 ID:300 TYPE:Bf 109 F-4 COUNTRY:201 NAME:Bf 109 F-4 PID:-1 POS(118000.0,2000.0,240000.0)`,
    `T:2000 AType:12 ID:301 TYPE:BotPilot_Bf109 COUNTRY:201 NAME:BotPilot PID:300 POS(118000.0,2000.0,240000.0)`,
    `T:2500 AType:1 AID:100 TID:300 POS(118500.0,1900.0,241000.0)`,
    `T:2510 AType:2 DMG:0.310 AID:100 TID:300 POS(118500.0,1890.0,241000.0)`,
    `T:2600 AType:3 AID:100 TID:300 POS(118600.0,1500.0,241200.0)`,
    `T:2700 AType:12 ID:400 TYPE:Opel Blitz COUNTRY:201 NAME:Opel Blitz PID:-1 POS(117000.0,90.0,238000.0)`,
    `T:2800 AType:2 DMG:0.800 AID:100 TID:400 POS(117000.0,90.0,238000.0)`,
    `T:2850 AType:3 AID:100 TID:400 POS(117000.0,90.0,238000.0)`,
    `T:4000 AType:6 PID:100 POS(120010.0,85.0,280010.0)`,
    `T:4100 AType:4 PLID:100 PID:101 BUL:400 SH:0 BOMB:0 RCT:0 (120010.0,85.0,280010.0)`,
    `T:4200 AType:7`
  ].join("\n");
}

describe("logs → AAR → claims", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("parses events and attributes crew outcomes from a synthetic sortie", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "AAR Test", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 21
    });
    const draft = generateMission(db, world, id, {});
    const player = draft.plan.crew.find((c) => c.isPlayerSeat)!;
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const missionFile = `Multiplayer/FCG_AAR_Test_T000.msnbin`;
    const text = syntheticLog(player.pilotName, player.marking, missionFile, {
      aircraftType: type.name,
      payloadId: payload.id,
      fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
      wmMask: payload.wmMask
    });
    const set: LogSet | null = parseLogText(text, "2026-01-01_11-00-00", ["synthetic"]);
    expect(set).not.toBeNull();

    const aar = buildAar(world, draft.plan, set!, "stalingrad", draft.date);
    const crew = aar.crew.find((c) => c.pilotId === player.pilotId)!;
    expect(crew.tookOff).toBe(true);
    expect(crew.landed).toBe(true);
    expect(crew.pilotDied).toBe(false);
    expect(crew.airKills.length).toBe(1);
    expect(crew.airKills[0].targetType).toContain("Bf 109");
    expect(crew.groundKills.length).toBe(1);
    expect(aar.enemyAircraftDowned).toBe(1);
    expect(aar.durationMin).toBeGreaterThan(0);
    expect(aar.loadoutIntegrity?.[0].status).toBe("verified");
    expect(draft.plan.airStart).toBe(true);
    const unmatchedCrew = aar.crew.filter((outcome) => outcome.pilotId !== player.pilotId);
    expect(unmatchedCrew.length).toBeGreaterThan(0);
    expect(unmatchedCrew.every((outcome) => !outcome.tookOff)).toBe(true);
    expect(aar.unmatchedNote).toContain(unmatchedCrew[0].pilotName);
    expect(aar.unmatchedNote).toContain("no takeoff credit");

    expect(draft.plan.crew[0].isPlayerSeat).toBe(false);
    db.run(
      "UPDATE missions SET status='exported', file_base=? WHERE id=?",
      ["FCG_AAR_Test_T000", draft.id]
    );
    const before = db.get("SELECT * FROM pilots WHERE id=?", [player.pilotId])!;
    const outcome = importAar(db, world, id, draft.id, [set!], [
      { pilotId: player.pilotId, kind: "air", target: "Bf 109 F-4", logVerified: true },
      { pilotId: player.pilotId, kind: "ground", target: "Opel Blitz", logVerified: true }
    ], ".");
    const after = db.get("SELECT * FROM pilots WHERE id=?", [player.pilotId])!;
    const pilotHistory = db.all(
      "SELECT * FROM pilot_history WHERE campaign_id=? AND pilot_id=? ORDER BY rowid",
      [id, player.pilotId]
    );

    expect(Number(after.sorties)).toBe(Number(before.sorties) + 1);
    expect(Number(after.lead_sorties)).toBe(Number(before.lead_sorties));
    expect(Number(after.mission_successes)).toBe(Number(before.mission_successes));
    expect(Number(after.career_points)).toBeGreaterThanOrEqual(Number(before.career_points) + 3);
    expect(outcome.aar.objectiveResults.some((result) => result.success)).toBe(false);
    expect(outcome.score.impacts.axis.supply).toBeLessThan(0);
    expect(outcome.score.impacts.axis.fuel).toBeLessThan(0);
    expect(pilotHistory.some((entry) =>
      entry.kind === "mission_outcome" && entry.source === "flown"
    )).toBe(true);
    expect(pilotHistory.filter((entry) => entry.kind === "victory")).toHaveLength(
      outcome.claims.filter((claim) => claim.status === "confirmed").length
    );
    const missionResult = db.get("SELECT score, score_json, logistics_impact_json FROM missions WHERE id=?", [draft.id])!;
    expect(Number(missionResult.score)).toBe(outcome.score.score);
    expect(JSON.parse(String(missionResult.score_json)).grade).toBe(outcome.score.grade);
    expect(JSON.parse(String(missionResult.logistics_impact_json)).axis.supply).toBeLessThan(0);
    const diagnostic = db.get("SELECT * FROM aar_import_attempts WHERE id=?", [outcome.diagnosticId])!;
    expect(diagnostic).toMatchObject({
      campaign_id: id,
      mission_id: draft.id,
      status: "completed",
      failed_phase: null
    });
    expect(JSON.parse(String(diagnostic.phases_json)).map(
      (phase: { phase: string }) => phase.phase
    )).toContain("resolve_turn");
    const advancedCamp = getCampaign(db, id);
    const nextDraft = generateMission(db, world, id);
    expect(advancedCamp.turn).toBe(1);
    expect(nextDraft.plan.frontLine).toEqual(shiftedCampaignFront(
      world,
      advancedCamp.mapId,
      advancedCamp.currentDate,
      advancedCamp.frontShiftM
    ));
  });

  it("leaves player configuration unverified when required log fields are missing", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Incomplete Integrity Test", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 22
    });
    const draft = generateMission(db, world, id, {});
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const complete = syntheticLog(
      player.pilotName,
      player.marking,
      "Multiplayer/FCG_Incomplete_Integrity_T000.msnbin",
      {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
        wmMask: payload.wmMask
      }
    );
    const variants = [
      complete.replace(
        ` TYPE:${type.name} COUNTRY:101 FORM:0`,
        " COUNTRY:101 FORM:0"
      ),
      complete.replace(/\sPAYLOAD:-?\d+/, ""),
      complete.replace(/\sFUEL:[\d.]+/, ""),
      complete.replace(/\sWM:-?\d+/, "")
    ];

    for (const [index, text] of variants.entries()) {
      const set = parseLogText(text, `missing-${index}`, [`missing-${index}`]);
      expect(set).not.toBeNull();
      const aar = buildAar(world, draft.plan, set!, "stalingrad", draft.date);
      expect(aar.loadoutIntegrity?.[0].status).toBe("unverified");
      expect(aar.loadoutIntegrity?.[0].violations).toEqual([]);
    }
  });

  it("deduplicates repeated coop world-event lines before building the AAR", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Coop Dedupe Test", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 23
    });
    const draft = generateMission(db, world, id, {});
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const text = syntheticLog(
      player.pilotName,
      player.marking,
      "Multiplayer/FCG_Coop_Dedupe_T000.msnbin",
      {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
        wmMask: payload.wmMask
      }
    );
    const host = parseLogText(text, "host", ["host.txt"])!;
    const client = parseLogText(text, "client", ["client.txt"])!;
    const merged = mergeLogSets([host, client]);

    expect(merged.lines).toHaveLength(host.lines.length);
    const aar = buildAar(world, draft.plan, merged, "stalingrad", draft.date);
    const outcome = aar.crew.find((crew) => crew.pilotId === player.pilotId)!;
    expect(outcome.airKills).toHaveLength(1);
    expect(outcome.groundKills).toHaveLength(1);
    expect(aar.enemyAircraftDowned).toBe(1);
    expect(aar.groundTargetsDestroyed).toBe(1);
  });

  it("trims every log source after its terminal mission event", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Terminal Log Test", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 25
    });
    const draft = generateMission(db, world, id, {});
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const text = syntheticLog(
      player.pilotName,
      player.marking,
      "Multiplayer/FCG_Terminal_Log_Test_T001.msnbin",
      {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
        wmMask: payload.wmMask
      }
    ) + [
      "",
      "T:4300 AType:12 ID:900 TYPE:Bf 109 F-4 COUNTRY:201 NAME:late PID:-1",
      "T:4310 AType:3 AID:100 TID:900",
      "T:4320 AType:8 OBJID:2 RES:1 COAL:1"
    ].join("\n");

    const set = parseLogText(text, "terminal", ["terminal.txt"])!;
    const aar = buildAar(world, draft.plan, set, "stalingrad", draft.date);

    expect(set.lines.at(-1)?.atype).toBe(7);
    expect(set.lines.some((line) => line.tick > 4200)).toBe(false);
    expect(aar.enemyAircraftDowned).toBe(1);
    expect(aar.objectiveResults).toEqual([]);
  });

  it("reports known friendly-country kills without awarding positive kill credit", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Friendly Fire Test", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 24
    });
    const draft = generateMission(db, world, id, {});
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const text = syntheticLog(
      player.pilotName,
      player.marking,
      "Multiplayer/FCG_Friendly_Fire_T000.msnbin",
      {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
        wmMask: payload.wmMask
      }
    ).replaceAll("COUNTRY:201", "COUNTRY:101");
    const set = parseLogText(text, "friendly-fire", ["friendly-fire.txt"])!;
    const aar = buildAar(world, draft.plan, set, "stalingrad", draft.date);
    const outcome = aar.crew.find((crew) => crew.pilotId === player.pilotId)!;

    expect(outcome.airKills).toEqual([]);
    expect(outcome.groundKills).toEqual([]);
    expect(aar.enemyAircraftDowned).toBe(0);
    expect(aar.groundTargetsDestroyed).toBe(0);
    expect(aar.friendlyEvents).toHaveLength(2);
    expect(aar.friendlyEvents.join(" ")).toContain("Friendly-fire incident");
    expect(aar.friendlyEvents.join(" ")).toContain("Bf 109 F-4");
    expect(aar.friendlyEvents.join(" ")).toContain("Opel Blitz");
  });

  it("penalizes a player configuration that differs from the exported mission", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Integrity Test", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 29
    });
    const draft = generateMission(db, world, id, {});
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const expectedFuel = draft.plan.fieldService?.startingFuelFraction ?? 0.75;
    const text = syntheticLog(
      player.pilotName,
      player.marking,
      "Multiplayer/FCG_Integrity_Test_T000.msnbin",
      {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: Math.max(0.1, expectedFuel - 0.2),
        wmMask: payload.wmMask
      }
    );
    const set = parseLogText(text, "2026-01-01_12-00-00", ["integrity"]);
    expect(set).not.toBeNull();

    db.run(
      "UPDATE missions SET status='exported', file_base=? WHERE id=?",
      ["FCG_Integrity_Test_T000", draft.id]
    );
    const beforeCampaign = db.get("SELECT * FROM campaigns WHERE id=?", [id])!;
    const outcome = importAar(db, world, id, draft.id, [set!], [
      { pilotId: player.pilotId, kind: "air", target: "Bf 109 F-4", logVerified: true }
    ], ".");
    const afterPilot = db.get("SELECT * FROM pilots WHERE id=?", [player.pilotId])!;
    const afterCampaign = db.get("SELECT * FROM campaigns WHERE id=?", [id])!;

    expect(outcome.aar.loadoutIntegrity?.[0].status).toBe("mismatch");
    expect(outcome.aar.loadoutIntegrity?.[0].violations.map((item) => item.field))
      .toContain("fuel");
    expect(outcome.claims[0].status).toBe("denied");
    expect(outcome.score.grade).toBe("Disaster");
    expect(outcome.discipline[0].strikeNumber).toBe(1);
    expect(outcome.discipline[0].outcome).toBe("suspended");
    expect(Number(afterPilot.integrity_strikes)).toBe(1);
    expect(String(afterPilot.flight_position)).toBe("wingman");
    expect(String(afterPilot.status)).toBe("leave");
    expect(Number(afterCampaign.supply_allied)).toBeLessThan(Number(beforeCampaign.supply_allied));
    expect(Number(afterCampaign.fuel_allied)).toBeLessThan(Number(beforeCampaign.fuel_allied));
    expect(Number(afterCampaign.munitions_allied)).toBeLessThan(Number(beforeCampaign.munitions_allied));
    expect(db.all("SELECT * FROM discipline_records WHERE pilot_id=?", [player.pilotId]))
      .toHaveLength(1);
  });

  it("preserves personal success credit for non-offending coop crew", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Coop Integrity Test", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 30
    });
    const draft = generateMission(db, world, id, {});
    const offender = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const teammate = draft.plan.crew.find((crew) => crew.pilotId !== offender.pilotId)!;
    teammate.isPlayerSeat = true;

    const offenderType = world.aircraftType(
      offender.aircraftTypeId ?? draft.plan.aircraftTypeId
    );
    const offenderPayload = offenderType.payloads.find(
      (candidate) => candidate.id === offender.payloadId
    )!;
    const teammateType = world.aircraftType(
      teammate.aircraftTypeId ?? draft.plan.aircraftTypeId
    );
    const teammatePayload = teammateType.payloads.find(
      (candidate) => candidate.id === teammate.payloadId
    )!;
    const expectedFuel = draft.plan.fieldService?.startingFuelFraction ?? 0.75;
    const lines = syntheticLog(
      offender.pilotName,
      offender.marking,
      "Multiplayer/FCG_Coop_Integrity_Test_T000.msnbin",
      {
        aircraftType: offenderType.name,
        payloadId: offenderPayload.id,
        fuel: Math.max(0.1, expectedFuel - 0.2),
        wmMask: offenderPayload.wmMask
      }
    ).split("\n");
    const missionEnd = lines.pop()!;
    const teammateLogName = `${teammate.pilotName} — ${teammate.marking}`;
    lines.push(
      `T:3 AType:12 ID:500 TYPE:${teammateType.name} COUNTRY:101 NAME:${teammateLogName} PID:-1 POS(120100.0,80.0,280100.0)`,
      `T:3 AType:12 ID:501 TYPE:BotPilot_Coop COUNTRY:101 NAME:BotPilot PID:500 POS(120100.0,80.0,280100.0)`,
      `T:4 AType:10 PLID:500 PID:501 BUL:600 SH:0 BOMB:0 RCT:0 NAME:${teammateLogName} TYPE:${teammateType.name} COUNTRY:101 FORM:0 FIELD:0 INAIR:1 PARENT:-1 ISPL:1 ISTSTART:1 PAYLOAD:${teammatePayload.id} FUEL:${expectedFuel.toFixed(3)} SKIN: WM:${teammatePayload.wmMask}`,
      "T:110 AType:5 PID:500 POS(120100.0,120.0,280100.0)",
      "T:3000 AType:8 OBJID:1 RES:1 COAL:1",
      "T:3900 AType:6 PID:500 POS(120100.0,85.0,280100.0)",
      "T:4000 AType:4 PLID:500 PID:501 BUL:400 SH:0 BOMB:0 RCT:0",
      missionEnd
    );
    const set = parseLogText(lines.join("\n"), "coop-integrity", ["coop-integrity.txt"])!;
    db.run(
      "UPDATE missions SET plan_json=?, status='exported', file_base=? WHERE id=?",
      [JSON.stringify(draft.plan), "FCG_Coop_Integrity_Test_T000", draft.id]
    );
    const before = db.get("SELECT * FROM pilots WHERE id=?", [teammate.pilotId])!;

    const outcome = importAar(db, world, id, draft.id, [set], [], ".");
    const after = db.get("SELECT * FROM pilots WHERE id=?", [teammate.pilotId])!;

    expect(outcome.score.grade).toBe("Disaster");
    expect(outcome.score.objectiveSucceeded).toBe(false);
    expect(outcome.aar.objectiveResults).toContainEqual({ success: true, coalition: 1 });
    expect(outcome.discipline.map((report) => report.pilotId)).toEqual([offender.pilotId]);
    expect(db.all(
      `SELECT * FROM pilot_history
       WHERE campaign_id=? AND pilot_id=? AND kind='discipline'`,
      [id, offender.pilotId]
    )).toHaveLength(1);
    expect(Number(after.mission_successes)).toBe(Number(before.mission_successes) + 1);
    expect(Number(after.career_points)).toBeGreaterThanOrEqual(Number(before.career_points) + 5);
  });

  it("atomically reveals and scores intelligence from a successful logged recon return", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Recon AAR Test", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Observer", squadronId: "vvs_150bap", seed: 33
    });
    const draft = generateMission(db, world, id, { forceTemplateId: "t_recon" });
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    expect(payload.kind).toBe("camera");
    const fileBase = "FCG_Recon_AAR_Test_T001";
    const text = syntheticLog(
      player.pilotName,
      player.marking,
      `Multiplayer/${fileBase}.msnbin`,
      {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
        wmMask: payload.wmMask
      }
    ).replace(
      "T:4000 AType:6",
      "T:3000 AType:8 OBJID:1 RES:1 COAL:1\nT:4000 AType:6"
    );
    const set = parseLogText(text, "recon-aar", ["recon-aar.txt"])!;
    db.run("UPDATE missions SET status='exported', file_base=? WHERE id=?", [fileBase, draft.id]);
    const beforePilot = db.get("SELECT career_points FROM pilots WHERE id=?", [player.pilotId])!;

    const outcome = importAar(db, world, id, draft.id, [set], [], ".");
    const reconReward = outcome.score.breakdown.find(
      (component) => component.key === "intel_discovery"
    );
    const playerSortie = db.get(
      "SELECT * FROM intel_recon_sorties WHERE campaign_id=? AND mission_id=?",
      [id, draft.id]
    );

    expect(playerSortie).toMatchObject({ successful: 1, returned: 1 });
    expect(reconReward?.points).toBe(6);
    expect(db.all(
      `SELECT * FROM intel_subjects
       WHERE campaign_id=? AND observer_side='allied' AND source='recon'
         AND known_fields_json!='{}'`,
      [id]
    ).length).toBeGreaterThan(0);
    expect(Number(db.get(
      "SELECT career_points FROM pilots WHERE id=?",
      [player.pilotId]
    )?.career_points)).toBeGreaterThan(Number(beforePilot.career_points));
  });

  it("debriefs Rheinland careers without treating AI-only RAF support as a roster", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Rheinland AAR Test", datasetId: "base", mapId: "rheinland",
      startDate: "1944-12-15", playerName: "T. Pilot", squadronId: "us_352fg", seed: 31
    });
    const draft = generateMission(db, world, id, {});
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const fileBase = "FCG_Rheinland_AAR_Test_T001";
    const set = parseLogText(
      syntheticLog(player.pilotName, player.marking, `Multiplayer/${fileBase}.msnbin`, {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
        wmMask: payload.wmMask
      }),
      "rheinland-aar",
      ["rheinland-aar.txt"]
    )!;
    db.run("UPDATE missions SET status='exported', file_base=? WHERE id=?", [fileBase, draft.id]);
    db.run("UPDATE campaigns SET current_date=? WHERE id=?", ["2026-07-28", id]);
    db.run(
      `INSERT INTO replacements (
         id, campaign_id, kind, squadron_id, stage, eta_date, created_date
       ) VALUES (?,?,?,?,?,?,?)`,
      ["legacy-raf-pilot", id, "pilot", "raf_180sq", "depot", draft.date, draft.date]
    );

    const outcome = importAar(db, world, id, draft.id, [set], [], ".");
    const camp = getCampaign(db, id);

    expect(outcome.turn.date).toBe(addDays(draft.date, 1));
    expect(camp.currentDate).toBe(addDays(draft.date, 1));
    expect(camp.turn).toBe(1);
    expect(db.get("SELECT status FROM missions WHERE id=?", [draft.id])?.status).toBe("resolved");
    expect(db.all(
      "SELECT * FROM replacements WHERE campaign_id=? AND squadron_id='raf_180sq'",
      [id]
    )).toEqual([]);
  });

  it("rolls back the complete debrief when turn resolution fails", async () => {
    const brokenWorld = new World(structuredClone(loadDatasetPack(PACK_DIR)));
    const db = await Db.open(null);
    const id = createCampaign(db, brokenWorld, {
      name: "Atomic AAR Test", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 32
    });
    const draft = generateMission(db, brokenWorld, id, {});
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const type = brokenWorld.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const fileBase = "FCG_Atomic_AAR_Test_T001";
    const set = parseLogText(
      syntheticLog(player.pilotName, player.marking, `Multiplayer/${fileBase}.msnbin`, {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
        wmMask: payload.wmMask
      }),
      "atomic-aar",
      ["atomic-aar.txt"]
    )!;
    db.run("UPDATE missions SET status='exported', file_base=? WHERE id=?", [fileBase, draft.id]);
    const beforePilot = db.get("SELECT sorties FROM pilots WHERE id=?", [player.pilotId])!;
    const beforeHistory = Number(db.get(
      "SELECT COUNT(*) AS n FROM pilot_history WHERE campaign_id=?",
      [id]
    )?.n ?? 0);
    (brokenWorld.squadron("vvs_237iap") as { service: string }).service =
      "missing-rank-table";

    expect(() => importAar(db, brokenWorld, id, draft.id, [set], [], "."))
      .toThrow(/No rank table/);

    expect(db.get("SELECT status, result_json FROM missions WHERE id=?", [draft.id]))
      .toMatchObject({ status: "exported", result_json: null });
    expect(db.all("SELECT * FROM imported_logs WHERE campaign_id=?", [id])).toEqual([]);
    expect(db.get("SELECT sorties FROM pilots WHERE id=?", [player.pilotId])?.sorties)
      .toBe(beforePilot.sorties);
    expect(Number(db.get(
      "SELECT COUNT(*) AS n FROM pilot_history WHERE campaign_id=?",
      [id]
    )?.n ?? 0)).toBe(beforeHistory);
    expect(getCampaign(db, id).turn).toBe(0);
    const diagnostic = db.get(
      "SELECT * FROM aar_import_attempts WHERE campaign_id=? AND mission_id=?",
      [id, draft.id]
    )!;
    const phases = JSON.parse(String(diagnostic.phases_json)) as Array<{
      phase: string;
      status: string;
      error?: { message: string };
    }>;
    expect(diagnostic.status).toBe("failed");
    expect(diagnostic.failed_phase).toBe("resolve_turn");
    expect(JSON.parse(String(diagnostic.error_json)).message).toMatch(/No rank table/);
    expect(phases.find((phase) => phase.phase === "resolve_turn")).toMatchObject({
      status: "failed",
      error: { message: expect.stringMatching(/No rank table/) }
    });
    expect(phases.find((phase) => phase.phase === "persist_results")?.status)
      .toBe("rolled_back");
  });

  it("adjudicates log-verified claims far more favorably than overclaims", () => {
    let verifiedConfirms = 0;
    let overConfirms = 0;
    const TRIALS = 100;
    for (let seed = 0; seed < TRIALS; seed++) {
      const v = adjudicateClaims(
        [{ pilotId: "p1", kind: "air", target: "Bf 109 F-4", logVerified: true }],
        2, new Rng(seed)
      );
      if (v[0].status === "confirmed") verifiedConfirms++;

      const o = adjudicateClaims(
        Array.from({ length: 4 }, () => ({ pilotId: "p1", kind: "air" as const, target: "Bf 109", logVerified: false })),
        0, new Rng(seed)
      );
      overConfirms += o.filter((c) => c.status === "confirmed").length;
    }
    // Verified + witnessed claims confirm ~95% of the time.
    expect(verifiedConfirms).toBeGreaterThan(85);
    // A burst of four uncorroborated claims averages well under one confirmation each
    // (expected rate ≈ (0.45 + 0.15 + 0.03 + 0.03) / 4 ≈ 0.17).
    expect(overConfirms / (TRIALS * 4)).toBeLessThan(0.3);
    expect(overConfirms / TRIALS).toBeLessThan(1.2);
  });

  it("keeps a committed debrief successful when diagnostic persistence fails", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Best Effort Diagnostics", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 29
    });
    const draft = generateMission(db, world, id);
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const fileBase = "FCG_Best_Effort_Diagnostics_T000";
    const set = parseLogText(
      syntheticLog(player.pilotName, player.marking, `Multiplayer/${fileBase}.msnbin`, {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
        wmMask: payload.wmMask
      }),
      "best-effort-diagnostics",
      ["best-effort-diagnostics.txt"]
    )!;
    db.run("UPDATE missions SET status='exported', file_base=? WHERE id=?", [fileBase, draft.id]);
    db.run("DROP TABLE aar_import_attempts");

    const outcome = importAar(db, world, id, draft.id, [set], [], ".");

    expect(outcome.diagnosticId).toMatch(/^aar_/);
    expect(db.get("SELECT status FROM missions WHERE id=?", [draft.id])?.status).toBe("resolved");
    expect(getCampaign(db, id).turn).toBe(1);
  });

  it("classifies unmatched crew with structured reasons and accepts legacy name separators", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Crew Match Debug", datasetId: "base", mapId: "stalingrad",
      startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed: 26
    });
    const draft = generateMission(db, world, id, {});
    const player = draft.plan.crew.find((crew) => crew.isPlayerSeat)!;
    const wingmen = draft.plan.crew.filter((crew) => !crew.isPlayerSeat);
    expect(wingmen.length).toBeGreaterThan(1);
    const type = world.aircraftType(player.aircraftTypeId ?? draft.plan.aircraftTypeId);
    const payload = type.payloads.find((candidate) => candidate.id === player.payloadId)!;
    const markings = new Set(draft.plan.crew.map((crew) => crew.marking));
    const wrongMark = ["99", "88", "77"].find((mark) => !markings.has(mark))!;
    const mismatched = wingmen[0];
    const lines = syntheticLog(
      player.pilotName, player.marking, "Multiplayer/FCG_Crew_Match_T000.msnbin",
      {
        aircraftType: type.name,
        payloadId: payload.id,
        fuel: draft.plan.fieldService?.startingFuelFraction ?? 0.75,
        wmMask: payload.wmMask
      }
    )
      // The player flew under a legacy "<pilot> — <marking>" plane name.
      .replaceAll(
        crewPlaneName(player.pilotName, player.marking),
        `${player.pilotName} — ${player.marking}`
      )
      .split("\n");
    const missionEnd = lines.pop()!;
    lines.push(
      `T:3 AType:12 ID:600 TYPE:${type.name} COUNTRY:101 NAME:${crewPlaneName(mismatched.pilotName, wrongMark)} PID:-1 POS(120200.0,80.0,280200.0)`,
      missionEnd
    );
    const set = parseLogText(lines.join("\n"), "crew-match", ["crew-match.txt"])!;

    const aar = buildAar(world, draft.plan, set, "stalingrad", draft.date);
    const playerOutcome = aar.crew.find((crew) => crew.pilotId === player.pilotId)!;
    expect(playerOutcome.tookOff).toBe(true);
    expect(playerOutcome.airKills).toHaveLength(1);

    const diagnostics = aar.crewMatchDiagnostics!;
    const mismatchDiag = diagnostics.find((diag) => diag.pilotId === mismatched.pilotId)!;
    expect(mismatchDiag.reason).toBe("marking_mismatch");
    expect(mismatchDiag.detail).toContain(wrongMark);
    for (const absent of wingmen.slice(1)) {
      expect(diagnostics.find((diag) => diag.pilotId === absent.pilotId)?.reason).toBe("absent");
    }
    // Warn-only: unmatched seats never gain invented takeoff or kill credit.
    for (const diag of diagnostics) {
      const outcome = aar.crew.find((crew) => crew.pilotId === diag.pilotId)!;
      expect(outcome.tookOff).toBe(false);
      expect(outcome.airKills).toEqual([]);
      expect(outcome.groundKills).toEqual([]);
    }
    expect(aar.unmatchedNote).toContain("no takeoff credit");
    expect(aar.unmatchedNote).toContain("marking differs");
  });
});
