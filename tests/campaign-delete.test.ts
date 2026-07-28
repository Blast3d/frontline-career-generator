import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createCampaign } from "../src/core/campaign/create.js";
import { deleteCampaign, getCampaign, listCampaigns, savePrefs } from "../src/core/campaign/state.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { generateMission } from "../src/core/mission/service.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");
const CAMPAIGN_TABLES = [
  "squadron_state",
  "personas",
  "pilots",
  "aircraft",
  "replacements",
  "missions",
  "claims",
  "events",
  "journal",
  "imported_logs",
  "intel_subjects",
  "intel_recon_sorties",
  "aar_import_attempts",
  "discipline_records",
  "pilot_history",
  "squadron_conversions"
];

function createTestCampaign(db: Db, world: World, name: string, seed: number): string {
  return createCampaign(db, world, {
    name,
    datasetId: "base",
    mapId: "stalingrad",
    startDate: "1942-11-05",
    playerName: `${name} Pilot`,
    squadronId: "vvs_237iap",
    seed
  });
}

describe("career management", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("uses the selected units in newly generated orders", async () => {
    const db = await Db.open(null);
    const id = createTestCampaign(db, world, "Imperial Career", 31);
    const camp = getCampaign(db, id);
    savePrefs(db, id, { ...camp.prefs, unitSystem: "imperial" });

    const draft = generateMission(db, world, id);
    expect(draft.briefing).toContain(" ft at ");
    expect(draft.briefing).toContain(" mph");
    expect(draft.briefing).toContain(" mi");
    expect(draft.briefing).toContain("\u00b0F");
    expect(draft.rationale.some((item) => item.detail.includes(" ft"))).toBe(true);
  });

  it("deletes all data owned by one career and preserves the others", async () => {
    const db = await Db.open(null);
    const keepId = createTestCampaign(db, world, "Keep", 41);
    const deleteId = createTestCampaign(db, world, "Delete", 42);
    const draft = generateMission(db, world, deleteId);
    const pilotId = String(db.get("SELECT id FROM pilots WHERE campaign_id=? LIMIT 1", [deleteId])!.id);

    db.run(
      "INSERT INTO replacements (id, campaign_id, kind, squadron_id, stage, eta_date, created_date) VALUES (?,?,?,?,?,?,?)",
      ["replacement-delete-test", deleteId, "pilot", "vvs_237iap", "factory", "1942-11-06", "1942-11-05"]
    );
    db.run(
      "INSERT INTO claims (id, campaign_id, mission_id, pilot_id, kind, target) VALUES (?,?,?,?,?,?)",
      ["claim-delete-test", deleteId, draft.id, pilotId, "air", "test target"]
    );
    db.run(
      "INSERT INTO imported_logs (campaign_id, mission_id, file_hash, file_name) VALUES (?,?,?,?)",
      [deleteId, draft.id, "delete-test-hash", "missionReport.txt"]
    );
    db.run(
      `INSERT INTO intel_recon_sorties (
         id, campaign_id, observer_side, date, mission_id, success_chance,
         successful, returned, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        "recon-delete-test", deleteId, "allied", "1942-11-05", draft.id,
        0.65, 1, 1, "1942-11-05T12:00:00.000Z"
      ]
    );
    db.run(
      `INSERT INTO aar_import_attempts (
         id, campaign_id, mission_id, status, started_at, completed_at, duration_ms
       ) VALUES (?,?,?,?,?,?,?)`,
      [
        "aar-delete-test", deleteId, draft.id, "failed",
        "1942-11-05T12:00:00.000Z", "1942-11-05T12:00:01.000Z", 1000
      ]
    );
    db.run(
      `INSERT INTO pilot_history (
         id, campaign_id, pilot_id, squadron_id, mission_id, date, turn,
         kind, source, summary, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        "history-delete-test", deleteId, pilotId, "vvs_237iap", draft.id,
        "1942-11-05", 1, "mission_outcome", "flown", "Delete me.",
        "1942-11-05T12:00:00.000Z"
      ]
    );
    db.run(
      `INSERT INTO squadron_conversions (
         id, campaign_id, squadron_id, effective_date, expected_end_date,
         from_types_json, to_types_json
       ) VALUES (?,?,?,?,?,?,?)`,
      [
        "conversion-delete-test", deleteId, "vvs_237iap", "1942-11-05",
        "1942-11-11", "[\"lagg3s29\"]", "[\"la5s8\"]"
      ]
    );
    db.run(
      `INSERT INTO discipline_records (
         id, campaign_id, mission_id, pilot_id, date, strike_number,
         outcome, details_json, penalties_json
       ) VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        "discipline-delete-test", deleteId, draft.id, pilotId, "1942-11-05",
        1, "suspended", "{}", "{}"
      ]
    );

    deleteCampaign(db, deleteId);

    expect(() => getCampaign(db, deleteId)).toThrow("Campaign not found");
    expect(getCampaign(db, keepId).name).toBe("Keep");
    expect(listCampaigns(db).map((campaign) => campaign.id)).toEqual([keepId]);
    for (const table of CAMPAIGN_TABLES) {
      expect(Number(db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE campaign_id=?`, [deleteId])!.n)).toBe(0);
    }
    for (const table of [
      "squadron_state", "personas", "pilots", "aircraft", "events", "journal", "intel_subjects"
    ]) {
      expect(Number(db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE campaign_id=?`, [keepId])!.n)).toBeGreaterThan(0);
    }
  });
});
