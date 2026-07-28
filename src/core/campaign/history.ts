import type { Db } from "../db/database.js";
import { newId } from "../util/id.js";

export type PilotHistoryKind =
  | "victory"
  | "wound"
  | "death"
  | "promotion"
  | "award"
  | "appointment"
  | "discipline"
  | "mission_outcome";

export type PilotHistorySource =
  | "flown"
  | "simulated"
  | "career"
  | "historical";

export interface PilotHistoryRecord {
  id: string;
  pilotId: string;
  squadronId: string;
  missionId: string | null;
  date: string;
  turn: number;
  kind: PilotHistoryKind;
  source: PilotHistorySource;
  summary: string;
  details: Record<string, unknown>;
}

export interface AppendPilotHistoryInput {
  campaignId: string;
  pilotId: string;
  squadronId: string;
  missionId?: string | null;
  date: string;
  turn: number;
  kind: PilotHistoryKind;
  source: PilotHistorySource;
  summary: string;
  details?: Record<string, unknown>;
}

function parseDetails(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value || "{}")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

export function appendPilotHistory(db: Db, input: AppendPilotHistoryInput): string {
  const id = newId("ph");
  db.run(
    `INSERT INTO pilot_history (
       id, campaign_id, pilot_id, squadron_id, mission_id, date, turn,
       kind, source, summary, details_json, created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      input.campaignId,
      input.pilotId,
      input.squadronId,
      input.missionId ?? null,
      input.date,
      input.turn,
      input.kind,
      input.source,
      input.summary,
      JSON.stringify(input.details ?? {}),
      new Date().toISOString()
    ]
  );
  return id;
}

export function pilotHistoryOf(
  db: Db,
  campaignId: string,
  pilotId: string
): PilotHistoryRecord[] {
  return db.all(
    `SELECT * FROM pilot_history
     WHERE campaign_id=? AND pilot_id=?
     ORDER BY date DESC, rowid DESC`,
    [campaignId, pilotId]
  ).map((row) => ({
    id: String(row.id),
    pilotId: String(row.pilot_id),
    squadronId: String(row.squadron_id),
    missionId: row.mission_id ? String(row.mission_id) : null,
    date: String(row.date),
    turn: Number(row.turn),
    kind: String(row.kind) as PilotHistoryKind,
    source: String(row.source) as PilotHistorySource,
    summary: String(row.summary),
    details: parseDetails(row.details_json)
  }));
}
