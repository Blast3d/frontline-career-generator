export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  dataset TEXT NOT NULL,
  map_id TEXT NOT NULL,
  seed INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  current_date TEXT NOT NULL,
  turn INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'single',        -- single | coop | competitive
  front_shift_m REAL NOT NULL DEFAULT 0,       -- dynamic pressure offset along axis depth
  supply_allied REAL NOT NULL DEFAULT 0.5,
  supply_axis REAL NOT NULL DEFAULT 0.5,
  prefs_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);

CREATE TABLE squadron_state (
  campaign_id TEXT NOT NULL,
  squadron_id TEXT NOT NULL,
  morale REAL NOT NULL DEFAULT 0.6,
  tempo REAL NOT NULL DEFAULT 1.0,             -- sorties multiplier
  PRIMARY KEY (campaign_id, squadron_id)
);

CREATE TABLE personas (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  user_label TEXT NOT NULL DEFAULT 'Host',     -- which human this persona belongs to (coop)
  pilot_id TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE pilots (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  squadron_id TEXT NOT NULL,
  name TEXT NOT NULL,
  rank_id TEXT NOT NULL,
  is_player INTEGER NOT NULL DEFAULT 0,
  ace_ref TEXT,
  skill REAL NOT NULL,
  fatigue REAL NOT NULL DEFAULT 0,
  morale REAL NOT NULL DEFAULT 0.6,
  status TEXT NOT NULL DEFAULT 'active',       -- active|wounded|leave|kia|mia|pow|transferred
  wounds INTEGER NOT NULL DEFAULT 0,
  wound_until TEXT,
  sorties INTEGER NOT NULL DEFAULT 0,
  victories INTEGER NOT NULL DEFAULT 0,
  ground_victories INTEGER NOT NULL DEFAULT 0,
  claims_denied INTEGER NOT NULL DEFAULT 0,
  awards_json TEXT NOT NULL DEFAULT '[]',
  joined_date TEXT NOT NULL,
  history_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX idx_pilots_sq ON pilots (campaign_id, squadron_id);

CREATE TABLE aircraft (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  squadron_id TEXT NOT NULL,
  type_id TEXT NOT NULL,
  marking TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready',        -- ready|damaged|repair|destroyed|withdrawn
  condition REAL NOT NULL DEFAULT 1.0,
  repair_until TEXT,
  hours REAL NOT NULL DEFAULT 0,
  arrived_date TEXT NOT NULL
);
CREATE INDEX idx_aircraft_sq ON aircraft (campaign_id, squadron_id);

CREATE TABLE replacements (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  kind TEXT NOT NULL,                          -- aircraft | pilot
  squadron_id TEXT NOT NULL,
  type_id TEXT,
  stage TEXT NOT NULL DEFAULT 'factory',       -- factory|depot|arrived
  eta_date TEXT NOT NULL,
  created_date TEXT NOT NULL
);

CREATE TABLE missions (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  turn INTEGER NOT NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  template_id TEXT NOT NULL,
  squadron_id TEXT NOT NULL,
  seed INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',        -- draft|exported|resolved|scrubbed
  plan_json TEXT NOT NULL,
  briefing TEXT NOT NULL DEFAULT '',
  rationale_json TEXT NOT NULL DEFAULT '[]',
  file_base TEXT,
  result_json TEXT
);
CREATE INDEX idx_missions_c ON missions (campaign_id, turn);

CREATE TABLE claims (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  pilot_id TEXT NOT NULL,
  kind TEXT NOT NULL,                          -- air | ground
  target TEXT NOT NULL,
  log_verified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',      -- pending|confirmed|denied
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  turn INTEGER NOT NULL,
  date TEXT NOT NULL,
  kind TEXT NOT NULL,                          -- world|squadron|pilot|award|supply|front
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_events_c ON events (campaign_id, turn);

CREATE TABLE journal (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  date TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'auto'            -- auto | note
);

CREATE TABLE imported_logs (
  campaign_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  file_name TEXT NOT NULL,
  PRIMARY KEY (campaign_id, file_hash)
);
`
  },
  {
    version: 2,
    sql: `
CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`
  }
];
