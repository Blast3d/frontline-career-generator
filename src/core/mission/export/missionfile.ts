import { World } from "../../data/loader.js";
import type { Airfield } from "../../data/types.js";
import type { MissionPlan } from "../plan.js";
import { toMissionDate, seasonOf } from "../../util/dates.js";
import { dir, dist } from "../../util/geo.js";
import { clearsAirfieldMovement, type GroundPoint } from "../airfieldGeometry.js";
import { theaterProfileForMap } from "../../config/theaterProfiles.js";
import { crewPlaneName } from "../../logs/identity.js";

/** Writes IL-2 Great Battles source mission text (.Mission). The exporter favors a
 *  conservative, editor-shaped air-start mission: ASCII object names, CRLF line
 *  endings, leader-only waypoint control, and wingmen linked to the leader entity.
 *  Combat objects can be layered back in after this baseline loads reliably. */

/** IL-2 country ids: 101 USSR, 102 Great Britain, 103 USA, 201 Germany. */
const COUNTRY_BY_SERVICE: Record<string, number> = { vvs: 101, raf: 102, usaaf: 103, luftwaffe: 201 };
const COUNTRY_BY_SIDE: Record<string, number> = { allied: 101, axis: 201 };
const EOL = "\r\n";
const SINGLE_PLAYER_MISSION_TYPE = 0;
const MAP_ICON_WAYPOINT = 901;
const MAP_ICON_OBJECTIVE = 902;
const MAP_ICON_LAND = 904;
const ROUTE_LINE_OUTBOUND = 14;
const ROUTE_LINE_RETURN = 15;
const FRONT_LINE_STYLE = 13;
const CONTESTED_HALF_WIDTH_M = 2500;
const STATIC_AIRCRAFT_BASENAME: Record<string, string> = {
  lagg3s29: "static_lagg3",
  yak1s69: "static_yak1",
  la5s8: "static_lagg3",
  il2m42: "static_il2",
  pe2s87: "static_pe2",
  u2vs: "static_u2vs",
  bf109f4: "static_bf109",
  bf109g2: "static_bf109",
  bf109g14: "static_bf109",
  bf109k4: "static_bf109k4",
  fw190a3: "static_fw190a8",
  fw190a8: "static_fw190a8",
  fw190d9: "static_fw190d9",
  ju87d3: "static_ju87",
  ju88a4: "static_ju88",
  he111h6: "static_he111",
  p47d28: "static_p47d28",
  p51d15: "static_p51d15",
  p51b5: "static_p51b5",
  p38j25: "static_p38j25"
};
const AIRFIELD_PLANE_HOTSPOTS: Record<string, Array<{ distanceM: number; angleDeg: number }>> = {
  arf_caponiers_4_r_6: [
    { distanceM: 25, angleDeg: 140 },
    { distanceM: 170, angleDeg: 290 },
    { distanceM: 150, angleDeg: 55 },
    { distanceM: 160, angleDeg: 168 },
    { distanceM: 215, angleDeg: 115 },
    { distanceM: 245, angleDeg: 245 }
  ],
  arf_caponiers_7_h_4: [
    { distanceM: 35, angleDeg: 100 },
    { distanceM: 35, angleDeg: 260 },
    { distanceM: 105, angleDeg: 290 },
    { distanceM: 100, angleDeg: 100 }
  ],
  arf_caponiers_3_v_5: [
    { distanceM: 85, angleDeg: 325 },
    { distanceM: 60, angleDeg: 35 },
    { distanceM: 110, angleDeg: 245 },
    { distanceM: 65, angleDeg: 183 },
    { distanceM: 90, angleDeg: 123 }
  ],
  arf_caponiers_9_h_3: [
    { distanceM: 1, angleDeg: 1 },
    { distanceM: 72, angleDeg: 85 },
    { distanceM: 72, angleDeg: 275 }
  ],
  arf_hangarbox: [{ distanceM: 45, angleDeg: 1 }],
  arf_hangararc: [{ distanceM: 55, angleDeg: 1 }],
  arf_eu_lufthangar: [{ distanceM: 45, angleDeg: 0 }]
};
const WEATHER_CONFIG_CASE: Record<string, string> = {
  "winter\\00_clear_00\\sky.ini": "winter\\00_clear_00\\sky.ini",
  "winter\\01_light_02\\sky.ini": "winter\\01_Light_02\\sky.ini",
  "winter\\03_heavy_04\\sky.ini": "winter\\03_Heavy_04\\sky.ini",
  "winter\\04_overcast_05\\sky.ini": "winter\\04_Overcast_05\\sky.ini",
  "winter\\05_overcast_08\\sky.ini": "winter\\05_Overcast_08\\sky.ini",
  "autumn\\00_clear_00\\sky.ini": "autumn\\00_clear_00\\sky.ini",
  "autumn\\01_light_02\\sky.ini": "autumn\\01_Light_02\\sky.ini",
  "autumn\\04_overcast_05\\sky.ini": "autumn\\04_Overcast_05\\sky.ini"
};

function countryFor(side: string, service?: string): number {
  return (service && COUNTRY_BY_SERVICE[service.toLowerCase()]) || COUNTRY_BY_SIDE[side] || 101;
}

export interface BuiltMission {
  missionText: string;
  /** ordered localized strings; line N of each language file is `N:text` */
  lcStrings: string[];
}

export interface MissionBuildOptions {
  groundHeightAt?: (x: number, z: number) => number | undefined;
}

class Ids {
  private next = 20001;
  take(): number {
    return this.next++;
  }
}

function num(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(3);
}

function ascii(text: string): string {
  return text
    .replace(/[–—]/g, "-")
    .replace(/[×]/g, "x")
    .replace(/[°]/g, " deg")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[…]/g, "...")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function htmlText(text: string): string {
  return ascii(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function briefingHtml(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line, index) => {
      const clean = htmlText(line);
      if (!clean) return "";
      if (index === 0) return `<b>${clean}</b>`;
      if (index === 1) return `<i>${clean}</i>`;
      if (/^[A-Z][A-Z ]+$/.test(clean)) return `<b>${clean}</b>`;
      return clean;
    })
    .join("<br>");
}

function q(text: string): string {
  return `"${ascii(text).replace(/"/g, "'")}"`;
}

function idList(ids: number[]): string {
  return `[${ids.join(",")}]`;
}

function onEvents(events: Array<{ type: number; targetId: number }>): string[] {
  if (!events.length) return [];
  return [
    "OnEvents",
    "{",
    ...events.flatMap((event) => [
      "  OnEvent",
      "  {",
      `    Type = ${event.type};`,
      `    TarId = ${event.targetId};`,
      "  }"
    ]),
    "}"
  ];
}

function onKilled(targetId: number | null): string[] {
  return targetId === null ? [] : onEvents([{ type: 13, targetId }]);
}

function onMessages(messages: Array<{ type: number; commandId: number; targetId: number }>): string[] {
  if (!messages.length) return [];
  return [
    "OnMessages",
    "{",
    ...messages.flatMap((message) => [
      "  OnMsg",
      "  {",
      `    Type = ${message.type};`,
      `    CmdId = ${message.commandId};`,
      `    TarId = ${message.targetId};`,
      "  }"
    ]),
    "}"
  ];
}

function code(text: string, fallback: string): string {
  const cleaned = ascii(text).replace(/[^A-Za-z0-9]/g, "").slice(0, 4);
  return cleaned || fallback;
}

function normalizeWeatherConfig(path: string): string {
  return WEATHER_CONFIG_CASE[path.toLowerCase()] ?? path;
}

function block(name: string, fields: Array<[string, string | number]>, raw: string[] = []): string {
  const lines = [name, "{"];
  for (const [k, v] of fields) lines.push(`  ${k} = ${typeof v === "number" ? num(v) : v};`);
  for (const r of raw) lines.push(`  ${r}`);
  lines.push("}", "");
  return lines.join(EOL);
}

