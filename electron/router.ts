import fs from "node:fs";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, listDatasetPacks, World } from "../src/core/data/loader.js";
import { createCampaign, addPersona, generatePilotName, CreateCampaignInput, DEFAULT_PREFS } from "../src/core/campaign/create.js";
import { Rng, hashSeed } from "../src/core/util/rng.js";
import {
  getCampaign,
  listCampaigns,
  pilotsOf,
  aircraftOf,
  squadronBoards,
  savePrefs,
  deleteCampaign,
  playerReadiness
} from "../src/core/campaign/state.js";
import { passTime } from "../src/core/mission/service.js";
import {
  generateMission, currentDraft, updateDraftPlan, refreshDraftPlan, crewOptions, exportDraft,
  missionPermissions, missionTemplateOptions,
  findLogCandidates, loadLogSet, previewAar, importAar, previewMissionText
} from "../src/core/mission/service.js";
import { detectInstall, runDiagnostics, enableMissionLogging, logDirOf } from "../src/core/config/il2.js";
import { parseStartupCfg } from "../src/core/config/startupcfg.js";
import { exportCoopPackage } from "../src/core/mission/export/exporter.js";
import type { ClaimInput } from "../src/core/claims/claims.js";
import type { MissionPlan } from "../src/core/mission/plan.js";

export interface AppConfig {
  il2Root: string | null;
  ownedPacks: string[];
  activeCampaignId: string | null;
  wizardDone: boolean;
}

const DEFAULT_CONFIG: AppConfig = {
  il2Root: null,
  ownedPacks: ["BOS", "BOBP", "BON"],
  activeCampaignId: null,
  wizardDone: false
};

interface CtxOpts {
  configPath: string;
  dbPath: string;
  backupDir: string;
  datasetRoots: string[];
}

export class AppContext {
  config: AppConfig = { ...DEFAULT_CONFIG };
  db!: Db;
  world!: World;
  packId = "base";

  constructor(public opts: CtxOpts) {}

  async init(): Promise<void> {
    if (fs.existsSync(this.opts.configPath)) {
      try {
        this.config = { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(this.opts.configPath, "utf8")) };
      } catch { /* fall back to defaults */ }
    }
    this.db = await Db.open(this.opts.dbPath);
    this.loadPack(this.packId);
  }

  loadPack(id: string): void {
    const packs = listDatasetPacks(this.opts.datasetRoots);
    const found = packs.find((p) => p.id === id) ?? packs[0];
    if (!found) throw new Error(`No dataset packs found under: ${this.opts.datasetRoots.join(", ")}`);
    this.world = new World(loadDatasetPack(found.dir));
    this.packId = found.id;
  }

  saveConfig(): void {
    fs.writeFileSync(this.opts.configPath, JSON.stringify(this.config, null, 2), "utf8");
  }
}

export interface Dialogs {
  pickFolder(title: string): Promise<string | null>;
  pickFiles(title: string, filters: Array<{ name: string; extensions: string[] }>): Promise<string[]>;
  pickSaveDir(title: string): Promise<string | null>;
  openPath(p: string): Promise<void>;
}

type Handler = (params: any) => Promise<unknown> | unknown;

