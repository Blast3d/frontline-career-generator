import { z } from "zod";

/** ============================================================================
 *  Historical data model. Everything here is loaded from editable JSON files in
 *  resources/data/<pack>/ (and user overrides), validated with zod, so community
 *  historians can add maps, units, aircraft and events without recompiling.
 *  ==========================================================================*/

export const SideSchema = z.enum(["allied", "axis"]);
export type Side = z.infer<typeof SideSchema>;

export const RoleSchema = z.enum(["fighter", "attack", "dive_bomber", "level_bomber", "recon", "transport"]);
export type Role = z.infer<typeof RoleSchema>;

export const PtSchema = z.object({ x: z.number(), z: z.number() });

export const MapDefSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** meters, X = south→north, Z = west→east */
  sizeX: z.number(),
  sizeZ: z.number(),
  guiMap: z.string(),
  /** per season: HMap/Textures/Forests paths + season prefix used by the game */
  seasons: z.record(
    z.object({
      hmap: z.string(),
      textures: z.string(),
      forests: z.string(),
      seasonPrefix: z.string()
    })
  ),
  requiredContentPacks: z.array(z.string()).default([]),
  theaterProfile: z.enum(["eastern", "western"]).optional(),
  status: z.enum(["active", "planned"]).default("active"),
  /** which map direction is deeper into axis territory: +1 => higher Z (east), -1 => lower Z (west) */
  axisDepthSignZ: z.number(),
  towns: z.array(z.object({ name: z.string(), x: z.number(), z: z.number() })).default([]),
  note: z.string().optional()
});
export type MapDef = z.infer<typeof MapDefSchema>;

export const AirfieldSchema = z.object({
  id: z.string(),
  name: z.string(),
  mapId: z.string(),
  x: z.number(),
  /** runway-start terrain elevation in meters */
  y: z.number().default(0),
  z: z.number(),
  /** runway heading in degrees for ground starts */
  heading: z.number().default(90),
  /** verified far end of the active runway */
  runwayEnd: z.object({
    x: z.number(),
    y: z.number(),
    z: z.number()
  }).optional(),
  /** verified taxi routes that generated scenery must not obstruct */
  taxiPaths: z.array(z.array(z.object({
    x: z.number(),
    y: z.number(),
    z: z.number()
  })).min(2)).optional(),
  /** prepared apron location used for parked aircraft and service groups */
  parking: z.object({
    x: z.number(),
    y: z.number(),
    z: z.number(),
    heading: z.number()
  }).optional(),
  /** placed airfield structures whose known free bays can hold static aircraft */
  populationAnchors: z.array(z.object({
    base: z.string(),
    x: z.number(),
    y: z.number(),
    z: z.number(),
    heading: z.number()
  })).optional(),
  /** exact shipped-template positions for recognizable field infrastructure */
  sceneryAnchors: z.array(z.object({
    name: z.string(),
    base: z.string(),
    x: z.number(),
    y: z.number(),
    z: z.number(),
    heading: z.number(),
    durability: z.number().default(10000)
  })).optional(),
  side: SideSchema,
  note: z.string().optional()
});
export type Airfield = z.infer<typeof AirfieldSchema>;

export const StrategicLocationKindSchema = z.enum([
  "ground_units", "artillery", "rail", "convoy", "bridge", "shipping", "recon_area"
]);
export type StrategicLocationKind = z.infer<typeof StrategicLocationKindSchema>;

export const MissionTargetKindSchema = z.enum([
  "patrol_zone", "enemy_aircraft", "friendly_flight", "ground_units", "artillery",
  "airfield", "rail", "convoy", "bridge", "shipping", "recon_area", "front_sector", "ferry"
]);
export type MissionTargetKind = z.infer<typeof MissionTargetKindSchema>;

export const MissionProfileKindSchema = z.enum([
  "standard",
  "strategic_intercept",
  "airfield_defense",
  "low_alt_cap",
  "ground_hunt"
]);
export type MissionProfileKind = z.infer<typeof MissionProfileKindSchema>;

export const StrategicLocationSchema = z.object({
  id: z.string(),
  name: z.string(),
  mapId: z.string(),
  kinds: z.array(StrategicLocationKindSchema).min(1),
  x: z.number(),
  /** editor-validated terrain elevation in meters */
  y: z.number(),
  z: z.number(),
  /** road, rail, bridge, battery, or waterfront axis */
  heading: z.number().default(0),
  /** Curated player-facing label for briefings, e.g. "the Meuse crossing". */
  briefName: z.string().optional(),
  /** Longer curated phrase, e.g. "the Meuse crossing west of Liège". */
  briefHint: z.string().optional(),
  note: z.string().optional()
});
export type StrategicLocation = z.infer<typeof StrategicLocationSchema>;

