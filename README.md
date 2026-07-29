# Frontline Career Generator

A PWCG and IL-2 Great Battles fan-made **dynamic career and mission generator** for *IL-2 Sturmovik: Great Battles*, in the spirit of the community career tools that shaped the genre — but an entirely independent, not so original work. You plan a sortie in a WWII operations-room interface, the app writes a real `.Mission` file into your game, you fly it, and then you bring the combat log back for a debrief. Pilots gain victories and fatigue, aircraft get repaired or written off, replacements flow in from the depot, the front line moves, and history happens around you.

**The default campaign puts you in a USAAF Mustang outfit** — P-51D-15s with the 352nd Fighter Group detachment at Y-29 Asch on the eve of the Battle of the Bulge, flying through the Ardennes fighting and Operation Bodenplatte, with the real wartime rank ladder (Flight Officer up through Colonel) and decorations (Air Medal, DFC, Silver Star, DSC, Medal of Honor). A VVS/Luftwaffe Stalingrad theater is included as well; the Luftwaffe is flyable on both fronts.

> **Not affiliated** with 1C Game Studios or 777 Studios. The application code and UI are independent original work. Selected map coordinates are cross-checked against public community reference data; no game assets, packaged missions, or third-party application code are included. PWCG is used only as a behavior and geography reference — not as source code or data.

---

## How the app works

```
Campaign state (SQLite)
  → historically weighted mission plan
  → validated .Mission export into your IL-2 install
  → you fly
  → combat log import / AAR
  → turn resolve (scores, logistics, AI war day, intel, front)
  → next day
```

You run a career in a sector. The app keeps the **true** campaign state — squadrons, aircraft, front, intelligence, pilot history — in a local database. Each turn it builds a historically weighted mission plan (role, weather, date, target priorities, content packs you own), writes a real IL-2 `.Mission` into your install, and lets you fly it. Afterward it reads the combat log, scores the sortie, updates pilots and logistics, runs the rest of the war for that day (including AI recon and off-screen sorties), and advances the front.

The UI shows **friendly forces in full**. Enemy squadron identity, base, type, strength and aces stay fogged until recon confirms them; stale details age out while identities remain known. Mission export always uses full simulation truth so the game world stays correct even when the map shows `?`.

No sortie today? *Pass a day* — the war continues without you.

---

## What you need

- **Windows 10/11** and a licensed install of **IL-2 Sturmovik: Great Battles**. The included Stalingrad careers use *Battle of Stalingrad*; the Rhineland careers use *Battle of Bodenplatte* and, for P-51B-equipped slots, *Battle of Normandy*.
- **Node.js 18 or newer** (20 LTS recommended) — free from <https://nodejs.org>. This runs the app; no programming needed.

## Install (put it in a folder on your PC)

1. Extract the zip anywhere you like, e.g. `C:\Games\frontline-career-generator`.
2. Open that folder, click the address bar, type `cmd`, press Enter (or open any terminal there).
3. Run:

   ```
   npm install
   npm run dev
   ```

   The first `npm install` downloads dependencies (including the Electron runtime, ~100 MB) and takes a few minutes. `npm run dev` opens the app window. Use the same `npm run dev` command any time you want to play.

