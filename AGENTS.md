# Agent entry point — Frontline Career Generator

Active app: this repository (`frontline-career-generator`).
Stack: Electron / React / TypeScript. Run with `npm run dev`.
Data: editable JSON under `resources/data/**`. Careers: SQLite under `%APPDATA%\frontline-career-generator\`.

## Read first

1. Workspace protection (preserve user edits; narrow patches; inspect diffs before editing dirty files):
   - `.codex/skills/protect-user-edits/SKILL.md`
   - Workspace copy: `D:\IL-2 project\.codex\skills\protect-user-edits\SKILL.md`
2. Product overview: `README.md`
3. PWCG / IL-2 behavior reference only (read-only unless user asks to edit):
   - `..\PWCGCampaign-master\AI AGENT INFO.txt`

Treat `PWCGCampaign-master` and `frontline-career-generator(OLD *)` folders as reference snapshots, not the working tree.

---

## Authorized plans

When the user names a plan (or pastes a handoff prompt), you are authorized to edit app source needed for **that** plan only. Narrow patches. Do not edit Cursor `.plan.md` files unless asked. Do not commit/push unless asked.

### A. Briefing / AI attack / AAR matching

**Plan:** `docs/plans/briefing-ai-aar.md`  
Cursor mirror: `C:\Users\jacob\.cursor\plans\briefing_ai_aar_plan_8f3c2a91.plan.md`

Order: AAR crew-match → landmark phrases → AttackArea / ~10 km IP.

Defaults: curated landmarks + nearest town; warn-only for absent SP wingmen; defer `MCU_CMD_Attack`.

### B. Theater logistics / deeper scoring / timescale / capitulation *(new)*

**Plan:** `docs/plans/theater-logistics-scoring.md`  
Cursor mirror: `C:\Users\jacob\.cursor\plans\theater_logistics_scoring_7c1e4b22.plan.md`

Order: pass-time drain fix → timescale parity → operational scoring + winner logistics bonus → capitulation → verify.

Defaults:

- Keep existing mission score as sortie base
- Mean-revert stocks to theater baselines (fix mutual collapse on pass-time)
- Winner recovery bonus / loser surcharge
- Capitulation is phased + historically gated (not 100-day steamroll)
- `daysPerTurn` 1–7; weekly turns economically equivalent per calendar day
- Soft floors; lock combat exports after victory/defeat

---

## Working rules

- Prefer small patches over whole-file rewrites
- Before editing a dirty file: `git status --short` and `git diff -- <path>`
- Keep player careers on `playerSelectable` + flyable owned aircraft; AI packages may ignore those gates
- Player-facing APIs must not leak fog-of-war truth; mission **export** keeps full sim truth
- After substantive work: `npm run typecheck`, relevant tests, then `npm test` / `npm run build`

## Useful paths

| Area | Path |
|---|---|
| Turn / pass-time logistics | `src/core/campaign/turn.ts` |
| Mission + resource scoring | `src/core/campaign/logistics.ts` |
| Prefs / campaign row | `src/core/campaign/create.ts`, `state.ts` |
| Theater scaffolding | `src/core/config/theaterProfiles.ts` |
| AAR / log match | `src/core/logs/aar.ts` |
| Briefings / planning | `src/core/mission/brief.ts`, `plan.ts` |
| Mission export | `src/core/mission/export/missionfile.ts` |
| Settings / Campaign UI | `src/renderer/tabs/SettingsTab.tsx`, `CampaignTab.tsx` |

---

## Handoff prompts (paste into Claude Code / Fable 5)

### Briefing / AAR / AI geometry

```text
Implement docs/plans/briefing-ai-aar.md in frontline-career-generator.
Read AGENTS.md and .codex/skills/protect-user-edits/SKILL.md first.
Follow the locked defaults and todo order in the plan.
Do not edit the Cursor plan file. Narrow patches only.
Verify with typecheck, focused tests, then full test + build.
```

### Theater logistics / scoring / capitulation

```text
Implement docs/plans/theater-logistics-scoring.md in frontline-career-generator.
Read AGENTS.md and .codex/skills/protect-user-edits/SKILL.md first.
Root issue: passing many days drains supply bars for BOTH sides — fix with theater baselines and mean-reverting regen, then deeper operational scoring, winner logistics bonuses, timescale parity (1–7 days/turn), and historically gated capitulation.
Follow locked defaults and todo order. Do not edit the Cursor plan file. Narrow patches only.
Verify with typecheck, focused tests, then full test + build.
```
