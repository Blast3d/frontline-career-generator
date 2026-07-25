import { World } from "../../data/loader.js";
import type { MissionPlan } from "../plan.js";
import { toMissionDate, seasonOf } from "../../util/dates.js";
import { dir } from "../../util/geo.js";

/** Writes IL-2 Great Battles source mission text (.Mission). The format is the game's
 *  own plain-text object notation: an Options header followed by object blocks, each
 *  linked to an MCU_TR_Entity by Index/LinkTrId/MisObjID. Waypoints are MCU chains
 *  triggered from MCU_TR_MissionBegin. Original implementation — no third-party code.
 *
 *  Localized strings are referenced by integer ids (LCName etc.) resolved from the
 *  companion language files written by localization.ts. */

/** IL-2 country ids: 101 USSR · 102 Great Britain · 103 USA · 201 Germany. */
const COUNTRY_BY_SERVICE: Record<string, number> = { vvs: 101, raf: 102, usaaf: 103, luftwaffe: 201 };
const COUNTRY_BY_SIDE: Record<string, number> = { allied: 101, axis: 201 };
function countryFor(side: string, service?: string): number {
  return (service && COUNTRY_BY_SERVICE[service.toLowerCase()]) || COUNTRY_BY_SIDE[side] || 101;
}

export interface BuiltMission {
  missionText: string;
  /** ordered localized strings; line N of each language file is `N:text` */
  lcStrings: string[];
}

class Ids {
  private next = 1;
  take(): number {
    return this.next++;
  }
}

function num(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(3);
}

function block(name: string, fields: Array<[string, string | number]>, raw: string[] = []): string {
  const lines = [`${name}`, `{`];
  for (const [k, v] of fields) lines.push(`  ${k} = ${typeof v === "number" ? num(v) : v};`);
  for (const r of raw) lines.push(`  ${r}`);
  lines.push(`}`, ``);
  return lines.join("\n");
}

