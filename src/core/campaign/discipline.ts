import type { Db } from "../db/database.js";
import type { World } from "../data/loader.js";
import type { Side } from "../data/types.js";
import type { LoadoutIntegrityCheck } from "../logs/aar.js";
import type { MissionScoreReport, ResourceDelta } from "./logistics.js";
import { addDays } from "../util/dates.js";
import { newId } from "../util/id.js";
import type { Rng } from "../util/rng.js";
import { appendPilotHistory } from "./history.js";

export interface DisciplineReport {
  pilotId: string;
  pilotName: string;
  strikeNumber: number;
  outcome: "suspended" | "dismissed" | "recorded_after_casualty";
  rankBefore: string;
  rankAfter: string;
  commandLost: boolean;
  careerPointsLost: number;
  suspensionUntil: string | null;
  summary: string;
}

const zeroDelta = (): ResourceDelta => ({
  supply: 0,
  fuel: 0,
  munitions: 0,
  momentum: 0
});

export function disciplinaryMissionScore(
  original: MissionScoreReport,
  side: Side,
  checks: LoadoutIntegrityCheck[]
): MissionScoreReport {
  const violationCount = checks.reduce((sum, check) => sum + check.violations.length, 0);
  const severity = Math.max(1, checks.length + violationCount - 1);
  const impacts = {
    allied: zeroDelta(),
    axis: zeroDelta()
  };
  impacts[side] = {
    supply: -Math.min(0.10, 0.02 + severity * 0.008),
    fuel: -Math.min(0.08, 0.012 + severity * 0.006),
    munitions: -Math.min(0.16, 0.04 + severity * 0.015),
    momentum: -Math.min(0.25, 0.10 + severity * 0.025)
  };
  const score = -Math.min(100, 55 + severity * 8);
  return {
    ...original,
    rawScore: score,
    score,
    grade: "Disaster",
    objectiveSucceeded: false,
    breakdown: [{
      key: "unauthorized-configuration",
      label: "Unauthorized aircraft configuration",
      points: score,
      detail:
        `${checks.length} player aircraft failed exported configuration verification; ` +
        `the flight's operational result and each offending pilot's mission and claim credit were voided.`
    }],
    impacts,
    squadronMoraleDelta: -Math.min(0.25, 0.12 + severity * 0.02),
    summary: [
      "The flight's operational result was referred for disciplinary action. Offending pilots lost mission, success, lead, and claim credit; non-offending crew records remain.",
      `${side === "allied" ? "Allied" : "Axis"} local stores and logistics priority were reduced for unauthorized expenditure.`
    ]
  };
}