4. **First run:** the setup wizard finds your IL-2 folder (or you browse to it — the folder that contains `bin\` and `data\`), checks the install, and can switch on the game's mission logging for you (it edits one line in `data\startup.cfg` and keeps a `.fcg-backup` copy). Then create your first campaign.

Want a double-clickable installer instead of `npm run dev`? See *Building an installer* below.

---

## The career loop

1. **Campaign tab** — your squadron's board: serviceable aircraft, fit pilots, morale, supply, operational readiness, and the latest signals. Enemy boards show only what intelligence currently supports (`?` for unknown or stale detail).
2. **Map / Intel tabs** — the live front, friendly airfields and units in full, and the progressive enemy order of battle (confidence, source, age). Discovered identities stick; base, type and strength go stale after about five campaign days until refreshed.
3. **Mission tab** — receive or request orders. Wingmen receive the staff assignment; element leaders can request a limited set of profiles; flight leaders can request any role-compatible profile; squadron commanders can select any physically available profile. Command may override normal role weighting and weather advice; serviceability, stores, equipment authorization and squadron viability remain hard constraints.
4. **Route / Crew** — review the planned waypoints, crew and loadouts. Climb planning accounts for aircraft climb performance (Vx-style rates) when building routes and briefings. Squadron commanders can edit the route, crew, aircraft and authorized loadouts; other appointments fly the orders issued to them.
5. **Export** — the app validates the plan and writes `FCG_<campaign>_T###.Mission` plus the seven language files into `data\Missions\FrontlineCareerGenerator\`. If you enable it in Settings, it will also run the game's own `MissionResaver.exe` to pre-compile a binary version for faster loading (optional — the game loads the text mission fine).
6. **Fly** — in IL-2: *Missions → FrontlineCareerGenerator*, fly the sortie, land or finish so the game writes its `missionReport(...)` logs.
7. **After-Action tab** — the app finds the matching logs, reconstructs who took off, who scored, who bailed and where, and pre-fills log-verified claims. File any extra claims (witnesses help; over-claiming gets denied). Submit the debrief.
8. The **turn resolves**: your results are recorded, unused crews and aircraft join the sector's simulated day, losses and repairs are booked, replacements move through the depot, aces score, promotions and awards are handed out, daily AI recon may unlock or refresh enemy intel, the front shifts under ground pressure and historical events, and the world moves to the next day. Your journal writes itself; add your own entries any time. Pilot history (victories, wounds, promotions, awards, discipline, mission outcomes) is kept as an append-only record alongside the usual aggregate stats.

---

## Mission types

Missions are selected from editable templates, weighted by squadron role, weather, date-specific target priorities, and your owned content packs. Representative profiles include:

- **Patrol / front sector / low-altitude CAP** — front-aligned boxes with egress and recovery, not tiny orbit traps.
- **Escort** — AI strike or bomber packages (including historical AI-only units) hold near a labeled rendezvous, then run a bomb approach with Cover release on egress.
- **Strike / attack / ground hunt** — ground targets with denser compositions; ground hunt uses multiple assault pockets along the live front, each with its own kill threshold.
- **Reconnaissance** — camera missions that can reveal or refresh enemy intelligence when the objective succeeds and you return.
- **Strategic interception** — opposing bomber corridor built first; your intercept route is derived from it.
- **Scramble / airfield defense** — brief rally hold at home field against an incoming raid.

Ambient war continues around you: friendly patrols, enemy sorties, bombing raids, airfield populations, and AAA, all gated by date, side, and content ownership.

---

## Intelligence and fog of war

Enemy truth always exists in the campaign database and in exported missions. What you *see* is an observer-side projection:

- **At campaign start**, only 1–2 nearby enemy squadron *identities* are known. Base, aircraft type, strength and aces start unknown (`?`).
- **Allied** squadrons, airfields, strength and routes stay fully visible.
- **Player recon** awards intel only from a successful logged camera recon return (atomic with debrief). New discoveries score more than refreshing stale reports; exploitation of fresh confirmed intel on a later successful mission is a small capped bonus and can be used once per observation until refreshed.
- **AI recon** runs once per advanced campaign day (including multi-day turns). Settings → **Daily AI recon baseline** is the starting success chance (default 65%), modified by weather, supply/fuel, squadron quality, and whether a camera-capable or recon-role asset is available. Abstract off-screen recon is used when a historically correct photo variant is not available to export — those sorties never invent unsupported aircraft in the `.Mission` file. AI recon changes campaign intel only; it never grants personal pilot score.
- **Decay:** discovered identities and known ace names persist. Exact base, type and strength become stale after roughly five campaign days and display as `?` until recon refreshes them.
- Map markers, campaign boards, Intel tab, briefings and mission previews follow the projection. Export and simulation keep full truth.

---

## Cooperative careers

Create the campaign in **coop** mode (or add personas later in Settings). Each friend gets a named pilot in the squadron; seat them on the Crew step. After export, build a **coop package** — a folder with the mission files and a briefing snapshot your friends can drop into their own game (`data\Missions\FrontlineCareerGenerator`) to host or join in the game's Coop lobby. After the flight, collect the players' `missionReport(...)` files (each machine writes its own), add them in the After-Action tab, and import them together. Exact duplicate events are merged once; kills and fates then become one debrief before the turn resolves.

---

## Everything is editable data

All history lives in JSON under `resources/data/**`: maps, airfields, aircraft and payloads, vehicles, squadrons with dated basing and re-equipment, front lines by date, weather tables, world events and their effects, ranks, awards, aces, mission templates (briefing text included), name pools, and dated target preferences. In **Settings → Dataset packs**, export an editable copy, change what you like, and import it back as a new pack — it's validated on import, with line-by-line error messages if something's off. New campaigns use the active pack.

Tick the Great Battles modules you own in **Settings**. Campaign creation and mission generation steer you toward flyable, historically dated, pack-owned aircraft. AI-only bomber/recon units can still appear in the wider war and as escort packages without entering your career roster or logistics.

---

## Where your career lives

Career database, settings and automatic backups are stored under your user profile (`%APPDATA%\frontline-career-generator\`). A timestamped backup of the database is taken before every export and every debrief import.

---

## For contributors and data editors

This is the short orientation if you are extending theaters, packs, or mission behavior:

| Layer | Role |
|---|---|
| `resources/data/**` | Editable historical truth (JSON schemas validated on load/import). |
| `src/core/campaign/**` | Career state, turns, logistics, intel, viability/conversion, pilot history. |
| `src/core/mission/**` | Selection, planning, briefings, export, validation, eligibility. |
| `electron/router.ts` | IPC boundary; player-facing endpoints project intel / strip enemy draft routes. |
| `src/renderer/**` | Operations-room UI tabs. |
| SQLite migrations | Campaign DB schema (`src/core/db/migrations.ts`); cleanup on career delete. |

Useful conventions:

- Keep **player careers** on `playerSelectable` squadrons with flyable owned aircraft; keep **AI packages** eligible without those gates.
- Prefer shared eligibility helpers over mission-specific hardcoding.
- Treat PWCG / community tools as **behavior references**, not copyable source or data.
- Run `npm run typecheck`, `npm test`, and `npm run build` before proposing broader changes.
- Do not rewrite hand-authored dataset notes, briefing templates, or README wording casually — patch narrowly.

---

## Scoring reference

The mission briefing carries the target-specific scoring standard, and the debrief shows every component. Only a friendly-coalition objective event can complete your primary objective. Base objective awards are: convoy 18; rail 20; airfield 20; bridge 17; shipping 16; artillery 14; ground units 13; enemy aircraft 14; patrol zone 10; front sector 11; friendly flight 12; reconnaissance 12; ferry 10. An explicit failure costs `-max(5, round(45% of the award))`; no friendly objective event costs 4 points.

Other base components are:

- Verified enemy aircraft: +4 each.
- Verified ground targets: +5 for rail stock or shipping; +4 for armor or fuel/ammunition targets; +3 for AAA or trucks; +2 otherwise.
- A sound aircraft landed: +1, capped at +4 for the flight.
- Aircraft lost: -8. A pilot killed adds -12; capture adds -8; a bailout over friendly territory adds -2.
- Repairable damage above 15% on an aircraft that was not lost: `-ceil(cumulative damage fraction × 3)`, from -1 to -4.
- **Intelligence (player recon / exploitation only):** new discoveries up to +6; stale refreshes up to +2; one-time fresh-intel exploitation on a later successful non-recon mission +2. AI recon never adds personal score.

Mission morale is `60% squadron morale + 40% average morale of crew who actually flew`, clamped to 5–100%. Positive points use `0.85 + 0.30 × morale`; penalties use `1.15 - 0.30 × morale`. The final operational score is:

```
round(positive base points × positive multiplier
    + negative base points × penalty multiplier)
```

Grades are 24+ decisive success, 13+ successful, 5+ favorable, above -5 mixed result, above -15 setback, and -15 or lower disaster. A mission with no recorded takeoff is “No sortie.” Those grades change squadron morale by +5.5%, +3.5%, +1.5%, -0.5%, -3.5% or -6.5%, respectively.

Every pilot recorded as flying earns `2 + 1 if landed + 2 if the objective succeeded + score bonus`, where the score bonus is `floor(max(score, 0) / 6)`, capped at 8. A confirmed air claim adds 5 career points and one air victory; a confirmed ground claim adds 1 point and one ground victory. Equipment merit is `career points + 4 × air victories + 2 × ground victories + 3 × mission successes`; aircraft and payload merit gates use that total.

Appointments are earned at these minimums:

- Element leader: 5 sorties, 14 career points and rank tier 1.
- Flight leader: 14 sorties, 42 career points and rank tier 1.
- Squadron commander: 35 sorties, 120 career points, rank tier 2 and a vacant command.

Claim confirmation starts at 45%, adds 35% for an exact log-verified kill, 15% when another airborne crew member survives as a witness, and 10% for a ground claim. Each earlier unverified claim by the same pilot subtracts 30%; the final chance is clamped to 3–98%. The importer derives verification from the selected logs—submitted claim data cannot declare itself verified, duplicate claims cannot consume the same logged kill, and exact duplicate coop events are counted once.

The exported aircraft type, payload, weapon mask and starting fuel are also checked against each player-seat log. Missing log fields are reported as unverified without punishment. An observable mismatch replaces the normal morale-adjusted score with `-min(100, 55 + 8 × severity)`, where severity is `max(1, mismatched player seats + mismatched fields - 1)`. It voids the flight's operational result and the offending pilot's mission, success, lead and claim credit; non-offending crew keep their personal records. Repeated integrity strikes bring suspension, loss of rank/command and eventual dismissal.

Supply is operational, not cosmetic: below 7% fuel no sortie can launch; below 10% munitions bombs and rockets are withheld; below 12% supply workshop reheal and pilot replacements stop; below 16% supply field repair stops; below 22% supply aircraft replacements wait at the depot. Scarcity also slows service and delivery, changes mission selection and reduces the wider war's sortie rate. Squadron **viability** (personnel, ready airframes, active aircraft conversion) can ground or slow both player generation and off-screen simulation until depot recovery catches up — no magic resupply.

---

## Building a Windows installer (optional)

```
npm install --save-dev electron-builder
npm run dist
```

The installer lands in `release\`. (Plain `npm run dev` is all you need to play.)

## Running the test suite (optional)

```
npm run typecheck
npm test -- --no-cache
npm run build
```

The `--no-cache` flag avoids an occasional Windows file-lock failure in Vitest's cache. Coverage includes deterministic RNG, startup.cfg editing, dataset validation and migrations, appointment and equipment gates, logistics/scoring, mission selection/geometry/export, ambient war and airfield population, combat-log/AAR integrity, claims, intelligence/recon, patrol/RTB/landing and package profiles, repairs/replacements, viability/conversion, pilot history and turn simulation.

For an isolated desktop smoke test after the build, run this from PowerShell:

```
node_modules\.bin\electron.cmd . --user-data-dir="$env:TEMP\fcg-smoke-profile"
```

Confirm that the setup wizard or dashboard renders, tabs navigate, Diagnostics opens, and the developer console has no uncaught error. The temporary profile keeps the smoke run away from your real career database and IL-2 settings.

## Coordinate references

Rhineland map bounds, runway starts and dated front lines were cross-checked against the public [PWCG campaign data](https://github.com/PWCGDeveloper/PWCGCampaign). Terrain elevations and a curated set of mission-editor objective points were cross-checked against the [Easy Mission Generator](https://sites.google.com/view/il2-great-battles-emg/home) Rhineland template. The repository stores selected numeric reference points and original composition rules, not either tool's source code or mission templates.

## Known limitations (honest list)

- **Geography coverage varies by theater.** Rhineland runway starts, towns, front lines and curated objectives use editor-validated coordinates. Stalingrad runway starts are validated, while some town/front markers and procedural objectives still need the same reference pass.
- **Cloud presets and payload IDs** are best-effort guesses that the game generally tolerates, but a game update or a specific plane may need a tweak — both are plain fields in `aircraft.json` / `weather.json`.
- **Sample content covers two active theaters**: Rhineland Dec 1944 – Feb 1945 (USAAF vs Luftwaffe — the default Mustang campaign) and Stalingrad Nov 1942 – Jan 1943 (VVS vs Luftwaffe). Other Great Battles modules can be selected in Settings as scaffolding; full historical campaign data for those maps is not ready yet. The 352nd fields a 25/75 P-51B/P-51D mix, with the D gated by equipment merit. The 354th flies P-47D-28s through 15 February 1945, then returns to a 20/80 P-51B/P-51D mix on 16 February. Untick BOBP/BON in Settings for content you do not own and the exporter will steer you to compatible squadrons.
- **Photo-recon variants** that the game does not ship are modeled as off-screen AI recon only; they are not exported as fake camera aircraft.
- **Air start is the default** and most reliable; runway starts work but taxiing AI is the game's own.
- The AI in your flight is the game's AI; the app sets skill levels, routes, Cover/AttackArea/Land chains and recovery guards, but can't puppet them in combat.
- Log matching relies on the game's `mission_text_log`; if you fly other missions between export and debrief, use the match badge to pick the right set.

## License

MIT — see `LICENSE`. IL-2 Sturmovik is the property of its respective owners; this project is an unaffiliated fan tool and ships no game assets.
