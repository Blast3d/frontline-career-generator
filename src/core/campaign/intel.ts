import type { Db, Row } from "../db/database.js";
import type { World } from "../data/loader.js";
import type { Side, SquadronDef } from "../data/types.js";
import { dist, distToPolyline } from "../util/geo.js";
import { hashSeed, Rng } from "../util/rng.js";
import { newId } from "../util/id.js";
import { cmpIso } from "../util/dates.js";
import { rollWeather, type WeatherRoll } from "../mission/weather.js";
import { shiftedCampaignFront } from "./frontline.js";
import type { MissionPlan } from "../mission/plan.js";

export type IntelSubjectType = "squadron" | "airfield";
export type IntelRevealField = "identity" | "base" | "type" | "strength" | "aces";
export type IntelSource = "initial" | "recon" | "combat" | "signals" | "friendly" | string;

export const INTEL_DETAIL_FRESH_DAYS = 5;
export const INTEL_RELEVANCE_RADIUS_M = 30_000;

interface StoredIntelField<T> {
  value: T;
  observedDate: string;
  source: string;
  confidence: number;
}

interface StoredKnownFields {
  baseId?: StoredIntelField<string>;
  aircraftTypeId?: StoredIntelField<string>;
  strength?: StoredIntelField<number>;
  aceIds?: StoredIntelField<string[]>;
}

export interface StoredIntelSubject {
  campaignId: string;
  observerSide: Side;
  subjectType: IntelSubjectType;
  subjectId: string;
  identityKnown: boolean;
  knownFields: StoredKnownFields;
  confidence: number;
  source: string;
  discoveredDate: string | null;
  lastObservedDate: string | null;
}

export interface IntelIdentity {
  id: string;
  name: string;
  code?: string;
}

export interface IntelDetail<T> {
  value: T | null;
  known: boolean;
  stale: boolean;
  observedDate: string | null;
  source: string | null;
  confidence: number;
}

export interface IntelSubject {
  campaignId: string;
  observerSide: Side;
  subjectType: IntelSubjectType;
  subjectId: string;
  friendly: boolean;
  identity: IntelIdentity;
  position: { x: number; z: number } | null;
  base: IntelDetail<IntelIdentity>;
  aircraftType: IntelDetail<IntelIdentity>;
  strength: IntelDetail<number>;
  aces: IntelDetail<IntelIdentity[]>;
  confidence: number;
  source: string;
  discoveredDate: string | null;
  lastObservedDate: string | null;
}

export interface IntelFieldDto<T> extends IntelDetail<T> {
  display: string;
  ageDays: number | null;
}

export interface IntelSubjectDto {
  campaignId: string;
  observerSide: Side;
  subjectType: IntelSubjectType;
  subjectId: string;
  friendly: boolean;
  identity: IntelIdentity;
  position: { x: number; z: number } | null;
  base: IntelFieldDto<IntelIdentity>;
  aircraftType: IntelFieldDto<IntelIdentity>;
  strength: IntelFieldDto<number>;
  aces: IntelFieldDto<IntelIdentity[]>;
  confidence: number;
  source: string;
  discoveredDate: string | null;
  lastObservedDate: string | null;
  ageDays: number | null;
}

export interface IntelPictureDto {
  asOfDate: string;
  observerSide: Side;
  subjects: IntelSubjectDto[];
}

