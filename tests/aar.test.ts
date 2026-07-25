import { describe, it, expect, beforeAll } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { generateMission } from "../src/core/mission/service.js";
import { parseLogText } from "../src/core/logs/parse.js";
import { buildAar } from "../src/core/logs/aar.js";
import { adjudicateClaims } from "../src/core/claims/claims.js";
import { Rng } from "../src/core/util/rng.js";
import type { LogSet } from "../src/core/logs/parse.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

/** Build a synthetic missionReport log for the generated plan: the player takes off,
 *  shoots down one enemy plane, destroys a truck, and lands. */
function syntheticLog(playerName: string, marking: string, missionFile: string): string {
  const player = `${playerName} — ${marking}`;
  return [
    `T:0 AType:15 VER:17`,
    `T:0 AType:0 GDate:1942.11.5 GTime:11:0:0 MFile:${missionFile} MID: GType:2 CNTRS:0:0,101:101,201:201 SETTS:1111 MODS:0 PRESET:0 AQMID:0 ROUNDS: 1 POINTS: 100`,
    `T:1 AType:12 ID:100 TYPE:LaGG-3 ser.29 COUNTRY:101 NAME:${player} PID:-1 POS(120000.0,80.0,280000.0)`,
    `T:1 AType:12 ID:101 TYPE:BotPilot_LaGG3 COUNTRY:101 NAME:BotPilot PID:100 POS(120000.0,80.0,280000.0)`,
    `T:2 AType:10 PLID:100 PID:101 BUL:600 SH:0 BOMB:0 RCT:0 (120000.0,80.0,280000.0) IDS:00000000-0000-0000-0000-000000000000 LOGIN:00000000-0000-0000-0000-000000000000 NAME:Player TYPE:LaGG-3 ser.29 COUNTRY:101 FORM:0 FIELD:0 INAIR:1 PARENT:-1 ISPL:1 ISTSTART:1 PAYLOAD:0 FUEL:0.700 SKIN: WM:1`,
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
    const missionFile = `Multiplayer/FCG_AAR_Test_T000.msnbin`;
    const text = syntheticLog(player.pilotName, player.marking, missionFile);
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
});
