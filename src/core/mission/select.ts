import { Db } from "../db/database.js";
import { World } from "../data/loader.js";
import { Rng } from "../util/rng.js";
import { activePilots, readyAircraft, getCampaign } from "../campaign/state.js";
import type { MissionTemplate } from "../data/types.js";
import type { WeatherRoll } from "./weather.js";
import { dist } from "../util/geo.js";
import { formatAltitude, formatDistance } from "../util/units.js";

export interface RationaleItem {
  factor: string;
  detail: string;
  effect: number; // multiplier applied to the weight
}

export interface SelectionResult {
  template: MissionTemplate;
  rationale: RationaleItem[];
  candidates: Array<{ id: string; name: string; weight: number }>;
}

/** Choose a mission template for the squadron. Every factor that changes the odds is
 *  recorded so the briefing can honestly answer "why this mission?". */
export function selectMission(
  db: Db,
  world: World,
  campaignId: string,
  squadronId: string,
  weather: WeatherRoll,
  rng: Rng,
  forceTemplateId?: string
): SelectionResult {
  const camp = getCampaign(db, campaignId);
  const sq = world.squadron(squadronId);
  const field = world.squadronAirfield(sq, camp.currentDate);
  const front = world.frontLine(camp.mapId, camp.currentDate);
  const frontDistM = Math.min(...front.map((p) => dist(p, { x: field.x, z: field.z })));
  const frontDistKm = frontDistM / 1000;
  const units = camp.prefs.unitSystem;
  const distanceDecimals = 1;
  const pilots = activePilots(db, campaignId, squadronId);
  const planes = readyAircraft(db, campaignId, squadronId);
  const avgFatigue = pilots.length ? pilots.reduce((s, p) => s + p.fatigue, 0) / pilots.length : 0;
  const recent = db.all(
    "SELECT template_id FROM missions WHERE campaign_id=? AND squadron_id=? ORDER BY turn DESC LIMIT 3",
    [campaignId, squadronId]
  ).map((r) => String(r.template_id));

  const globalRationale: RationaleItem[] = [];
  const weigh = (t: MissionTemplate): { weight: number; notes: RationaleItem[] } => {
    const notes: RationaleItem[] = [];
    let w = (t.roles[sq.role] ?? 0) * t.historicalWeight;
    if (w <= 0) return { weight: 0, notes };
    notes.push({ factor: "Squadron role", detail: `${sq.role} squadrons fly ${t.name.toLowerCase()} (base weight ${t.roles[sq.role]})`, effect: t.roles[sq.role] ?? 0 });

    if (weather.ceilingM < t.minCeilingM) {
      notes.push({ factor: "Cloud base", detail: `Cloud base ${formatAltitude(weather.ceilingM, units)} is below the ${formatAltitude(t.minCeilingM, units)} this profile needs`, effect: 0 });
      return { weight: 0, notes };
    }
    if (weather.visibilityM < t.minVisibilityM) {
      notes.push({ factor: "Visibility", detail: `Visibility ${formatDistance(weather.visibilityM, units, distanceDecimals)} under the ${formatDistance(t.minVisibilityM, units, distanceDecimals)} minimum`, effect: 0 });
      return { weight: 0, notes };
    }
    if (planes.length < t.flightSize[0]) {
      notes.push({ factor: "Aircraft availability", detail: `Only ${planes.length} serviceable aircraft; needs ${t.flightSize[0]}`, effect: 0 });
      return { weight: 0, notes };
    }
    if (avgFatigue > 0.7 && t.targetRangeKm[1] > 60) {
      w *= 0.5;
      notes.push({ factor: "Pilot fatigue", detail: "Crews are worn out; long-range tasking halved", effect: 0.5 });
    }
    if (frontDistKm > t.targetRangeKm[1] * 1.6) {
      w *= 0.4;
      notes.push({ factor: "Front distance", detail: `Front is ${formatDistance(frontDistM, units, distanceDecimals)} out — beyond comfortable radius for this profile`, effect: 0.4 });
    }
    if (recent.includes(t.id)) {
      w *= 0.55;
      notes.push({ factor: "Recent tasking", detail: "Flew this profile in the last few days; operations wants variety", effect: 0.55 });
    }
    return { weight: w, notes };
  };

  const weighed = world.templates().map((t) => ({ t, ...weigh(t) }));
  const scored = weighed.filter((s) => s.weight > 0 || forceTemplateId === s.t.id);
  if (scored.length === 0) throw new Error("No mission profile fits this squadron today (weather or serviceability). Try passing a day.");

  // Tell the player what was ruled out and why (first blocking factor per profile).
  for (const s of weighed) {
    if (s.weight > 0) continue;
    const blocker = s.notes.find((n) => n.effect === 0);
    if (blocker) globalRationale.push({ factor: `Ruled out — ${s.t.name}`, detail: blocker.detail, effect: 0 });
  }

  let chosen: { t: MissionTemplate; weight: number; notes: RationaleItem[] };
  if (forceTemplateId) {
    const f = scored.find((s) => s.t.id === forceTemplateId);
    if (!f) throw new Error(`Mission profile ${forceTemplateId} unavailable for this squadron`);
    chosen = f;
    globalRationale.push({ factor: "Manual override", detail: "You picked this profile from the board", effect: 1 });
  } else {
    chosen = rng.weighted(scored.map((s) => ({ item: s, weight: s.weight })));
  }

  globalRationale.push(
    { factor: "Weather", detail: `${weather.entry.name}: cloud base ${formatAltitude(weather.ceilingM, units)}, visibility ${formatDistance(weather.visibilityM, units, distanceDecimals)}`, effect: 1 },
    { factor: "Serviceability", detail: `${planes.length} aircraft on the line, ${pilots.length} pilots fit to fly`, effect: 1 },
    { factor: "Front", detail: `Nearest front trace ${formatDistance(frontDistM, units, distanceDecimals)} from ${field.name}`, effect: 1 }
  );

  return {
    template: chosen.t,
    rationale: [...globalRationale, ...chosen.notes],
    candidates: scored.map((s) => ({ id: s.t.id, name: s.t.name, weight: Math.round(s.weight * 100) / 100 }))
  };
}
