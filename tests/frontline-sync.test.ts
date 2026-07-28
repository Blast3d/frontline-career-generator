import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { shiftedCampaignFront } from "../src/core/campaign/frontline.js";
import { getCampaign } from "../src/core/campaign/state.js";
import {
  currentDraft,
  generateMission,
  passTime,
  refreshDraftPlan
} from "../src/core/mission/service.js";
import { buildMissionFile } from "../src/core/mission/export/missionfile.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

function campaign(db: Db, world: World, seed: number, startDate = "1942-11-18"): string {
  return createCampaign(db, world, {
    name: "Moving Front Test",
    datasetId: "base",
    mapId: "stalingrad",
    startDate,
    playerName: "T. Pilot",
    squadronId: "vvs_237iap",
    seed
  });
}

function missionNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(3);
}

describe("campaign front synchronization", () => {
  let world: World;
  beforeAll(() => {
    world = new World(loadDatasetPack(PACK_DIR));
  });

  it("moves the live front after passing a day and exports it in the next mission", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 901);
    const beforeCamp = getCampaign(db, id);
    const before = shiftedCampaignFront(
      world,
      beforeCamp.mapId,
      beforeCamp.currentDate,
      beforeCamp.frontShiftM
    );

    passTime(db, world, id);

    const afterCamp = getCampaign(db, id);
    const after = shiftedCampaignFront(
      world,
      afterCamp.mapId,
      afterCamp.currentDate,
      afterCamp.frontShiftM
    );
    expect(afterCamp.turn).toBe(beforeCamp.turn + 1);
    expect(afterCamp.currentDate).not.toBe(beforeCamp.currentDate);
    expect(after).not.toEqual(before);

    const draft = generateMission(db, world, id);
    expect(draft.plan.frontLine).toEqual(after);

    const built = buildMissionFile(
      world,
      draft.plan,
      afterCamp.mapId,
      draft.templateName,
      draft.briefing
    );
    const map = world.map(afterCamp.mapId);
    const friendlyDepthSign = -map.axisDepthSignZ;
    expect(built.missionText).toContain(
      `ZPos = ${missionNumber(after[0].z + friendlyDepthSign * 2500)};`
    );
    expect(built.missionText).toContain(
      `ZPos = ${missionNumber(after[0].z - friendlyDepthSign * 2500)};`
    );
  });

  it("resynchronizes a retained export without making it ineligible for debrief", async () => {
    const db = await Db.open(null);
    const id = campaign(db, world, 902, "1942-11-05");
    const draft = generateMission(db, world, id);
    const oldFront = draft.plan.frontLine;
    db.run(
      "UPDATE missions SET status='exported', file_base=? WHERE id=?",
      ["FCG_Retained_Export_T001", draft.id]
    );
    db.run(
      "UPDATE campaigns SET current_date=?, front_shift_m=front_shift_m+? WHERE id=?",
      ["1942-11-06", 4321, id]
    );

    const synced = refreshDraftPlan(db, world, id, draft.id);
    const camp = getCampaign(db, id);
    const expected = shiftedCampaignFront(
      world,
      camp.mapId,
      camp.currentDate,
      camp.frontShiftM
    );
    expect(synced.status).toBe("exported");
    expect(synced.plan.frontLine).toEqual(expected);
    expect(synced.plan.frontLine).not.toEqual(oldFront);
    expect(currentDraft(db, id)?.plan.frontLine).toEqual(expected);
  });
});
