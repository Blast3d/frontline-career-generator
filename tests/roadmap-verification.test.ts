import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createCampaign } from "../src/core/campaign/create.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { validatePlan } from "../src/core/mission/export/validate.js";
import {
  generateMission,
  previewMissionText
} from "../src/core/mission/service.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");
const OWNED_PACKS = ["BOS", "BOBP", "BON"];

interface RepresentativeCase {
  theater: "stalingrad" | "rheinland";
  date: string;
  squadronId: string;
  templateId: string;
}

const REPRESENTATIVE_CASES: RepresentativeCase[] = [
  ...["t_patrol", "t_intercept", "t_scramble", "t_low_cap", "t_escort", "t_sector_sweep"]
    .map((templateId): RepresentativeCase => ({
      theater: "stalingrad",
      date: "1942-11-05",
      squadronId: "vvs_237iap",
      templateId
    })),
  ...["t_ground_attack", "t_ground_hunt", "t_artillery", "t_convoy"]
    .map((templateId): RepresentativeCase => ({
      theater: "stalingrad",
      date: "1942-11-05",
      squadronId: "vvs_688shap",
      templateId
    })),
  ...["t_bomber_raid", "t_recon", "t_airfield", "t_bridge"]
    .map((templateId): RepresentativeCase => ({
      theater: "stalingrad",
      date: "1942-11-05",
      squadronId: "vvs_150bap",
      templateId
    })),
  ...["t_patrol", "t_intercept", "t_scramble", "t_low_cap", "t_escort", "t_sector_sweep"]
    .map((templateId): RepresentativeCase => ({
      theater: "rheinland",
      date: "1944-12-15",
      squadronId: "us_352fg",
      templateId
    })),
  ...["t_ground_attack", "t_ground_hunt", "t_artillery", "t_convoy"]
    .map((templateId): RepresentativeCase => ({
      theater: "rheinland",
      date: "1944-12-15",
      squadronId: "us_404fg",
      templateId
    })),
  ...["t_bomber_raid", "t_airfield", "t_bridge", "t_night_harassment"]
    .map((templateId): RepresentativeCase => ({
      theater: "rheinland",
      date: "1944-12-15",
      squadronId: "lw_kg66_i",
      templateId
    }))
];

describe("attached roadmap representative mission verification", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  for (const [index, missionCase] of REPRESENTATIVE_CASES.entries()) {
    it(`${missionCase.theater} ${missionCase.templateId} generates, validates, and exports mission text`, async () => {
      const db = await Db.open(null);
      const campaignId = createCampaign(db, world, {
        name: `Roadmap ${missionCase.theater} ${missionCase.templateId}`,
        datasetId: "base",
        mapId: missionCase.theater,
        startDate: missionCase.date,
        playerName: "Verification Pilot",
        squadronId: missionCase.squadronId,
        seed: 1200 + index
      });
      db.run(
        `UPDATE pilots
         SET career_points=220, sorties=45, victories=12, mission_successes=15
         WHERE campaign_id=? AND is_player=1`,
        [campaignId]
      );
      const draft = generateMission(db, world, campaignId, {
        forceTemplateId: missionCase.templateId,
        ownedPacks: OWNED_PACKS
      });
      const errors = validatePlan(
        world,
        draft.plan,
        missionCase.theater,
        OWNED_PACKS
      ).filter((issue) => issue.level === "error");
      const missionText = previewMissionText(world, draft, missionCase.theater);

      expect(errors).toEqual([]);
      expect(missionText.length).toBeGreaterThan(5_000);
      expect(missionText).toContain("Mission");
    });
  }
});