export const PayloadOptionSchema = z.object({
  id: z.number(),
  name: z.string(),
  /** rough class used by mission logic */
  kind: z.enum(["guns", "bombs", "rockets", "mixed", "camera"]).default("guns"),
  wmMask: z.number().default(1),
  /** Career merit required before a campaign pilot may be issued this loadout. */
  meritRequired: z.number().int().min(0).default(0)
});

export const AircraftTypeSchema = z.object({
  id: z.string(),
  name: z.string(),
  side: SideSchema,
  roles: z.array(RoleSchema),
  /** footprint class used when assigning prepared airfield parking */
  parkingSize: z.enum(["small", "medium", "large"]).default("medium"),
  /** path inside the game's virtual file system, e.g. LuaScripts\WorldObjects\Planes\lagg3s29.txt */
  script: z.string(),
  model: z.string(),
  cruiseKph: z.number(),
  /** Operational best-climb planning speed; this is distinct from cruise speed. */
  bestClimbKph: z.number().positive().default(260),
  /** Sustained climb performance in meters per second at mission weight. */
  climbRateMps: z.number().positive().default(5),
  maxAltM: z.number(),
  contentPack: z.string().describe("e.g. BOS, BOM; checked against packs the user owns"),
  /** AI-only types may support missions but can never be assigned to the player. */
  control: z.enum(["flyable", "ai_only"]).default("flyable"),
  payloads: z.array(PayloadOptionSchema).min(1),
  availableFrom: z.string(),
  availableTo: z.string().optional()
});
export type AircraftType = z.infer<typeof AircraftTypeSchema>;

export const SquadronDefSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  service: z.string(),
  side: SideSchema,
  role: RoleSchema,
  mapId: z.string(),
  /** Ambient-only units are excluded from player campaign creation. */
  playerSelectable: z.boolean().default(true),
  /** False for historical abstractions that may inform the campaign but cannot be emitted as game objects. */
  missionExportable: z.boolean().default(true),
  /** Explicit capability for the off-screen daily intelligence simulation. */
  aiReconCapability: z.object({
    mode: z.enum(["native_camera", "offscreen_abstract"]),
    from: z.string(),
    to: z.string().optional(),
    note: z.string()
  }).optional(),
  /** ordered airfield ids by date — squadron relocates as the front moves */
  basing: z.array(z.object({ from: z.string(), airfieldId: z.string() })).min(1),
  aircraft: z.array(z.object({
    from: z.string(),
    to: z.string().optional(),
    typeId: z.string(),
    /** Relative share while multiple historically valid types overlap. */
    share: z.number().min(0).max(1).default(1),
    /** Career merit required before a pilot may be assigned this variant. */
    meritRequired: z.number().int().min(0).default(0)
  })).min(1),
  establishment: z.number().default(12),
  quality: z.number().min(0).max(1).default(0.5),
  callsigns: z.array(z.string()).default([]),
  note: z.string().optional()
});
export type SquadronDef = z.infer<typeof SquadronDefSchema>;

export const FrontLineSchema = z.object({
  mapId: z.string(),
  lines: z.array(
    z.object({
      from: z.string(),
      points: z.array(z.tuple([z.number(), z.number()])).min(2)
    })
  )
});
export type FrontLineSet = z.infer<typeof FrontLineSchema>;

export const WeatherEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  weight: z.number(),
  cloudConfig: z.string(),
  cloudLevel: z.number(),
  cloudHeight: z.number(),
  precType: z.number().default(0),
  precLevel: z.number().default(0),
  visibilityM: z.number(),
  windMs: z.tuple([z.number(), z.number()]),
  turbulence: z.number().default(0)
});
export const WeatherTableSchema = z.object({
  mapId: z.string(),
  seasons: z.record(z.array(WeatherEntrySchema)),
  temperature: z.record(z.tuple([z.number(), z.number()]))
});
export type WeatherTable = z.infer<typeof WeatherTableSchema>;
export type WeatherEntry = z.infer<typeof WeatherEntrySchema>;