function headingFrom(a: { x: number; z: number }, b: { x: number; z: number }): number {
  const d = dir(a, b);
  const deg = (Math.atan2(d.z, d.x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

function offsetAt(
  center: { x: number; z: number },
  headingDeg: number,
  forwardM: number,
  rightM: number
): { x: number; z: number } {
  const radians = (headingDeg * Math.PI) / 180;
  return {
    x: center.x + Math.cos(radians) * forwardM - Math.sin(radians) * rightM,
    z: center.z + Math.sin(radians) * forwardM + Math.cos(radians) * rightM
  };
}

function airfieldParking(field: Airfield): { x: number; y: number; z: number; heading: number } {
  if (field.parking) return field.parking;
  const position = offsetAt(field, field.heading, -420, 240);
  return { ...position, y: field.y, heading: field.heading };
}

function clearAirfieldPosition(
  field: Airfield,
  parking: { x: number; z: number; heading: number },
  forwardM: number,
  rightM: number,
  occupied: GroundPoint[],
  minimumSpacingM: number
): GroundPoint | undefined {
  const lateralShifts = [0, 160, -160, 320, -320, 480, -480];
  const forwardShifts = [0, -180, 180, -360, 360];
  for (const lateralShift of lateralShifts) {
    for (const forwardShift of forwardShifts) {
      const candidate = offsetAt(
        parking,
        parking.heading,
        forwardM + forwardShift,
        rightM + lateralShift
      );
      if (!clearsAirfieldMovement(field, candidate, 180, 120)) continue;
      if (occupied.some((point) => dist(point, candidate) < minimumSpacingM)) continue;
      return candidate;
    }
  }
  return undefined;
}

function clearHomeServicePosition(
  field: Airfield,
  occupied: GroundPoint[],
  radiusM: number
): GroundPoint | undefined {
  const forwardOffsets = [-80, -140, -20, 60, 120];
  const lateralOffsets = [110, -110, 150, -150, 190, -190, 230, -230, 270, -270];
  for (const rightM of lateralOffsets) {
    for (const forwardM of forwardOffsets) {
      const candidate = offsetAt(field, field.heading, forwardM, rightM);
      if (dist(field, candidate) > radiusM - 20) continue;
      if (!clearsAirfieldMovement(field, candidate)) continue;
      if (occupied.some((point) => dist(point, candidate) < 35)) continue;
      return candidate;
    }
  }
  return undefined;
}

function blockAsset(baseName: string): { model: string; script: string } {
  return {
    model: `graphics\\blocks\\${baseName}.mgm`,
    script: `LuaScripts\\WorldObjects\\Blocks\\${baseName}.txt`
  };
}

function routeIconLabel(
  waypoint: MissionPlan["waypoints"][number],
  index: number,
  landingFieldName: string
): string {
  const labels: Record<MissionPlan["waypoints"][number]["action"], string> = {
    start: "START",
    climb: "CLIMB",
    hold: "RALLY HOLD",
    ingress: "IP",
    target: "OBJECTIVE",
    patrol: "PATROL",
    egress: "EGRESS",
    land: "LAND"
  };
  const altitude = Math.max(0, Math.round(waypoint.altM / 50) * 50);
  const sequence = String(index + 1).padStart(2, "0");
  const suffix = waypoint.action === "land" ? landingFieldName : `${altitude} m`;
  return `${sequence} ${labels[waypoint.action]} | ${suffix}`;
}

function routeIconDescription(
  waypoint: MissionPlan["waypoints"][number],
  next: MissionPlan["waypoints"][number] | undefined
): string {
  if (!next) return "Return to base and land.";
  const heading = String(Math.round(headingFrom(waypoint, next)) % 360).padStart(3, "0");
  const distanceKm = Math.max(1, Math.round(Math.hypot(next.x - waypoint.x, next.z - waypoint.z) / 1000));
  return `Course ${heading} deg for ${distanceKm} km. Planned speed ${Math.round(next.speedKph)} km/h.`;
}

export function buildMissionFile(
  world: World,
  plan: MissionPlan,
  mapId: string,
  missionName: string,
  briefing: string,
  author = "Frontline Career Generator",
  options: MissionBuildOptions = {}
): BuiltMission {
  const map = world.map(mapId);
  const season = seasonOf(plan.date);
  const seasonDef = map.seasons[season] ?? Object.values(map.seasons)[0];
  const sq = world.squadron(plan.squadronId);
  const landingField = plan.landingField ?? plan.homeField;
  const ids = new Ids();
  const groundElevation = (groundObject: MissionPlan["groundObjects"][number]): number | undefined =>
    groundObject.y ??
    (
      groundObject.role === "target" || groundObject.role === "aaa"
        ? plan.target.y
        : undefined
    ) ??
    options.groundHeightAt?.(groundObject.x, groundObject.z);
  const primaryGroundObjectIds = new Map<number, {
    vehicleIdx: number;
    entityIdx: number;
    groundY: number;
  }>();
  plan.groundObjects.forEach((groundObject, index) => {
    if (
      groundObject.role !== "target" ||
      !world.ds.vehicles.some((candidate) => candidate.id === groundObject.vehicleTypeId)
    ) {
      return;
    }
    const groundY = groundElevation(groundObject);
    if (groundY === undefined) return;
    primaryGroundObjectIds.set(index, {
      vehicleIdx: ids.take(),
      entityIdx: ids.take(),
      groundY
    });
  });
  const lc: string[] = [];
  const lcId = (text: string): number => {
    lc.push(ascii(text.replace(/[\r\n]+/g, " ")));
    return lc.length - 1;
  };
  const subtitleBlock = (
    index: number,
    name: string,
    text: string,
    position: { x: number; y: number; z: number },
    duration = 8
  ): string => block("MCU_TR_Subtitle", [
    ["Index", index],
    ["Name", q(name)],
    ["Desc", q("")],
    ["Targets", "[]"],
    ["Objects", "[]"],
    ["XPos", position.x], ["YPos", position.y], ["ZPos", position.z],
    ["XOri", 0], ["YOri", 0], ["ZOri", 0],
    ["Enabled", 1]
  ], [
    "SubtitleInfo",
    "{",
    `  Duration = ${duration};`,
    "  FontSize = 24;",
    "  HAlign = 1;",
    "  VAlign = 0;",
    "  RColor = 190;",
    "  GColor = 220;",
    "  BColor = 255;",
    `  LCText = ${lcId(text)};`,
    "}",
    "",
    `Coalitions = [${sq.side === "allied" ? 1 : 2}];`
  ]);

  const lcName = lcId(missionName);
  const lcDesc = lcId(briefingHtml(briefing));
  const lcAuthor = lcId(author);

  const parts: string[] = [];
  parts.push("# Mission File Version = 1.0;", "");

  const w = plan.weather;
  parts.push(
    block("Options", [
      ["LCName", lcName],
      ["LCDesc", lcDesc],
      ["LCAuthor", lcAuthor],
      ["PlayerConfig", q("")],
      ["Time", `${plan.timeHHMM}:0`],
      ["Date", toMissionDate(plan.date)],
      ["HMap", q(seasonDef.hmap)],
      ["Textures", q(seasonDef.textures)],
      ["Forests", q(seasonDef.forests)],
      ["Layers", q("")],
      ["GuiMap", q(map.guiMap)],
      ["SeasonPrefix", q(seasonDef.seasonPrefix)],
      ["MissionType", SINGLE_PLAYER_MISSION_TYPE],
      ["AqmId", 0],
      ["CloudLevel", w.entry.cloudLevel],
      ["CloudHeight", w.entry.cloudHeight],
      ["PrecLevel", w.entry.precLevel],
      ["PrecType", w.entry.precType],
      ["CloudConfig", q(normalizeWeatherConfig(w.entry.cloudConfig))],
      ["SeaState", 0],
      ["Turbulence", w.entry.turbulence],
      ["TempPressLevel", 0],
      ["Temperature", w.temperature],
      ["Pressure", 760]
    ], [
      "Haze = 0.6;",
      "LayerFog = 1;",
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
      "    202 : 2;",
      "    203 : 2;",
      "    301 : 3;",
      "    302 : 3;",
      "    303 : 3;",
      "    304 : 3;",
      "    305 : 3;",
      "    401 : 4;",
      "    402 : 4;",
      "    901 : 6;",
      "    902 : 7;",
      "    903 : 8;",
      "    904 : 9;",
      "}"
    ])
  );

  const country = countryFor(sq.side, sq.service);
  const opposingSide = sq.side === "allied" ? "axis" : "allied";
  const opposingService = world.squadronsOnMap(mapId).find((candidate) => candidate.side === opposingSide)?.service;
  const opposingCountry = countryFor(opposingSide, opposingService);
  const friendlyFields = world.ds.airfields.filter((field) =>
    field.mapId === mapId && field.side === sq.side
  );
  const basedSquadrons = world.squadronsOnMap(mapId).filter((candidate) => candidate.side === sq.side);
  const servicePropBase = sq.service === "vvs"
    ? "static_zis_fuel"
    : sq.service === "luftwaffe"
      ? "static_opel_fuel"
      : "static_gmc-cckw-fuel";
  const airfieldAssets = theaterProfileForMap(map).airfield;
  const fallbackHangarBase = airfieldAssets.primaryHangar;
  const fallbackStaticPlaneSlots = [
    { forwardM: 15, rightM: -34, headingDelta: 1 },
    { forwardM: 15, rightM: 34, headingDelta: -1 },
    { forwardM: -42, rightM: -34, headingDelta: 2 },
    { forwardM: -42, rightM: 34, headingDelta: -2 },
    { forwardM: -99, rightM: -34, headingDelta: 1 },
    { forwardM: -99, rightM: 34, headingDelta: -1 },
    { forwardM: -165, rightM: -62, headingDelta: 2 },
    { forwardM: -165, rightM: 62, headingDelta: -2 },
    { forwardM: -225, rightM: -72, headingDelta: 1 },
    { forwardM: -225, rightM: 72, headingDelta: -1 }
  ];
  const pushAirfieldScenery = (
    name: string,
    base: string,
    position: { x: number; y: number; z: number },
    heading: number,
    durability: number,
    objectCountry = country
  ) => {
    const asset = blockAsset(base);
    parts.push(
      block("Block", [
        ["Name", q(name)],
        ["Index", ids.take()],
        ["LinkTrId", 0],
        ["XPos", position.x], ["YPos", position.y], ["ZPos", position.z],
        ["XOri", 0], ["YOri", (heading + 360) % 360], ["ZOri", 0],
        ["Model", q(asset.model)],
        ["Script", q(asset.script)],
        ["Country", objectCountry],
        ["Desc", q("")],
        ["Durability", durability],
        ["DamageReport", 50],
        ["DamageThreshold", 1],
        ["DeleteAfterDeath", 1]
      ])
    );
  };
  const pushStaticAircraft = (
    field: Airfield,
    typeId: string,
    index: number,
    position: { x: number; z: number },
    y: number,
    heading: number,
    objectCountry = country
  ) => {
    const aircraft = world.aircraftType(typeId);
    const asset = blockAsset(STATIC_AIRCRAFT_BASENAME[typeId]);
    parts.push(
      block("Block", [
        ["Name", q(`${field.name} parked ${aircraft.name} ${index + 1}`)],
        ["Index", ids.take()],
        ["LinkTrId", 0],
        ["XPos", position.x], ["YPos", y + 0.15], ["ZPos", position.z],
        ["XOri", 0], ["YOri", (heading + 360) % 360], ["ZOri", 0],
        ["Model", q(asset.model)],
        ["Script", q(asset.script)],
        ["Country", objectCountry],
        ["Desc", q("")],
        ["Durability", 1000],
        ["DamageReport", 50],
        ["DamageThreshold", 1],
        ["DeleteAfterDeath", 1]
      ])
    );
  };
  const pushAirfieldWindsock = (
    name: string,
    position: { x: number; y: number; z: number },
    heading: number,
    model: string,
    script: string,
    objectCountry: number
  ) => {
    parts.push(
      block("Flag", [
        ["Name", q(name)],
        ["Index", ids.take()],
        ["LinkTrId", 0],
        ["XPos", position.x], ["YPos", position.y], ["ZPos", position.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["Model", q(model)],
        ["Desc", q("")],
        ["Script", q(script)],
        ["Country", objectCountry],
        ["StartHeight", 0],
        ["SpeedFactor", 1],
        ["BlockThreshold", 1],
        ["Radius", 1000],
        ["Type", 0],
        ["CountPlanes", 1],
        ["CountVehicles", 1]
      ])
    );
  };
  const pushAirfieldSupportVehicle = (
    name: string,
    position: { x: number; y: number; z: number },
    heading: number,
    model: string,
    script: string,
    objectCountry: number
  ) => {
    const vehicleIdx = ids.take();
    const entityIdx = ids.take();
    parts.push(
      block("Vehicle", [
        ["Name", q(name)],
        ["Index", vehicleIdx],
        ["LinkTrId", entityIdx],
        ["XPos", position.x], ["YPos", position.y], ["ZPos", position.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["Script", q(script)],
        ["Model", q(model)],
        ["Desc", q("")],
        ["Country", objectCountry],
        ["NumberInFormation", 0],
        ["Vulnerable", 1],
        ["Engageable", 1],
        ["LimitAmmo", 0],
        ["AILevel", 1],
        ["DamageReport", 50],
        ["DamageThreshold", 1],
        ["DeleteAfterDeath", 0],
        ["CoopStart", 0],
        ["Spotter", -1],
        ["BeaconChannel", 0],
        ["Callsign", 0],
        ["PayloadId", 0],
        ["WMMask", 1],
        ["Fuel", 1],
        ["Callnum", 0],
        ["Skin", q("")]
      ]),
      block("MCU_TR_Entity", [
        ["Index", entityIdx],
        ["Name", q(`${name} entity`)],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", "[]"],
        ["XPos", position.x], ["YPos", position.y + 0.2], ["ZPos", position.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["Enabled", 1],
        ["MisObjID", vehicleIdx]
      ])
    );
  };

  const occupiedByAirfield = new Map<string, GroundPoint[]>();
  const populationByAirfield = new Map(
    (plan.airfieldPopulations ?? []).map((population) => [population.airfieldId, population])
  );
  const fieldsToPopulate = populationByAirfield.size
    ? [...populationByAirfield.keys()].map((airfieldId) => world.airfield(airfieldId))
    : friendlyFields;
  for (const field of fieldsToPopulate) {
    const parking = airfieldParking(field);
    const occupied: GroundPoint[] = [];
    const plannedPopulation = populationByAirfield.get(field.id);
    if (plannedPopulation) {
      const objectCountry = countryFor(plannedPopulation.side, plannedPopulation.service);
      for (const item of plannedPopulation.support) {
        occupied.push(item);
        const reservesHomeServicePoint =
          field.id === plan.homeField.id &&
          item.kind === "fuel" &&
          item.label === "fuel truck";
        if (reservesHomeServicePoint) continue;
        const name = `${field.name} ${item.label}`;
        if (item.asset.type === "block") {
          pushAirfieldScenery(
            name,
            item.asset.base,
            item,
            item.heading,
            item.asset.durability,
            objectCountry
          );
        } else if (item.asset.type === "flag") {
          pushAirfieldWindsock(
            name,
            item,
            item.heading,
            item.asset.model,
            item.asset.script,
            objectCountry
          );
        } else {
          pushAirfieldSupportVehicle(
            name,
            item,
            item.heading,
            item.asset.model,
            item.asset.script,
            objectCountry
          );
        }
      }
      plannedPopulation.staticAircraft.forEach((aircraft, index) => {
        pushStaticAircraft(
          field,
          aircraft.typeId,
          index,
          aircraft,
          aircraft.y,
          aircraft.heading,
          objectCountry
        );
        occupied.push(aircraft);
      });
      occupied.push(...plannedPopulation.parkingSlots);
      occupiedByAirfield.set(field.id, occupied);
      continue;
    }

    const fieldTypeIds = [...new Set(basedSquadrons
      .filter((candidate) => world.squadronAirfield(candidate, plan.date).id === field.id)
      .map((candidate) => world.squadronAircraftType(candidate, plan.date).id)
      .filter((typeId) => STATIC_AIRCRAFT_BASENAME[typeId]))];
    const fallbackTypeId = STATIC_AIRCRAFT_BASENAME[plan.aircraftTypeId]
      ? plan.aircraftTypeId
      : Object.keys(STATIC_AIRCRAFT_BASENAME)[0];
    const staticTypeIds = fieldTypeIds.length ? fieldTypeIds : [fallbackTypeId];
    const desiredStaticPlanes = field.id === plan.homeField.id ? 10 : 6;
    let staticPlaneIndex = 0;

    if (field.populationAnchors?.length) {
      for (const [anchorIndex, anchor] of field.populationAnchors.entries()) {
        pushAirfieldScenery(
          `${field.name} parking composition ${anchorIndex + 1}`,
          anchor.base,
          anchor,
          anchor.heading,
          anchor.base.includes("caponiers") ? 25000 : 20000
        );
        occupied.push(anchor);
        for (const hotspot of AIRFIELD_PLANE_HOTSPOTS[anchor.base] ?? []) {
          if (staticPlaneIndex >= desiredStaticPlanes) break;
          const position = offsetAt(
            anchor,
            anchor.heading + hotspot.angleDeg,
            hotspot.distanceM,
            0
          );
          const typeId = staticTypeIds[staticPlaneIndex % staticTypeIds.length];
          pushStaticAircraft(
            field,
            typeId,
            staticPlaneIndex,
            position,
            anchor.y,
            anchor.heading + hotspot.angleDeg + 180
          );
          occupied.push(position);
          staticPlaneIndex++;
        }
      }
    } else {
      const fallbackScenery = [
        { base: fallbackHangarBase, forwardM: -195, rightM: 0, headingDelta: 180, durability: 15000 },
        { base: "arf_nets_3_3", forwardM: -105, rightM: -115, headingDelta: 0, durability: 1500 },
        { base: "arf_nets_3_3", forwardM: -105, rightM: 115, headingDelta: 180, durability: 1500 },
        { base: "arf_gsm_2", forwardM: 65, rightM: 135, headingDelta: 90, durability: 10000 },
        { base: servicePropBase, forwardM: 45, rightM: 105, headingDelta: 90, durability: 1000 }
      ];
      fallbackScenery.forEach((item, index) => {
        const position = clearAirfieldPosition(
          field,
          parking,
          item.forwardM,
          item.rightM,
          occupied,
          150
        );
        if (!position) return;
        pushAirfieldScenery(
          `${field.name} airfield scenery ${index + 1}`,
          item.base,
          { ...position, y: parking.y },
          parking.heading + item.headingDelta,
          item.durability
        );
        occupied.push(position);
      });
    }

    let fallbackSlotIndex = 0;
    while (
      staticPlaneIndex < desiredStaticPlanes &&
      fallbackSlotIndex < fallbackStaticPlaneSlots.length
    ) {
      const slot = fallbackStaticPlaneSlots[fallbackSlotIndex++];
      const position = clearAirfieldPosition(
        field,
        parking,
        slot.forwardM,
        slot.rightM,
        occupied,
        55
      );
      if (!position) continue;
      const typeId = staticTypeIds[staticPlaneIndex % staticTypeIds.length];
      pushStaticAircraft(
        field,
        typeId,
        staticPlaneIndex,
        position,
        parking.y,
        parking.heading + slot.headingDelta
      );
      occupied.push(position);
      staticPlaneIndex++;
    }

    const anchoredInfrastructure = new Set(
      (field.sceneryAnchors ?? []).map((anchor) => anchor.name)
    );
    for (const anchor of field.sceneryAnchors ?? []) {
      pushAirfieldScenery(
        `${field.name} ${anchor.name}`,
        anchor.base,
        anchor,
        anchor.heading,
        anchor.durability
      );
      occupied.push(anchor);
    }

    const hasHangarComposition = field.populationAnchors?.some(
      (anchor) => anchor.base.includes("hangar")
    ) ?? false;
    const hasFallbackInfrastructure = !field.populationAnchors?.length;
    const supplementalHangars = hasHangarComposition || hasFallbackInfrastructure
      ? [{ base: fallbackHangarBase, forwardM: -245, rightM: 125, headingDelta: 180 }]
      : [
        { base: fallbackHangarBase, forwardM: -245, rightM: -125, headingDelta: 180 },
        {
          base: airfieldAssets.secondaryHangar,
          forwardM: -245,
          rightM: 125,
          headingDelta: 180
        }
      ];
    const infrastructure = [
      {
        name: "control tower",
        base: "arf_tower_2",
        forwardM: 95,
        rightM: -145,
        headingDelta: 90,
        durability: 10000
      },
      ...supplementalHangars.map((hangar, index) => ({
        name: `maintenance hangar ${index + 1}`,
        ...hangar,
        durability: 20000
      })),
      ...(field.populationAnchors?.length
        ? [{
          name: "fuel stores",
          base: "arf_gsm_2",
          forwardM: -55,
          rightM: 185,
          headingDelta: 90,
          durability: 10000
        }]
        : []),
      {
        name: "ammunition stores",
        base: "arf_ammo_2",
        forwardM: -125,
        rightM: 235,
        headingDelta: 90,
        durability: 5000
      },
      ...(field.id === plan.homeField.id
        ? [{
          name: "operations dugouts",
          base: "arf_dugouts_2",
          forwardM: 30,
          rightM: -220,
          headingDelta: 0,
          durability: 3000
        }]
        : [])
    ];
    infrastructure.forEach((item) => {
      if (anchoredInfrastructure.has(item.name)) return;
      const position = clearAirfieldPosition(
        field,
        parking,
        item.forwardM,
        item.rightM,
        occupied,
        160
      );
      if (!position) return;
      pushAirfieldScenery(
        `${field.name} ${item.name}`,
        item.base,
        { ...position, y: parking.y },
        parking.heading + item.headingDelta,
        item.durability
      );
      occupied.push(position);
    });
    occupiedByAirfield.set(field.id, occupied);
  }

  const homeData = world.airfield(plan.homeField.id);
  const homeParking = airfieldParking(homeData);
  const fieldService = plan.fieldService ?? {
    repairAvailable: true,
    rehealAvailable: true,
    rearmAvailable: true,
    refuelAvailable: true,
    repairTimeSec: 1,
    rehealTimeSec: 1,
    rearmTimeSec: 1,
    refuelTimeSec: 1,
    radiusM: 300,
    startingFuelFraction: 0.75,
    label: "FIELD SERVICE | REPAIR / REARM / REFUEL",
    description: `Service point at ${homeData.name}; operate within 300 m of the marker.`
  };
  const plannedServicePosition = populationByAirfield
    .get(homeData.id)
    ?.support.find((item) => item.kind === "fuel" && item.label === "fuel truck");
  const occupiedHomePositions = occupiedByAirfield.get(homeData.id) ?? [];
  const servicePosition = clearHomeServicePosition(
    homeData,
    occupiedHomePositions,
    fieldService.radiusM
  ) ?? plannedServicePosition ?? clearAirfieldPosition(
      homeData,
      homeParking,
      45,
      125,
      occupiedHomePositions,
      60
    );
  const serviceTrucks = world.vehiclesFor(sq.side, "truck", mapId);
  const preferredServiceTruckIds = theaterProfileForMap(map).convoy[sq.side].trucks;
  const serviceTruck =
    serviceTrucks.find((candidate) => candidate.id === plan.serviceVehicleTypeId) ??
    serviceTrucks.find((candidate) => preferredServiceTruckIds.includes(candidate.id)) ??
    serviceTrucks[0];
  if (serviceTruck && servicePosition) {
    const serviceVehicleIdx = ids.take();
    const serviceEntityIdx = ids.take();
    const serviceIconIdx = ids.take();
    parts.push(
      block("Vehicle", [
        ["Name", q(`${homeData.name} repair rearm refuel service`)],
        ["Index", serviceVehicleIdx],
        ["LinkTrId", serviceEntityIdx],
        ["XPos", servicePosition.x], ["YPos", homeParking.y], ["ZPos", servicePosition.z],
        ["XOri", 0], ["YOri", (homeParking.heading + 90) % 360], ["ZOri", 0],
        ["Script", q(serviceTruck.script)],
        ["Model", q(serviceTruck.model)],
        ["Desc", q("")],
        ["Country", country],
        ["NumberInFormation", 0],
        ["Vulnerable", 0],
        ["Engageable", 0],
        ["LimitAmmo", 0],
        ["AILevel", 0],
        ["DamageReport", 50],
        ["DamageThreshold", 1],
        ["DeleteAfterDeath", 0],
        ["CoopStart", 0],
        ["Spotter", -1],
        ["BeaconChannel", 0],
        ["Callsign", 0],
        ["PayloadId", 0],
        ["WMMask", 1],
        ["Fuel", 1],
        ["Callnum", 0],
        ["Skin", q("")],
        ["RepairFriendlies", fieldService.repairAvailable ? 1 : 0],
        ["RehealFriendlies", fieldService.rehealAvailable ? 1 : 0],
        ["RearmFriendlies", fieldService.rearmAvailable ? 1 : 0],
        ["RefuelFriendlies", fieldService.refuelAvailable ? 1 : 0],
        ["RepairTime", fieldService.repairAvailable ? 1 : 0],
        ["RehealTime", fieldService.rehealAvailable ? 1 : 0],
        ["RearmTime", fieldService.rearmAvailable ? 1 : 0],
        ["RefuelTime", fieldService.refuelAvailable ? 1 : 0],
        ["MaintenanceRadius", fieldService.radiusM],
        ["TCode", q("")],
        ["TCodeColor", q("")]
      ]),
      block("MCU_TR_Entity", [
        ["Index", serviceEntityIdx],
        ["Name", q("Airfield service entity")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", "[]"],
        ["XPos", servicePosition.x], ["YPos", homeParking.y + 0.2], ["ZPos", servicePosition.z],
        ["XOri", 0], ["YOri", (homeParking.heading + 90) % 360], ["ZOri", 0],
        ["Enabled", 1],
        ["MisObjID", serviceVehicleIdx]
      ]),
      block("MCU_Icon", [
        ["Index", serviceIconIdx],
        ["Targets", "[]"],
        ["Objects", "[]"],
        ["XPos", servicePosition.x], ["YPos", homeParking.y], ["ZPos", servicePosition.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Enabled", 1],
        ["LCName", lcId(fieldService.label)],
        ["LCDesc", lcId(fieldService.description)],
        ["IconId", MAP_ICON_WAYPOINT],
        ["RColor", 40],
        ["GColor", 255],
        ["BColor", 40],
        ["LineType", 0]
      ], [`Coalitions = [${sq.side === "allied" ? 1 : 2}];`])
    );
  }

  const wp0 = plan.waypoints[0];
  const startHeading = plan.airStart
    ? headingFrom(wp0, plan.waypoints[1] ?? plan.target)
    : plan.homeField.heading;
  const startAlt = plan.airStart ? Math.max(500, wp0.altM) : (plan.homeField.y ?? 0);
  const flightEntities: number[] = [];

  plan.crew.forEach((slot, i) => {
    const planeIdx = ids.take();
    const entIdx = ids.take();
    flightEntities.push(entIdx);
    const slotType = world.aircraftType(slot.aircraftTypeId ?? plan.aircraftTypeId);
    const offsetBack = i * 120;
    const offsetSide = (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 90;
    const rad = (startHeading * Math.PI) / 180;
    const px = wp0.x - Math.cos(rad) * offsetBack - Math.sin(rad) * offsetSide;
    const pz = wp0.z - Math.sin(rad) * offsetBack + Math.cos(rad) * offsetSide;
    const payload = slotType.payloads.find((p) => p.id === slot.payloadId) ?? slotType.payloads[0];
    const ai = slot.isPlayerSeat ? 0 : Math.max(1, Math.min(3, Math.round(1 + sq.quality * 2)));
    const tCode = code(slot.marking, String(i + 1));
    const tCodeColor = sq.side === "axis" ? "000" : "111";
    const leaderEnt = flightEntities[0];

    parts.push(
      block("Plane", [
        ["Name", q(crewPlaneName(slot.pilotName, slot.marking))],
        ["Index", planeIdx],
        ["LinkTrId", entIdx],
        ["XPos", px], ["YPos", startAlt], ["ZPos", pz],
        ["XOri", 0], ["YOri", startHeading], ["ZOri", 0],
        ["Script", q(slotType.script)],
        ["Model", q(slotType.model)],
        ["Country", country],
        ["Desc", q("")],
        ["Skin", q("")],
        ["AILevel", ai],
        ["CoopStart", 0],
        ["NumberInFormation", i],
        ["Vulnerable", slot.isPlayerSeat && plan.playerInvulnerable ? 0 : 1],
        ["Engageable", 1], ["LimitAmmo", 1],
        ["StartInAir", plan.airStart ? 0 : 1],
        ["Callsign", 1], ["Callnum", i + 1],
        ["Time", 60],
        ["DamageReport", 50], ["DamageThreshold", 1],
        ["PayloadId", payload.id],
        ["WMMask", payload.wmMask],
        ["AiRTBDecision", 1],
        ["DeleteAfterDeath", 1],
        ["Spotter", -1],
        ["Fuel", fieldService.startingFuelFraction],
        ["TCode", q(tCode)],
        ["TCodeColor", q(tCodeColor)]
      ]),
      block("MCU_TR_Entity", [
        ["Index", entIdx], ["Name", q("Plane entity")], ["Desc", q("")],
        ["Targets", i === 0 ? "[]" : `[${leaderEnt}]`], ["Objects", "[]"],
        ["XPos", px], ["YPos", startAlt], ["ZPos", pz],
        ["XOri", 0], ["YOri", startHeading], ["ZOri", 0],
        ["Enabled", 1], ["MisObjID", planeIdx]
      ])
    );
  });

  const beginIdx = ids.take();
  const startTimerIdx = ids.take();
  const leaderEnt = flightEntities[0];
  const routeWps = plan.waypoints.slice(1);
  const wpIdx: number[] = routeWps.map(() => ids.take());
  const playerApproachRouteIndex = plan.waypoints.length - 2;
  const playerLandingRouteIndex = plan.waypoints.length - 1;
  const hasPlayerRecoveryRoute =
    playerApproachRouteIndex > 1 &&
    plan.waypoints[playerApproachRouteIndex]?.label.startsWith("Approach ") &&
    plan.waypoints[playerLandingRouteIndex]?.action === "land";
  const playerRecoveryActivationRouteIndex = playerApproachRouteIndex - 1;
  const playerAiRecoveries = hasPlayerRecoveryRoute
    ? plan.crew.flatMap((slot, index) => slot.isPlayerSeat
        ? []
        : [{
            entityIdx: flightEntities[index],
            label: slot.marking,
            checkZoneIdx: ids.take(),
            deactivateIdx: ids.take(),
            forceCompleteIdx: ids.take(),
            redirectTimerIdx: ids.take(),
            approachIdx: ids.take(),
            landIdx: ids.take()
          }])
    : [];
  const playerCoverCommandIdx = plan.playerCover ? ids.take() : undefined;
  const playerCoverForceCompleteIdx = plan.playerCover ? ids.take() : undefined;
  const playerCoverTimerIdx = plan.playerCover ? ids.take() : undefined;
  const playerCoverTimerDeactivateIdx = plan.playerCover ? ids.take() : undefined;
  const playerCoverResumeWaypointIdx = plan.playerCover
    ? wpIdx[plan.playerCover.resumeWaypointIndex - 1]
    : undefined;
  const objectiveIdx = ids.take();
  const groundObjectiveKinds = new Set([
    "ground_units", "convoy", "artillery", "rail", "bridge", "shipping", "airfield"
  ]);
  const objectiveFlightIds = new Set(plan.airObjectiveFlightIds ?? []);
  const objectivePackageFlights = (plan.ambientFlights ?? []).filter((flight) =>
    flight.flightId !== undefined && objectiveFlightIds.has(flight.flightId)
  );
  const enemyAircraftCount =
    plan.enemyFlights.reduce((sum, flight) => sum + flight.count, 0) +
    objectivePackageFlights.reduce((sum, flight) => sum + flight.count, 0);
  const airCombatObjective = enemyAircraftCount > 0 &&
    (
      ["enemy_aircraft", "patrol_zone", "front_sector"].includes(plan.target.kind) ||
      objectivePackageFlights.length > 0
    );
  const targetGroundObjectCount = plan.groundObjects.filter((object) => object.role === "target").length;
  const groundCombatObjective = targetGroundObjectCount > 0 && groundObjectiveKinds.has(plan.target.kind);
  const objectivePockets = plan.objectivePockets ?? [];
  const requiredAirKills = airCombatObjective
    ? Math.max(1, Math.ceil(enemyAircraftCount * (plan.target.kind === "enemy_aircraft" ? 0.67 : 0.5)))
    : 0;
  const requiredGroundKills = groundCombatObjective
    ? objectivePockets.length
      ? objectivePockets.length
      : Math.max(1, Math.ceil(targetGroundObjectCount * 0.6))
    : 0;
  const airObjectiveCounterIdx = airCombatObjective ? ids.take() : null;
  const groundObjectiveCounterIdx = groundCombatObjective ? ids.take() : null;
  const pocketCounterIdxById = new Map(
    objectivePockets.map((pocket) => [pocket.id, ids.take()] as const)
  );
  const launchMessageIdx = ids.take();
  const ingressMessageIdx = ids.take();
  const successMessageIdx = ids.take();
  const firstObjectiveWaypoint = Math.max(
    0,
    routeWps.findIndex((wp) => wp.action === "target" || wp.action === "patrol")
  );
  const lastWaypointWithAction = (action: string): number => routeWps.reduce(
    (last, waypoint, index) => waypoint.action === action ? index : last,
    -1
  );
  let navigationCompletionWaypoint = firstObjectiveWaypoint;
  if (["ferry", "recon_area", "friendly_flight"].includes(plan.target.kind)) {
    navigationCompletionWaypoint = lastWaypointWithAction("land");
  } else if (["patrol_zone", "front_sector"].includes(plan.target.kind)) {
    navigationCompletionWaypoint = lastWaypointWithAction("patrol");
  }
  const ingressWaypoint = routeWps.findIndex((wp) => wp.action === "ingress");
  const beginTargets = [startTimerIdx];

  routeWps.forEach((wp, i) => {
    const targets = i < routeWps.length - 1 ? [wpIdx[i + 1]] : [];
    const fullRouteIndex = i + 1;
    if (
      plan.playerCover &&
      fullRouteIndex === plan.playerCover.startWaypointIndex &&
      playerCoverCommandIdx !== undefined &&
      playerCoverTimerIdx !== undefined
    ) {
      targets.splice(0, targets.length, playerCoverCommandIdx, playerCoverTimerIdx);
    }
    if (i === ingressWaypoint) targets.push(ingressMessageIdx);
    if (fullRouteIndex === playerRecoveryActivationRouteIndex) {
      targets.push(...playerAiRecoveries.map((recovery) => recovery.checkZoneIdx));
    }
    if (
      !airCombatObjective &&
      !groundCombatObjective &&
      i === navigationCompletionWaypoint
    ) {
      targets.push(objectiveIdx, successMessageIdx);
    }
    parts.push(
      block("MCU_Waypoint", [
        ["Index", wpIdx[i]],
        ["Name", q(wp.label)],
        ["Desc", q("")],
        ["Targets", idList(targets)],
        ["Objects", `[${leaderEnt}]`],
        ["XPos", wp.x], ["YPos", wp.altM], ["ZPos", wp.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Area", 1000],
        ["Speed", Math.round(wp.speedKph)],
        ["Priority", 1]
      ])
    );
  });

  if (playerAiRecoveries.length) {
    const approach = plan.waypoints[playerApproachRouteIndex];
    const landing = plan.waypoints[playerLandingRouteIndex];
    playerAiRecoveries.forEach((recovery) => {
      parts.push(
        block("MCU_CheckZone", [
          ["Index", recovery.checkZoneIdx],
          ["Name", q(`Player AI ${recovery.label} home-field guard`)],
          ["Desc", q("")],
          ["Targets", idList([
            recovery.deactivateIdx,
            recovery.forceCompleteIdx,
            recovery.redirectTimerIdx
          ])],
          ["Objects", `[${recovery.entityIdx}]`],
          ["XPos", landingField.x], ["YPos", landingField.y ?? 0], ["ZPos", landingField.z],
          ["XOri", 0], ["YOri", landingField.heading], ["ZOri", 0],
          ["Zone", 10_000],
          ["Closer", 1],
          ["Cylinder", 1]
        ]),
        block("MCU_Deactivate", [
          ["Index", recovery.deactivateIdx],
          ["Name", q(`Player AI ${recovery.label} close home-field guard`)],
          ["Desc", q("")],
          ["Targets", `[${recovery.checkZoneIdx}]`],
          ["Objects", "[]"],
          ["XPos", landingField.x], ["YPos", landingField.y ?? 0], ["ZPos", landingField.z],
          ["XOri", 0], ["YOri", landingField.heading], ["ZOri", 0]
        ]),
        block("MCU_CMD_ForceComplete", [
          ["Index", recovery.forceCompleteIdx],
          ["Name", q(`Player AI ${recovery.label} stop combat near home`)],
          ["Desc", q("")],
          ["Targets", "[]"],
          ["Objects", `[${recovery.entityIdx}]`],
          ["XPos", landingField.x], ["YPos", landingField.y ?? 0], ["ZPos", landingField.z],
          ["XOri", 0], ["YOri", landingField.heading], ["ZOri", 0],
          ["Priority", 2],
          ["EmergencyOrdnanceDrop", 0]
        ]),
        block("MCU_Timer", [
          ["Index", recovery.redirectTimerIdx],
          ["Name", q(`Player AI ${recovery.label} recovery redirect`)],
          ["Desc", q("")],
          ["Targets", `[${recovery.approachIdx}]`],
          ["Objects", "[]"],
          ["XPos", landingField.x], ["YPos", landingField.y ?? 0], ["ZPos", landingField.z],
          ["XOri", 0], ["YOri", landingField.heading], ["ZOri", 0],
          ["Time", 2],
          ["Random", 100]
        ]),
        block("MCU_Waypoint", [
          ["Index", recovery.approachIdx],
          ["Name", q(`Player AI ${recovery.label} landing approach`)],
          ["Desc", q("")],
          ["Targets", `[${recovery.landIdx}]`],
          ["Objects", `[${recovery.entityIdx}]`],
          ["XPos", approach.x], ["YPos", approach.altM], ["ZPos", approach.z],
          ["XOri", 0], ["YOri", landingField.heading], ["ZOri", 0],
          ["Area", 3000],
          ["Speed", Math.round(approach.speedKph)],
          ["Priority", 0]
        ]),
        block("MCU_CMD_Land", [
          ["Index", recovery.landIdx],
          ["Name", q(`Player AI ${recovery.label} land`)],
          ["Desc", q("")],
          ["Targets", "[]"],
          ["Objects", `[${recovery.entityIdx}]`],
          ["XPos", landingField.x], ["YPos", landingField.y ?? landing.altM], ["ZPos", landingField.z],
          ["XOri", 0], ["YOri", landingField.heading], ["ZOri", 0],
          ["Priority", 1]
        ])
      );
    });
  }

  parts.push(
    block("MCU_Timer", [
      ["Index", startTimerIdx], ["Name", q("Route start")], ["Desc", q("")],
      ["Targets", idList([wpIdx[0], launchMessageIdx])], ["Objects", "[]"],
      ["XPos", wp0.x], ["YPos", startAlt], ["ZPos", wp0.z],
      ["XOri", 0], ["YOri", startHeading], ["ZOri", 0],
      ["Time", 5], ["Random", 100]
    ])
  );

  const iconIdx: number[] = plan.waypoints.map(() => ids.take());
  const mapObjectiveWaypoint = Math.max(
    0,
    plan.waypoints.findIndex((wp) => wp.action === "target" || wp.action === "patrol")
  );
  const mapReturnWaypoint = plan.waypoints.reduce(
    (last, waypoint, index) => waypoint.action === "target" || waypoint.action === "patrol" ? index : last,
    mapObjectiveWaypoint
  );
  const escortRendezvousFlight = plan.ambientFlights?.find((flight) =>
    flight.purpose === "friendly_strike" && flight.rendezvousHold
  );
  plan.waypoints.forEach((wp, i) => {
    const next = i < plan.waypoints.length - 1 ? `[${iconIdx[i + 1]}]` : "[]";
    const isEscortRendezvous =
      escortRendezvousFlight?.rendezvousHold !== undefined &&
      plan.playerCover?.targetFlightId === escortRendezvousFlight.flightId &&
      i === plan.playerCover?.startWaypointIndex;
    const iconId = wp.action === "land"
      ? MAP_ICON_LAND
      : (i === mapObjectiveWaypoint ? MAP_ICON_OBJECTIVE : MAP_ICON_WAYPOINT);
    const lineType = i < mapReturnWaypoint ? ROUTE_LINE_OUTBOUND : ROUTE_LINE_RETURN;
    parts.push(
      block("MCU_Icon", [
        ["Index", iconIdx[i]],
        ["Targets", next],
        ["Objects", "[]"],
        ["XPos", wp.x], ["YPos", wp.altM], ["ZPos", wp.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Enabled", 1],
        ["LCName", lcId(isEscortRendezvous
          ? `ESCORT RENDEZVOUS | ${escortRendezvousFlight.count} AIRCRAFT HOLDING`
          : routeIconLabel(wp, i, landingField.name))],
        ["LCDesc", lcId(isEscortRendezvous
          ? "Rally with the friendly strike here. It will depart when your flight comes within 5 km."
          : routeIconDescription(wp, plan.waypoints[i + 1]))],
        ["IconId", iconId],
        ["RColor", isEscortRendezvous ? 45 : 0],
        ["GColor", isEscortRendezvous ? 200 : 0],
        ["BColor", isEscortRendezvous ? 120 : 10],
        ["LineType", lineType]
      ], [`Coalitions = [${sq.side === "allied" ? 1 : 2}];`])
    );
  });

  if ((plan.frontLine?.length ?? 0) >= 2) {
    const friendlyDepthSign = sq.side === "axis" ? map.axisDepthSignZ : -map.axisDepthSignZ;
    const contestedEdges = [
      {
        name: "FRIENDLY EDGE | CONTESTED FRONT",
        description: "Friendly-held ground ends along this edge of the contested zone.",
        offsetZ: friendlyDepthSign * CONTESTED_HALF_WIDTH_M,
        color: { r: 30, g: 100, b: 255 }
      },
      {
        name: "ENEMY EDGE | CONTESTED FRONT",
        description: "Enemy-held ground begins along this edge of the contested zone.",
        offsetZ: -friendlyDepthSign * CONTESTED_HALF_WIDTH_M,
        color: { r: 255, g: 45, b: 45 }
      }
    ];
    for (const edge of contestedEdges) {
      const edgeIds = plan.frontLine!.map(() => ids.take());
      plan.frontLine!.forEach((point, index) => {
        parts.push(
          block("MCU_Icon", [
            ["Index", edgeIds[index]],
            ["Targets", index < edgeIds.length - 1 ? `[${edgeIds[index + 1]}]` : "[]"],
            ["Objects", "[]"],
            ["XPos", point.x],
            ["YPos", 50],
            ["ZPos", Math.max(0, Math.min(map.sizeZ, point.z + edge.offsetZ))],
            ["XOri", 0], ["YOri", 0], ["ZOri", 0],
            ["Enabled", 1],
            ["LCName", lcId(edge.name)],
            ["LCDesc", lcId(edge.description)],
            ["IconId", 0],
            ["RColor", edge.color.r],
            ["GColor", edge.color.g],
            ["BColor", edge.color.b],
            ["LineType", FRONT_LINE_STYLE]
          ], [`Coalitions = [${sq.side === "allied" ? 1 : 2}];`])
        );
      });
    }
  }

  const activityCoalition = sq.side === "allied" ? 1 : 2;
  const pushActivityIcon = (
    name: string,
    description: string,
    position: { x: number; z: number },
    color: { r: number; g: number; b: number }
  ) => {
    parts.push(
      block("MCU_Icon", [
        ["Index", ids.take()],
        ["Targets", "[]"],
        ["Objects", "[]"],
        ["XPos", position.x],
        ["YPos", 50],
        ["ZPos", position.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Enabled", 1],
        ["LCName", lcId(name)],
        ["LCDesc", lcId(description)],
        ["IconId", MAP_ICON_WAYPOINT],
        ["RColor", color.r],
        ["GColor", color.g],
        ["BColor", color.b],
        ["LineType", 0]
      ], [`Coalitions = [${activityCoalition}];`])
    );
  };

  const airActivityGroups: Array<{
    purpose: NonNullable<MissionPlan["ambientFlights"]>[number]["purpose"];
    x: number;
    z: number;
    count: number;
  }> = [];
  const ambientFlights = plan.ambientFlights ?? [];
  const packagedFlights = new Set<(typeof ambientFlights)[number]>();
  for (const bombers of ambientFlights.filter((flight) =>
    flight.purpose === "enemy_bombing_raid" && flight.flightId
  )) {
    const escorts = ambientFlights.filter((flight) =>
      flight.purpose === "enemy_bomber_escort" &&
      flight.coverTargetFlightId === bombers.flightId
    );
    packagedFlights.add(bombers);
    escorts.forEach((flight) => packagedFlights.add(flight));
    const escortCount = escorts.reduce((sum, flight) => sum + flight.count, 0);
    pushActivityIcon(
      `REPORTED ENEMY BOMBER ROUTE | ${bombers.count} BOMBERS / ${escortCount} ESCORTS`,
      "Signals intelligence reports a coordinated enemy bombing package approaching this field.",
      bombers.attack,
      { r: 220, g: 95, b: 45 }
    );
  }
  for (const flight of ambientFlights) {
    if (packagedFlights.has(flight)) continue;
    const existing = airActivityGroups.find((group) =>
      group.purpose === flight.purpose &&
      dist(group, flight.attack) < 5000
    );
    if (existing) {
      const total = existing.count + flight.count;
      existing.x = (existing.x * existing.count + flight.attack.x * flight.count) / total;
      existing.z = (existing.z * existing.count + flight.attack.z * flight.count) / total;
      existing.count = total;
    } else {
      airActivityGroups.push({
        purpose: flight.purpose,
        x: flight.attack.x,
        z: flight.attack.z,
        count: flight.count
      });
    }
  }
  for (const group of airActivityGroups) {
    if (group.purpose === "friendly_patrol") {
      pushActivityIcon(
        `FRIENDLY PATROL AREA | ${group.count} AIRCRAFT`,
        "Friendly fighters are assigned to this patrol area during the sortie.",
        group,
        { r: 45, g: 150, b: 255 }
      );
    } else if (
      group.purpose === "friendly_strike" ||
      group.purpose === "friendly_bombing_raid"
    ) {
      pushActivityIcon(
        `${group.purpose === "friendly_bombing_raid" ? "FRIENDLY BOMBER SUPPORT" : "FRIENDLY STRIKE TARGET"} | ${group.count} AIRCRAFT`,
        group.purpose === "friendly_bombing_raid"
          ? "A friendly medium-bomber formation is assigned to attack this objective."
          : "The escorted friendly strike formation is assigned to attack this objective.",
        group,
        { r: 45, g: 180, b: 120 }
      );
    } else if (group.purpose === "enemy_fighter_probe") {
      pushActivityIcon(
        `ENEMY FIGHTER PROBE | ${group.count} AIRCRAFT`,
        "Enemy fighters are reported penetrating friendly airspace near an operational field.",
        group,
        { r: 255, g: 65, b: 55 }
      );
    } else if (
      group.purpose === "enemy_fighter_sortie" ||
      group.purpose === "enemy_scramble" ||
      group.purpose === "enemy_bomber_escort"
    ) {
      pushActivityIcon(
        `REPORTED ENEMY FIGHTER AREA | ${group.count} AIRCRAFT`,
        "Intelligence reports independent enemy fighter activity in this area.",
        group,
        { r: 255, g: 65, b: 55 }
      );
    } else {
      pushActivityIcon(
        `REPORTED ENEMY BOMBER ROUTE | ${group.count} AIRCRAFT`,
        "Signals intelligence reports an enemy bombing formation on this route.",
        group,
        { r: 220, g: 95, b: 45 }
      );
    }
  }

  const groundBattleGroups = new Map<string, MissionPlan["groundObjects"]>();
  const convoyGroups = new Map<string, MissionPlan["groundObjects"]>();
  for (const object of plan.groundObjects) {
    if (object.role === "ambient_combat" && object.engagementId) {
      const group = groundBattleGroups.get(object.engagementId) ?? [];
      group.push(object);
      groundBattleGroups.set(object.engagementId, group);
    }
    if (object.role === "ambient_convoy" && object.movement?.convoyId) {
      const group = convoyGroups.get(object.movement.convoyId) ?? [];
      group.push(object);
      convoyGroups.set(object.movement.convoyId, group);
    }
  }
  for (const [engagementId, objects] of groundBattleGroups) {
    const position = {
      x: objects.reduce((sum, object) => sum + object.x, 0) / objects.length,
      z: objects.reduce((sum, object) => sum + object.z, 0) / objects.length
    };
    pushActivityIcon(
      "ACTIVE GROUND BATTLE",
      `Ground fighting, tracer fire, and front-line flak around ${engagementId}.`,
      position,
      { r: 245, g: 155, b: 35 }
    );
  }
  for (const pocket of plan.objectivePockets ?? []) {
    pushActivityIcon(
      `${pocket.label.toUpperCase()} | DESTROY ${pocket.killThreshold} OF ${pocket.targetCount}`,
      "This assault pocket must meet its own destruction threshold before the overall objective can complete.",
      pocket,
      { r: 220, g: 105, b: 45 }
    );
  }
  for (const objects of convoyGroups.values()) {
    const leader = objects[0];
    const category = leader.movement?.category;
    const label = category === "supply_logistics"
      ? "MOVING SUPPLY AND LOGISTICS COLUMN"
      : category === "personnel"
      ? "MOVING PERSONNEL COLUMN"
      : category === "armored_detachment"
      ? "MOVING ARMORED BATTALION DETACHMENT"
      : "MOVING ROAD CONVOY";
    const description = category === "supply_logistics"
      ? "A supply and logistics column with mobile air defense is moving through this sector."
      : category === "personnel"
      ? "A personnel transport column with mobile air defense is moving through this sector."
      : category === "armored_detachment"
      ? "A tank battalion detachment with supporting transport and mobile air defense is moving through this sector."
      : "A road column is moving through this sector.";
    pushActivityIcon(
      label,
      description,
      leader,
      leader.side === sq.side
        ? { r: 65, g: 165, b: 105 }
        : { r: 210, g: 90, b: 65 }
    );
  }
  (plan.ambientEffects ?? [])
    .filter((effect) => effect.kind === "village_smoke")
    .forEach((effect, index) => {
      pushActivityIcon(
        `FRONT-LINE SMOKE ${index + 1}`,
        effect.label,
        effect,
        { r: 145, g: 135, b: 115 }
      );
    });

  const targetAltitude = plan.waypoints[mapObjectiveWaypoint]?.altM ?? 2000;
  const angels = Math.max(1, Math.round((targetAltitude * 3.28084) / 1000));
  const targetCallout = plan.target.description.includes(" near ")
    ? plan.target.description.slice(plan.target.description.lastIndexOf(" near ") + 6)
    : plan.target.description;
  parts.push(
    subtitleBlock(
      launchMessageIdx,
      "Ground control departure",
      `Ground Control: Blue Flight, proceed toward ${targetCallout}. Follow the marked route and climb to angels ${angels}.`,
      { x: wp0.x, y: startAlt, z: wp0.z },
      10
    ),
    subtitleBlock(
      ingressMessageIdx,
      "Ground control contact",
      `Ground Control: Blue Flight, bandits ahead near ${targetCallout}. Check your formation and watch for escorts.`,
      { x: plan.target.x, y: targetAltitude, z: plan.target.z },
      9
    ),
    subtitleBlock(
      successMessageIdx,
      "Ground control success",
      `Ground Control: Primary task complete. Blue Flight, recover at ${landingField.name}.`,
      { x: plan.target.x, y: targetAltitude, z: plan.target.z },
      9
    )
  );

  plan.enemyFlights.forEach((flight, flightIndex) => {
    if (!flight.route.length || flight.count < 1) return;

    const enemyType = world.aircraftType(flight.typeId);
    const enemySquadron = world.ds.squadrons.find((candidate) => candidate.id === flight.squadronId);
    const enemyCountry = countryFor(enemySquadron?.side ?? (sq.side === "allied" ? "axis" : "allied"), enemySquadron?.service);
    const start = flight.route[0];
    const next = flight.route[1] ?? plan.target;
    const heading = headingFrom(start, next);
    const headingRad = (heading * Math.PI) / 180;
    const enemyEntities: number[] = [];
    const payload = enemyType.payloads[0];

    for (let i = 0; i < flight.count; i++) {
      const planeIdx = ids.take();
      const entityIdx = ids.take();
      const leaderEntity = enemyEntities[0];
      enemyEntities.push(entityIdx);
      const offsetBack = i * 140;
      const offsetSide = (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 100;
      const x = start.x - Math.cos(headingRad) * offsetBack - Math.sin(headingRad) * offsetSide;
      const z = start.z - Math.sin(headingRad) * offsetBack + Math.cos(headingRad) * offsetSide;
      const aiLevel = Math.max(1, Math.min(4, Math.round(1 + flight.skill * 3)));

      parts.push(
        block("Plane", [
          ["Name", q(`Enemy flight ${flightIndex + 1}-${i + 1}`)],
          ["Index", planeIdx],
          ["LinkTrId", entityIdx],
          ["XPos", x], ["YPos", start.altM], ["ZPos", z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Script", q(enemyType.script)],
          ["Model", q(enemyType.model)],
          ["Country", enemyCountry],
          ["Desc", q("")],
          ["Skin", q("")],
          ["AILevel", aiLevel],
          ["CoopStart", 0],
          ["NumberInFormation", i],
          ["Vulnerable", 1], ["Engageable", 1], ["LimitAmmo", 1],
          ["StartInAir", 0],
          ["Callsign", 2 + flightIndex], ["Callnum", i + 1],
          ["Time", 60],
          ["DamageReport", 50], ["DamageThreshold", 1],
          ["PayloadId", payload.id],
          ["WMMask", payload.wmMask],
          ["AiRTBDecision", 1],
          ["DeleteAfterDeath", 1],
          ["Spotter", -1],
          ["Fuel", 0.75],
          ["TCode", q(`E${flightIndex + 1}${i + 1}`)],
          ["TCodeColor", q(enemySquadron?.side === "allied" ? "111" : "000")]
        ]),
        block("MCU_TR_Entity", [
          ["Index", entityIdx], ["Name", q("Enemy plane entity")], ["Desc", q("")],
          ["Targets", leaderEntity ? `[${leaderEntity}]` : "[]"], ["Objects", "[]"],
          ["XPos", x], ["YPos", start.altM], ["ZPos", z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Enabled", 1], ["MisObjID", planeIdx]
        ], onKilled(airObjectiveCounterIdx))
      );
    }

    const formationIdx = ids.take();
    const attackAreaIdx = ids.take();
    const attackStopTimerIdx = ids.take();
    const attackForceCompleteIdx = ids.take();
    const enemyWaypoints = flight.route.slice(1);
    const enemyWaypointIds = enemyWaypoints.map(() => ids.take());
    const enemyStartTimerIdx = ids.take();
    beginTargets.push(enemyStartTimerIdx);

    enemyWaypoints.forEach((waypoint, i) => {
      const targets = i < enemyWaypointIds.length - 1
        ? [enemyWaypointIds[i + 1]]
        : [attackAreaIdx, attackStopTimerIdx];
      parts.push(
        block("MCU_Waypoint", [
          ["Index", enemyWaypointIds[i]],
          ["Name", q(`Enemy route ${flightIndex + 1}-${i + 1}`)],
          ["Desc", q("")],
          ["Targets", idList(targets)],
          ["Objects", `[${enemyEntities[0]}]`],
          ["XPos", waypoint.x], ["YPos", waypoint.altM], ["ZPos", waypoint.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Area", 1500],
          ["Speed", Math.round(waypoint.speedKph)],
          ["Priority", 1]
        ])
      );
    });

    parts.push(
      block("MCU_CMD_Formation", [
        ["Index", formationIdx],
        ["Name", q("Enemy formation")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", `[${enemyEntities[0]}]`],
        ["XPos", start.x], ["YPos", start.altM], ["ZPos", start.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["FormationType", 1],
        ["FormationDensity", 2]
      ]),
      block("MCU_CMD_AttackArea", [
        ["Index", attackAreaIdx],
        ["Name", q("Engage enemy aircraft")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", `[${enemyEntities[0]}]`],
        ["XPos", plan.target.x], ["YPos", start.altM], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["AttackGround", 0],
        ["AttackAir", 1],
        ["AttackGTargets", 0],
        ["AttackArea", 10000],
        ["Time", 900],
        ["Priority", 1]
      ]),
      // An AttackArea that is never ForceCompleted leaves the AI circling the
      // area; end the engagement explicitly so AiRTBDecision can take over.
      block("MCU_Timer", [
        ["Index", attackStopTimerIdx],
        ["Name", q("Enemy engagement time limit")],
        ["Desc", q("")],
        ["Targets", `[${attackForceCompleteIdx}]`],
        ["Objects", "[]"],
        ["XPos", plan.target.x], ["YPos", start.altM], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["Time", 900],
        ["Random", 100]
      ]),
      block("MCU_CMD_ForceComplete", [
        ["Index", attackForceCompleteIdx],
        ["Name", q("Enemy engagement complete")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", `[${enemyEntities[0]}]`],
        ["XPos", plan.target.x], ["YPos", start.altM], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["Priority", 2],
        ["EmergencyOrdnanceDrop", 0]
      ]),
      block("MCU_Timer", [
        ["Index", enemyStartTimerIdx],
        ["Name", q("Enemy route start")],
        ["Desc", q("")],
        ["Targets", idList([formationIdx, enemyWaypointIds[0] ?? attackAreaIdx])],
        ["Objects", "[]"],
        ["XPos", start.x], ["YPos", start.altM], ["ZPos", start.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["Time", 3 + flightIndex],
        ["Random", 100]
      ])
    );
  });

  const playerFlightEntityIds = flightEntities;
  const ambientLeaderByFlightId = new Map<string, number>();
  (plan.ambientFlights ?? []).forEach((flight, flightIndex) => {
    if (flight.route.length < 2 || flight.count < 1) return;

    const ambientType = world.aircraftType(flight.typeId);
    const ambientSquadron = world.ds.squadrons.find((candidate) => candidate.id === flight.squadronId);
    const ambientCountry = countryFor(flight.side, ambientSquadron?.service);
    const payload = ambientType.payloads.find((candidate) => candidate.id === flight.payloadId)
      ?? ambientType.payloads[0];
    const start = flight.route[0];
    const groundField = flight.groundStart
      ? world.airfield(flight.groundStart.airfieldId)
      : undefined;
    const heading = groundField?.heading ?? headingFrom(start, flight.route[1]);
    const headingRad = (heading * Math.PI) / 180;
    const flightEntities: number[] = [];
    const usesBombEgressSequence =
      flight.attack.mode === "ground" &&
      (
        flight.purpose === "enemy_bombing_raid" ||
        flight.purpose === "friendly_bombing_raid" ||
        flight.purpose === "friendly_strike"
      );
    const attackPocket = (plan.objectivePockets ?? [])
      .filter((pocket) => dist(pocket, flight.attack) <= flight.attack.radiusM)
      .sort((a, b) => dist(a, flight.attack) - dist(b, flight.attack))[0];
    const attackTargetEntityIds =
      flight.attack.mode === "ground" && flight.side === sq.side
        ? [...primaryGroundObjectIds.entries()].flatMap(([objectIndex, allocated]) => {
            const target = plan.groundObjects[objectIndex];
            const insideFootprint = dist(target, flight.attack) <= flight.attack.radiusM;
            const insidePocket = !attackPocket ||
              target.objectivePocketId === attackPocket.id;
            return insideFootprint && insidePocket ? [allocated.entityIdx] : [];
          })
        : [];
    const releasesPlayerCover =
      flight.flightId !== undefined &&
      flight.flightId === plan.playerCover?.targetFlightId &&
      playerCoverForceCompleteIdx !== undefined &&
      playerCoverTimerDeactivateIdx !== undefined &&
      playerCoverResumeWaypointIdx !== undefined
        ? [
            playerCoverTimerDeactivateIdx,
            playerCoverForceCompleteIdx,
            playerCoverResumeWaypointIdx
          ]
        : [];
    const bingoBombsCounterIdx = usesBombEgressSequence ? ids.take() : undefined;
    const takeoffCommandIdx = groundField ? ids.take() : undefined;
    const firstGroundWaypointIdx = groundField ? ids.take() : undefined;
    const purposeName: Record<typeof flight.purpose, string> = {
      friendly_patrol: "Friendly patrol",
      friendly_strike: "Friendly strike",
      friendly_bombing_raid: "Friendly bombing raid",
      enemy_fighter_sortie: "Independent fighter sortie",
      enemy_fighter_probe: "Enemy fighter probe",
      enemy_scramble: "Airfield alert scramble",
      enemy_bombing_raid: "Bombing raid",
      enemy_bomber_escort: "Bomber escort"
    };

    for (let i = 0; i < flight.count; i++) {
      const planeIdx = ids.take();
      const entityIdx = ids.take();
      const formationLeader = flightEntities[0];
      flightEntities.push(entityIdx);
      const formationRow = Math.ceil(i / 2);
      const offsetBack = groundField
        ? formationRow * 55
        : formationRow * (
            flight.purpose === "enemy_bombing_raid" ||
            flight.purpose === "friendly_bombing_raid" ||
            flight.purpose === "friendly_strike"
              ? 180
              : 150
          );
      const offsetSide = i === 0
        ? 0
        : (i % 2 === 0 ? 1 : -1) * (
            groundField
              ? 12
              : formationRow * (
                  flight.purpose === "enemy_bombing_raid" ||
                  flight.purpose === "friendly_bombing_raid" ||
                  flight.purpose === "friendly_strike"
                    ? 220
                    : 180
                )
          );
      const x = start.x - Math.cos(headingRad) * offsetBack - Math.sin(headingRad) * offsetSide;
      const z = start.z - Math.sin(headingRad) * offsetBack + Math.cos(headingRad) * offsetSide;
      const aiLevel = Math.max(1, Math.min(4, Math.round(1 + flight.skill * 3)));

      parts.push(
        block("Plane", [
          ["Name", q(`${purposeName[flight.purpose]} ${flightIndex + 1}-${i + 1}`)],
          ["Index", planeIdx],
          ["LinkTrId", entityIdx],
          ["XPos", x], ["YPos", start.altM], ["ZPos", z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Script", q(ambientType.script)],
          ["Model", q(ambientType.model)],
          ["Country", ambientCountry],
          ["Desc", q("")],
          ["Skin", q("")],
          ["AILevel", aiLevel],
          ["CoopStart", 0],
          ["NumberInFormation", i],
          ["Vulnerable", 1], ["Engageable", 1], ["LimitAmmo", 1],
          ["StartInAir", groundField ? 1 : 0],
          ["Callsign", 3 + (flightIndex % 6)], ["Callnum", i + 1],
          ["Time", 60],
          ["DamageReport", 50], ["DamageThreshold", 1],
          ["PayloadId", payload.id],
          ["WMMask", payload.wmMask],
          ["AiRTBDecision", usesBombEgressSequence ? 0 : 1],
          ["DeleteAfterDeath", 1],
          ["Spotter", -1],
          ["Fuel", 0.7],
          ["TCode", q(`A${flightIndex + 1}${i + 1}`)],
          ["TCodeColor", q(flight.side === "allied" ? "111" : "000")]
        ]),
        block("MCU_TR_Entity", [
          ["Index", entityIdx], ["Name", q("Ambient plane entity")], ["Desc", q("")],
          ["Targets", formationLeader ? `[${formationLeader}]` : "[]"], ["Objects", "[]"],
          ["XPos", x], ["YPos", start.altM], ["ZPos", z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Enabled", 1], ["MisObjID", planeIdx]
        ], [
          ...(flight.flightId !== undefined &&
            objectiveFlightIds.has(flight.flightId) &&
            airObjectiveCounterIdx !== null
            ? onKilled(airObjectiveCounterIdx)
            : []),
          ...(bingoBombsCounterIdx === undefined
            ? []
            : onEvents([{ type: 9, targetId: bingoBombsCounterIdx }])),
          ...(takeoffCommandIdx === undefined || firstGroundWaypointIdx === undefined || i !== 0
            ? []
            : onMessages([{
                type: 6,
                commandId: takeoffCommandIdx,
                targetId: firstGroundWaypointIdx
              }]))
        ])
      );
    }
    if (flight.flightId) {
      ambientLeaderByFlightId.set(flight.flightId, flightEntities[0]);
    }

    const coverTargetEntity = flight.coverTargetFlightId
      ? ambientLeaderByFlightId.get(flight.coverTargetFlightId)
      : undefined;
    const isCoverFlight = coverTargetEntity !== undefined;
    const usesPatrolEgressSequence = !isCoverFlight && flight.attack.mode === "air";
    const formationIdx = ids.take();
    const attackAreaIdx = isCoverFlight ? undefined : ids.take();
    const routeWaypoints = flight.route.slice(1);
    const waypointIds = routeWaypoints.map((_, index) =>
      index === 0 && firstGroundWaypointIdx !== undefined
        ? firstGroundWaypointIdx
        : ids.take()
    );
    const startTimerIdx = ids.take();
    const deleteIdx = ids.take();
    const formationDelayTimerIdx = groundField ? ids.take() : undefined;
    const proximityCheckZoneIdx =
      flight.groundStart?.trigger === "proximity" ? ids.take() : undefined;
    const proximityDeactivateIdx =
      proximityCheckZoneIdx === undefined ? undefined : ids.take();
    const coverIdx = isCoverFlight ? ids.take() : undefined;
    const forceCompleteIdx = isCoverFlight ? ids.take() : undefined;
    const coverStopTimerIdx = isCoverFlight ? ids.take() : undefined;
    const bombExitTimerIdx = usesBombEgressSequence ? ids.take() : undefined;
    const bombTimeoutTimerIdx = usesBombEgressSequence ? ids.take() : undefined;
    const bombAttackDeactivateIdx = usesBombEgressSequence ? ids.take() : undefined;
    const bombTimeoutDeactivateIdx = usesBombEgressSequence ? ids.take() : undefined;
    const bombCounterDeactivateIdx = usesBombEgressSequence ? ids.take() : undefined;
    const bombForceCompleteIdx = usesBombEgressSequence ? ids.take() : undefined;
    const bombEgressTurnTimerIdx = usesBombEgressSequence ? ids.take() : undefined;
    const patrolTimeoutTimerIdx = usesPatrolEgressSequence ? ids.take() : undefined;
    const patrolExitTimerIdx = usesPatrolEgressSequence ? ids.take() : undefined;
    const patrolAttackDeactivateIdx = usesPatrolEgressSequence ? ids.take() : undefined;
    const patrolForceCompleteIdx = usesPatrolEgressSequence ? ids.take() : undefined;
    const patrolEgressTurnTimerIdx = usesPatrolEgressSequence ? ids.take() : undefined;
    const rendezvousHold = flight.rendezvousHold;
    const holdWaypointIds = rendezvousHold?.route.map(() => ids.take()) ?? [];
    const holdCheckZoneIdx = rendezvousHold ? ids.take() : undefined;
    const holdTimeoutIdx = rendezvousHold ? ids.take() : undefined;
    const holdDeactivateIdx = rendezvousHold ? ids.take() : undefined;
    const holdForceCompleteIdx = rendezvousHold ? ids.take() : undefined;
    const holdReleaseDelayIdx = rendezvousHold ? ids.take() : undefined;
    const holdFlareCount = rendezvousHold
      ? Math.max(1, Math.floor((rendezvousHold.timeoutSec - 1) / rendezvousHold.flareIntervalSec))
      : 0;
    const holdFlareTimerIds = Array.from({ length: holdFlareCount }, () => ids.take());
    const holdFlareCommandIds = Array.from({ length: holdFlareCount }, () => ids.take());
    const recoveryField = flight.recovery
      ? world.ds.airfields.find((candidate) => candidate.id === flight.recovery!.airfieldId)
      : undefined;
    const recoveryCheckZoneIdx = recoveryField ? ids.take() : undefined;
    const recoveryDeactivateIdx = recoveryField ? ids.take() : undefined;
    const recoveryForceCompleteIdx = recoveryField ? ids.take() : undefined;
    const recoveryRedirectTimerIdx = recoveryField ? ids.take() : undefined;
    const stagedRendezvous =
      rendezvousHold?.holdEntryRouteIndex !== undefined &&
      rendezvousHold.releaseRouteIndex !== undefined;
    const coverUntilRouteIndex = Math.max(
      2,
      Math.min(flight.route.length - 1, flight.coverUntilRouteIndex ?? flight.attack.routeIndex + 1)
    );
    const coverEgressWaypointIdx = waypointIds[coverUntilRouteIndex - 1] ?? deleteIdx;
    const attackContinuation = waypointIds[flight.attack.routeIndex] ?? deleteIdx;
    if (
      rendezvousHold &&
      holdCheckZoneIdx !== undefined &&
      holdTimeoutIdx !== undefined
    ) {
      beginTargets.push(startTimerIdx);
      if (!stagedRendezvous) {
        beginTargets.push(holdCheckZoneIdx, holdTimeoutIdx);
        if (holdFlareTimerIds[0] !== undefined) beginTargets.push(holdFlareTimerIds[0]);
      }
    } else if (proximityCheckZoneIdx !== undefined) {
      beginTargets.push(proximityCheckZoneIdx);
    } else {
      beginTargets.push(startTimerIdx);
    }
    if (coverStopTimerIdx !== undefined) beginTargets.push(coverStopTimerIdx);

    routeWaypoints.forEach((waypoint, i) => {
      const routeIndex = i + 1;
      let targets: number[];
      if (isCoverFlight) {
        targets = routeIndex === 1
          ? [coverIdx!]
          : routeIndex < coverUntilRouteIndex
            ? []
            : i < waypointIds.length - 1
              ? [waypointIds[i + 1]]
              : [deleteIdx];
      } else {
        targets = stagedRendezvous &&
          routeIndex === rendezvousHold!.holdEntryRouteIndex
          ? [
              holdWaypointIds[0],
              holdCheckZoneIdx!,
              holdTimeoutIdx!,
              ...(holdFlareTimerIds[0] === undefined ? [] : [holdFlareTimerIds[0]])
            ]
          : routeIndex === flight.attack.routeIndex
          ? [
              attackAreaIdx!,
              ...(bombTimeoutTimerIdx === undefined ? [] : [bombTimeoutTimerIdx]),
              ...(patrolTimeoutTimerIdx === undefined ? [] : [patrolTimeoutTimerIdx])
            ]
          : i < waypointIds.length - 1
            ? [waypointIds[i + 1]]
            : [deleteIdx];
      }
      if (
        flight.recovery &&
        recoveryCheckZoneIdx !== undefined &&
        routeIndex === flight.recovery.guardRouteIndex
      ) {
        targets.push(recoveryCheckZoneIdx);
      }
      if (
        flight.recovery &&
        recoveryField &&
        routeIndex === flight.recovery.landingRouteIndex
      ) {
        parts.push(
          block("MCU_CMD_Land", [
            ["Index", waypointIds[i]],
            ["Name", q(`${purposeName[flight.purpose]} land at ${recoveryField.name}`)],
            ["Desc", q("")],
            ["Targets", "[]"],
            ["Objects", `[${flightEntities[0]}]`],
            ["XPos", recoveryField.x], ["YPos", recoveryField.y], ["ZPos", recoveryField.z],
            ["XOri", 0], ["YOri", recoveryField.heading], ["ZOri", 0],
            ["Priority", 1]
          ])
        );
      } else {
        parts.push(block("MCU_Waypoint", [
          ["Index", waypointIds[i]],
          ["Name", q(`${purposeName[flight.purpose]} route ${i + 1}`)],
          ["Desc", q("")],
          ["Targets", idList(targets)],
          ["Objects", `[${flightEntities[0]}]`],
          ["XPos", waypoint.x], ["YPos", waypoint.altM], ["ZPos", waypoint.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Area", flight.attack.mode === "ground" ? 1200 : 1800],
          ["Speed", Math.round(waypoint.speedKph)],
          ["Priority", 1]
        ]));
      }
    });

    if (
      rendezvousHold &&
      holdWaypointIds.length &&
      holdCheckZoneIdx !== undefined &&
      holdTimeoutIdx !== undefined &&
      holdDeactivateIdx !== undefined &&
      holdForceCompleteIdx !== undefined &&
      holdReleaseDelayIdx !== undefined
    ) {
      const releaseTargets = [holdDeactivateIdx, holdForceCompleteIdx, holdReleaseDelayIdx];
      const playerCoalition = sq.side === "allied" ? 1 : 2;
      rendezvousHold.route.forEach((waypoint, index) => {
        const nextWaypointIdx = holdWaypointIds[(index + 1) % holdWaypointIds.length];
        parts.push(
          block("MCU_Waypoint", [
            ["Index", holdWaypointIds[index]],
            ["Name", q(`Friendly strike rendezvous hold ${index + 1}`)],
            ["Desc", q("")],
            ["Targets", `[${nextWaypointIdx}]`],
            ["Objects", `[${flightEntities[0]}]`],
            ["XPos", waypoint.x], ["YPos", waypoint.altM], ["ZPos", waypoint.z],
            ["XOri", 0], ["YOri", 0], ["ZOri", 0],
            ["Area", 750],
            ["Speed", Math.round(waypoint.speedKph)],
            ["Priority", 1]
          ])
        );
      });
      parts.push(
        block("MCU_CheckZone", [
          ["Index", holdCheckZoneIdx],
          ["Name", q("Escort flight approaching rendezvous")],
          ["Desc", q("")],
          ["Targets", idList(releaseTargets)],
          ["Objects", idList(playerFlightEntityIds)],
          ["XPos", rendezvousHold.center.x],
          ["YPos", rendezvousHold.route[0]?.altM ?? start.altM],
          ["ZPos", rendezvousHold.center.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Zone", rendezvousHold.releaseRadiusM],
          ["Closer", 1],
          ["Cylinder", 1]
        ], [`PlaneCoalitions = [${playerCoalition}];`]),
        block("MCU_Timer", [
          ["Index", holdTimeoutIdx],
          ["Name", q("Friendly strike rendezvous timeout")],
          ["Desc", q("")],
          ["Targets", idList(releaseTargets)],
          ["Objects", "[]"],
          ["XPos", rendezvousHold.center.x],
          ["YPos", rendezvousHold.route[0]?.altM ?? start.altM],
          ["ZPos", rendezvousHold.center.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Time", rendezvousHold.timeoutSec],
          ["Random", 100]
        ]),
        block("MCU_Deactivate", [
          ["Index", holdDeactivateIdx],
          ["Name", q("Close friendly strike rendezvous hold")],
          ["Desc", q("")],
          ["Targets", idList([
            holdCheckZoneIdx,
            holdTimeoutIdx,
            ...holdWaypointIds,
            ...holdFlareTimerIds
          ])],
          ["Objects", "[]"],
          ["XPos", rendezvousHold.center.x],
          ["YPos", rendezvousHold.route[0]?.altM ?? start.altM],
          ["ZPos", rendezvousHold.center.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0]
        ]),
        block("MCU_CMD_ForceComplete", [
          ["Index", holdForceCompleteIdx],
          ["Name", q("Friendly strike leave rendezvous hold")],
          ["Desc", q("")],
          ["Targets", "[]"],
          ["Objects", `[${flightEntities[0]}]`],
          ["XPos", rendezvousHold.center.x],
          ["YPos", rendezvousHold.route[0]?.altM ?? start.altM],
          ["ZPos", rendezvousHold.center.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Priority", 2],
          ["EmergencyOrdnanceDrop", 0]
        ]),
        block("MCU_Timer", [
          ["Index", holdReleaseDelayIdx],
          ["Name", q("Friendly strike depart rendezvous")],
          ["Desc", q("")],
          ["Targets", (() => {
            const releaseRouteIndex = stagedRendezvous
              ? rendezvousHold.releaseRouteIndex!
              : 1;
            const releaseWaypointIdx = waypointIds[releaseRouteIndex - 1];
            return releaseWaypointIdx === undefined ? "[]" : `[${releaseWaypointIdx}]`;
          })()],
          ["Objects", "[]"],
          ["XPos", rendezvousHold.center.x],
          ["YPos", rendezvousHold.route[0]?.altM ?? start.altM],
          ["ZPos", rendezvousHold.center.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Time", 2],
          ["Random", 100]
        ])
      );
      holdFlareTimerIds.forEach((timerIdx, index) => {
        const commandIdx = holdFlareCommandIds[index];
        const nextTimerIdx = holdFlareTimerIds[index + 1];
        const position = rendezvousHold.route[index % rendezvousHold.route.length];
        parts.push(
          block("MCU_Timer", [
            ["Index", timerIdx],
            ["Name", q(`Friendly strike signal flare timer ${index + 1}`)],
            ["Desc", q("")],
            ["Targets", idList([
              commandIdx,
              ...(nextTimerIdx === undefined ? [] : [nextTimerIdx])
            ])],
            ["Objects", "[]"],
            ["XPos", position.x], ["YPos", position.altM], ["ZPos", position.z],
            ["XOri", 0], ["YOri", 0], ["ZOri", 0],
            ["Time", rendezvousHold.flareIntervalSec],
            ["Random", 100]
          ]),
          block("MCU_CMD_Flare", [
            ["Index", commandIdx],
            ["Name", q(`Friendly strike green signal flare ${index + 1}`)],
            ["Desc", q("")],
            ["Targets", "[]"],
            ["Objects", `[${flightEntities[0]}]`],
            ["XPos", position.x], ["YPos", position.altM], ["ZPos", position.z],
            ["XOri", 0], ["YOri", 0], ["ZOri", 0],
            ["Color", 1]
          ])
        );
      });
    }

    parts.push(
      block("MCU_CMD_Formation", [
        ["Index", formationIdx],
        ["Name", q(`${purposeName[flight.purpose]} formation`)],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", `[${flightEntities[0]}]`],
        ["XPos", start.x], ["YPos", start.altM], ["ZPos", start.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["FormationType", 1],
        ["FormationDensity", 2]
      ])
    );
    if (
      groundField &&
      flight.groundStart &&
      takeoffCommandIdx !== undefined &&
      formationDelayTimerIdx !== undefined
    ) {
      parts.push(
        block("MCU_CMD_TakeOff", [
          ["Index", takeoffCommandIdx],
          ["Name", q(`${purposeName[flight.purpose]} takeoff`)],
          ["Desc", q("")],
          ["Targets", "[]"],
          ["Objects", `[${flightEntities[0]}]`],
          ["XPos", groundField.x], ["YPos", groundField.y], ["ZPos", groundField.z],
          ["XOri", 0], ["YOri", groundField.heading], ["ZOri", 0]
        ]),
        block("MCU_Timer", [
          ["Index", formationDelayTimerIdx],
          ["Name", q(`${purposeName[flight.purpose]} formation delay`)],
          ["Desc", q("")],
          ["Targets", `[${formationIdx}]`],
          ["Objects", "[]"],
          ["XPos", groundField.x], ["YPos", groundField.y], ["ZPos", groundField.z],
          ["XOri", 0], ["YOri", groundField.heading], ["ZOri", 0],
          ["Time", 15],
          ["Random", 100]
        ])
      );
      if (
        proximityCheckZoneIdx !== undefined &&
        proximityDeactivateIdx !== undefined
      ) {
        const playerCoalition = sq.side === "allied" ? 1 : 2;
        parts.push(
          block("MCU_CheckZone", [
            ["Index", proximityCheckZoneIdx],
            ["Name", q(`${purposeName[flight.purpose]} proximity alert`)],
            ["Desc", q("")],
            ["Targets", `[${startTimerIdx}]`],
            ["Objects", "[]"],
            ["XPos", groundField.x], ["YPos", groundField.y], ["ZPos", groundField.z],
            ["XOri", 0], ["YOri", groundField.heading], ["ZOri", 0],
            ["Zone", flight.groundStart.triggerRadiusM],
            ["Closer", 1],
            ["Cylinder", 1]
          ], [`PlaneCoalitions = [${playerCoalition}];`]),
          block("MCU_Deactivate", [
            ["Index", proximityDeactivateIdx],
            ["Name", q(`${purposeName[flight.purpose]} alert complete`)],
            ["Desc", q("")],
            ["Targets", `[${proximityCheckZoneIdx}]`],
            ["Objects", "[]"],
            ["XPos", groundField.x], ["YPos", groundField.y], ["ZPos", groundField.z],
            ["XOri", 0], ["YOri", groundField.heading], ["ZOri", 0]
          ])
        );
      }
    }
    if (attackAreaIdx !== undefined) {
      parts.push(block("MCU_CMD_AttackArea", [
        ["Index", attackAreaIdx],
        ["Name", q(flight.attack.mode === "ground" ? "Bomb assigned area" : "Patrol assigned airspace")],
        ["Desc", q("")],
        // AttackArea Targets are attack-target entity links, never command-output links.
        ["Targets", idList(attackTargetEntityIds)],
        ["Objects", `[${flightEntities[0]}]`],
        ["XPos", flight.attack.x],
        ["YPos", flight.attack.y ?? start.altM],
        ["ZPos", flight.attack.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["AttackGround", 0],
        ["AttackAir", flight.attack.mode === "air" ? 1 : 0],
        ["AttackGTargets", flight.attack.mode === "ground" ? 1 : 0],
        ["AttackArea", flight.attack.radiusM],
        ["Time", flight.attack.durationSec],
        ["Priority", 1]
      ]));
    }
    if (
      usesBombEgressSequence &&
      attackAreaIdx !== undefined &&
      bingoBombsCounterIdx !== undefined &&
      bombExitTimerIdx !== undefined &&
      bombTimeoutTimerIdx !== undefined &&
      bombAttackDeactivateIdx !== undefined &&
      bombTimeoutDeactivateIdx !== undefined &&
      bombCounterDeactivateIdx !== undefined &&
      bombForceCompleteIdx !== undefined &&
      bombEgressTurnTimerIdx !== undefined
    ) {
      const bingoCount = Math.max(2, Math.floor(flight.count / 2) + 1);
      parts.push(
        block("MCU_Counter", [
          ["Index", bingoBombsCounterIdx],
          ["Name", q("Bomber formation bingo bombs")],
          ["Desc", q("")],
          ["Targets", `[${bombExitTimerIdx}]`],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Counter", bingoCount],
          ["Dropcount", 0]
        ]),
        block("MCU_Timer", [
          ["Index", bombTimeoutTimerIdx],
          ["Name", q("Bomber attack timeout")],
          ["Desc", q("")],
          ["Targets", `[${bombExitTimerIdx}]`],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Time", flight.attack.durationSec],
          ["Random", 100]
        ]),
        block("MCU_Timer", [
          ["Index", bombExitTimerIdx],
          ["Name", q("Bomber post-release egress")],
          ["Desc", q("")],
          ["Targets", idList([
            bombAttackDeactivateIdx,
            bombTimeoutDeactivateIdx,
            bombCounterDeactivateIdx,
            bombForceCompleteIdx,
            bombEgressTurnTimerIdx
          ])],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Time", 10],
          ["Random", 100]
        ]),
        // ForceComplete first, then a short beat before the egress waypoint so
        // the attack never ends and the next waypoint never fires the same tick.
        block("MCU_Timer", [
          ["Index", bombEgressTurnTimerIdx],
          ["Name", q("Bomber egress turn")],
          ["Desc", q("")],
          ["Targets", idList([attackContinuation, ...releasesPlayerCover])],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Time", 2],
          ["Random", 100]
        ]),
        block("MCU_Deactivate", [
          ["Index", bombAttackDeactivateIdx],
          ["Name", q("Deactivate completed bomber attack")],
          ["Desc", q("")],
          ["Targets", `[${attackAreaIdx}]`],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0]
        ]),
        block("MCU_Deactivate", [
          ["Index", bombTimeoutDeactivateIdx],
          ["Name", q("Deactivate bomber attack timeout")],
          ["Desc", q("")],
          ["Targets", `[${bombTimeoutTimerIdx}]`],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0]
        ]),
        block("MCU_Deactivate", [
          ["Index", bombCounterDeactivateIdx],
          ["Name", q("Deactivate bomber bingo counter")],
          ["Desc", q("")],
          ["Targets", `[${bingoBombsCounterIdx}]`],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0]
        ]),
        block("MCU_CMD_ForceComplete", [
          ["Index", bombForceCompleteIdx],
          ["Name", q("Bomber attack complete")],
          ["Desc", q("")],
          ["Targets", "[]"],
          ["Objects", `[${flightEntities[0]}]`],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Priority", 2],
          ["EmergencyOrdnanceDrop", 1]
        ])
      );
    }
    if (
      usesPatrolEgressSequence &&
      attackAreaIdx !== undefined &&
      patrolTimeoutTimerIdx !== undefined &&
      patrolExitTimerIdx !== undefined &&
      patrolAttackDeactivateIdx !== undefined &&
      patrolForceCompleteIdx !== undefined &&
      patrolEgressTurnTimerIdx !== undefined
    ) {
      parts.push(
        block("MCU_Timer", [
          ["Index", patrolTimeoutTimerIdx],
          ["Name", q("Patrol time limit")],
          ["Desc", q("")],
          ["Targets", `[${patrolExitTimerIdx}]`],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Time", flight.attack.durationSec],
          ["Random", 100]
        ]),
        block("MCU_Timer", [
          ["Index", patrolExitTimerIdx],
          ["Name", q("Patrol break orbit and egress")],
          ["Desc", q("")],
          ["Targets", idList([
            patrolAttackDeactivateIdx,
            patrolForceCompleteIdx,
            patrolEgressTurnTimerIdx
          ])],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Time", 2],
          ["Random", 100]
        ]),
        // ForceComplete first, short beat, then the egress waypoint.
        block("MCU_Timer", [
          ["Index", patrolEgressTurnTimerIdx],
          ["Name", q("Patrol egress turn")],
          ["Desc", q("")],
          ["Targets", `[${attackContinuation}]`],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Time", 2],
          ["Random", 100]
        ]),
        block("MCU_Deactivate", [
          ["Index", patrolAttackDeactivateIdx],
          ["Name", q("Deactivate completed patrol area")],
          ["Desc", q("")],
          ["Targets", `[${attackAreaIdx}]`],
          ["Objects", "[]"],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0]
        ]),
        block("MCU_CMD_ForceComplete", [
          ["Index", patrolForceCompleteIdx],
          ["Name", q("Patrol command complete")],
          ["Desc", q("")],
          ["Targets", "[]"],
          ["Objects", `[${flightEntities[0]}]`],
          ["XPos", flight.attack.x],
          ["YPos", flight.attack.y ?? start.altM],
          ["ZPos", flight.attack.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Priority", 2],
          ["EmergencyOrdnanceDrop", 0]
        ])
      );
    }
    if (
      flight.recovery &&
      recoveryField &&
      recoveryCheckZoneIdx !== undefined &&
      recoveryDeactivateIdx !== undefined &&
      recoveryForceCompleteIdx !== undefined &&
      recoveryRedirectTimerIdx !== undefined
    ) {
      const approachWaypointIdx = waypointIds[flight.recovery.approachRouteIndex - 1];
      if (approachWaypointIdx !== undefined) {
        parts.push(
          block("MCU_CheckZone", [
            ["Index", recoveryCheckZoneIdx],
            ["Name", q(`${purposeName[flight.purpose]} stop attacking near home`)],
            ["Desc", q("")],
            ["Targets", idList([
              recoveryDeactivateIdx,
              recoveryForceCompleteIdx,
              recoveryRedirectTimerIdx
            ])],
            ["Objects", `[${flightEntities[0]}]`],
            ["XPos", recoveryField.x], ["YPos", recoveryField.y], ["ZPos", recoveryField.z],
            ["XOri", 0], ["YOri", recoveryField.heading], ["ZOri", 0],
            ["Zone", flight.recovery.guardRadiusM],
            ["Closer", 1],
            ["Cylinder", 1]
          ]),
          block("MCU_Deactivate", [
            ["Index", recoveryDeactivateIdx],
            ["Name", q(`${purposeName[flight.purpose]} close home-field guard`)],
            ["Desc", q("")],
            ["Targets", idList([
              recoveryCheckZoneIdx,
              ...(attackAreaIdx === undefined ? [] : [attackAreaIdx]),
              ...(bingoBombsCounterIdx === undefined ? [] : [bingoBombsCounterIdx]),
              ...(bombExitTimerIdx === undefined ? [] : [bombExitTimerIdx]),
              ...(bombTimeoutTimerIdx === undefined ? [] : [bombTimeoutTimerIdx]),
              ...(bombEgressTurnTimerIdx === undefined ? [] : [bombEgressTurnTimerIdx]),
              ...(patrolExitTimerIdx === undefined ? [] : [patrolExitTimerIdx]),
              ...(patrolTimeoutTimerIdx === undefined ? [] : [patrolTimeoutTimerIdx]),
              ...(patrolEgressTurnTimerIdx === undefined ? [] : [patrolEgressTurnTimerIdx]),
              ...(coverStopTimerIdx === undefined ? [] : [coverStopTimerIdx]),
              ...(holdTimeoutIdx === undefined ? [] : [holdTimeoutIdx]),
              ...holdFlareTimerIds,
              ...(
                flight.flightId === plan.playerCover?.targetFlightId &&
                playerCoverTimerIdx !== undefined
                  ? [playerCoverTimerIdx]
                  : []
              )
            ])],
            ["Objects", "[]"],
            ["XPos", recoveryField.x], ["YPos", recoveryField.y], ["ZPos", recoveryField.z],
            ["XOri", 0], ["YOri", recoveryField.heading], ["ZOri", 0]
          ]),
          block("MCU_CMD_ForceComplete", [
            ["Index", recoveryForceCompleteIdx],
            ["Name", q(`${purposeName[flight.purpose]} force recovery near home`)],
            ["Desc", q("")],
            ["Targets", "[]"],
            ["Objects", `[${flightEntities[0]}]`],
            ["XPos", recoveryField.x], ["YPos", recoveryField.y], ["ZPos", recoveryField.z],
            ["XOri", 0], ["YOri", recoveryField.heading], ["ZOri", 0],
            ["Priority", 2],
            ["EmergencyOrdnanceDrop", 0]
          ]),
          block("MCU_Timer", [
            ["Index", recoveryRedirectTimerIdx],
            ["Name", q(`${purposeName[flight.purpose]} home approach redirect`)],
            ["Desc", q("")],
            ["Targets", `[${approachWaypointIdx}]`],
            ["Objects", "[]"],
            ["XPos", recoveryField.x], ["YPos", recoveryField.y], ["ZPos", recoveryField.z],
            ["XOri", 0], ["YOri", recoveryField.heading], ["ZOri", 0],
            ["Time", 2],
            ["Random", 100]
          ])
        );
      }
    }
    if (
      isCoverFlight &&
      coverIdx !== undefined &&
      forceCompleteIdx !== undefined &&
      coverStopTimerIdx !== undefined
    ) {
      const coverPoint = flight.route[1];
      const egressPoint = flight.route[coverUntilRouteIndex];
      parts.push(
        block("MCU_CMD_Cover", [
          ["Index", coverIdx],
          ["Name", q("Cover bomber formation")],
          ["Desc", q("")],
          ["Targets", `[${coverTargetEntity}]`],
          ["Objects", `[${flightEntities[0]}]`],
          ["XPos", coverPoint.x], ["YPos", coverPoint.altM], ["ZPos", coverPoint.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["CoverGroup", 1],
          ["Priority", 1]
        ]),
        block("MCU_CMD_ForceComplete", [
          ["Index", forceCompleteIdx],
          ["Name", q("Bomber escort cover complete")],
          ["Desc", q("")],
          ["Targets", "[]"],
          ["Objects", `[${flightEntities[0]}]`],
          ["XPos", egressPoint.x], ["YPos", egressPoint.altM], ["ZPos", egressPoint.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Priority", 2],
          ["EmergencyOrdnanceDrop", 0]
        ]),
        block("MCU_Timer", [
          ["Index", coverStopTimerIdx],
          ["Name", q("Bomber escort egress timer")],
          ["Desc", q("")],
          ["Targets", idList([forceCompleteIdx, coverEgressWaypointIdx])],
          ["Objects", "[]"],
          ["XPos", egressPoint.x], ["YPos", egressPoint.altM], ["ZPos", egressPoint.z],
          ["XOri", 0], ["YOri", heading], ["ZOri", 0],
          ["Time", flight.startDelaySec + Math.max(30, flight.coverDurationSec ?? 180)],
          ["Random", 100]
        ])
      );
    }
    const startTargets = groundField &&
      takeoffCommandIdx !== undefined &&
      formationDelayTimerIdx !== undefined
      ? [
          takeoffCommandIdx,
          formationDelayTimerIdx,
          ...(proximityDeactivateIdx === undefined ? [] : [proximityDeactivateIdx])
        ]
      : rendezvousHold && holdWaypointIds[0] !== undefined
      ? [formationIdx, holdWaypointIds[0]]
      : [formationIdx, waypointIds[0]];
    parts.push(
      block("MCU_Timer", [
        ["Index", startTimerIdx],
        ["Name", q(`${purposeName[flight.purpose]} start`)],
        ["Desc", q("")],
        ["Targets", idList(startTargets)],
        ["Objects", "[]"],
        ["XPos", start.x], ["YPos", start.altM], ["ZPos", start.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0],
        ["Time", flight.startDelaySec],
        ["Random", 100]
      ]),
      block("MCU_Delete", [
        ["Index", deleteIdx],
        ["Name", q(`${purposeName[flight.purpose]} cleanup`)],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", idList(flightEntities)],
        ["XPos", flight.route.at(-1)?.x ?? start.x],
        ["YPos", flight.route.at(-1)?.altM ?? start.altM],
        ["ZPos", flight.route.at(-1)?.z ?? start.z],
        ["XOri", 0], ["YOri", heading], ["ZOri", 0]
      ])
    );
  });

  if (
    plan.playerCover &&
    playerCoverCommandIdx !== undefined &&
    playerCoverForceCompleteIdx !== undefined &&
    playerCoverTimerIdx !== undefined &&
    playerCoverTimerDeactivateIdx !== undefined
  ) {
    const coverTargetEntity = ambientLeaderByFlightId.get(plan.playerCover.targetFlightId);
    const coverPoint = plan.waypoints[plan.playerCover.startWaypointIndex];
    const resumePoint = plan.waypoints[plan.playerCover.resumeWaypointIndex];
    const resumeWaypointIdx = playerCoverResumeWaypointIdx;
    if (
      coverTargetEntity === undefined ||
      !coverPoint ||
      !resumePoint ||
      resumeWaypointIdx === undefined
    ) {
      throw new Error(
        `Player cover export references could not resolve flight "${plan.playerCover.targetFlightId}" ` +
        `or its route waypoints.`
      );
    }
    parts.push(
        block("MCU_CMD_Cover", [
          ["Index", playerCoverCommandIdx],
          ["Name", q("Player flight cover friendly strike")],
          ["Desc", q("")],
          ["Targets", `[${coverTargetEntity}]`],
          ["Objects", `[${leaderEnt}]`],
          ["XPos", coverPoint.x], ["YPos", coverPoint.altM], ["ZPos", coverPoint.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["CoverGroup", 1],
          ["Priority", 1]
        ]),
        block("MCU_CMD_ForceComplete", [
          ["Index", playerCoverForceCompleteIdx],
          ["Name", q("Player escort duty complete")],
          ["Desc", q("")],
          ["Targets", "[]"],
          ["Objects", `[${leaderEnt}]`],
          ["XPos", resumePoint.x], ["YPos", resumePoint.altM], ["ZPos", resumePoint.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Priority", 2],
          ["EmergencyOrdnanceDrop", 0]
        ]),
        block("MCU_Timer", [
          ["Index", playerCoverTimerIdx],
          ["Name", q("Friendly strike cover duration")],
          ["Desc", q("")],
          ["Targets", idList([playerCoverForceCompleteIdx, resumeWaypointIdx])],
          ["Objects", "[]"],
          ["XPos", coverPoint.x], ["YPos", coverPoint.altM], ["ZPos", coverPoint.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Time", Math.max(60, plan.playerCover.durationSec)],
          ["Random", 100]
        ]),
        block("MCU_Deactivate", [
          ["Index", playerCoverTimerDeactivateIdx],
          ["Name", q("Deactivate friendly strike cover duration")],
          ["Desc", q("")],
          ["Targets", `[${playerCoverTimerIdx}]`],
          ["Objects", "[]"],
          ["XPos", resumePoint.x], ["YPos", resumePoint.altM], ["ZPos", resumePoint.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0]
        ])
    );
  }

  const aaaEntities: number[] = [];
  const ambientBattleEntities = new Map<string, { allied: number[]; axis: number[] }>();
  const airfieldDefenseEntities = new Map<string, number[]>();
  const frontlineAaaEntities = new Map<string, number[]>();
  const convoyMovements: Array<{
    entityIdx: number;
    groundY: number;
    groundObject: MissionPlan["groundObjects"][number];
    isAaa: boolean;
  }> = [];
  for (const [groundObjectIndex, groundObject] of plan.groundObjects.entries()) {
    const vehicle = world.ds.vehicles.find((candidate) => candidate.id === groundObject.vehicleTypeId);
    const allocatedPrimary = primaryGroundObjectIds.get(groundObjectIndex);
    const groundY = allocatedPrimary?.groundY ?? groundElevation(groundObject);
    if (!vehicle || groundY === undefined) continue;

    const vehicleIdx = allocatedPrimary?.vehicleIdx ?? ids.take();
    const entityIdx = allocatedPrimary?.entityIdx ?? ids.take();
    const objectCountry = groundObject.side === sq.side ? country : opposingCountry;
    const isAmbientCombat = groundObject.role === "ambient_combat";
    const isAirfieldDefense = groundObject.role === "airfield_defense";
    const isFrontlineAaa = groundObject.role === "frontline_aaa";
    const isAmbientConvoy = groundObject.role === "ambient_convoy";
    const isConvoyAaa = isAmbientConvoy && vehicle.kind === "aaa";
    const persistsAfterDeath = isAmbientCombat || isAirfieldDefense || isFrontlineAaa || isAmbientConvoy;
    const groundKillCounterIdx = groundObject.role !== "target"
      ? null
      : groundObject.objectivePocketId
        ? pocketCounterIdxById.get(groundObject.objectivePocketId) ?? null
        : groundObjectiveCounterIdx;
    if (groundObject.role === "aaa") aaaEntities.push(entityIdx);
    if (isAirfieldDefense && groundObject.defenseId) {
      const entities = airfieldDefenseEntities.get(groundObject.defenseId) ?? [];
      entities.push(entityIdx);
      airfieldDefenseEntities.set(groundObject.defenseId, entities);
    }
    if (isAmbientCombat && groundObject.engagementId) {
      const engagement = ambientBattleEntities.get(groundObject.engagementId)
        ?? { allied: [], axis: [] };
      engagement[groundObject.side].push(entityIdx);
      ambientBattleEntities.set(groundObject.engagementId, engagement);
    }
    if (isFrontlineAaa && groundObject.activityId) {
      const entities = frontlineAaaEntities.get(groundObject.activityId) ?? [];
      entities.push(entityIdx);
      frontlineAaaEntities.set(groundObject.activityId, entities);
    }
    if (isAmbientConvoy && groundObject.movement) {
      convoyMovements.push({ entityIdx, groundY, groundObject, isAaa: isConvoyAaa });
    }
    parts.push(
      block("Vehicle", [
        ["Name", q(
          `${vehicle.name} ${groundObject.role}` +
          `${groundObject.objectivePocketId ? ` ${groundObject.objectivePocketId}` : ""}`
        )],
        ["Index", vehicleIdx],
        ["LinkTrId", entityIdx],
        ["XPos", groundObject.x], ["YPos", groundY], ["ZPos", groundObject.z],
        ["XOri", 0], ["YOri", groundObject.headingDeg], ["ZOri", 0],
        ["Script", q(vehicle.script)],
        ["Model", q(vehicle.model)],
        ["Desc", q("")],
        ["Country", objectCountry],
        ["NumberInFormation", groundObject.movement?.formationPosition ?? 0],
        ["Vulnerable", isAmbientCombat ? 0 : 1],
        ["Engageable", 1],
        ["LimitAmmo", isAmbientCombat || isAirfieldDefense || isFrontlineAaa || isConvoyAaa ? 0 : 1],
        ["AILevel", isAmbientCombat || isAirfieldDefense || isFrontlineAaa || isConvoyAaa ? 2 : 1],
        ["DamageReport", 50],
        ["DamageThreshold", 1],
        ["DeleteAfterDeath", persistsAfterDeath ? 0 : 1],
        ["CoopStart", 0],
        ["Spotter", -1],
        ["BeaconChannel", 0],
        ["Callsign", 0],
        ["PayloadId", 0],
        ["WMMask", 1],
        ["Fuel", 1],
        ["Callnum", 0],
        ["Skin", q("")],
        ["RepairFriendlies", 0],
        ["RehealFriendlies", 0],
        ["RearmFriendlies", 0],
        ["RefuelFriendlies", 0],
        ["RepairTime", 0],
        ["RehealTime", 0],
        ["RearmTime", 0],
        ["RefuelTime", 0],
        ["MaintenanceRadius", 10],
        ["TCode", q("")],
        ["TCodeColor", q("")]
      ]),
      block("MCU_TR_Entity", [
        ["Index", entityIdx],
        ["Name", q("Ground object entity")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", "[]"],
        ["XPos", groundObject.x], ["YPos", groundY + 0.2], ["ZPos", groundObject.z],
        ["XOri", 0], ["YOri", groundObject.headingDeg], ["ZOri", 0],
        ["Enabled", 1],
        ["MisObjID", vehicleIdx]
      ], onKilled(groundKillCounterIdx))
    );
  }

  convoyMovements.forEach(({ entityIdx, groundY, groundObject, isAaa }, convoyNumber) => {
    const movement = groundObject.movement;
    if (!movement) return;
    const formationIdx = ids.take();
    const formationTimerIdx = ids.take();
    const waypointTimerIdx = ids.take();
    const waypointIdx = ids.take();
    const destinationDefenseIdx = isAaa ? ids.take() : undefined;
    beginTargets.push(formationTimerIdx);
    parts.push(
      block("MCU_Timer", [
        ["Index", formationTimerIdx],
        ["Name", q(`${movement.convoyId} formation timer`)],
        ["Desc", q("")],
        ["Targets", idList([formationIdx, waypointTimerIdx])],
        ["Objects", "[]"],
        ["XPos", groundObject.x], ["YPos", groundY], ["ZPos", groundObject.z],
        ["XOri", 0], ["YOri", groundObject.headingDeg], ["ZOri", 0],
        ["Time", 9 + (convoyNumber % 3)],
        ["Random", 100]
      ]),
      block("MCU_CMD_Formation", [
        ["Index", formationIdx],
        ["Name", q(`${movement.convoyId} road column`)],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", `[${entityIdx}]`],
        ["XPos", groundObject.x], ["YPos", groundY], ["ZPos", groundObject.z],
        ["XOri", 0], ["YOri", groundObject.headingDeg], ["ZOri", 0],
        ["FormationType", 4],
        ["FormationDensity", 1]
      ]),
      block("MCU_Timer", [
        ["Index", waypointTimerIdx],
        ["Name", q(`${movement.convoyId} movement timer`)],
        ["Desc", q("")],
        ["Targets", `[${waypointIdx}]`],
        ["Objects", "[]"],
        ["XPos", groundObject.x], ["YPos", groundY], ["ZPos", groundObject.z],
        ["XOri", 0], ["YOri", groundObject.headingDeg], ["ZOri", 0],
        ["Time", 1],
        ["Random", 100]
      ]),
      block("MCU_Waypoint", [
        ["Index", waypointIdx],
        ["Name", q(`${movement.convoyId} destination`)],
        ["Desc", q("")],
        ["Targets", destinationDefenseIdx === undefined ? "[]" : `[${destinationDefenseIdx}]`],
        ["Objects", `[${entityIdx}]`],
        ["XPos", movement.destination.x],
        ["YPos", movement.destination.y],
        ["ZPos", movement.destination.z],
        ["XOri", 0], ["YOri", groundObject.headingDeg], ["ZOri", 0],
        ["Area", 0],
        ["Speed", movement.speed],
        ["Priority", 1]
      ])
    );
    if (destinationDefenseIdx !== undefined) {
      parts.push(block("MCU_CMD_AttackArea", [
        ["Index", destinationDefenseIdx],
        ["Name", q(`${movement.convoyId} mobile AA destination defense`)],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", `[${entityIdx}]`],
        ["XPos", movement.destination.x],
        ["YPos", movement.destination.y],
        ["ZPos", movement.destination.z],
        ["XOri", 0], ["YOri", groundObject.headingDeg], ["ZOri", 0],
        ["AttackGround", 0],
        ["AttackAir", 1],
        ["AttackGTargets", 0],
        ["AttackArea", 6500],
        ["Time", 59940],
        ["Priority", 1]
      ]));
    }
  });

  if (aaaEntities.length) {
    const aaaAttackIdx = ids.take();
    const aaaTimerIdx = ids.take();
    beginTargets.push(aaaTimerIdx);
    parts.push(
      block("MCU_CMD_AttackArea", [
        ["Index", aaaAttackIdx],
        ["Name", q("Objective flak air engagement")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", idList(aaaEntities)],
        ["XPos", plan.target.x], ["YPos", 0], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["AttackGround", 0],
        ["AttackAir", 1],
        ["AttackGTargets", 0],
        ["AttackArea", 9000],
        ["Time", 1800],
        ["Priority", 1]
      ]),
      block("MCU_Timer", [
        ["Index", aaaTimerIdx],
        ["Name", q("Objective flak start")],
        ["Desc", q("")],
        ["Targets", `[${aaaAttackIdx}]`],
        ["Objects", "[]"],
        ["XPos", plan.target.x], ["YPos", 0], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Time", 7],
        ["Random", 100]
      ])
    );
  }

  let airfieldDefenseNumber = 0;
  for (const [airfieldId, entities] of airfieldDefenseEntities) {
    const field = world.ds.airfields.find((candidate) => candidate.id === airfieldId);
    if (!field || !entities.length) continue;
    const defenseAttackIdx = ids.take();
    const defenseTimerIdx = ids.take();
    beginTargets.push(defenseTimerIdx);
    parts.push(
      block("MCU_CMD_AttackArea", [
        ["Index", defenseAttackIdx],
        ["Name", q(`${field.name} air defense`)],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", idList(entities)],
        ["XPos", field.x], ["YPos", field.y], ["ZPos", field.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["AttackGround", 0],
        ["AttackAir", 1],
        ["AttackGTargets", 0],
        ["AttackArea", 9000],
        ["Time", 59940],
        ["Priority", 1]
      ]),
      block("MCU_Timer", [
        ["Index", defenseTimerIdx],
        ["Name", q(`${field.name} air defense start`)],
        ["Desc", q("")],
        ["Targets", `[${defenseAttackIdx}]`],
        ["Objects", "[]"],
        ["XPos", field.x], ["YPos", field.y], ["ZPos", field.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Time", 8 + airfieldDefenseNumber],
        ["Random", 100]
      ])
    );
    airfieldDefenseNumber++;
  }

  let frontlineAaaNumber = 0;
  for (const [activityId, entities] of frontlineAaaEntities) {
    if (!entities.length) continue;
    const objects = plan.groundObjects.filter((candidate) =>
      candidate.role === "frontline_aaa" && candidate.activityId === activityId
    );
    if (!objects.length) continue;
    const center = {
      x: objects.reduce((sum, candidate) => sum + candidate.x, 0) / objects.length,
      y: objects.reduce((sum, candidate) => sum + (candidate.y ?? 0), 0) / objects.length,
      z: objects.reduce((sum, candidate) => sum + candidate.z, 0) / objects.length
    };
    const attackIdx = ids.take();
    const timerIdx = ids.take();
    beginTargets.push(timerIdx);
    parts.push(
      block("MCU_CMD_AttackArea", [
        ["Index", attackIdx],
        ["Name", q(`${activityId} persistent flak`)],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", idList(entities)],
        ["XPos", center.x], ["YPos", center.y], ["ZPos", center.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["AttackGround", 0],
        ["AttackAir", 1],
        ["AttackGTargets", 0],
        ["AttackArea", 10000],
        ["Time", 59940],
        ["Priority", 1]
      ]),
      block("MCU_Timer", [
        ["Index", timerIdx],
        ["Name", q(`${activityId} flak start`)],
        ["Desc", q("")],
        ["Targets", `[${attackIdx}]`],
        ["Objects", "[]"],
        ["XPos", center.x], ["YPos", center.y], ["ZPos", center.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Time", 10 + frontlineAaaNumber * 2],
        ["Random", 100]
      ])
    );
    frontlineAaaNumber++;
  }

  let ambientBattleNumber = 0;
  for (const [engagementId, entities] of ambientBattleEntities) {
    if (!entities.allied.length || !entities.axis.length) continue;
    const objects = plan.groundObjects.filter((candidate) =>
      candidate.role === "ambient_combat" && candidate.engagementId === engagementId
    );
    const centerFor = (side: "allied" | "axis") => {
      const sideObjects = objects.filter((candidate) => candidate.side === side);
      const count = Math.max(1, sideObjects.length);
      return {
        x: sideObjects.reduce((sum, candidate) => sum + candidate.x, 0) / count,
        y: sideObjects.reduce((sum, candidate) => sum + (candidate.y ?? 0), 0) / count,
        z: sideObjects.reduce((sum, candidate) => sum + candidate.z, 0) / count
      };
    };
    const alliedCenter = centerFor("allied");
    const axisCenter = centerFor("axis");
    const alliedAttackIdx = ids.take();
    const axisAttackIdx = ids.take();
    const battleTimerIdx = ids.take();
    beginTargets.push(battleTimerIdx);

    const groundAttackBlock = (
      index: number,
      name: string,
      shooters: number[],
      targetCenter: { x: number; y: number; z: number }
    ) => block("MCU_CMD_AttackArea", [
      ["Index", index],
      ["Name", q(name)],
      ["Desc", q("")],
      ["Targets", "[]"],
      ["Objects", idList(shooters)],
      ["XPos", targetCenter.x], ["YPos", targetCenter.y], ["ZPos", targetCenter.z],
      ["XOri", 0], ["YOri", 0], ["ZOri", 0],
      ["AttackGround", 1],
      ["AttackAir", 0],
      ["AttackGTargets", 1],
      ["AttackArea", 420],
      ["Time", 59940],
      ["Priority", 1]
    ]);

    parts.push(
      groundAttackBlock(alliedAttackIdx, "Allied ground fire", entities.allied, axisCenter),
      groundAttackBlock(axisAttackIdx, "Axis ground fire", entities.axis, alliedCenter),
      block("MCU_Timer", [
        ["Index", battleTimerIdx],
        ["Name", q("Ambient ground battle start")],
        ["Desc", q("")],
        ["Targets", idList([alliedAttackIdx, axisAttackIdx])],
        ["Objects", "[]"],
        ["XPos", (alliedCenter.x + axisCenter.x) / 2],
        ["YPos", (alliedCenter.y + axisCenter.y) / 2],
        ["ZPos", (alliedCenter.z + axisCenter.z) / 2],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Time", 12 + ambientBattleNumber * 3],
        ["Random", 100]
      ])
    );
    ambientBattleNumber++;
  }

  const targetGroundY = plan.target.y ?? options.groundHeightAt?.(plan.target.x, plan.target.z);
  if (targetGroundY !== undefined && groundObjectiveKinds.has(plan.target.kind)) {
    const smokeIdx = ids.take();
    const smokeEntityIdx = ids.take();
    const smokeCommandIdx = ids.take();
    const smokeTimerIdx = ids.take();
    beginTargets.push(smokeTimerIdx);
    parts.push(
      block("Effect", [
        ["Name", q("Objective smoke")],
        ["Index", smokeIdx],
        ["LinkTrId", smokeEntityIdx],
        ["XPos", plan.target.x], ["YPos", targetGroundY], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Script", q("luascripts\\worldobjects\\mapemitters\\VillageSmoke_loop.txt")],
        ["Model", q("")],
        ["Desc", q("")]
      ]),
      block("MCU_TR_Entity", [
        ["Index", smokeEntityIdx],
        ["Name", q("Objective smoke entity")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", "[]"],
        ["XPos", plan.target.x], ["YPos", targetGroundY + 0.2], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Enabled", 1],
        ["MisObjID", smokeIdx]
      ]),
      block("MCU_CMD_Effect", [
        ["Index", smokeCommandIdx],
        ["Name", q("Objective smoke start")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", `[${smokeEntityIdx}]`],
        ["XPos", plan.target.x], ["YPos", targetGroundY], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["ActionType", 0]
      ]),
      block("MCU_Timer", [
        ["Index", smokeTimerIdx],
        ["Name", q("Objective smoke timer")],
        ["Desc", q("")],
        ["Targets", `[${smokeCommandIdx}]`],
        ["Objects", "[]"],
        ["XPos", plan.target.x], ["YPos", targetGroundY], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Time", 2],
        ["Random", 100]
      ])
    );
  }

  const missionEffects = [
    ...(plan.ambientEffects ?? []),
    ...(plan.airfieldPopulations ?? []).flatMap((population) => population.damageEffects)
  ];
  missionEffects.forEach((effect, effectIndex) => {
    const effectIdx = ids.take();
    const effectEntityIdx = ids.take();
    const effectCommandIdx = ids.take();
    const effectTimerIdx = ids.take();
    const script = effect.kind === "small_fire"
      ? "luascripts\\worldobjects\\mapemitters\\city_firesmall_loop.txt"
      : "luascripts\\worldobjects\\mapemitters\\VillageSmoke_loop.txt";
    beginTargets.push(effectTimerIdx);
    parts.push(
      block("Effect", [
        ["Name", q(`${effect.label} ${effectIndex + 1}`)],
        ["Index", effectIdx],
        ["LinkTrId", effectEntityIdx],
        ["XPos", effect.x], ["YPos", effect.y], ["ZPos", effect.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Script", q(script)],
        ["Model", q("")],
        ["Desc", q("")]
      ]),
      block("MCU_TR_Entity", [
        ["Index", effectEntityIdx],
        ["Name", q("Ambient damage effect entity")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", "[]"],
        ["XPos", effect.x], ["YPos", effect.y + 0.2], ["ZPos", effect.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Enabled", 1],
        ["MisObjID", effectIdx]
      ]),
      block("MCU_CMD_Effect", [
        ["Index", effectCommandIdx],
        ["Name", q("Ambient damage effect start")],
        ["Desc", q("")],
        ["Targets", "[]"],
        ["Objects", `[${effectEntityIdx}]`],
        ["XPos", effect.x], ["YPos", effect.y], ["ZPos", effect.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["ActionType", 0]
      ]),
      block("MCU_Timer", [
        ["Index", effectTimerIdx],
        ["Name", q("Ambient damage effect timer")],
        ["Desc", q("")],
        ["Targets", `[${effectCommandIdx}]`],
        ["Objects", "[]"],
        ["XPos", effect.x], ["YPos", effect.y], ["ZPos", effect.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Time", effect.startDelaySec],
        ["Random", 100]
      ])
    );
  });

  if (airObjectiveCounterIdx !== null) {
    parts.push(
      block("MCU_Counter", [
        ["Index", airObjectiveCounterIdx],
        ["Name", q(`Destroy ${requiredAirKills} enemy aircraft`)],
        ["Desc", q("")],
        ["Targets", idList([objectiveIdx, successMessageIdx])],
        ["Objects", "[]"],
        ["XPos", plan.target.x], ["YPos", 0], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Counter", requiredAirKills],
        ["Dropcount", 0]
      ])
    );
  }

  if (groundObjectiveCounterIdx !== null) {
    for (const pocket of objectivePockets) {
      const pocketCounterIdx = pocketCounterIdxById.get(pocket.id);
      if (pocketCounterIdx === undefined) continue;
      parts.push(
        block("MCU_Counter", [
          ["Index", pocketCounterIdx],
          ["Name", q(`${pocket.label}: destroy ${pocket.killThreshold} targets`)],
          ["Desc", q("")],
          ["Targets", `[${groundObjectiveCounterIdx}]`],
          ["Objects", "[]"],
          ["XPos", pocket.x], ["YPos", pocket.y], ["ZPos", pocket.z],
          ["XOri", 0], ["YOri", 0], ["ZOri", 0],
          ["Counter", pocket.killThreshold],
          ["Dropcount", 0]
        ])
      );
    }
    parts.push(
      block("MCU_Counter", [
        ["Index", groundObjectiveCounterIdx],
        ["Name", q(objectivePockets.length
          ? `Clear ${requiredGroundKills} assault pockets`
          : `Destroy ${requiredGroundKills} primary ground targets`)],
        ["Desc", q("")],
        ["Targets", idList([objectiveIdx, successMessageIdx])],
        ["Objects", "[]"],
        ["XPos", plan.target.x], ["YPos", plan.target.y ?? 0], ["ZPos", plan.target.z],
        ["XOri", 0], ["YOri", 0], ["ZOri", 0],
        ["Counter", requiredGroundKills],
        ["Dropcount", 0]
      ])
    );
  }

  const objectiveText = airCombatObjective
    ? `Destroy at least ${requiredAirKills} enemy aircraft in the assigned combat area.`
    : groundCombatObjective
      ? objectivePockets.length
        ? `Meet the destruction threshold in all ${objectivePockets.length} assault pockets along the live front.`
        : `Destroy at least ${requiredGroundKills} primary ground targets at ${plan.target.description}.`
      : plan.target.description;
  parts.push(
    block("MCU_TR_MissionObjective", [
      ["Index", objectiveIdx],
      ["Targets", "[]"], ["Objects", "[]"],
      ["XPos", plan.target.x], ["YPos", 0], ["ZPos", plan.target.z],
      ["XOri", 0], ["YOri", 0], ["ZOri", 0],
      ["Enabled", 1],
      ["LCName", lcId("Primary mission objective")],
      ["LCDesc", lcId(objectiveText)],
      ["TaskType", 0],
      ["Coalition", sq.side === "allied" ? 1 : 2],
      ["Success", 1],
      ["IconType", 902]
    ]),
    block("MCU_TR_MissionBegin", [
      ["Index", beginIdx], ["Name", q("Mission Begin")], ["Desc", q("")],
      ["Targets", idList(beginTargets)], ["Objects", "[]"],
      ["XPos", wp0.x], ["YPos", startAlt], ["ZPos", wp0.z],
      ["XOri", 0], ["YOri", startHeading], ["ZOri", 0],
      ["Enabled", 1]
    ])
  );

  parts.push("# end of file");
  return { missionText: `${parts.join(EOL)}${EOL}`, lcStrings: lc };
}
