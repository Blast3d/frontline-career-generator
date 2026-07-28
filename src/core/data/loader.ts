import fs from "node:fs";
import path from "node:path";
import { cmpIso } from "../util/dates.js";
import {
  Dataset, DatasetSchema, MapDef, Airfield, AircraftType, SquadronDef,
  WeatherTable, MissionTemplate, VehicleType, NamePool, RankTable, StrategicLocation,
  StrategicLocationKind, MissionTargetKind, TargetPreference, Side
} from "./types.js";
import type { Pt } from "../util/geo.js";

/** Each dataset pack is a folder of JSON files, one per collection:
 *  pack.json, maps.json, airfields.json, strategic_locations.json, aircraft.json,
 *  vehicles.json, squadrons.json,
 *  frontlines.json, weather.json, events.json, ranks.json, awards.json, aces.json,
 *  mission_templates.json, target_preferences.json, names.json
 *  Missing files default to empty arrays so partial community packs still load. */
const FILES: Array<[keyof Dataset, string]> = [
  ["pack", "pack.json"],
  ["maps", "maps.json"],
  ["airfields", "airfields.json"],
  ["strategicLocations", "strategic_locations.json"],
  ["aircraft", "aircraft.json"],
  ["vehicles", "vehicles.json"],
  ["squadrons", "squadrons.json"],
  ["frontlines", "frontlines.json"],
  ["weather", "weather.json"],
  ["events", "events.json"],
  ["ranks", "ranks.json"],
  ["awards", "awards.json"],
  ["aces", "aces.json"],
  ["missionTemplates", "mission_templates.json"],
  ["targetPreferences", "target_preferences.json"],
  ["names", "names.json"]
];

export function loadDatasetPack(dir: string): Dataset {
  const raw: Record<string, unknown> = {};
  for (const [key, file] of FILES) {
    const p = path.join(dir, file);
    if (fs.existsSync(p)) {
      try {
        raw[key as string] = JSON.parse(fs.readFileSync(p, "utf8"));
      } catch (e) {
        throw new Error(`Dataset file ${file} in ${dir} is not valid JSON: ${(e as Error).message}`);
      }
    } else if (key === "pack") {
      raw[key as string] = { id: path.basename(dir), name: path.basename(dir), version: "0.0.0", authors: [] };
    } else {
      raw[key as string] = [];
    }
  }
  const parsed = DatasetSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 8)
      .map((i) => `  • ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Dataset pack "${path.basename(dir)}" failed validation:\n${issues}`);
  }
  return parsed.data;
}

/** Wraps a Dataset with indexed lookups + date-aware selectors used everywhere. */
export class World {
  constructor(public readonly ds: Dataset) {}

