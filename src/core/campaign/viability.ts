import type { World } from "../data/loader.js";
import type { Db } from "../db/database.js";
import { addDays, cmpIso } from "../util/dates.js";
import { newId } from "../util/id.js";

const DEFAULT_CONVERSION_DAYS = 7;

export type SquadronViabilityState =
  | "operational"
  | "converting"
  | "personnel_shortage"
  | "airframe_shortage"
  | "grounded";

export interface SquadronConversionState {
  id: string;
  effectiveDate: string;
  expectedEndDate: string;
  completedDate: string | null;
  fromTypeIds: string[];
  toTypeIds: string[];
  status: "active" | "completed";
}

export interface SquadronOperationalViability {
  squadronId: string;
  date: string;
  activePersonnel: number;
  readyAirframes: number;
  authorizedTypeIds: string[];
  sortieCapacity: number;
  viable: boolean;
  state: SquadronViabilityState;
  tempoFactor: number;
  conversion: SquadronConversionState | null;
  reasons: string[];
}

function sortedTypeIds(world: World, squadronId: string, date: string): string[] {
  const squadron = world.squadron(squadronId);
  return [...new Set(
    world.squadronAircraftAllocations(squadron, date).map((entry) => entry.typeId)
  )].sort();
}

function allocationSignature(world: World, squadronId: string, date: string): string {
  const squadron = world.squadron(squadronId);
  return world.squadronAircraftAllocations(squadron, date)
    .map((entry) => `${entry.typeId}:${entry.share}:${entry.meritRequired}`)
    .sort()
    .join("|");
}

function mapConversion(row: Record<string, unknown>): SquadronConversionState {
  return {
    id: String(row.id),
    effectiveDate: String(row.effective_date),
    expectedEndDate: String(row.expected_end_date),
    completedDate: row.completed_date ? String(row.completed_date) : null,
    fromTypeIds: JSON.parse(String(row.from_types_json || "[]")) as string[],
    toTypeIds: JSON.parse(String(row.to_types_json || "[]")) as string[],
    status: String(row.status) === "completed" ? "completed" : "active"
  };
}

export function activeSquadronConversion(
  db: Db,
  campaignId: string,
  squadronId: string
): SquadronConversionState | null {
  const row = db.get(
    `SELECT * FROM squadron_conversions
     WHERE campaign_id=? AND squadron_id=? AND status='active'
     ORDER BY effective_date DESC LIMIT 1`,
    [campaignId, squadronId]
  );
  return row ? mapConversion(row) : null;
}

function recoveryThreshold(establishment: number): number {
  return Math.max(2, Math.ceil(establishment * 0.5));
}

function currentReadyCount(
  db: Db,
  campaignId: string,
  squadronId: string,
  typeIds: readonly string[]
): number {
  if (!typeIds.length) return 0;
  const placeholders = typeIds.map(() => "?").join(",");
  return Number(db.get(
    `SELECT COUNT(*) AS n FROM aircraft
     WHERE campaign_id=? AND squadron_id=? AND status='ready'
       AND type_id IN (${placeholders})`,
    [campaignId, squadronId, ...typeIds]
  )?.n ?? 0);
}

function completeRecoveredConversion(
  db: Db,
  world: World,
  campaignId: string,
  squadronId: string,
  date: string
): void {
  const conversion = activeSquadronConversion(db, campaignId, squadronId);
  if (!conversion || cmpIso(date, conversion.expectedEndDate) < 0) return;
  const squadron = world.squadron(squadronId);
  const ready = currentReadyCount(
    db,
    campaignId,
    squadronId,
    conversion.toTypeIds
  );
  if (ready < recoveryThreshold(squadron.establishment)) return;
  db.run(
    `UPDATE squadron_conversions
     SET status='completed', completed_date=?
     WHERE id=? AND status='active'`,
    [date, conversion.id]
  );
}