export interface IntelSubjectObservation {
  campaignId: string;
  observerSide: Side;
  subjectType: IntelSubjectType;
  subjectId: string;
  observedDate: string;
  source: IntelSource;
  confidence?: number;
  identityKnown?: boolean;
  fields?: {
    baseId?: string;
    aircraftTypeId?: string;
    strength?: number;
    aceIds?: string[];
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function parseKnownFields(raw: unknown): StoredKnownFields {
  try {
    const parsed = JSON.parse(String(raw || "{}")) as StoredKnownFields;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function mapStoredSubject(row: Row): StoredIntelSubject {
  return {
    campaignId: String(row.campaign_id),
    observerSide: String(row.observer_side) as Side,
    subjectType: String(row.subject_type) as IntelSubjectType,
    subjectId: String(row.subject_id),
    identityKnown: Number(row.identity_known) === 1,
    knownFields: parseKnownFields(row.known_fields_json),
    confidence: Number(row.confidence),
    source: String(row.source),
    discoveredDate: row.discovered_date ? String(row.discovered_date) : null,
    lastObservedDate: row.last_observed_date ? String(row.last_observed_date) : null
  };
}

function dayAge(observedDate: string, asOfDate: string): number {
  const observed = Date.parse(`${observedDate}T00:00:00Z`);
  const asOf = Date.parse(`${asOfDate}T00:00:00Z`);
  if (!Number.isFinite(observed) || !Number.isFinite(asOf)) return Infinity;
  return Math.max(0, Math.floor((asOf - observed) / 86_400_000));
}

function hiddenDetail<T>(): IntelDetail<T> {
  return {
    value: null,
    known: false,
    stale: false,
    observedDate: null,
    source: null,
    confidence: 0
  };
}

function projectStoredDetail<T, U>(
  field: StoredIntelField<T> | undefined,
  asOfDate: string,
  resolve: (value: T) => U,
  persistent = false
): IntelDetail<U> {
  if (!field) return hiddenDetail<U>();
  const age = dayAge(field.observedDate, asOfDate);
  const stale = !persistent && age > INTEL_DETAIL_FRESH_DAYS;
  return {
    value: stale ? null : resolve(field.value),
    known: !stale,
    stale,
    observedDate: field.observedDate,
    source: field.source,
    confidence: stale
      ? 0
      : clamp01(field.confidence * (persistent ? 1 : 1 - age / (INTEL_DETAIL_FRESH_DAYS + 1)))
  };
}

function friendlyDetail<T>(value: T, asOfDate: string): IntelDetail<T> {
  return {
    value,
    known: true,
    stale: false,
    observedDate: asOfDate,
    source: "friendly",
    confidence: 1
  };
}

function campaignContext(db: Db, campaignId: string): {
  mapId: string;
  currentDate: string;
  frontShiftM: number;
} {
  const row = db.get(
    "SELECT map_id, current_date, front_shift_m FROM campaigns WHERE id=?",
    [campaignId]
  );
  if (!row) throw new Error("Campaign not found");
  return {
    mapId: String(row.map_id),
    currentDate: String(row.current_date),
    frontShiftM: Number(row.front_shift_m)
  };
}

function currentAceIds(
  db: Db,
  world: World,
  campaignId: string,
  squadronId: string,
  date: string
): string[] {
  const persisted = db.all(
    `SELECT ace_ref FROM pilots
     WHERE campaign_id=? AND squadron_id=? AND ace_ref IS NOT NULL
       AND status NOT IN ('kia','mia','pow','transferred')
     ORDER BY ace_ref`,
    [campaignId, squadronId]
  ).map((row) => String(row.ace_ref));
  if (persisted.length) return persisted;
  return world.ds.aces
    .filter((ace) =>
      ace.squadronId === squadronId &&
      (!ace.activeFrom || ace.activeFrom <= date) &&
      (!ace.activeTo || ace.activeTo >= date)
    )
    .map((ace) => ace.id)
    .sort();
}

function currentStrength(db: Db, campaignId: string, squadronId: string, fallback: number): number {
  const row = db.get(
    `SELECT COUNT(*) AS n FROM aircraft
     WHERE campaign_id=? AND squadron_id=? AND status!='withdrawn'`,
    [campaignId, squadronId]
  );
  const count = Number(row?.n ?? 0);
  return count > 0 ? count : fallback;
}

function aceIdentity(world: World, aceId: string): IntelIdentity {
  const ace = world.ds.aces.find((candidate) => candidate.id === aceId);
  return { id: aceId, name: ace?.name ?? aceId };
}

function storedSubject(
  db: Db,
  campaignId: string,
  observerSide: Side,
  subjectType: IntelSubjectType,
  subjectId: string
): StoredIntelSubject | null {
  const row = db.get(
    `SELECT * FROM intel_subjects
     WHERE campaign_id=? AND observer_side=? AND subject_type=? AND subject_id=?`,
    [campaignId, observerSide, subjectType, subjectId]
  );
  return row ? mapStoredSubject(row) : null;
}

export function upsertIntelSubject(db: Db, observation: IntelSubjectObservation): StoredIntelSubject {
  const existing = storedSubject(
    db,
    observation.campaignId,
    observation.observerSide,
    observation.subjectType,
    observation.subjectId
  );
  const confidence = clamp01(observation.confidence ?? 1);
  const knownFields: StoredKnownFields = { ...(existing?.knownFields ?? {}) };
  const field = <T>(value: T): StoredIntelField<T> => ({
    value,
    observedDate: observation.observedDate,
    source: observation.source,
    confidence
  });

  if (observation.fields?.baseId !== undefined) {
    knownFields.baseId = field(observation.fields.baseId);
  }
  if (observation.fields?.aircraftTypeId !== undefined) {
    knownFields.aircraftTypeId = field(observation.fields.aircraftTypeId);
  }
  if (observation.fields?.strength !== undefined) {
    knownFields.strength = field(observation.fields.strength);
  }
  if (observation.fields?.aceIds !== undefined) {
    knownFields.aceIds = field([...observation.fields.aceIds]);
  }

  const identityKnown = Boolean(existing?.identityKnown || observation.identityKnown);
  const discoveredDate = existing?.discoveredDate ??
    (identityKnown ? observation.observedDate : null);
  db.run(
    `INSERT INTO intel_subjects (
       campaign_id, observer_side, subject_type, subject_id, identity_known,
       known_fields_json, confidence, source, discovered_date, last_observed_date
     ) VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(campaign_id, observer_side, subject_type, subject_id) DO UPDATE SET
       identity_known=excluded.identity_known,
       known_fields_json=excluded.known_fields_json,
       confidence=excluded.confidence,
       source=excluded.source,
       discovered_date=excluded.discovered_date,
       last_observed_date=excluded.last_observed_date`,
    [
      observation.campaignId,
      observation.observerSide,
      observation.subjectType,
      observation.subjectId,
      identityKnown ? 1 : 0,
      JSON.stringify(knownFields),
      confidence,
      observation.source,
      discoveredDate,
      observation.observedDate
    ]
  );
  return storedSubject(
    db,
    observation.campaignId,
    observation.observerSide,
    observation.subjectType,
    observation.subjectId
  )!;
}

export function revealIntelSubject(
  db: Db,
  world: World,
  campaignId: string,
  observerSide: Side,
  subjectType: IntelSubjectType,
  subjectId: string,
  observedDate: string,
  reveal: readonly IntelRevealField[] = ["identity", "base", "type", "strength", "aces"],
  source: IntelSource = "recon",
  confidence = 1
): IntelSubject {
  const fields: IntelSubjectObservation["fields"] = {};
  if (subjectType === "squadron") {
    const squadron = world.squadron(subjectId);
    if (reveal.includes("base")) fields.baseId = world.squadronAirfield(squadron, observedDate).id;
    if (reveal.includes("type")) fields.aircraftTypeId = world.squadronAircraftType(squadron, observedDate).id;
    if (reveal.includes("strength")) {
      fields.strength = currentStrength(db, campaignId, subjectId, squadron.establishment);
    }
    if (reveal.includes("aces")) {
      const available = currentAceIds(db, world, campaignId, subjectId, observedDate);
      const previouslyKnown = storedSubject(
        db,
        campaignId,
        observerSide,
        subjectType,
        subjectId
      )?.knownFields.aceIds?.value ?? [];
      const nextDiscovery = available.find((aceId) => !previouslyKnown.includes(aceId));
      fields.aceIds = nextDiscovery
        ? [...previouslyKnown, nextDiscovery]
        : [...previouslyKnown];
    }
  } else {
    world.airfield(subjectId);
  }

  upsertIntelSubject(db, {
    campaignId,
    observerSide,
    subjectType,
    subjectId,
    observedDate,
    source,
    confidence,
    identityKnown: reveal.includes("identity"),
    fields
  });
  const projected = getIntelSubject(
    db,
    world,
    campaignId,
    observerSide,
    subjectType,
    subjectId,
    observedDate
  );
  if (!projected) throw new Error("Intel subject identity is not known");
  return projected;
}

export function getIntelSubject(
  db: Db,
  world: World,
  campaignId: string,
  observerSide: Side,
  subjectType: IntelSubjectType,
  subjectId: string,
  asOfDate?: string
): IntelSubject | null {
  const context = campaignContext(db, campaignId);
  const date = asOfDate ?? context.currentDate;
  const stored = storedSubject(db, campaignId, observerSide, subjectType, subjectId);

  if (subjectType === "airfield") {
    const airfield = world.airfield(subjectId);
    if (airfield.mapId !== context.mapId) return null;
    const friendly = airfield.side === observerSide;
    if (!friendly && !stored?.identityKnown) return null;
    return {
      campaignId,
      observerSide,
      subjectType,
      subjectId,
      friendly,
      identity: { id: airfield.id, name: airfield.name },
      position: { x: airfield.x, z: airfield.z },
      base: hiddenDetail(),
      aircraftType: hiddenDetail(),
      strength: hiddenDetail(),
      aces: hiddenDetail(),
      confidence: friendly ? 1 : stored!.confidence,
      source: friendly ? "friendly" : stored!.source,
      discoveredDate: friendly ? null : stored!.discoveredDate,
      lastObservedDate: friendly ? date : stored!.lastObservedDate
    };
  }

  const squadron = world.squadron(subjectId);
  if (squadron.mapId !== context.mapId) return null;
  const friendly = squadron.side === observerSide;
  if (!friendly && !stored?.identityKnown) return null;
  const airfield = world.squadronAirfield(squadron, date);
  const aircraftType = world.squadronAircraftType(squadron, date);
  const aceIds = currentAceIds(db, world, campaignId, squadron.id, date);
  const base = friendly
    ? friendlyDetail({ id: airfield.id, name: airfield.name }, date)
    : projectStoredDetail(stored!.knownFields.baseId, date, (id) => {
      const known = world.airfield(id);
      return { id: known.id, name: known.name };
    });
  const knownPosition = base.value ? world.airfield(base.value.id) : null;

  return {
    campaignId,
    observerSide,
    subjectType,
    subjectId,
    friendly,
    identity: { id: squadron.id, name: squadron.name, code: squadron.code },
    position: knownPosition ? { x: knownPosition.x, z: knownPosition.z } : null,
    base,
    aircraftType: friendly
      ? friendlyDetail({ id: aircraftType.id, name: aircraftType.name }, date)
      : projectStoredDetail(stored!.knownFields.aircraftTypeId, date, (id) => {
        const known = world.aircraftType(id);
        return { id: known.id, name: known.name };
      }),
    strength: friendly
      ? friendlyDetail(currentStrength(db, campaignId, squadron.id, squadron.establishment), date)
      : projectStoredDetail(stored!.knownFields.strength, date, (value) => value),
    aces: friendly
      ? friendlyDetail(aceIds.map((id) => aceIdentity(world, id)), date)
      : projectStoredDetail(
        stored!.knownFields.aceIds,
        date,
        (ids) => ids.map((id) => aceIdentity(world, id)),
        true
      ),
    confidence: friendly ? 1 : stored!.confidence,
    source: friendly ? "friendly" : stored!.source,
    discoveredDate: friendly ? null : stored!.discoveredDate,
    lastObservedDate: friendly ? date : stored!.lastObservedDate
  };
}

export function listStoredIntelSubjects(
  db: Db,
  campaignId: string,
  observerSide?: Side
): StoredIntelSubject[] {
  const rows = observerSide
    ? db.all(
      `SELECT * FROM intel_subjects
       WHERE campaign_id=? AND observer_side=?
       ORDER BY subject_type, subject_id`,
      [campaignId, observerSide]
    )
    : db.all(
      `SELECT * FROM intel_subjects
       WHERE campaign_id=?
       ORDER BY observer_side, subject_type, subject_id`,
      [campaignId]
    );
  return rows.map(mapStoredSubject);
}

export function listIntelSubjects(
  db: Db,
  world: World,
  campaignId: string,
  observerSide: Side,
  asOfDate?: string
): IntelSubject[] {
  const context = campaignContext(db, campaignId);
  const date = asOfDate ?? context.currentDate;
  const keys = new Map<string, { type: IntelSubjectType; id: string }>();
  for (const squadron of world.squadronsOnMap(context.mapId)) {
    if (squadron.side === observerSide) {
      keys.set(`squadron:${squadron.id}`, { type: "squadron", id: squadron.id });
    }
  }
  for (const airfield of world.ds.airfields) {
    if (airfield.mapId === context.mapId && airfield.side === observerSide) {
      keys.set(`airfield:${airfield.id}`, { type: "airfield", id: airfield.id });
    }
  }
  for (const stored of listStoredIntelSubjects(db, campaignId, observerSide)) {
    if (stored.identityKnown) {
      keys.set(`${stored.subjectType}:${stored.subjectId}`, {
        type: stored.subjectType,
        id: stored.subjectId
      });
    }
  }
  return [...keys.values()]
    .map(({ type, id }) => getIntelSubject(db, world, campaignId, observerSide, type, id, date))
    .filter((subject): subject is IntelSubject => subject !== null)
    .sort((a, b) =>
      a.subjectType.localeCompare(b.subjectType) ||
      Number(b.friendly) - Number(a.friendly) ||
      a.subjectId.localeCompare(b.subjectId)
    );
}

function fieldDto<T>(
  detail: IntelDetail<T>,
  asOfDate: string,
  format: (value: T) => string
): IntelFieldDto<T> {
  return {
    ...detail,
    display: detail.known && detail.value !== null ? format(detail.value) : "?",
    ageDays: detail.observedDate ? dayAge(detail.observedDate, asOfDate) : null
  };
}

export function toIntelSubjectDto(subject: IntelSubject, asOfDate: string): IntelSubjectDto {
  return {
    ...subject,
    base: fieldDto(subject.base, asOfDate, (value) => value.name),
    aircraftType: fieldDto(subject.aircraftType, asOfDate, (value) => value.name),
    strength: fieldDto(subject.strength, asOfDate, (value) => String(value)),
    aces: fieldDto(
      subject.aces,
      asOfDate,
      (values) => values.length ? values.map((value) => value.name).join(", ") : "None identified"
    ),
    ageDays: subject.lastObservedDate ? dayAge(subject.lastObservedDate, asOfDate) : null
  };
}

export function getIntelPictureDto(
  db: Db,
  world: World,
  campaignId: string,
  observerSide: Side,
  asOfDate?: string
): IntelPictureDto {
  const date = asOfDate ?? campaignContext(db, campaignId).currentDate;
  return {
    asOfDate: date,
    observerSide,
    subjects: listIntelSubjects(db, world, campaignId, observerSide, date)
      .map((subject) => toIntelSubjectDto(subject, date))
  };
}

/**
 * Renderer-safe mission picture. The persisted MissionPlan remains the complete
 * simulation/export truth; this clone contains only friendly generated activity.
 */
export function projectMissionPlanForPlayer(world: World, plan: MissionPlan): MissionPlan {
  const friendlySide = world.squadron(plan.squadronId).side;
  const projected = structuredClone(plan);
  projected.enemyFlights = [];
  projected.ambientFlights = (projected.ambientFlights ?? [])
    .filter((flight) => flight.side === friendlySide);
  projected.groundObjects = projected.groundObjects
    .filter((object) => object.side === friendlySide);
  projected.airfieldPopulations = (projected.airfieldPopulations ?? [])
    .filter((field) => field.side === friendlySide);
  return projected;
}

export function initializeIntelBaseline(
  db: Db,
  world: World,
  campaignId: string,
  observerSide: Side,
  homeSquadronId: string,
  date: string,
  campaignSeed: number
): void {
  const context = campaignContext(db, campaignId);
  const homeSquadron = world.squadron(homeSquadronId);
  const home = world.squadronAirfield(homeSquadron, date);
  const front = shiftedCampaignFront(world, context.mapId, date, context.frontShiftM);
  const homeSegment = distToPolyline(home, front).seg;
  const candidates = world.squadronsOnMap(context.mapId)
    .filter((squadron) => squadron.side !== observerSide)
    .map((squadron) => {
      const field = world.squadronAirfield(squadron, date);
      const frontDistance = distToPolyline(field, front);
      return {
        squadron,
        sectorDelta: Math.abs(frontDistance.seg - homeSegment),
        distance: dist(home, field),
        frontDistance: frontDistance.d
      };
    })
    .sort((a, b) =>
      a.sectorDelta - b.sectorDelta ||
      a.frontDistance - b.frontDistance ||
      a.distance - b.distance ||
      a.squadron.id.localeCompare(b.squadron.id)
    );

  const count = Math.min(candidates.length, new Rng(
    hashSeed(campaignSeed, "intel-baseline", observerSide, homeSquadronId)
  ).int(1, 2));
  for (const candidate of candidates.slice(0, count)) {
    upsertIntelSubject(db, {
      campaignId,
      observerSide,
      subjectType: "squadron",
      subjectId: candidate.squadron.id,
      observedDate: date,
      source: "initial",
      confidence: 0.4,
      identityKnown: true
    });
  }
}

/** Seeds campaigns created before the intelligence migration on first access. */
export function ensureIntelBaseline(
  db: Db,
  world: World,
  campaignId: string
): boolean {
  if (listStoredIntelSubjects(db, campaignId).some((subject) => subject.identityKnown)) {
    return false;
  }
  const campaign = db.get(
    "SELECT seed, current_date FROM campaigns WHERE id=?",
    [campaignId]
  );
  const persona = db.get(
    `SELECT pilots.squadron_id
     FROM personas
     JOIN pilots ON pilots.id=personas.pilot_id
     WHERE personas.campaign_id=? AND personas.is_primary=1`,
    [campaignId]
  );
  if (!campaign || !persona) return false;
  const homeSquadron = world.squadron(String(persona.squadron_id));
  initializeIntelBaseline(
    db,
    world,
    campaignId,
    homeSquadron.side,
    homeSquadron.id,
    String(campaign.current_date),
    Number(campaign.seed)
  );
  return listStoredIntelSubjects(db, campaignId).some((subject) => subject.identityKnown);
}

export interface AiReconCampaignContext {
  id: string;
  mapId: string;
  seed: number;
  aiReconSuccessChance: number;
  supplyAllied: number;
  supplyAxis: number;
  fuelAllied: number;
  fuelAxis: number;
}

export interface IntelScoreOpportunity {
  newlyRevealed: number;
  staleRefreshed: number;
  exploitedFreshIntel: boolean;
}

export interface PlayerReconAarInput {
  campaignId: string;
  missionId: string;
  turn: number;
  date: string;
  observerSide: Side;
  target: { kind: string; x: number; z: number };
  cameraMission: boolean;
  objectiveSucceeded: boolean;
  returned: boolean;
  configurationValid: boolean;
}

function oppositeSide(side: Side): Side {
  return side === "allied" ? "axis" : "allied";
}

function activeSquadronAircraft(
  world: World,
  squadron: SquadronDef,
  date: string
): Array<ReturnType<World["aircraftType"]>> {
  if (!squadron.basing.some((entry) => cmpIso(entry.from, date) <= 0)) return [];
  return squadron.aircraft
    .filter((entry) =>
      cmpIso(entry.from, date) <= 0 &&
      (!entry.to || cmpIso(date, entry.to) <= 0)
    )
    .map((entry) => world.aircraftType(entry.typeId))
    .filter((type) =>
      cmpIso(type.availableFrom, date) <= 0 &&
      (!type.availableTo || cmpIso(date, type.availableTo) <= 0)
    );
}

function squadronOperationalOnDate(world: World, squadron: SquadronDef, date: string): boolean {
  return activeSquadronAircraft(world, squadron, date).length > 0;
}

export interface OperationalAiReconAsset {
  squadron: SquadronDef;
  mode: "native_camera" | "offscreen_abstract";
  cameraCapable: boolean;
  aircraftTypeIds: string[];
  note: string;
}

function reconAssetOnDate(
  world: World,
  squadron: SquadronDef,
  date: string
): OperationalAiReconAsset | null {
  const activeTypes = activeSquadronAircraft(world, squadron, date);
  if (!activeTypes.length) return null;
  const explicit = squadron.aiReconCapability;
  if (
    explicit &&
    cmpIso(explicit.from, date) <= 0 &&
    (!explicit.to || cmpIso(date, explicit.to) <= 0)
  ) {
    const cameraCapable = activeTypes.some((type) =>
      type.payloads.some((payload) => payload.kind === "camera")
    );
    if (explicit.mode === "native_camera" && !cameraCapable) return null;
    return {
      squadron,
      mode: explicit.mode,
      cameraCapable: explicit.mode === "native_camera" && cameraCapable,
      aircraftTypeIds: activeTypes.map((type) => type.id),
      note: explicit.note
    };
  }
  const nativeCameraTypes = activeTypes.filter((type) =>
    type.payloads.some((payload) => payload.kind === "camera")
  );
  if (!nativeCameraTypes.length) return null;
  return {
    squadron,
    mode: "native_camera",
    cameraCapable: true,
    aircraftTypeIds: nativeCameraTypes.map((type) => type.id),
    note: "Native camera payload available in the active aircraft allocation."
  };
}

function hasOperationalReconAssets(
  db: Db,
  campaignId: string,
  squadron: SquadronDef,
  reconTypeIds: ReadonlySet<string>
): boolean {
  const rosteredAircraft = Number(db.get(
    "SELECT COUNT(*) AS n FROM aircraft WHERE campaign_id=? AND squadron_id=?",
    [campaignId, squadron.id]
  )?.n ?? 0);
  if (rosteredAircraft === 0) return !squadron.playerSelectable;
  const ready = Number(db.get(
    `SELECT COUNT(*) AS n FROM aircraft
     WHERE campaign_id=? AND squadron_id=? AND status='ready'`,
    [campaignId, squadron.id]
  )?.n ?? 0);
  if (ready === 0) return false;
  const readyTypes = db.all(
    `SELECT DISTINCT type_id FROM aircraft
     WHERE campaign_id=? AND squadron_id=? AND status='ready'`,
    [campaignId, squadron.id]
  );
  if (!readyTypes.some((row) => reconTypeIds.has(String(row.type_id)))) return false;
  return Number(db.get(
    `SELECT COUNT(*) AS n FROM pilots
     WHERE campaign_id=? AND squadron_id=? AND status='active' AND is_player=0`,
    [campaignId, squadron.id]
  )?.n ?? 0) > 0;
}

export function operationalAiReconAssets(
  db: Db,
  world: World,
  campaignId: string,
  mapId: string,
  side: Side,
  date: string
): OperationalAiReconAsset[] {
  return world.squadronsOnMap(mapId)
    .filter((squadron) => squadron.side === side)
    .flatMap((squadron) => {
      const asset = reconAssetOnDate(world, squadron, date);
      if (!asset) return [];
      const typeIds = new Set(asset.aircraftTypeIds);
      if (!hasOperationalReconAssets(db, campaignId, squadron, typeIds)) return [];
      return [asset];
    })
    .sort((a, b) => a.squadron.id.localeCompare(b.squadron.id));
}

function observationState(
  stored: StoredIntelSubject | null,
  date: string
): "new" | "stale" | "fresh" {
  if (!stored) return "new";
  const observedDates = [
    stored.knownFields.baseId?.observedDate,
    stored.knownFields.aircraftTypeId?.observedDate,
    stored.knownFields.strength?.observedDate
  ].filter((observedDate): observedDate is string => observedDate !== undefined);
  if (!observedDates.length) return "new";
  return observedDates.every((observedDate) =>
    dayAge(observedDate, date) > INTEL_DETAIL_FRESH_DAYS
  )
    ? "stale"
    : "fresh";
}

function targetSquadrons(
  world: World,
  mapId: string,
  observerSide: Side,
  date: string
): SquadronDef[] {
  return world.squadronsOnMap(mapId)
    .filter((squadron) =>
      squadron.side === oppositeSide(observerSide) &&
      squadronOperationalOnDate(world, squadron, date)
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

function nearestReconTarget(
  world: World,
  mapId: string,
  observerSide: Side,
  date: string,
  point: { x: number; z: number }
): SquadronDef | null {
  return targetSquadrons(world, mapId, observerSide, date)
    .map((squadron) => ({
      squadron,
      distance: dist(point, world.squadronAirfield(squadron, date))
    }))
    .sort((a, b) =>
      a.distance - b.distance || a.squadron.id.localeCompare(b.squadron.id)
    )[0]?.squadron ?? null;
}

function weatherReconFactor(weather: WeatherRoll): number {
  const visibility = clamp01((weather.visibilityM - 2_000) / 10_000);
  const ceiling = clamp01((weather.ceilingM - 400) / 3_600);
  const wind = clamp01(1 - weather.windMs / 22);
  return 0.35 + visibility * 0.35 + ceiling * 0.2 + wind * 0.1;
}

export function modifiedAiReconSuccessChance(input: {
  baseChance: number;
  weather: WeatherRoll;
  supply: number;
  fuel: number;
  squadronQuality: number;
  cameraCapable: boolean;
  reconRole: boolean;
}): number {
  const resourceFactor = 0.35 + clamp01(input.supply) * 0.25 + clamp01(input.fuel) * 0.4;
  const capabilityFactor =
    0.72 +
    clamp01(input.squadronQuality) * 0.18 +
    (input.cameraCapable ? 0.08 : 0) +
    (input.reconRole ? 0.05 : 0);
  return clamp01(input.baseChance) *
    weatherReconFactor(input.weather) *
    resourceFactor *
    Math.min(1, capabilityFactor);
}

function addIntelEvent(
  db: Db,
  campaignId: string,
  turn: number,
  date: string,
  side: Side,
  subject: SquadronDef,
  refreshed: boolean
): void {
  db.run(
    `INSERT INTO events (id, campaign_id, turn, date, kind, title, body)
     VALUES (?,?,?,?,?,?,?)`,
    [
      newId("evt"),
      campaignId,
      turn,
      date,
      "intel",
      refreshed ? `${subject.code} intelligence refreshed` : `${subject.code} identified`,
      `${side === "allied" ? "Allied" : "Axis"} reconnaissance returned with ` +
        `${refreshed ? "updated coverage of" : "the first detailed report on"} ${subject.name}.`
    ]
  );
}

export function simulateDailyAiRecon(
  db: Db,
  world: World,
  campaign: AiReconCampaignContext,
  date: string,
  turn: number
): void {
  for (const side of ["allied", "axis"] as const) {
    const reconUnits = operationalAiReconAssets(
      db, world, campaign.id, campaign.mapId, side, date
    );
    const targets = targetSquadrons(world, campaign.mapId, side, date);
    if (!reconUnits.length || !targets.length) continue;

    const rng = new Rng(hashSeed(campaign.seed, "ai-recon", date, side));
    const recon = rng.pick(reconUnits);
    const rankedTargets = targets
      .map((squadron) => ({
        squadron,
        state: observationState(
          storedSubject(db, campaign.id, side, "squadron", squadron.id),
          date
        )
      }))
      .sort((a, b) =>
        ({ new: 0, stale: 1, fresh: 2 })[a.state] -
          ({ new: 0, stale: 1, fresh: 2 })[b.state] ||
        a.squadron.id.localeCompare(b.squadron.id)
      );
    const bestState = rankedTargets[0].state;
    const target = rng.pick(
      rankedTargets.filter((candidate) => candidate.state === bestState)
    ).squadron;
    const weather = rollWeather(
      world,
      campaign.mapId,
      date,
      new Rng(hashSeed(campaign.seed, "ai-recon-weather", date, side))
    );
    const supply = side === "allied" ? campaign.supplyAllied : campaign.supplyAxis;
    const fuel = side === "allied" ? campaign.fuelAllied : campaign.fuelAxis;
    const successChance = modifiedAiReconSuccessChance({
      baseChance: campaign.aiReconSuccessChance,
      weather,
      supply,
      fuel,
      squadronQuality: recon.squadron.quality,
      cameraCapable: recon.cameraCapable,
      reconRole: recon.squadron.role === "recon"
    });
    const acquired = rng.chance(successChance);
    const returnChance = clamp01(
      0.78 +
      recon.squadron.quality * 0.1 +
      clamp01(fuel) * 0.08 -
      Math.max(0, weather.windMs - 10) * 0.01
    );
    const returned = rng.chance(returnChance);
    const successful = acquired && returned;

    db.run(
      `INSERT INTO intel_recon_sorties (
         id, campaign_id, observer_side, date, recon_squadron_id, mission_id,
         target_type, target_id, success_chance, successful, returned,
         details_json, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        newId("recon"),
        campaign.id,
        side,
        date,
        recon.squadron.id,
        null,
        "squadron",
        target.id,
        successChance,
        successful ? 1 : 0,
        returned ? 1 : 0,
        JSON.stringify({
          source: "ai",
          capabilityMode: recon.mode,
          abstract: recon.mode === "offscreen_abstract",
          aircraftTypeIds: recon.aircraftTypeIds,
          capabilityNote: recon.note,
          weather: weather.entry.id,
          returnChance,
          acquired
        }),
        `${date}T00:00:00.000Z`
      ]
    );

    if (successful) {
      const prior = storedSubject(db, campaign.id, side, "squadron", target.id);
      const priorState = observationState(prior, date);
      revealIntelSubject(
        db,
        world,
        campaign.id,
        side,
        "squadron",
        target.id,
        date,
        ["identity", "base", "type", "strength", "aces"],
        "recon",
        Math.max(0.55, successChance)
      );
      addIntelEvent(db, campaign.id, turn, date, side, target, priorState !== "new");
    }
  }
}

export function freshIntelSupportsTarget(
  db: Db,
  world: World,
  campaignId: string,
  observerSide: Side,
  date: string,
  target: { x: number; z: number }
): boolean {
  return listStoredIntelSubjects(db, campaignId, observerSide).some((stored) => {
    if (stored.subjectType === "airfield") {
      if (!stored.identityKnown || !stored.lastObservedDate ||
          dayAge(stored.lastObservedDate, date) > INTEL_DETAIL_FRESH_DAYS) return false;
      const airfield = world.airfield(stored.subjectId);
      return dist(target, airfield) <= INTEL_RELEVANCE_RADIUS_M;
    }
    const base = stored.knownFields.baseId;
    if (!base || dayAge(base.observedDate, date) > INTEL_DETAIL_FRESH_DAYS) return false;
    return dist(target, world.airfield(base.value)) <= INTEL_RELEVANCE_RADIUS_M;
  });
}

interface FreshIntelCandidate {
  subjectType: IntelSubjectType;
  subjectId: string;
  observedDate: string;
  distanceM: number;
}

function freshIntelCandidatesForTarget(
  db: Db,
  world: World,
  campaignId: string,
  observerSide: Side,
  date: string,
  target: { x: number; z: number }
): FreshIntelCandidate[] {
  return listStoredIntelSubjects(db, campaignId, observerSide)
    .flatMap((stored): FreshIntelCandidate[] => {
      if (stored.subjectType === "airfield") {
        if (
          !stored.identityKnown ||
          !stored.lastObservedDate ||
          dayAge(stored.lastObservedDate, date) > INTEL_DETAIL_FRESH_DAYS
        ) return [];
        const distanceM = dist(target, world.airfield(stored.subjectId));
        return distanceM <= INTEL_RELEVANCE_RADIUS_M
          ? [{
              subjectType: stored.subjectType,
              subjectId: stored.subjectId,
              observedDate: stored.lastObservedDate,
              distanceM
            }]
          : [];
      }
      const base = stored.knownFields.baseId;
      if (!base || dayAge(base.observedDate, date) > INTEL_DETAIL_FRESH_DAYS) return [];
      const distanceM = dist(target, world.airfield(base.value));
      return distanceM <= INTEL_RELEVANCE_RADIUS_M
        ? [{
            subjectType: stored.subjectType,
            subjectId: stored.subjectId,
            observedDate: base.observedDate,
            distanceM
          }]
        : [];
    })
    .sort((a, b) =>
      a.distanceM - b.distanceM ||
      b.observedDate.localeCompare(a.observedDate) ||
      a.subjectType.localeCompare(b.subjectType) ||
      a.subjectId.localeCompare(b.subjectId)
    );
}

/**
 * Atomically reserves one relevant observation for this mission. The unique
 * observation key prevents repeated +2 exploitation awards until a later
 * observation date refreshes that subject.
 */
export function consumeFreshIntelForTarget(
  db: Db,
  world: World,
  campaignId: string,
  observerSide: Side,
  date: string,
  target: { x: number; z: number },
  missionId: string
): boolean {
  return db.transaction(() => {
    const existing = db.get(
      `SELECT mission_id FROM intel_exploitation_uses
       WHERE campaign_id=? AND mission_id=?`,
      [campaignId, missionId]
    );
    if (existing) return true;

    for (const candidate of freshIntelCandidatesForTarget(
      db, world, campaignId, observerSide, date, target
    )) {
      db.run(
        `INSERT OR IGNORE INTO intel_exploitation_uses (
           campaign_id, observer_side, subject_type, subject_id, observed_date,
           mission_id, consumed_at
         ) VALUES (?,?,?,?,?,?,?)`,
        [
          campaignId,
          observerSide,
          candidate.subjectType,
          candidate.subjectId,
          candidate.observedDate,
          missionId,
          new Date().toISOString()
        ]
      );
      if (db.get(
        `SELECT 1 AS consumed FROM intel_exploitation_uses
         WHERE campaign_id=? AND mission_id=?`,
        [campaignId, missionId]
      )) return true;
    }
    return false;
  });
}

export function recordPlayerReconAar(
  db: Db,
  world: World,
  input: PlayerReconAarInput
): IntelScoreOpportunity {
  const campaign = campaignContext(db, input.campaignId);
  const target = nearestReconTarget(
    world,
    campaign.mapId,
    input.observerSide,
    input.date,
    input.target
  );
  const successful =
    input.cameraMission &&
    input.objectiveSucceeded &&
    input.returned &&
    input.configurationValid &&
    target !== null;
  const priorState = target
    ? observationState(
      storedSubject(db, input.campaignId, input.observerSide, "squadron", target.id),
      input.date
    )
    : "fresh";

  if (input.cameraMission) {
    db.run(
      `INSERT INTO intel_recon_sorties (
         id, campaign_id, observer_side, date, recon_squadron_id, mission_id,
         target_type, target_id, success_chance, successful, returned,
         details_json, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        newId("recon"),
        input.campaignId,
        input.observerSide,
        input.date,
        null,
        input.missionId,
        target ? "squadron" : null,
        target?.id ?? null,
        input.objectiveSucceeded ? 1 : 0,
        successful ? 1 : 0,
        input.returned ? 1 : 0,
        JSON.stringify({ source: "player_log", configurationValid: input.configurationValid }),
        `${input.date}T00:00:00.000Z`
      ]
    );
  }

  if (!successful || !target) {
    return { newlyRevealed: 0, staleRefreshed: 0, exploitedFreshIntel: false };
  }

  revealIntelSubject(
    db,
    world,
    input.campaignId,
    input.observerSide,
    "squadron",
    target.id,
    input.date,
    ["identity", "base", "type", "strength", "aces"],
    "recon",
    1
  );
  addIntelEvent(
    db,
    input.campaignId,
    input.turn,
    input.date,
    input.observerSide,
    target,
    priorState !== "new"
  );
  return {
    newlyRevealed: priorState === "new" ? 1 : 0,
    staleRefreshed: priorState === "stale" ? 1 : 0,
    exploitedFreshIntel: false
  };
}

export function cleanupCampaignIntel(db: Db, campaignId: string): void {
  db.run("DELETE FROM intel_exploitation_uses WHERE campaign_id=?", [campaignId]);
  db.run("DELETE FROM intel_recon_sorties WHERE campaign_id=?", [campaignId]);
  db.run("DELETE FROM intel_subjects WHERE campaign_id=?", [campaignId]);
}