export function createRouter(ctx: AppContext, dialogs: Dialogs): (method: string, params: unknown) => Promise<unknown> {
  const requireCampaign = (): string => {
    if (!ctx.config.activeCampaignId) throw new Error("No active campaign.");
    return ctx.config.activeCampaignId;
  };
  const requireRoot = (): string => {
    if (!ctx.config.il2Root) throw new Error("IL-2 folder is not configured. Open Settings → IL-2 install.");
    return ctx.config.il2Root;
  };

  const handlers: Record<string, Handler> = {
    // --- app/config ---------------------------------------------------------
    "app.state": () => ({
      config: ctx.config,
      packs: listDatasetPacks(ctx.opts.datasetRoots),
      activePack: ctx.packId,
      campaigns: listCampaigns(ctx.db).map((c) => ({ id: c.id, name: c.name, date: c.currentDate, turn: c.turn, mode: c.mode }))
    }),
    "app.setIl2Root": (p: { root: string }) => {
      ctx.config.il2Root = p.root;
      ctx.saveConfig();
      return runDiagnostics(p.root);
    },
    "app.detectIl2": () => detectInstall(),
    "app.pickIl2Folder": async () => {
      const dir = await dialogs.pickFolder("Select your IL-2 Sturmovik Great Battles folder (contains bin\\ and data\\)");
      if (!dir) return null;
      ctx.config.il2Root = dir;
      ctx.saveConfig();
      return runDiagnostics(dir);
    },
    "app.diagnostics": () => {
      const root = requireRoot();
      return runDiagnostics(root);
    },
    "app.enableLogging": () => enableMissionLogging(requireRoot()),
    "app.setOwnedPacks": (p: { packs: string[] }) => { ctx.config.ownedPacks = p.packs; ctx.saveConfig(); },
    "app.finishWizard": () => { ctx.config.wizardDone = true; ctx.saveConfig(); },
    "app.openPath": (p: { path: string }) => dialogs.openPath(p.path),
    "app.loadPack": (p: { id: string }) => { ctx.loadPack(p.id); },
    "app.exportDataset": async () => {
      const dir = await dialogs.pickSaveDir("Choose a folder to copy the editable dataset into");
      if (!dir) return null;
      const packs = listDatasetPacks(ctx.opts.datasetRoots);
      const src = packs.find((pk) => pk.id === ctx.packId)!.dir;
      const dest = path.join(dir, `fcg-dataset-${ctx.packId}`);
      fs.mkdirSync(dest, { recursive: true });
      for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(dest, f));
      return dest;
    },
    "app.importDataset": async () => {
      const dir = await dialogs.pickFolder("Select a dataset pack folder (contains pack.json)");
      if (!dir) return null;
      // Validate before copying into the user data dir.
      loadDatasetPack(dir);
      const id = JSON.parse(fs.readFileSync(path.join(dir, "pack.json"), "utf8")).id ?? path.basename(dir);
      const dest = path.join(ctx.opts.datasetRoots[1], id);
      fs.mkdirSync(dest, { recursive: true });
      for (const f of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, f), path.join(dest, f));
      return id;
    },

    // --- world reference ----------------------------------------------------
    "world.newCampaignOptions": () => ({
      maps: ctx.world.ds.maps.map((m) => {
        const dates = [
          ...ctx.world.ds.frontlines.filter((f) => f.mapId === m.id).flatMap((f) => f.lines.map((l) => l.from)),
          ...ctx.world.ds.events.filter((e) => !e.mapId || e.mapId === m.id).map((e) => e.date)
        ].sort();
        return { id: m.id, name: m.name, start: dates[0] ?? "1942-11-01", end: dates[dates.length - 1] ?? dates[0] ?? "1943-02-01" };
      }),
      squadrons: ctx.world.ds.squadrons.map((s) => {
        const startDate = ctx.world.ds.frontlines
          .find((frontline) => frontline.mapId === s.mapId)
          ?.lines.map((line) => line.from).sort()[0] ?? s.aircraft[0].from;
        const aircraftType = ctx.world.squadronAircraftType(s, startDate);
        const activeNames = [...new Set(
          ctx.world.squadronAircraftAllocations(s, startDate)
            .map((entry) => ctx.world.aircraftType(entry.typeId).name)
        )];
        return {
          id: s.id, name: s.name, code: s.code, side: s.side, role: s.role, service: s.service, mapId: s.mapId,
          aircraftTypeId: aircraftType.id,
          aircraftName: activeNames.length > 1 ? `${aircraftType.name} / ${activeNames.filter((name) => name !== aircraftType.name).join(" / ")}` : aircraftType.name
        };
      })
    }),

    // --- campaign -----------------------------------------------------------
    "campaign.create": (p: {
      name: string; mapId: string; squadronId: string; pilotName?: string;
      startAsFlightLeader?: boolean;
      mode?: "single" | "coop"; startDate?: string; prefs?: Partial<typeof DEFAULT_PREFS>;
    }) => {
      const sq = ctx.world.squadron(p.squadronId);
      const dates = ctx.world.ds.frontlines.filter((f) => f.mapId === p.mapId).flatMap((f) => f.lines.map((l) => l.from)).sort();
      const startDate = p.startDate ?? dates[0] ?? "1942-11-01";
      const playerName = p.pilotName?.trim() ||
        generatePilotName(ctx.world, sq.service, new Rng(hashSeed(p.name, Date.now())));
      const input: CreateCampaignInput = {
        name: p.name, datasetId: ctx.packId, mapId: p.mapId, startDate,
        playerName, squadronId: p.squadronId,
        startAsFlightLeader: p.startAsFlightLeader ?? false,
        mode: p.mode ?? "single"
      };
      const id = createCampaign(ctx.db, ctx.world, input);
      if (p.prefs && Object.keys(p.prefs).length) {
        savePrefs(ctx.db, id, { ...getCampaign(ctx.db, id).prefs, ...p.prefs });
      }
      ctx.config.activeCampaignId = id;
      ctx.saveConfig();
      ctx.db.save();
      return id;
    },
    "campaign.activate": (p: { id: string }) => { ctx.config.activeCampaignId = p.id; ctx.saveConfig(); },
    "campaign.delete": (p: { id: string }) => {
      const camp = getCampaign(ctx.db, p.id);
      const backupPath = ctx.db.backup(ctx.opts.backupDir, `pre-delete-${camp.name.replace(/\W+/g, "_")}`);
      deleteCampaign(ctx.db, p.id);
      if (ctx.config.activeCampaignId === p.id) {
        ctx.config.activeCampaignId = listCampaigns(ctx.db)[0]?.id ?? null;
      }
      ctx.db.save();
      ctx.saveConfig();
      return { activeCampaignId: ctx.config.activeCampaignId, backupPath };
    },
    "campaign.dashboard": () => {
      const id = requireCampaign();
      const camp = getCampaign(ctx.db, id);
      const boards = squadronBoards(ctx.db, ctx.world, id).map((b) => {
        const sq = ctx.world.squadron(b.squadronId);
        const destroyed = ctx.db.get(
          "SELECT COUNT(*) AS n FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status='destroyed'", [id, b.squadronId]
        );
        return {
          squadron: { id: b.squadronId, name: b.name, code: b.code, side: b.side, role: b.role, service: b.service },
          airfieldId: ctx.world.squadronAirfield(sq, camp.currentDate).id,
          airfieldName: b.airfield,
          ready: b.ready, damaged: b.damaged, repair: b.repair,
          destroyed: destroyed ? Number(destroyed.n) : 0,
          activePilots: b.pilotsActive, morale: b.morale, tempo: b.tempo, typeName: b.aircraftType
        };
      });
      const events = ctx.db.all("SELECT * FROM events WHERE campaign_id=? ORDER BY rowid DESC LIMIT 12", [id]);
      const persona = ctx.db.get(
        "SELECT pl.* FROM personas p JOIN pilots pl ON pl.id=p.pilot_id WHERE p.campaign_id=? AND p.is_primary=1", [id]
      );
      const readiness = playerReadiness(ctx.db, ctx.world, id);
      const replacements = readiness.squadronId
        ? ctx.db.all(
            `SELECT id, kind, type_id, stage, eta_date, created_date
             FROM replacements
             WHERE campaign_id=? AND squadron_id=? AND stage!='arrived'
             ORDER BY eta_date, kind`,
            [id, readiness.squadronId]
          )
        : [];
      const draft = currentDraft(ctx.db, id);
      return {
        camp,
        boards,
        events,
        persona,
        readiness,
        replacements,
        missionPermissions: missionPermissions(ctx.db, id),
        draft
      };
    },
    "campaign.prefs": (p: { prefs: typeof DEFAULT_PREFS }) => {
      const id = requireCampaign();
      savePrefs(ctx.db, id, p.prefs);
      const draft = currentDraft(ctx.db, id);
      if (draft && (draft.status === "draft" || draft.status === "exported")) {
        refreshDraftPlan(ctx.db, ctx.world, id, draft.id);
      }
      ctx.db.save();
    },
    "campaign.roster": (p: { squadronId?: string }) => {
      const id = requireCampaign();
      return pilotsOf(ctx.db, id, p?.squadronId);
    },
    "campaign.aircraft": (p: { squadronId?: string }) => {
      const id = requireCampaign();
      return aircraftOf(ctx.db, id, p?.squadronId);
    },
    "campaign.journal": () => {
      const id = requireCampaign();
      return ctx.db.all("SELECT * FROM journal WHERE campaign_id=? ORDER BY rowid DESC LIMIT 200", [id]);
    },
    "campaign.journalAdd": (p: { title: string; body: string }) => {
      const id = requireCampaign();
      const camp = getCampaign(ctx.db, id);
      ctx.db.run("INSERT INTO journal (id, campaign_id, date, title, body, kind) VALUES (?,?,?,?,?,'manual')", [
        `jrn_${Date.now()}`, id, camp.currentDate, p.title, p.body
      ]);
      ctx.db.save();
    },
    "campaign.events": () => {
      const id = requireCampaign();
      return ctx.db.all("SELECT * FROM events WHERE campaign_id=? ORDER BY rowid DESC LIMIT 300", [id]);
    },
    "campaign.claims": () => {
      const id = requireCampaign();
      return ctx.db.all(
        `SELECT c.*, p.name AS pilot_name FROM claims c JOIN pilots p ON p.id=c.pilot_id
         WHERE c.campaign_id=? ORDER BY c.rowid DESC LIMIT 200`, [id]
      );
    },
    "campaign.passTime": () => {
      const id = requireCampaign();
      return passTime(ctx.db, ctx.world, id);
    },
    "campaign.addPersona": (p: { userLabel: string; pilotName: string; squadronId: string }) => {
      const id = requireCampaign();
      const pid = addPersona(ctx.db, ctx.world, id, p.userLabel, p.pilotName, p.squadronId);
      ctx.db.save();
      return pid;
    },
    "campaign.frontline": () => {
      const id = requireCampaign();
      const camp = getCampaign(ctx.db, id);
      const map = ctx.world.map(camp.mapId);
      const front = ctx.world.frontLine(camp.mapId, camp.currentDate).map((pt) => ({ x: pt.x, z: pt.z + camp.frontShiftM }));
      return {
        map: { id: map.id, name: map.name, sizeX: map.sizeX, sizeZ: map.sizeZ, towns: map.towns },
        front,
        airfields: ctx.world.ds.airfields.filter((a) => a.mapId === camp.mapId),
        squadrons: ctx.world.squadronsOnMap(camp.mapId).map((sq) => ({
          id: sq.id, code: sq.code, side: sq.side,
          airfieldId: ctx.world.squadronAirfield(sq, camp.currentDate).id
        }))
      };
    },

    // --- mission workflow ---------------------------------------------------
    "mission.generate": (p: { requestedTemplateId?: string }) => {
      const id = requireCampaign();
      const d = generateMission(ctx.db, ctx.world, id, {
        requestedTemplateId: p?.requestedTemplateId
      });
      ctx.db.save();
      return d;
    },
    "mission.current": () => currentDraft(ctx.db, requireCampaign()),
    "mission.templates": () => {
      const id = requireCampaign();
      return missionTemplateOptions(ctx.db, ctx.world, id);
    },
    "mission.crewOptions": () => {
      const id = requireCampaign();
      const d = currentDraft(ctx.db, id);
      if (!d) throw new Error("No mission draft.");
      return crewOptions(ctx.db, ctx.world, id, d);
    },
    "mission.updatePlan": (p: { missionId: string; plan: MissionPlan }) => {
      const id = requireCampaign();
      const d = updateDraftPlan(ctx.db, ctx.world, id, p.missionId, (plan) => Object.assign(plan, p.plan));
      ctx.db.save();
      return d;
    },
    "mission.previewText": () => {
      const id = requireCampaign();
      const camp = getCampaign(ctx.db, id);
      const d = currentDraft(ctx.db, id);
      if (!d) throw new Error("No mission draft.");
      return previewMissionText(ctx.world, d, camp.mapId).slice(0, 20000);
    },
    "mission.export": (p: { missionId: string }) => {
      const id = requireCampaign();
      const out = exportDraft(ctx.db, ctx.world, id, p.missionId, requireRoot(), ctx.config.ownedPacks, ctx.opts.backupDir);
      return out;
    },
    "mission.exportCoop": async (p: { missionId: string }) => {
      const id = requireCampaign();
      const camp = getCampaign(ctx.db, id);
      const d = currentDraft(ctx.db, id);
      if (!d?.fileBase) throw new Error("Export the mission first.");
      const dir = await dialogs.pickSaveDir("Choose a folder for the coop package");
      if (!dir) return null;
      const missionDir = path.join(requireRoot(), "data", "Missions", "FrontlineCareerGenerator");
      const files = fs.readdirSync(missionDir).filter((f) => f.startsWith(d.fileBase!)).map((f) => path.join(missionDir, f));
      const snapshot = JSON.stringify({ campaign: camp.name, date: camp.currentDate, mission: d.templateName, crew: d.plan.crew }, null, 2);
      return exportCoopPackage(files, snapshot, path.join(dir, d.fileBase));
    },

    // --- after-action -------------------------------------------------------
    "aar.candidates": () => {
      const id = requireCampaign();
      const root = requireRoot();
      const startupPath = path.join(root, "data", "startup.cfg");
      const startup = fs.existsSync(startupPath) ? parseStartupCfg(fs.readFileSync(startupPath, "utf8")) : null;
      const dir = logDirOf(root, startup);
      return { logDir: dir, candidates: findLogCandidates(ctx.db, id, dir, currentDraft(ctx.db, id)) };
    },
    "aar.pickManual": async () => {
      const files = await dialogs.pickFiles("Select missionReport(...) log files", [{ name: "IL-2 mission logs", extensions: ["txt"] }]);
      return files;
    },
    "aar.preview": (p: { missionId: string; fileGroups: string[][] }) => {
      const id = requireCampaign();
      const sets = p.fileGroups.map((g) => loadLogSet(g));
      return previewAar(ctx.db, ctx.world, id, p.missionId, sets);
    },
    "aar.import": (p: { missionId: string; fileGroups: string[][]; claims: ClaimInput[] }) => {
      const id = requireCampaign();
      const sets = p.fileGroups.map((g) => loadLogSet(g));
      return importAar(ctx.db, ctx.world, id, p.missionId, sets, p.claims, ctx.opts.backupDir);
    }
  };

  return async (method, params) => {
    const h = handlers[method];
    if (!h) throw new Error(`Unknown method: ${method}`);
    return h(params);
  };
}