export const WorldEventSchema = z.object({
  id: z.string(),
  date: z.string(),
  mapId: z.string().optional(),
  title: z.string(),
  text: z.string(),
  /** optional effects on the simulated world */
  effects: z
    .object({
      frontShiftKm: z.number().optional().describe("positive pushes front toward axis depth"),
      tempoDelta: z.record(z.number()).optional().describe("side or squadron id -> tempo change"),
      supplyDelta: z.record(z.number()).optional()
    })
    .optional()
});
export type WorldEvent = z.infer<typeof WorldEventSchema>;

export const RankTableSchema = z.object({
  service: z.string(),
  ranks: z.array(z.object({ id: z.string(), name: z.string(), minVictories: z.number().default(0), minSorties: z.number().default(0) }))
});
export type RankTable = z.infer<typeof RankTableSchema>;

export const AwardSchema = z.object({
  id: z.string(),
  service: z.string(),
  name: z.string(),
  criteria: z.object({ victories: z.number().optional(), sorties: z.number().optional() })
});
export type Award = z.infer<typeof AwardSchema>;

export const AceSchema = z.object({
  id: z.string(),
  name: z.string(),
  squadronId: z.string(),
  victoriesAtStart: z.number(),
  skill: z.number().min(0).max(1),
  activeFrom: z.string().optional(),
  activeTo: z.string().optional(),
  statusAfter: z.enum(["kia", "mia", "transferred"]).optional(),
  note: z.string().optional(),
  sourceUrl: z.string().url().optional()
});
export type Ace = z.infer<typeof AceSchema>;

export const MissionTemplateSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** which squadron roles may fly it, with selection weight */
  roles: z.record(z.number()),
  targetKind: MissionTargetKindSchema,
  /** First-class route/package behavior beyond the broad target category. */
  profileKind: MissionProfileKindSchema.default("standard"),
  minCeilingM: z.number().default(0),
  minVisibilityM: z.number().default(0),
  altitudeBandM: z.tuple([z.number(), z.number()]),
  /** preferred distance from home field to target, km, before length-preset scaling */
  targetRangeKm: z.tuple([z.number(), z.number()]),
  flightSize: z.tuple([z.number(), z.number()]),
  escortable: z.boolean().default(false),
  night: z.boolean().default(false),
  payloadKind: z.enum(["guns", "bombs", "rockets", "mixed", "camera"]).default("guns"),
  briefTemplate: z.string(),
  historicalWeight: z.number().default(1)
});
export type MissionTemplate = z.infer<typeof MissionTemplateSchema>;

export const TargetPreferenceSchema = z.object({
  id: z.string(),
  mapId: z.string(),
  side: SideSchema,
  from: z.string(),
  to: z.string().optional(),
  targetKind: MissionTargetKindSchema,
  weight: z.number().positive(),
  rationale: z.string().min(1),
  note: z.string().optional()
});
export type TargetPreference = z.infer<typeof TargetPreferenceSchema>;

export const NamePoolSchema = z.object({
  service: z.string(),
  first: z.array(z.string()).min(5),
  last: z.array(z.string()).min(5)
});
export type NamePool = z.infer<typeof NamePoolSchema>;

export const VehicleTypeSchema = z.object({
  id: z.string(),
  name: z.string(),
  side: SideSchema,
  kind: z.enum(["truck", "armor", "aaa", "artillery", "train", "ship", "static"]),
  script: z.string(),
  model: z.string(),
  contentPack: z.string().default("BOS"),
  availableFrom: z.string().optional(),
  availableTo: z.string().optional(),
  /** optional theater restriction: only spawn on these maps (omit = any map) */
  mapIds: z.array(z.string()).optional()
});
export type VehicleType = z.infer<typeof VehicleTypeSchema>;

export const DatasetSchema = z.object({
  pack: z.object({ id: z.string(), name: z.string(), version: z.string(), authors: z.array(z.string()).default([]) }),
  maps: z.array(MapDefSchema),
  airfields: z.array(AirfieldSchema),
  strategicLocations: z.array(StrategicLocationSchema),
  aircraft: z.array(AircraftTypeSchema),
  vehicles: z.array(VehicleTypeSchema),
  squadrons: z.array(SquadronDefSchema),
  frontlines: z.array(FrontLineSchema),
  weather: z.array(WeatherTableSchema),
  events: z.array(WorldEventSchema),
  ranks: z.array(RankTableSchema),
  awards: z.array(AwardSchema),
  aces: z.array(AceSchema),
  missionTemplates: z.array(MissionTemplateSchema),
  targetPreferences: z.array(TargetPreferenceSchema).default([]),
  names: z.array(NamePoolSchema)
});
export type Dataset = z.infer<typeof DatasetSchema>;
