---
name: protect-user-edits
description: Preserve user-authored manual edits while working on the Frontline Career Generator IL-2 Great Battles companion app. Use when Codex is in this workspace, when the user says not to change code without permission, when editing in a dirty or non-git worktree, when manual edits/comments/docs/prompts/datasets could be overwritten, and before broad rewrites, cleanup passes, formatting, generated replacements, README changes, campaign data edits, mission-template edits, or dependency-fix commands.
---

# Protect User Edits

## Core Rule

Treat existing project text as user work unless proven otherwise.

For this project, do not change app source code without explicit user permission. App source includes `src/**`, `electron/**`, `scripts/**`, build config, tests, package files, and UI code.

Also preserve hand-authored comments, README text, prompts, historical notes, JSON campaign data, mission templates, sample theater data, path assumptions, settings behavior, and partially written code. Do not delete, rewrite, reformat, move, or replace this material unless the user clearly asked for that exact edit.

## Project Scope

Use this repository root as the active draft. Treat sibling folders named `frontline-career-generator(OLD US)` and `frontline-career-generator(OLD RUSS GERMAN)` as reference snapshots unless the user explicitly asks to edit them.

Respect the README-level product intent:

- Unofficial IL-2 Great Battles career and mission generator.
- Original companion tool, independent of PWCG and IL-2 proprietary assets.
- Electron/React/TypeScript app run with `npm run dev`.
- Editable JSON campaign data under `resources/data/**`.
- Mission export and log import behavior are core product surfaces.

## Required Workflow

Before editing:

1. Run `git status --short` from the repository root.
2. If there is no git repo, state that there is no git status/diff safety net and proceed more narrowly.
3. Inspect the specific files to be edited.
4. If a file is already modified in git, inspect `git diff -- <path>` before changing it.
5. Identify likely user-authored lines: comments, docs, data values, mission text, UI copy, TODOs, prompts, examples, and work-in-progress code.
6. Ask for permission before changing any app code when the user has set a no-code-changes boundary.
7. Use narrow patches instead of whole-file replacement.

After editing:

1. Review `git diff -- <path>` when git is available.
2. In a non-git workspace, re-open the changed file and confirm the intended section only.
3. Report exactly which non-app files changed.
4. Mention any protected user edits that shaped the approach.

## Permission Triggers

Ask before proceeding when an edit would:

- Change app source code after the user said not to change code without permission.
- Delete or substantially rewrite a comment, documentation note, README paragraph, prompt, or historical note.
- Reformat a whole file that may contain user edits.
- Replace a section instead of patching the minimal lines needed.
- Move user-authored text to another file or section.
- Choose one conflict side over user-written content.
- Remove text because it seems redundant, outdated, misspelled, informal, or inconsistent.
- Change `resources/data/**` aircraft, airfields, squadrons, awards, ranks, weather, frontlines, events, aces, vehicles, or mission templates.
- Change generated mission/export formats or log parsing behavior.
- Edit `package.json` or `package-lock.json` beyond installing dependencies requested by the user.
- Run broad auto-fix commands such as `npm audit fix --force`, formatters over the whole app, codemods, dependency upgrades, or cleanup scripts.
- Modify an IL-2 install, `startup.cfg`, mission output folder, user `%APPDATA%` career database, backups, or game logs.

## Safe Edit Pattern

Prefer:

- Read-only inspection first: README, package scripts, relevant source, tests, and data schemas.
- Running the app or tests without source edits when the user asks to evaluate a draft.
- Targeted `apply_patch` edits for approved file changes.
- Small additions near existing user text instead of rewriting the existing wording.
- Keeping original comments in place and adding nearby clarification only when needed.
- Treating JSON order, formatting, and names as intentional unless there is clear evidence otherwise.
- Keeping sample data edits isolated from logic edits.

Avoid:

- Replacing generated-looking files unless the user asks for regeneration.
- Touching old snapshot folders unless they are the stated target.
- Assuming `node_modules`, build outputs, `.Mission` exports, logs, or app-data backups are source of truth.
- Collapsing README caveats, disclaimers, or limitations just because they are verbose.

## Running The Draft App

When the user asks to run the first draft:

1. Read `README.md` and `package.json`.
2. Prefer `npm.cmd` on Windows if PowerShell blocks `npm.ps1`.
3. Use `npm.cmd install` only when dependencies are missing.
4. Use `npm.cmd run dev` to launch the Electron/Vite draft.
5. Do not fix code, update dependencies, or edit configs unless the user grants permission after seeing the failure.
6. If the dev server starts but Electron behavior is unclear, report the observed URL/process state instead of patching.

## If Something Was Lost

If the user says manual edits were lost:

1. Stop broad editing.
2. Check `git status --short`, `git diff`, and recent commits when git exists.
3. Search this repo and old snapshot folders for distinctive words from the lost text.
4. Check generated backups or app data only with user permission.
5. If recovery is not possible from local files, ask the user for the remembered wording before recreating it.
6. Add recovered guidance to a skill only when it is durable instruction for future sessions.