export function synchronizeSquadronConversions(
  db: Db,
  world: World,
  campaignId: string,
  mapId: string,
  previousDate: string,
  date: string,
  turn: number
): void {
  for (
    let effectiveDate = addDays(previousDate, 1);
    cmpIso(effectiveDate, date) <= 0;
    effectiveDate = addDays(effectiveDate, 1)
  ) {
    const priorDate = addDays(effectiveDate, -1);
    for (const squadron of world.squadronsOnMap(mapId)) {
      if (!squadron.playerSelectable) continue;
      const fromTypeIds = sortedTypeIds(world, squadron.id, priorDate);
      const toTypeIds = sortedTypeIds(world, squadron.id, effectiveDate);
      if (
        allocationSignature(world, squadron.id, priorDate) ===
        allocationSignature(world, squadron.id, effectiveDate)
      ) continue;
      const existing = db.get(
        `SELECT id FROM squadron_conversions
         WHERE campaign_id=? AND squadron_id=? AND effective_date=?`,
        [campaignId, squadron.id, effectiveDate]
      );
      if (existing) continue;

      db.run(
        `UPDATE squadron_conversions
         SET status='completed', completed_date=COALESCE(completed_date, ?)
         WHERE campaign_id=? AND squadron_id=? AND status='active'`,
        [priorDate, campaignId, squadron.id]
      );
      db.run(
        `INSERT OR IGNORE INTO squadron_conversions (
           id, campaign_id, squadron_id, effective_date, expected_end_date,
           from_types_json, to_types_json, status
         ) VALUES (?,?,?,?,?,?,?,'active')`,
        [
          newId("cnv"),
          campaignId,
          squadron.id,
          effectiveDate,
          addDays(effectiveDate, DEFAULT_CONVERSION_DAYS - 1),
          JSON.stringify(fromTypeIds),
          JSON.stringify(toTypeIds)
        ]
      );

      if (toTypeIds.length) {
        const placeholders = toTypeIds.map(() => "?").join(",");
        db.run(
          `UPDATE aircraft SET status='withdrawn'
           WHERE campaign_id=? AND squadron_id=?
             AND status IN ('ready','damaged','repair')
             AND type_id NOT IN (${placeholders})`,
          [campaignId, squadron.id, ...toTypeIds]
        );
      }
      db.run(
        `INSERT INTO events (id, campaign_id, turn, date, kind, title, body)
         VALUES (?,?,?,?,?,?,?)`,
        [
          newId("evt"),
          campaignId,
          turn,
          effectiveDate,
          "supply",
          `${squadron.code} begins aircraft conversion`,
          `${squadron.name} is converting from ${fromTypeIds.join(", ") || "its previous equipment"} ` +
            `to ${toTypeIds.join(", ")}. Flying tempo will remain reduced until enough replacement airframes arrive through the normal depot pipeline.`
        ]
      );
    }
  }

  for (const squadron of world.squadronsOnMap(mapId)) {
    if (squadron.playerSelectable) {
      completeRecoveredConversion(db, world, campaignId, squadron.id, date);
    }
  }
}

export function squadronOperationalViability(
  db: Db,
  world: World,
  campaignId: string,
  squadronId: string,
  date: string,
  options: {
    unavailablePilotIds?: ReadonlySet<string>;
    unavailableAircraftIds?: ReadonlySet<string>;
  } = {}
): SquadronOperationalViability {
  const squadron = world.squadron(squadronId);
  const authorizedTypeIds = sortedTypeIds(world, squadronId, date);
  const authorizedTypes = new Set(authorizedTypeIds);
  const unavailablePilots = options.unavailablePilotIds ?? new Set<string>();
  const unavailableAircraft = options.unavailableAircraftIds ?? new Set<string>();
  const activePersonnel = db.all(
    `SELECT id FROM pilots
     WHERE campaign_id=? AND squadron_id=? AND status='active'`,
    [campaignId, squadronId]
  ).filter((row) => !unavailablePilots.has(String(row.id))).length;
  const readyAirframes = db.all(
    `SELECT id, type_id FROM aircraft
     WHERE campaign_id=? AND squadron_id=? AND status='ready'`,
    [campaignId, squadronId]
  ).filter((row) =>
    authorizedTypes.has(String(row.type_id)) &&
    !unavailableAircraft.has(String(row.id))
  ).length;
  const sortieCapacity = Math.min(activePersonnel, readyAirframes);
  const conversion = activeSquadronConversion(db, campaignId, squadronId);
  const personnelRatio = Math.min(1, activePersonnel / Math.max(1, squadron.establishment));
  const airframeRatio = Math.min(1, readyAirframes / Math.max(1, squadron.establishment));
  const readinessRatio = Math.min(personnelRatio, airframeRatio);
  const reasons: string[] = [];
  if (activePersonnel === 0) reasons.push("No active flight personnel are available.");
  if (readyAirframes === 0) reasons.push("No ready airframes in the current allocation are available.");
  if (conversion) {
    reasons.push(
      `Aircraft conversion remains active through at least ${conversion.expectedEndDate} and until ` +
      `${recoveryThreshold(squadron.establishment)} current airframes are ready.`
    );
  }

  let state: SquadronViabilityState = "operational";
  if (sortieCapacity === 0) state = "grounded";
  else if (conversion) state = "converting";
  else if (activePersonnel < Math.max(2, Math.ceil(squadron.establishment * 0.35))) {
    state = "personnel_shortage";
  } else if (readyAirframes < Math.max(2, Math.ceil(squadron.establishment * 0.35))) {
    state = "airframe_shortage";
  }

  const conversionFactor = conversion
    ? Math.min(0.72, 0.25 + airframeRatio * 0.47)
    : 1;
  return {
    squadronId,
    date,
    activePersonnel,
    readyAirframes,
    authorizedTypeIds,
    sortieCapacity,
    viable: sortieCapacity > 0,
    state,
    tempoFactor: Math.max(0, Math.min(1, readinessRatio * conversionFactor)),
    conversion,
    reasons
  };
}
