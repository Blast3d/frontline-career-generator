# Frontline Career Generator

A fan-made **dynamic career and mission generator** for *IL-2 Sturmovik: Great Battles*, in the spirit of the community career tools that shaped the genre — but an entirely independent, original work. You plan a sortie in a WWII operations-room interface, the app writes a real `.Mission` file into your game, you fly it, and then you bring the combat log back for a debrief. Pilots gain victories and fatigue, aircraft get repaired or written off, replacements flow in from the depot, the front line moves, and history happens around you.

**The default campaign puts you in a USAAF Mustang outfit** — P-51D-15s with the 352nd Fighter Group detachment at Y-29 Asch on the eve of the Battle of the Bulge, flying through the Ardennes fighting and Operation Bodenplatte, with the real wartime rank ladder (Flight Officer up through Colonel) and decorations (Air Medal, DFC, Silver Star, DSC, Medal of Honor). A VVS/Luftwaffe Stalingrad theater is included as well; the Luftwaffe is flyable on both fronts.

> **Not affiliated** with 1C Game Studios or 777 Studios. The application code and UI are independent original work. Selected map coordinates are cross-checked against public community reference data; no game assets, packaged missions, or third-party application code are included.

---

## What you need

- **Windows 10/11** and a licensed install of **IL-2 Sturmovik: Great Battles** (the sample data uses *Battle of Stalingrad* aircraft).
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
2. **Mission tab** — request orders. The staff picks a mission that fits your unit's role, the weather and the front — and shows you *why*. Reroll or override if you like.
3. **Route / Crew** — drag waypoints on the tactical map, set altitudes and speeds, seat your pilots (mark your own seat), pick the flight's payload.
4. **Export** — the app validates the plan and writes `FCG_<campaign>_T###.Mission` plus the seven language files into `data\Missions\FrontlineCareerGenerator\`. If you enable it in Settings, it will also run the game's own `MissionResaver.exe` to pre-compile a binary version for faster loading (optional — the game loads the text mission fine).
5. **Fly** — in IL-2: *Missions → FrontlineCareerGenerator*, fly the sortie, land or finish so the game writes its `missionReport(...)` logs.
6. **After-Action tab** — the app finds the matching logs, reconstructs who took off, who scored, who bailed and where, and pre-fills log-verified claims. File any extra claims (witnesses help; over-claiming gets denied). Submit the debrief.
7. The **turn resolves**: your results are recorded, every other squadron in the sector flies its own simulated day, losses and repairs are booked, replacements are requested and delivered, aces score, promotions and awards are handed out, the front shifts under ground pressure and historical events (Uranus, the encirclement, Winter Storm…), and the world moves to the next day. Your journal writes itself; add your own entries any time.

No sortie today? *Pass a day* — the war continues without you.

## Cooperative careers

Create the campaign in **coop** mode (or add personas later in Settings). Each friend gets a named pilot in the squadron; seat them on the Crew step. After export, build a **coop package** — a folder with the mission files and a briefing snapshot your friends can drop into their own game (`data\Missions\FrontlineCareerGenerator`) to host or join in the game's Coop lobby. After the flight, collect the players' `missionReport(...)` files (each machine writes its own), add them in the After-Action tab, and import them together — kills and fates merge into one debrief before the turn resolves.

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
npm test
```

Covers the deterministic RNG, startup.cfg editing, dataset validation, mission selection and export format, the combat-log parser and claim adjudication, and the turn simulation.

## Coordinate references

Rhineland map bounds, runway starts and dated front lines were cross-checked against the public [PWCG campaign data](https://github.com/PWCGDeveloper/PWCGCampaign). Terrain elevations and a curated set of mission-editor objective points were cross-checked against the [Easy Mission Generator](https://sites.google.com/view/il2-great-battles-emg/home) Rhineland template. The repository stores selected numeric reference points and original composition rules, not either tool's source code or mission templates.

## Known limitations (honest list)

- **Geography coverage varies by theater.** Rhineland runway starts, towns, front lines and curated objectives use editor-validated coordinates. Stalingrad runway starts are validated, while some town/front markers and procedural objectives still need the same reference pass.
- **Cloud presets and payload IDs** are best-effort guesses that the game generally tolerates, but a game update or a specific plane may need a tweak — both are plain fields in `aircraft.json` / `weather.json`.
- **Sample content covers two theaters**: Rhineland Dec 1944 – Feb 1945 (USAAF vs Luftwaffe — the default Mustang campaign) and Stalingrad Nov 1942 – Jan 1943 (VVS vs Luftwaffe). Other maps/eras need dataset additions (the schema supports them). The US theater uses Battle of Bodenplatte aircraft, plus the P-51B-5 from Battle of Normandy (flown by the 354th FG, re-equipping to D-15s in February) — untick BOBP/BON in Settings for content you don't own and the exporter will steer you to squadrons you can fly.
- **Air start is the default** and most reliable; runway starts work but taxiing AI is the game's own.
- The AI in your flight is the game's AI; the app sets skill levels and routes but can't puppet them.
- Log matching relies on the game's `mission_text_log`; if you fly other missions between export and debrief, use the match badge to pick the right set.

## License

MIT — see `LICENSE`. IL-2 Sturmovik is the property of its respective owners; this project is an unaffiliated fan tool and ships no game assets.