export function applyLoadoutDiscipline(
  db: Db,
  world: World,
  campaignId: string,
  missionId: string,
  squadronId: string,
  date: string,
  check: LoadoutIntegrityCheck,
  rng: Rng
): DisciplineReport {
  const pilot = db.get(
    "SELECT * FROM pilots WHERE id=? AND campaign_id=? AND squadron_id=?",
    [check.pilotId, campaignId, squadronId]
  );
  if (!pilot) throw new Error(`Cannot apply discipline: pilot ${check.pilotId} was not found.`);

  const squadron = world.squadron(squadronId);
  const ranks = world.ranksFor(squadron.service).ranks;
  const currentRankIndex = Math.max(0, ranks.findIndex((rank) => rank.id === String(pilot.rank_id)));
  const strikeNumber = Number(pilot.integrity_strikes ?? 0) + 1;
  const demotionSteps = strikeNumber >= 2 ? currentRankIndex : 1;
  const nextRankIndex = Math.max(0, currentRankIndex - demotionSteps);
  const rankBefore = ranks[currentRankIndex]?.name ?? String(pilot.rank_id);
  const rankAfter = ranks[nextRankIndex]?.name ?? ranks[0].name;
  const careerPointsLost = Math.min(
    Number(pilot.career_points ?? 0),
    30 + strikeNumber * 20 + check.violations.length * 5
  );
  const currentStatus = String(pilot.status);
  const canDisciplineStatus = currentStatus === "active";
  const dismissalChance = Math.min(
    0.90,
    0.42 + Math.max(0, check.violations.length - 1) * 0.12
  );
  const dismissed = canDisciplineStatus && (
    strikeNumber >= 3 ||
    (strikeNumber >= 2 && rng.chance(dismissalChance))
  );
  const suspensionDays = strikeNumber >= 2 ? 30 : 14;
  const suspensionUntil = canDisciplineStatus && !dismissed
    ? addDays(date, suspensionDays)
    : null;
  const outcome: DisciplineReport["outcome"] = !canDisciplineStatus
    ? "recorded_after_casualty"
    : dismissed
      ? "dismissed"
      : "suspended";

  db.run(
    `UPDATE pilots
     SET integrity_strikes=?,
         rank_id=?,
         flight_position='wingman',
         career_points=MAX(0, career_points-?),
         morale=MAX(0.05, morale-?),
         status=CASE
           WHEN status!='active' THEN status
           WHEN ?=1 THEN 'transferred'
           ELSE 'leave'
         END,
         wound_until=CASE
           WHEN status!='active' OR ?=1 THEN NULL
           ELSE ?
         END
     WHERE id=?`,
    [
      strikeNumber,
      ranks[nextRankIndex].id,
      careerPointsLost,
      Math.min(0.45, 0.16 + strikeNumber * 0.07),
      dismissed ? 1 : 0,
      dismissed ? 1 : 0,
      suspensionUntil,
      check.pilotId
    ]
  );

  const penalties: string[] = [];
  if (rankAfter !== rankBefore) penalties.push(`reduced to ${rankAfter}`);
  if (String(pilot.flight_position) !== "wingman") penalties.push("stripped of command");
  if (outcome === "dismissed") {
    penalties.push("dismissed from the squadron after a repeated configuration violation");
  } else if (outcome === "suspended") {
    penalties.push(`suspended from flying until ${suspensionUntil}`);
  }
  const summary = outcome === "recorded_after_casualty"
    ? `${check.pilotName}'s configuration violation was entered on the record after the combat casualty outcome took precedence.`
    : `${check.pilotName} was ${penalties.join(", and ")}.`;
  const report: DisciplineReport = {
    pilotId: check.pilotId,
    pilotName: check.pilotName,
    strikeNumber,
    outcome,
    rankBefore,
    rankAfter,
    commandLost: String(pilot.flight_position) !== "wingman",
    careerPointsLost,
    suspensionUntil,
    summary
  };

  db.run(
    `INSERT INTO discipline_records (
       id, campaign_id, mission_id, pilot_id, date, strike_number, outcome,
       details_json, penalties_json
     )
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [
      newId("dsc"),
      campaignId,
      missionId,
      check.pilotId,
      date,
      strikeNumber,
      outcome,
      JSON.stringify(check),
      JSON.stringify(report)
    ]
  );
  const missionTurn = Number(
    db.get("SELECT turn FROM missions WHERE id=? AND campaign_id=?", [missionId, campaignId])?.turn ?? 0
  );
  appendPilotHistory(db, {
    campaignId,
    pilotId: check.pilotId,
    squadronId,
    missionId,
    date,
    turn: missionTurn,
    kind: "discipline",
    source: "flown",
    summary,
    details: {
      strikeNumber,
      outcome,
      rankBefore,
      rankAfter,
      commandLost: report.commandLost,
      careerPointsLost,
      suspensionUntil
    }
  });
  if (report.commandLost) {
    appendPilotHistory(db, {
      campaignId,
      pilotId: check.pilotId,
      squadronId,
      missionId,
      date,
      turn: missionTurn,
      kind: "appointment",
      source: "flown",
      summary: "Removed from command and reassigned as wingman.",
      details: {
        fromPosition: String(pilot.flight_position),
        toPosition: "wingman",
        reason: "discipline"
      }
    });
  }
  return report;
}