  map(id: string): MapDef {
    const m = this.ds.maps.find((m) => m.id === id);
    if (!m) throw new Error(`Unknown map "${id}" in dataset ${this.ds.pack.id}`);
    return m;
  }
  airfield(id: string): Airfield {
    const a = this.ds.airfields.find((a) => a.id === id);
    if (!a) throw new Error(`Unknown airfield "${id}"`);
    return a;
  }
  strategicLocations(mapId: string, kind: StrategicLocationKind): StrategicLocation[] {
    return this.ds.strategicLocations.filter((site) => site.mapId === mapId && site.kinds.includes(kind));
  }
  aircraftType(id: string): AircraftType {
    const t = this.ds.aircraft.find((a) => a.id === id);
    if (!t) throw new Error(`Unknown aircraft type "${id}"`);
    return t;
  }
  vehiclesFor(side: "allied" | "axis", kind: VehicleType["kind"], mapId?: string): VehicleType[] {
    return this.ds.vehicles.filter((v) => v.side === side && v.kind === kind && (!mapId || !v.mapIds || v.mapIds.includes(mapId)));
  }
  squadron(id: string): SquadronDef {
    const s = this.ds.squadrons.find((s) => s.id === id);
    if (!s) throw new Error(`Unknown squadron "${id}"`);
    return s;
  }
  squadronsOnMap(mapId: string): SquadronDef[] {
    return this.ds.squadrons.filter((s) => s.mapId === mapId);
  }
  /** currently-effective dated entry (latest whose from <= date) */
  private effective<T extends { from: string }>(entries: T[], date: string): T {
    const sorted = [...entries].sort((a, b) => cmpIso(a.from, b.from));
    let cur = sorted[0];
    for (const e of sorted) if (cmpIso(e.from, date) <= 0) cur = e;
    return cur;
  }
  squadronAirfield(sq: SquadronDef, date: string): Airfield {
    return this.airfield(this.effective(sq.basing, date).airfieldId);
  }
  squadronAircraftAllocations(sq: SquadronDef, date: string): SquadronDef["aircraft"] {
    const active = sq.aircraft.filter((entry) => {
      const type = this.aircraftType(entry.typeId);
      return cmpIso(entry.from, date) <= 0 &&
        (!entry.to || cmpIso(date, entry.to) <= 0) &&
        cmpIso(type.availableFrom, date) <= 0 &&
        (!type.availableTo || cmpIso(date, type.availableTo) <= 0);
    });
    if (active.length) {
      // A normalized mix has shares totaling at most one. If an older open-ended
      // allocation overlaps a later replacement with two implicit 100% shares,
      // the later dated cohort supersedes it instead of creating an incoherent
      // old/new flight. Deliberate mixed establishments remain explicit shares.
      const shareTotal = active.reduce((sum, entry) => sum + entry.share, 0);
      if (shareTotal <= 1.000001) return active;
      const latestFrom = active.reduce(
        (latest, entry) => cmpIso(entry.from, latest) > 0 ? entry.from : latest,
        active[0].from
      );
      const latestCohort = active.filter((entry) => entry.from === latestFrom);
      if (latestCohort.length < active.length) return latestCohort;
      return active;
    }
    return [this.effective(sq.aircraft, date)];
  }
  squadronAircraftType(sq: SquadronDef, date: string): AircraftType {
    const primary = [...this.squadronAircraftAllocations(sq, date)].sort((a, b) =>
      b.share - a.share || cmpIso(b.from, a.from)
    )[0];
    return this.aircraftType(primary.typeId);
  }
  frontLine(mapId: string, date: string): Pt[] {
    const set = this.ds.frontlines.find((f) => f.mapId === mapId);
    if (!set || set.lines.length === 0) throw new Error(`No front line data for map "${mapId}"`);
    const sorted = [...set.lines].sort((a, b) => cmpIso(a.from, b.from));
    let cur = sorted[0];
    for (const l of sorted) if (cmpIso(l.from, date) <= 0) cur = l;
    return cur.points.map(([x, z]) => ({ x, z }));
  }
  weatherTable(mapId: string): WeatherTable {
    const w = this.ds.weather.find((w) => w.mapId === mapId);
    if (!w) throw new Error(`No weather table for map "${mapId}"`);
    return w;
  }
  ranksFor(service: string): RankTable {
    const r = this.ds.ranks.find((r) => r.service === service);
    if (!r) throw new Error(`No rank table for service "${service}"`);
    return r;
  }
  namesFor(service: string): NamePool {
    const n = this.ds.names.find((n) => n.service === service);
    if (!n) return { service, first: ["Ivan", "Karl", "Pyotr", "Hans", "Nikolai"], last: ["Petrov", "Weber", "Orlov", "Braun", "Sokolov"] };
    return n;
  }
  templates(): MissionTemplate[] {
    return this.ds.missionTemplates;
  }
  targetPreferences(
    mapId: string,
    side: Side,
    date: string,
    targetKind: MissionTargetKind
  ): TargetPreference[] {
    return this.ds.targetPreferences.filter((preference) =>
      preference.mapId === mapId &&
      preference.side === side &&
      preference.targetKind === targetKind &&
      cmpIso(preference.from, date) <= 0 &&
      (!preference.to || cmpIso(date, preference.to) <= 0)
    );
  }
  eventsOn(date: string, mapId: string): typeof this.ds.events {
    return this.ds.events.filter((e) => e.date === date && (!e.mapId || e.mapId === mapId));
  }
}

export function listDatasetPacks(rootDirs: string[]): Array<{ id: string; dir: string }> {
  const out: Array<{ id: string; dir: string }> = [];
  for (const root of rootDirs) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && fs.existsSync(path.join(root, entry.name, "squadrons.json"))) {
        out.push({ id: entry.name, dir: path.join(root, entry.name) });
      }
    }
  }
  return out;
}
