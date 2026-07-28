import { Db } from "../db/database.js";
import { World } from "../data/loader.js";
import { Rng } from "../util/rng.js";
import { activePilots, readyAircraft, getCampaign, mapPilot } from "../campaign/state.js";
import type { MissionTemplate } from "../data/types.js";
import type { WeatherRoll } from "./weather.js";
import { dist } from "../util/geo.js";
import { formatAltitude, formatDistance } from "../util/units.js";
import { resourcesForSide } from "../campaign/logistics.js";
import { shiftedCampaignFront } from "../campaign/frontline.js";
import {
  aircraftEligible,
  eligiblePayloads,
  equipmentMerit
} from "../campaign/equipment.js";
import {
  eligibleMissionSquadrons,
  eligibleMissionVehicles
} from "./eligibility.js";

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
  forceTemplateId?: string,
  requestedTemplateId?: string,
  requestWeight = 1,
  ownedPacks?: readonly string[]
): SelectionResult {
  const camp = getCampaign(db, campaignId);
  const sq = world.squadron(squadronId);
  const field = world.squadronAirfield(sq, camp.currentDate);
  const front = shiftedCampaignFront(world, camp.mapId, camp.currentDate, camp.frontShiftM);
  const frontDistM = Math.min(...front.map((p) => dist(p, { x: field.x, z: field.z })));
  const frontDistKm = frontDistM / 1000;
  const units = camp.prefs.unitSystem;
  const distanceDecimals = 1;
  const pilots = activePilots(db, campaignId, squadronId);
  const planes = readyAircraft(db, campaignId, squadronId);
  const primaryRow = db.get(
    `SELECT pl.*
     FROM personas AS persona
     JOIN pilots AS pl ON pl.id=persona.pilot_id
     WHERE persona.campaign_id=? AND persona.is_primary=1 AND pl.squadron_id=?`,
    [campaignId, squadronId]
  );
  const primaryPilot = primaryRow ? mapPilot(primaryRow) : undefined;
  const resources = resourcesForSide(camp, sq.side);
  const munitions = resources.munitions;
  const avgFatigue = pilots.length ? pilots.reduce((s, p) => s + p.fatigue, 0) / pilots.length : 0;
  const recent = db.all(
    `SELECT template_id
     FROM missions
     WHERE campaign_id=? AND squadron_id=? AND status='resolved'
     ORDER BY turn DESC, rowid DESC
     LIMIT 5`,
    [campaignId, squadronId]
  ).map((r) => String(r.template_id));

  const globalRationale: RationaleItem[] = [];
  const weigh = (t: MissionTemplate): { weight: number; notes: RationaleItem[] } => {
    const notes: RationaleItem[] = [];
    let w = (t.roles[sq.role] ?? 0) * t.historicalWeight;
    if (w <= 0) return { weight: 0, notes };
    notes.push({ factor: "Squadron role", detail: `${sq.role} squadrons fly ${t.name.toLowerCase()} (base weight ${t.roles[sq.role]})`, effect: t.roles[sq.role] ?? 0 });
    if (t.profileKind === "strategic_intercept" || t.profileKind === "airfield_defense") {
      const opposingSide = sq.side === "allied" ? "axis" : "allied";
      const attackers = eligibleMissionSquadrons(world, {
        mapId: camp.mapId,
        date: camp.currentDate,
        side: opposingSide,
        squadronRoles: ["attack", "dive_bomber", "level_bomber"],
        payloadKinds: ["bombs", "mixed"],
        ownedPacks
      });
      if (!attackers.length) {
        notes.push({
          factor: "Opposing package",
          detail: "No historically active, exportable bomber or attack unit is available in the selected content",
          effect: 0
        });
        return { weight: 0, notes };
      }
      notes.push({
        factor: "Opposing package",
        detail: `${attackers.length} historically and content-eligible attacking formations can support this assignment`,
        effect: 1
      });
    }
    if (t.profileKind === "ground_hunt") {
      const opposingSide = sq.side === "allied" ? "axis" : "allied";
      const requiredKinds = ["armor", "artillery", "truck"] as const;
      const missingKinds = requiredKinds.filter((kind) =>
        eligibleMissionVehicles(world, {
          mapId: camp.mapId,
          date: camp.currentDate,
          side: opposingSide,
          kind,
          ownedPacks
        }).length === 0
      );
      if (missingKinds.length) {
        notes.push({
          factor: "Assault pocket assets",
          detail: `No eligible ${missingKinds.join(", ")} assets are available for a mixed front-line assault pocket`,
          effect: 0
        });
        return { weight: 0, notes };
      }
    }
    for (const preference of world.targetPreferences(
      camp.mapId,
      sq.side,
      camp.currentDate,
      t.targetKind
    )) {
      w *= preference.weight;
      notes.push({
        factor: "Historical target priority",
        detail: preference.rationale,
        effect: preference.weight
      });
    }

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
    if (primaryPilot) {
      const authorizedAircraft = planes.filter((aircraft) => {
        if (!aircraftEligible(world, sq, camp.currentDate, aircraft.typeId, primaryPilot)) {
          return false;
        }
        return eligiblePayloads(
          world.aircraftType(aircraft.typeId),
          t.payloadKind,
          primaryPilot
        ).length > 0;
      });
      if (authorizedAircraft.length === 0) {
        notes.push({
          factor: "Equipment authorization",
          detail:
            `${primaryPilot.name}'s equipment merit ${equipmentMerit(primaryPilot)} does not authorize ` +
            `a serviceable aircraft and ${t.payloadKind} loadout for this profile`,
          effect: 0
        });
        return { weight: 0, notes };
      }
    }
    if (resources.fuel < 0.07) {
      notes.push({
        factor: "Fuel state",
        detail: "The squadron has no aviation fuel available for a sortie",
        effect: 0
      });
      return { weight: 0, notes };
    }
    const armedPayload = ["guns", "bombs", "rockets", "mixed"].includes(t.payloadKind);
    const heavyOrdnance = ["bombs", "rockets", "mixed"].includes(t.payloadKind);
    if (armedPayload && munitions < 0.045) {
      notes.push({
        factor: "Munitions state",
        detail: "Combat ammunition is exhausted; only unarmed or ferry tasking can be released",
        effect: 0
      });
      return { weight: 0, notes };
    }
    if (heavyOrdnance && munitions < 0.1) {
      notes.push({
        factor: "Munitions state",
        detail: "Bombs and rockets are below the release reserve",
        effect: 0
      });
      return { weight: 0, notes };
    }
    if (heavyOrdnance && munitions < 0.2) {
      const rationFactor = Math.max(0.25, munitions / 0.2);
      w *= rationFactor;
      notes.push({
        factor: "Munitions state",
        detail: "Heavy ordnance is being rationed; gun-only and reconnaissance tasking is favored",
        effect: rationFactor
      });
    }
    if (resources.fuel < 0.16 && t.targetRangeKm[0] > 30) {
      notes.push({
        factor: "Fuel state",
        detail: "Fuel reserves cannot support this mission's minimum radius",
        effect: 0
      });
      return { weight: 0, notes };
    }
    if (resources.fuel < 0.55 && t.targetRangeKm[1] > 45) {
      const fuelFactor = Math.max(0.25, resources.fuel / 0.55);
      w *= fuelFactor;
      notes.push({
        factor: "Fuel state",
        detail: "Long-range tasking is reduced while aviation fuel is rationed",
        effect: fuelFactor
      });
    }
    if (resources.supply < 0.18 && heavyOrdnance) {
      const supplyFactor = Math.max(0.35, resources.supply / 0.18);
      w *= supplyFactor;
      notes.push({
        factor: "Ground support",
        detail: "Low general supply is slowing preparation of strike aircraft",
        effect: supplyFactor
      });
    }
    if (avgFatigue > 0.7 && t.targetRangeKm[1] > 60) {
      w *= 0.5;
      notes.push({ factor: "Pilot fatigue", detail: "Crews are worn out; long-range tasking halved", effect: 0.5 });
    }
    if (frontDistKm > t.targetRangeKm[1] * 1.6) {
      w *= 0.4;
      notes.push({ factor: "Front distance", detail: `Front is ${formatDistance(frontDistM, units, distanceDecimals)} out — beyond comfortable radius for this profile`, effect: 0.4 });
    }
    const recentCount = recent.filter((templateId) => templateId === t.id).length;
    if (recentCount > 0) {
      const recencyFactor = recentCount >= 2 ? 0.22 : 0.45;
      w *= recencyFactor;
      notes.push({
        factor: "Recent tasking",
        detail: recentCount >= 2
          ? "This profile has appeared repeatedly in the recent log; operations strongly favors another assignment"
          : "Flew this profile recently; operations favors variety",
        effect: recencyFactor
      });
    }
    return { weight: w, notes };
  };

  const weighed = world.templates().map((t) => {
    const result = weigh(t);
    if (t.id === requestedTemplateId && result.weight > 0) {
      result.weight *= Math.max(1, requestWeight);
      result.notes.push({
        factor: "Pilot request",
        detail: `Operations gave your request additional consideration alongside current priorities`,
        effect: Math.max(1, requestWeight)
      });
    }
    return { t, ...result };
  });
  const scored = weighed.filter((s) => s.weight > 0);
  const lastFlownTemplateId = recent[0];
  const rotated = !forceTemplateId && !requestedTemplateId && lastFlownTemplateId
    ? scored.filter((candidate) => candidate.t.id !== lastFlownTemplateId)
    : scored;
  const selectionPool = rotated.length > 0 ? rotated : scored;
  if (
    selectionPool.length < scored.length &&
    lastFlownTemplateId
  ) {
    const lastTemplate = world.templates().find((template) => template.id === lastFlownTemplateId);
    globalRationale.push({
      factor: "Mission rotation",
      detail: `${lastTemplate?.name ?? "The last completed profile"} was held out because other valid assignments are available`,
      effect: 0
    });
  }

  // Tell the player what was ruled out and why (first blocking factor per profile).
  for (const s of weighed) {
    if (s.weight > 0) continue;
    const blocker = s.notes.find((n) => n.effect === 0);
    if (blocker) globalRationale.push({ factor: `Ruled out — ${s.t.name}`, detail: blocker.detail, effect: 0 });
  }

  let chosen: { t: MissionTemplate; weight: number; notes: RationaleItem[] };
  if (forceTemplateId) {
    const forced = weighed.find((s) => s.t.id === forceTemplateId);
    const forcedTemplate = forced?.t;
    const forcedHeavyOrdnance = forcedTemplate
      ? ["bombs", "rockets", "mixed"].includes(forcedTemplate.payloadKind)
      : false;
    const forcedAuthorizedAircraft = forcedTemplate && primaryPilot
      ? planes.filter((aircraft) =>
          aircraftEligible(world, sq, camp.currentDate, aircraft.typeId, primaryPilot) &&
          eligiblePayloads(
            world.aircraftType(aircraft.typeId),
            forcedTemplate.payloadKind,
            primaryPilot
          ).length > 0
        )
      : planes;
    // Weather and the normal role weighting can be overridden by squadron
    // command, but physical stores, serviceability, and equipment authorization cannot.
    const forcedHardBlocked = !forcedTemplate ||
      planes.length < forcedTemplate.flightSize[0] ||
      forcedAuthorizedAircraft.length === 0 ||
      resources.fuel < 0.07 ||
      (["guns", "bombs", "rockets", "mixed"].includes(forcedTemplate.payloadKind) && munitions < 0.045) ||
      (forcedHeavyOrdnance && munitions < 0.1) ||
      (resources.fuel < 0.16 && forcedTemplate.targetRangeKm[0] > 30);
    const f = forced && !forcedHardBlocked
      ? { ...forced, weight: Math.max(1, forced.weight) }
      : undefined;
    if (!f) throw new Error(`Mission profile ${forceTemplateId} unavailable for this squadron`);
    chosen = f;
    globalRationale.push({ factor: "Manual override", detail: "You picked this profile from the board", effect: 1 });
  } else {
    if (scored.length === 0) {
      throw new Error("No mission profile fits this squadron today (weather or serviceability). Try passing a day.");
    }
    chosen = rng.weighted(selectionPool.map((s) => ({ item: s, weight: s.weight })));
  }

  if (requestedTemplateId) {
    const requested = weighed.find((candidate) => candidate.t.id === requestedTemplateId);
    const blocker = requested?.notes.find((note) => note.effect === 0);
    globalRationale.push({
      factor: chosen.t.id === requestedTemplateId ? "Request granted" : "Request not granted",
      detail: chosen.t.id === requestedTemplateId
        ? `Operations approved the requested ${chosen.t.name.toLowerCase()} profile`
        : blocker
          ? `Operations could not approve the request: ${blocker.detail}`
          : `Operations assigned ${chosen.t.name.toLowerCase()} after weighing the request against today's priorities`,
      effect: chosen.t.id === requestedTemplateId ? 1.25 : 0.75
    });
  }

  globalRationale.push(
    { factor: "Weather", detail: `${weather.entry.name}: cloud base ${formatAltitude(weather.ceilingM, units)}, visibility ${formatDistance(weather.visibilityM, units, distanceDecimals)}`, effect: 1 },
    { factor: "Serviceability", detail: `${planes.length} aircraft on the line, ${pilots.length} pilots fit to fly`, effect: 1 },
    { factor: "Supply", detail: `${Math.round(resources.supply * 100)}% of local parts and general stores`, effect: resources.supply },
    { factor: "Fuel", detail: `${Math.round(resources.fuel * 100)}% of local aviation fuel`, effect: resources.fuel },
    { factor: "Munitions", detail: `${Math.round(munitions * 100)}% of local operating stock`, effect: munitions },
    {
      factor: "Logistics momentum",
      detail: `${resources.momentum >= 0 ? "+" : ""}${Math.round(resources.momentum * 100)}% delivery priority from recent operations`,
      effect: 1 + resources.momentum
    },
    { factor: "Front", detail: `Nearest front trace ${formatDistance(frontDistM, units, distanceDecimals)} from ${field.name}`, effect: 1 }
  );

  return {
    template: chosen.t,
    rationale: [...globalRationale, ...chosen.notes],
    candidates: scored.map((s) => ({
      id: s.t.id,
      name: s.t.name,
      weight: Math.round(s.weight * 100) / 100
    }))
  };
}
