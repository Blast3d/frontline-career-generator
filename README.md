# Frontline Career Generator

A PWCG and IL-2 Great Battles fan-made **dynamic career and mission generator** for *IL-2 Sturmovik: Great Battles*, in the spirit of the community career tools that shaped the genre — but an entirely independent, original work (used loosely). You plan a sortie in a WWII operations-room interface, the app writes a real `.Mission` file into your game, you fly it, and then you bring the combat log back for a debrief. Pilots gain victories and fatigue, aircraft get repaired or written off, replacements flow in from the depot, the front line moves, and history happens around you.

**The default campaign puts you in a USAAF Mustang outfit** — P-51D-15s with the 352nd Fighter Group detachment at Y-29 Asch on the eve of the Battle of the Bulge, flying through the Ardennes fighting and Operation Bodenplatte, with the real wartime rank ladder (Flight Officer up through Colonel) and decorations (Air Medal, DFC, Silver Star, DSC, Medal of Honor). A VVS/Luftwaffe Stalingrad theater is included as well; the Luftwaffe is flyable on both fronts.

> **Not affiliated** with 1C Game Studios or 777 Studios. The application code and UI are independent original work. Selected map coordinates are cross-checked against public community reference data; no game assets, packaged missions, or third-party application code are included.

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

4. **First run:** the setup wizard finds your IL-2 folder (or you browse to it — the folder that contains `bin\` and `data\`), checks the install, and can switch on the game's mission logging for you (it edits one line in `data\startup.cfg` and keeps a `.fcg-backup` copy). Then found your first campaign.

Want a double-clickable installer instead of `npm run dev`? See *Building an installer* below.

## The career loop

1. **Campaign tab** — your squadron's board: serviceable aircraft, fit pilots, morale, supply, the latest signals.
2. **Mission tab** — receive or request orders. Wingmen receive the staff assignment; element leaders can request a limited set of profiles; flight leaders can request any role-compatible profile; squadron commanders can select any physically available profile. Command may override normal role weighting and weather advice; serviceability, stores and equipment authorization remain hard constraints.
3. **Route / Crew** — review the planned waypoints, crew and loadouts. Squadron commanders can edit the route, crew, aircraft and authorized loadouts; other appointments fly the orders issued to them.
4. **Export** — the app validates the plan and writes `FCG_<campaign>_T###.Mission` plus the seven language files into `data\Missions\FrontlineCareerGenerator\`. If you enable it in Settings, it will also run the game's own `MissionResaver.exe` to pre-compile a binary version for faster loading (optional — the game loads the text mission fine).
5. **Fly** — in IL-2: *Missions → FrontlineCareerGenerator*, fly the sortie, land or finish so the game writes its `missionReport(...)` logs.
6. **After-Action tab** — the app finds the matching logs, reconstructs who took off, who scored, who bailed and where, and pre-fills log-verified claims. File any extra claims (witnesses help; over-claiming gets denied). Submit the debrief.
7. The **turn resolves**: your results are recorded, unused crews and aircraft in your squadron join the other squadrons in the sector's simulated day, losses and repairs are booked, replacements are requested and delivered, aces score, promotions and awards are handed out, the front shifts under ground pressure and historical events (Uranus, the encirclement, Winter Storm…), and the world moves to the next day. Your journal writes itself; add your own entries any time.

No sortie today? *Pass a day* — the war continues without you.

## Scoring, claims and career progression

The mission briefing carries the target-specific scoring standard, and the debrief shows every component. Only a friendly-coalition objective event can complete your primary objective. Base objective awards are: convoy 18; rail 20; airfield 20; bridge 17; shipping 16; artillery 14; ground units 13; enemy aircraft 14; patrol zone 10; front sector 11; friendly flight 12; reconnaissance 12; ferry 10. An explicit failure costs `-max(5, round(45% of the award))`; no friendly objective event costs 4 points.

Other base components are:

- Verified enemy aircraft: +4 each.
- Verified ground targets: +5 for rail stock or shipping; +4 for armor or fuel/ammunition targets; +3 for AAA or trucks; +2 otherwise.
- A sound aircraft landed: +1, capped at +4 for the flight.
- Aircraft lost: -8. A pilot killed adds -12; capture adds -8; a bailout over friendly territory adds -2.
- Repairable damage above 15% on an aircraft that was not lost: `-ceil(cumulative damage fraction × 3)`, from -1 to -4.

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

Supply is operational, not cosmetic: below 7% fuel no sortie can launch; below 10% munitions bombs and rockets are withheld; below 12% supply workshop reheal and pilot replacements stop; below 16% supply field repair stops; below 22% supply aircraft replacements wait at the depot. Scarcity also slows service and delivery, changes mission selection and reduces the wider war's sortie rate.

## Cooperative careers

Create the campaign in **coop** mode (or add personas later in Settings). Each friend gets a named pilot in the squadron; seat them on the Crew step. After export, build a **coop package** — a folder with the mission files and a briefing snapshot your friends can drop into their own game (`data\Missions\FrontlineCareerGenerator`) to host or join in the game's Coop lobby. After the flight, collect the players' `missionReport(...)` files (each machine writes its own), add them in the After-Action tab, and import them together. Exact duplicate events are merged once; kills and fates then become one debrief before the turn resolves.

## Everything is editable data

All history lives in JSON: maps, airfields, aircraft and payloads, vehicles, squadrons with dated basing and re-equipment, front lines by date, weather tables, world events and their effects, ranks, awards, aces, mission templates (briefing text included) and name pools. In **Settings → Dataset packs**, export an editable copy, change what you like, and import it back as a new pack — it's validated on import, with line-by-line error messages if something's off. New campaigns use the active pack. If you own more than Battle of Stalingrad, tick your content in **Settings** and add aircraft/squadrons for it to the dataset.

## Where your career lives

Career database, settings and automatic backups are stored under your user profile (`%APPDATA%\frontline-career-generator\`). A timestamped backup of the database is taken before every export and every debrief import.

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

The `--no-cache` flag avoids an occasional Windows file-lock failure in Vitest's cache. Coverage includes deterministic RNG, startup.cfg editing, dataset validation and migrations, appointment and equipment gates, logistics/scoring, mission selection/geometry/export, ambient war and airfield population, combat-log/AAR integrity, claims, repairs/replacements and turn simulation.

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
- **Sample content covers two theaters**: Rhineland Dec 1944 – Feb 1945 (USAAF vs Luftwaffe — the default Mustang campaign) and Stalingrad Nov 1942 – Jan 1943 (VVS vs Luftwaffe). Other maps/eras need dataset additions (the schema supports them). The 352nd fields a 25/75 P-51B/P-51D mix, with the D gated by equipment merit. The 354th flies P-47D-28s through 15 February 1945, then returns to a 20/80 P-51B/P-51D mix on 16 February. Untick BOBP/BON in Settings for content you do not own and the exporter will steer you to compatible squadrons.
- **Air start is the default** and most reliable; runway starts work but taxiing AI is the game's own.
- The AI in your flight is the game's AI; the app sets skill levels and routes but can't puppet them.
- Log matching relies on the game's `mission_text_log`; if you fly other missions between export and debrief, use the match badge to pick the right set.

## License

MIT — see `LICENSE`. IL-2 Sturmovik is the property of its respective owners; this project is an unaffiliated fan tool and ships no game assets.
