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
  },
  {
    version: 3,
    sql: `
ALTER TABLE campaigns ADD COLUMN munitions_allied REAL NOT NULL DEFAULT 0.65;
ALTER TABLE campaigns ADD COLUMN munitions_axis REAL NOT NULL DEFAULT 0.65;

ALTER TABLE pilots ADD COLUMN career_points INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pilots ADD COLUMN mission_successes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pilots ADD COLUMN simulated_sorties INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pilots ADD COLUMN lead_sorties INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pilots ADD COLUMN flight_position TEXT NOT NULL DEFAULT 'wingman';

UPDATE pilots
SET career_points = (sorties * 2) + (victories * 5) + ground_victories;

CREATE INDEX idx_replacements_due
ON replacements (campaign_id, stage, eta_date);
`
  },
  {
    version: 4,
    sql: `
UPDATE pilots
SET ace_ref='hist_ivan_balyuk', name='Ivan Balyuk',
    victories=MAX(victories, 8), skill=MAX(skill, 0.84)
WHERE ace_ref='ace_p_grachev';

UPDATE pilots
SET ace_ref='hist_valentin_makarov', name='Valentin Makarov',
    victories=MAX(victories, 10), skill=MAX(skill, 0.88)
WHERE ace_ref='ace_v_orlov';

UPDATE pilots
SET ace_ref='hist_helmut_bennemann', name='Helmut Bennemann',
    victories=MAX(victories, 61), skill=MAX(skill, 0.91)
WHERE ace_ref='ace_h_brandt';

UPDATE pilots
SET ace_ref='hist_george_preddy', name='George E. Preddy Jr.',
    victories=MAX(victories, 25), skill=MAX(skill, 0.96)
WHERE ace_ref='ace_us_whitmore';

UPDATE pilots
SET ace_ref='hist_glenn_eagleston', name='Glenn T. Eagleston',
    victories=MAX(victories, 18), skill=MAX(skill, 0.93)
WHERE ace_ref='ace_us_mercer';

UPDATE pilots
SET ace_ref='hist_karl_borris', name='Karl Borris',
    victories=MAX(victories, 42), skill=MAX(skill, 0.91)
WHERE ace_ref='ace_lw_hartwig';

UPDATE pilots
SET ace_ref=NULL
WHERE ace_ref IN (
  'ace_k_vogel',
  'ace_us_callahan',
  'ace_us_kowalczyk',
  'ace_us_vance',
  'ace_lw_brenner'
);

UPDATE pilots
SET career_points=MAX(career_points, (sorties * 2) + (victories * 5) + ground_victories)
WHERE ace_ref LIKE 'hist_%';
`
  },
  {
    version: 5,
    sql: `
ALTER TABLE campaigns ADD COLUMN fuel_allied REAL NOT NULL DEFAULT 0.70;
ALTER TABLE campaigns ADD COLUMN fuel_axis REAL NOT NULL DEFAULT 0.70;
ALTER TABLE campaigns ADD COLUMN logistics_momentum_allied REAL NOT NULL DEFAULT 0.0;
ALTER TABLE campaigns ADD COLUMN logistics_momentum_axis REAL NOT NULL DEFAULT 0.0;

ALTER TABLE pilots ADD COLUMN is_ace INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pilots ADD COLUMN ace_since TEXT;

ALTER TABLE aircraft ADD COLUMN repair_work_remaining REAL NOT NULL DEFAULT 0.0;

ALTER TABLE missions ADD COLUMN score INTEGER;
ALTER TABLE missions ADD COLUMN score_json TEXT;
ALTER TABLE missions ADD COLUMN logistics_impact_json TEXT;

UPDATE pilots
SET is_ace=1,
    ace_since=COALESCE(ace_since, joined_date)
WHERE victories >= 5;

UPDATE aircraft
SET repair_work_remaining=MAX(
  8.0,
  ((1.0-condition) * 80.0) + CASE WHEN condition < 0.35 THEN 10.0 ELSE 0.0 END
)
WHERE status IN ('damaged', 'repair') AND repair_work_remaining <= 0;

CREATE INDEX idx_aircraft_repairs
ON aircraft (campaign_id, squadron_id, status, repair_until);

CREATE INDEX idx_pilots_ace
ON pilots (campaign_id, is_ace, victories);
`
  },
  {
    version: 6,
    sql: `
UPDATE pilots
SET flight_position='squadron_commander'
WHERE id IN (
  SELECT candidate.id
  FROM pilots AS candidate
  WHERE candidate.status='active'
    AND candidate.id=(
      SELECT ranked.id
      FROM pilots AS ranked
      WHERE ranked.campaign_id=candidate.campaign_id
        AND ranked.squadron_id=candidate.squadron_id
        AND ranked.status='active'
      ORDER BY
        CASE WHEN ranked.ace_ref IS NOT NULL THEN 1 ELSE 0 END DESC,
        ranked.career_points DESC,
        ranked.victories DESC,
        ranked.sorties DESC,
        ranked.skill DESC,
        ranked.id
      LIMIT 1
    )
    AND NOT EXISTS (
      SELECT 1
      FROM pilots AS commander
      WHERE commander.campaign_id=candidate.campaign_id
        AND commander.squadron_id=candidate.squadron_id
        AND commander.status='active'
        AND commander.flight_position='squadron_commander'
    )
);

UPDATE pilots
SET flight_position='flight_lead'
WHERE status='active'
  AND ace_ref LIKE 'hist_%'
  AND flight_position='wingman'
  AND EXISTS (
    SELECT 1
    FROM pilots AS commander
    WHERE commander.campaign_id=pilots.campaign_id
      AND commander.squadron_id=pilots.squadron_id
      AND commander.status='active'
      AND commander.flight_position='squadron_commander'
  );

CREATE INDEX idx_pilot_command
ON pilots (campaign_id, squadron_id, flight_position, status);
`
  },
  {
    version: 7,
    sql: `
ALTER TABLE pilots ADD COLUMN integrity_strikes INTEGER NOT NULL DEFAULT 0;

ALTER TABLE missions ADD COLUMN integrity_report_json TEXT;

CREATE TABLE discipline_records (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  pilot_id TEXT NOT NULL,
  date TEXT NOT NULL,
  strike_number INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  details_json TEXT NOT NULL,
  penalties_json TEXT NOT NULL
);

CREATE INDEX idx_discipline_pilot
ON discipline_records (campaign_id, pilot_id, strike_number);
`
  },
  {
    version: 8,
    sql: `
CREATE TABLE intel_subjects (
  campaign_id TEXT NOT NULL,
  observer_side TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  identity_known INTEGER NOT NULL DEFAULT 0,
  known_fields_json TEXT NOT NULL DEFAULT '{}',
  confidence REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'unknown',
  discovered_date TEXT,
  last_observed_date TEXT,
  PRIMARY KEY (campaign_id, observer_side, subject_type, subject_id)
);

CREATE INDEX idx_intel_subjects_observer
ON intel_subjects (campaign_id, observer_side, subject_type, identity_known);

CREATE TABLE intel_recon_sorties (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  observer_side TEXT NOT NULL,
  date TEXT NOT NULL,
  recon_squadron_id TEXT,
  mission_id TEXT,
  target_type TEXT,
  target_id TEXT,
  success_chance REAL NOT NULL DEFAULT 0,
  successful INTEGER NOT NULL DEFAULT 0,
  returned INTEGER NOT NULL DEFAULT 0,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_intel_recon_sorties_campaign
ON intel_recon_sorties (campaign_id, observer_side, date);
`
  },
  {
    version: 9,
    sql: `
CREATE TABLE aar_import_attempts (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  status TEXT NOT NULL,
  failed_phase TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  log_sets_json TEXT NOT NULL DEFAULT '[]',
  phases_json TEXT NOT NULL DEFAULT '[]',
  error_json TEXT
);

CREATE INDEX idx_aar_import_attempts_mission
ON aar_import_attempts (campaign_id, mission_id, started_at);
`
  },
  {
    version: 10,
    sql: `
CREATE TABLE squadron_conversions (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  squadron_id TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  expected_end_date TEXT NOT NULL,
  completed_date TEXT,
  from_types_json TEXT NOT NULL DEFAULT '[]',
  to_types_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  UNIQUE (campaign_id, squadron_id, effective_date)
);

CREATE INDEX idx_squadron_conversions_state
ON squadron_conversions (campaign_id, squadron_id, status, effective_date);

CREATE TABLE pilot_history (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  pilot_id TEXT NOT NULL,
  squadron_id TEXT NOT NULL,
  mission_id TEXT,
  date TEXT NOT NULL,
  turn INTEGER NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  summary TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_pilot_history_pilot
ON pilot_history (campaign_id, pilot_id, date, created_at, id);

CREATE INDEX idx_pilot_history_mission
ON pilot_history (campaign_id, mission_id, pilot_id);

-- No pilot history backfill is possible or required here: pilots.history_json
-- was created with an empty-array default and no application code ever defined
-- or wrote a legacy record format into that column.
`
  },
  {
    version: 11,
    sql: `
CREATE TABLE intel_exploitation_uses (
  campaign_id TEXT NOT NULL,
  observer_side TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  observed_date TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  consumed_at TEXT NOT NULL,
  PRIMARY KEY (
    campaign_id, observer_side, subject_type, subject_id, observed_date
  ),
  UNIQUE (campaign_id, mission_id)
);

CREATE INDEX idx_intel_exploitation_mission
ON intel_exploitation_uses (campaign_id, mission_id);
`
  },
  {
    version: 12,
    sql: `
ALTER TABLE campaigns ADD COLUMN theater_posture_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE campaigns ADD COLUMN last_assessment_json TEXT;
`
  }
];