function headingFrom(a: { x: number; z: number }, b: { x: number; z: number }): number {
  const d = dir(a, b);
  const deg = (Math.atan2(d.z, d.x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

export function buildMissionFile(world: World, plan: MissionPlan, mapId: string, missionName: string, briefing: string, author = "Frontline Career Generator"): BuiltMission {
  const map = world.map(mapId);
  const season = seasonOf(plan.date);
  const seasonDef = map.seasons[season] ?? Object.values(map.seasons)[0];
  const sq = world.squadron(plan.squadronId);
  const type = world.aircraftType(plan.aircraftTypeId);
  const ids = new Ids();
  const lc: string[] = [];
  const lcId = (text: string): number => {
    lc.push(text.replace(/[\r\n]+/g, " "));
    return lc.length - 1;
  };

  const lcName = lcId(missionName);
  const lcDesc = lcId(briefing);
  const lcAuthor = lcId(author);

  const parts: string[] = [];
  parts.push("# Mission File Version = 1.0;", "");

  const w = plan.weather;
  parts.push(
    block("Options", [
      ["LCName", lcName],
      ["LCDesc", lcDesc],
      ["LCAuthor", lcAuthor],
      ["PlayerConfig", `""`],
      ["MultiplayerPlaneConfig", `""`],
      ["Time", `${plan.timeHHMM.replace(":", ":")}:0`],
      ["Date", toMissionDate(plan.date)],
      ["HMap", `"${seasonDef.hmap}"`],
      ["Textures", `"${seasonDef.textures}"`],
      ["Forests", `"${seasonDef.forests}"`],
      ["Layers", `""`],
      ["GuiMap", `"${map.guiMap}"`],
      ["SeasonPrefix", `"${seasonDef.seasonPrefix}"`],
      ["MissionType", 0],
      ["AqmId", 0],
      ["CloudLevel", w.entry.cloudLevel],
      ["CloudHeight", w.entry.cloudHeight],
      ["PrecLevel", w.entry.precLevel],
      ["PrecType", w.entry.precType],
      ["CloudConfig", `"${w.entry.cloudConfig}"`],
      ["SeaState", 0],
      ["Turbulence", w.entry.turbulence],
      ["TempPressLevel", 0],
      ["Temperature", w.temperature],
      ["Pressure", 760]
    ], [
      "WindLayers",
      "{",
      `    0 :     ${Math.round(w.windDirDeg)} :     ${w.windMs.toFixed(1)};`,
      `    500 :     ${Math.round((w.windDirDeg + 10) % 360)} :     ${(w.windMs * 1.3).toFixed(1)};`,
      `    1000 :     ${Math.round((w.windDirDeg + 15) % 360)} :     ${(w.windMs * 1.6).toFixed(1)};`,
      `    2000 :     ${Math.round((w.windDirDeg + 20) % 360)} :     ${(w.windMs * 1.9).toFixed(1)};`,
      `    5000 :     ${Math.round((w.windDirDeg + 25) % 360)} :     ${(w.windMs * 2.2).toFixed(1)};`,
      "}",
      "Countries",
      "{",
      "    0 : 0;",
      "    101 : 1;",
      "    102 : 1;",
      "    103 : 1;",
      "    201 : 2;",
      "}"
    ])
  );

  const country = countryFor(sq.side, sq.service);
  const enemySideName = sq.side === "allied" ? "axis" : "allied";
  const enemyService = world.squadronsOnMap(mapId).find((s) => s.side === enemySideName)?.service;
  const enemyCountry = countryFor(enemySideName, enemyService);

  // ---- Home airfield (fakefield keeps AI landing logic happy) --------------
  const fieldIdx = ids.take();
  const fieldEnt = ids.take();
  parts.push(
    block("Airfield", [
      ["Name", `"${plan.homeField.name}"`],
      ["Index", fieldIdx],
      ["LinkTrId", fieldEnt],
      ["XPos", plan.homeField.x],
      ["YPos", 0],
      ["ZPos", plan.homeField.z],
      ["XOri", 0], ["YOri", plan.homeField.heading], ["ZOri", 0],
      ["Model", `"graphics\\airfields\\fakefield.mgm"`],
      ["Script", `"LuaScripts\\WorldObjects\\Airfields\\fakefield.txt"`],
      ["Country", country],
      ["Desc", `""`],
      ["Durability", 25000],
      ["DamageReport", 50],
      ["DamageThreshold", 1],
      ["DeleteAfterDeath", 0],
      ["ReturnPlanes", 1],
      ["Hydrodrome", 0],
      ["RepairFriendlies", 0],
      ["RearmFriendlies", 0],
      ["RefuelFriendlies", 0],
      ["RepairTime", 0],
      ["RearmTime", 0],
      ["RefuelTime", 0],
      ["MaintenanceRadius", 1000]
    ]),
    block("MCU_TR_Entity", [
      ["Index", fieldEnt], ["Name", `"${plan.homeField.name} entity"`],
      ["Targets", "[]"], ["Objects", "[]"],
      ["XPos", plan.homeField.x], ["YPos", 0], ["ZPos", plan.homeField.z],
      ["XOri", 0], ["YOri", 0], ["ZOri", 0],
      ["Enabled", 1], ["MisObjID", fieldIdx]
    ])
  );

  // ---- Player flight -------------------------------------------------------
  const wp0 = plan.waypoints[0];
  const startHeading = headingFrom(wp0, plan.waypoints[1] ?? plan.target);
  const flightEntities: number[] = [];
  plan.crew.forEach((slot, i) => {
    const planeIdx = ids.take();
    const entIdx = ids.take();
    flightEntities.push(entIdx);
    const offsetBack = i * 120;
    const offsetSide = (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 90;
    const rad = (startHeading * Math.PI) / 180;
    const px = wp0.x - Math.cos(rad) * offsetBack - Math.sin(rad) * offsetSide;
    const pz = wp0.z - Math.sin(rad) * offsetBack + Math.cos(rad) * offsetSide;
    const payload = type.payloads.find((p) => p.id === slot.payloadId) ?? type.payloads[0];
    // AILevel 0 = player seat; AI wingmen scale with squadron quality.
    const ai = slot.isPlayerSeat ? 0 : Math.max(1, Math.min(3, Math.round(1 + sq.quality * 2)));
    parts.push(
      block("Airplane", [
        ["Name", `"${slot.pilotName} — ${slot.marking}"`],
        ["Index", planeIdx],
        ["LinkTrId", entIdx],
        ["XPos", px], ["YPos", plan.airStart ? wp0.altM : 0], ["ZPos", pz],
        ["XOri", 0], ["YOri", startHeading.toFixed(2)], ["ZOri", 0],
        ["Script", `"${type.script}"`],
        ["Model", `"${type.model}"`],
        ["Country", country],
        ["Desc", `""`],
        ["AILevel", ai],
        ["CoopStart", 0],
        ["NumberInFormation", i],
        ["Vulnerable", 1], ["Engageable", 1], ["LimitAmmo", 1],
        ["StartInAir", plan.airStart ? 0 : 1],  // 0 = in air, 1 = on runway, 2 = parked
        ["Callsign", 1], ["Callnum", i + 1],
        ["Time", 60],
        ["DamageReport", 50], ["DamageThreshold", 1], ["DeleteAfterDeath", 1],
        ["PayloadId", payload.id],
        ["WMMask", payload.wmMask],
        ["Fuel", 0.75],
        ["Skin", `""`],
        ["AiRTBDecision", 1]
      ]),
      block("MCU_TR_Entity", [
        ["Index", entIdx], ["Name", `"Plane entity ${i + 1}"`],
        ["Targets", "[]"], ["Objects", "[]"],
        ["XPos", px], ["YPos", plan.airStart ? wp0.altM : 0], ["ZPos", pz],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Enabled", 1], ["MisObjID", planeIdx]
      ])
    );
  });

  // ---- Waypoint chain (skip start wp; route begins at wp1), icons, land ----
  const beginIdx = ids.take();
  const startTimerIdx = ids.take();
  const routeWps = plan.waypoints.slice(1);
  const wpIdx: number[] = routeWps.map(() => ids.take());
  const landIdx = ids.take();

  routeWps.forEach((wp, i) => {
    const isLast = i === routeWps.length - 1;
    const targets = isLast ? [landIdx] : [wpIdx[i + 1]];
    parts.push(
      block("MCU_Waypoint", [
        ["Index", wpIdx[i]],
        ["Name", `"${wp.label}"`],
        ["Desc", `""`],
        ["Targets", `[${targets.join(",")}]`],
        ["Objects", `[${flightEntities.join(",")}]`],
        ["XPos", wp.x], ["YPos", wp.altM], ["ZPos", wp.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Area", 1000],
        ["Speed", Math.round(wp.speedKph)],
        ["Priority", 1]
      ])
    );
  });

  const beginTargets: number[] = [startTimerIdx];
  parts.push(
    block("MCU_CMD_Land", [
      ["Index", landIdx], ["Name", `"Land at ${plan.homeField.name}"`], ["Desc", `""`],
      ["Targets", "[]"],
      ["Objects", `[${flightEntities.join(",")}]`],
      ["XPos", plan.homeField.x], ["YPos", 0], ["ZPos", plan.homeField.z],
      ["XOri", 0], ["YOri", 0], ["ZOri", 0]
    ]),
    block("MCU_Timer", [
      ["Index", startTimerIdx], ["Name", `"Route start"`], ["Desc", `""`],
      ["Targets", `[${wpIdx[0]}]`], ["Objects", "[]"],
      ["XPos", wp0.x], ["YPos", 0], ["ZPos", wp0.z],
      ["XOri", 0], ["YOri", 0], ["ZOri", 0],
      ["Timer", 5], ["Random", 100]
    ])
  );

  // Map icons: route line the pilot sees on the briefing map.
  const iconIdx: number[] = plan.waypoints.map(() => ids.take());
  plan.waypoints.forEach((wp, i) => {
    const nxt = i < plan.waypoints.length - 1 ? [iconIdx[i + 1]] : [];
    parts.push(
      block("MCU_Icon", [
        ["Index", iconIdx[i]],
        ["Name", `"icon ${wp.label}"`],
        ["Desc", `""`],
        ["Targets", `[${nxt.join(",")}]`],
        ["Objects", "[]"],
        ["XPos", wp.x], ["YPos", 0], ["ZPos", wp.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["LCName", lcId(wp.label)],
        ["LCDesc", lcId("")],
        ["IconId", 0],
        ["RColor", 0], ["GColor", 0], ["BColor", 255],
        ["LineType", 13],
        ["Enabled", 1]
      ], [`Coalitions = [${sq.side === "allied" ? 1 : 2}];`])
    );
  });

  // ---- Enemy flights -------------------------------------------------------
  for (const [fi, ef] of plan.enemyFlights.entries()) {
    const etype = world.aircraftType(ef.typeId);
    const efSq = world.ds.squadrons.find((s) => s.id === ef.squadronId);
    const efCountry = efSq ? countryFor(efSq.side, efSq.service) : enemyCountry;
    const ents: number[] = [];
    const eh = headingFrom(ef.route[0], ef.route[1]);
    for (let i = 0; i < ef.count; i++) {
      const pIdx = ids.take();
      const eIdx = ids.take();
      ents.push(eIdx);
      const rad = (eh * Math.PI) / 180;
      const px = ef.route[0].x - Math.cos(rad) * i * 140;
      const pz = ef.route[0].z - Math.sin(rad) * i * 140 + (i % 2 ? 100 : -100);
      parts.push(
        block("Airplane", [
          ["Name", `"Enemy flight ${fi + 1}-${i + 1}"`],
          ["Index", pIdx], ["LinkTrId", eIdx],
          ["XPos", px], ["YPos", ef.route[0].altM], ["ZPos", pz],
          ["XOri", 0], ["YOri", eh.toFixed(2)], ["ZOri", 0],
          ["Script", `"${etype.script}"`], ["Model", `"${etype.model}"`],
          ["Country", efCountry], ["Desc", `""`],
          ["AILevel", Math.max(1, Math.min(4, Math.round(1 + ef.skill * 3)))],
          ["CoopStart", 0], ["NumberInFormation", i],
          ["Vulnerable", 1], ["Engageable", 1], ["LimitAmmo", 1],
          ["StartInAir", 0],
          ["Callsign", 2], ["Callnum", i + 1],
          ["Time", 60], ["DamageReport", 50], ["DamageThreshold", 1], ["DeleteAfterDeath", 1],
          ["PayloadId", 0], ["WMMask", 1], ["Fuel", 0.6], ["Skin", `""`],
          ["AiRTBDecision", 1]
        ]),
        block("MCU_TR_Entity", [
          ["Index", eIdx], ["Name", `"Enemy entity"`],
          ["Targets", "[]"], ["Objects", "[]"],
          ["XPos", px], ["YPos", ef.route[0].altM], ["ZPos", pz],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Enabled", 1], ["MisObjID", pIdx]
        ])
      );
    }
    const ewp: number[] = ef.route.map(() => ids.take());
    ef.route.forEach((r, i) => {
      const targets = i < ef.route.length - 1 ? [ewp[i + 1]] : [];
      parts.push(
        block("MCU_Waypoint", [
          ["Index", ewp[i]], ["Name", `"enemy wp ${i + 1}"`], ["Desc", `""`],
          ["Targets", `[${targets.join(",")}]`],
          ["Objects", `[${ents.join(",")}]`],
          ["XPos", r.x], ["YPos", r.altM], ["ZPos", r.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Area", 1500], ["Speed", Math.round(r.speedKph)], ["Priority", 1]
        ])
      );
    });
    const eTimer = ids.take();
    parts.push(
      block("MCU_Timer", [
        ["Index", eTimer], ["Name", `"enemy route start"`], ["Desc", `""`],
        ["Targets", `[${ewp[0]}]`], ["Objects", "[]"],
        ["XPos", ef.route[0].x], ["YPos", 0], ["ZPos", ef.route[0].z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Timer", 8], ["Random", 100]
      ])
    );
    beginTargets.push(eTimer);
  }

  // ---- Ground objects ------------------------------------------------------
  for (const g of plan.groundObjects) {
    const vt = world.ds.vehicles.find((v) => v.id === g.vehicleTypeId);
    if (!vt) continue;
    const vIdx = ids.take();
    const vEnt = ids.take();
    parts.push(
      block("Vehicle", [
        ["Name", `"${vt.name}"`],
        ["Index", vIdx], ["LinkTrId", vEnt],
        ["XPos", g.x], ["YPos", 0], ["ZPos", g.z],
        ["XOri", 0], ["YOri", g.headingDeg], ["ZOri", 0],
        ["Script", `"${vt.script}"`], ["Model", `"${vt.model}"`],
        ["Country", g.side === sq.side ? country : enemyCountry], ["Desc", `""`],
        ["AILevel", 2],
        ["NumberInFormation", 0],
        ["Vulnerable", 1], ["Engageable", 1], ["LimitAmmo", 1],
        ["DamageReport", 50], ["DamageThreshold", 1], ["DeleteAfterDeath", 1],
        ["Spotter", -1], ["BeaconChannel", 0]
      ]),
      block("MCU_TR_Entity", [
        ["Index", vEnt], ["Name", `"${vt.name} entity"`],
        ["Targets", "[]"], ["Objects", "[]"],
        ["XPos", g.x], ["YPos", 0], ["ZPos", g.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Enabled", 1], ["MisObjID", vIdx]
      ])
    );
  }

  // ---- Mission objective ---------------------------------------------------
  const objIdx = ids.take();
  parts.push(
    block("MCU_TR_MissionObjective", [
      ["Index", objIdx],
      ["Name", `"Primary objective"`],
      ["Desc", `""`],
      ["Targets", "[]"], ["Objects", "[]"],
      ["XPos", plan.target.x], ["YPos", 0], ["ZPos", plan.target.z],
      ["XOri", 0], ["YOri", 0], ["ZOri", 0],
      ["Enabled", 1],
      ["Success", 1],
      ["Coalition", sq.side === "allied" ? 1 : 2],
      ["IconType", 0],
      ["LCName", lcId(plan.target.description)]
    ]),
    block("MCU_TR_MissionBegin", [
      ["Index", beginIdx], ["Name", `"Mission begin"`], ["Desc", `""`],
      ["Targets", `[${beginTargets.join(",")}]`], ["Objects", "[]"],
      ["XPos", wp0.x], ["YPos", 0], ["ZPos", wp0.z],
      ["XOri", 0], ["YOri", 0], ["ZOri", 0],
      ["Enabled", 1]
    ])
  );

  return { missionText: parts.join("\n"), lcStrings: lc };
}
