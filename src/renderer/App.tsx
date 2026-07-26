import React, { useCallback, useEffect, useMemo, useState } from "react";
import { call, AppState, Dashboard, fmtDate } from "./api.js";
import { Wizard } from "./tabs/Wizard.js";
import { NewCampaign } from "./tabs/NewCampaign.js";
import { CampaignTab } from "./tabs/CampaignTab.js";
import { MissionTab } from "./tabs/MissionTab.js";
import { MapTab } from "./tabs/MapTab.js";
import { RosterTab } from "./tabs/RosterTab.js";
import { AircraftTab } from "./tabs/AircraftTab.js";
import { IntelTab } from "./tabs/IntelTab.js";
import { AarTab } from "./tabs/AarTab.js";
import { JournalTab } from "./tabs/JournalTab.js";
import { SettingsTab } from "./tabs/SettingsTab.js";
import { DiagnosticsTab } from "./tabs/DiagnosticsTab.js";
import { formatTemperature } from "../core/util/units.js";

export type TabId = "campaign" | "mission" | "map" | "roster" | "aircraft" | "intel" | "aar" | "journal" | "settings" | "diagnostics";

export interface Shell {
  state: AppState;
  dash: Dashboard | null;
  reload: () => Promise<void>;
  go: (t: TabId) => void;
}

export const ShellCtx = React.createContext<Shell>(null as unknown as Shell);

const TABS: Array<{ id: TabId; label: string }> = [
  { id: "campaign", label: "Campaign" },
  { id: "mission", label: "Mission" },
  { id: "map", label: "Map" },
  { id: "roster", label: "Roster" },
  { id: "aircraft", label: "Aircraft" },
  { id: "intel", label: "Intel" },
  { id: "aar", label: "After-Action" },
  { id: "journal", label: "Journal" },
  { id: "settings", label: "Settings" },
  { id: "diagnostics", label: "Diagnostics" }
];

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [tab, setTab] = useState<TabId>("campaign");
  const [screen, setScreen] = useState<"boot" | "wizard" | "newCampaign" | "main">("boot");
  const [fatal, setFatal] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const s = await call<AppState>("app.state");
      setState(s);
      if (!s.config.wizardDone || !s.config.il2Root) {
        setScreen("wizard");
        setDash(null);
        return;
      }
      if (!s.config.activeCampaignId || s.campaigns.length === 0) {
        setScreen("newCampaign");
        setDash(null);
        return;
      }
      const d = await call<Dashboard>("campaign.dashboard");
      setDash(d);
      setScreen("main");
    } catch (e) {
      setFatal((e as Error).message);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const shell = useMemo<Shell>(() => ({ state: state!, dash, reload, go: setTab }), [state, dash, reload]);

  if (fatal) {
    return (
      <div className="wizard">
        <div className="brandbig">Frontline Career Generator</div>
        <div className="error">Startup problem: {fatal}</div>
        <p className="dim">If this mentions dataset packs, the resources/data folder may be missing or invalid.</p>
      </div>
    );
  }
  if (!state || screen === "boot") return <div className="wizard dim">Opening the operations room…</div>;
  if (screen === "wizard") return <ShellCtx.Provider value={shell}><Wizard /></ShellCtx.Provider>;
  if (screen === "newCampaign") return <ShellCtx.Provider value={shell}><NewCampaign /></ShellCtx.Provider>;

  const camp = dash?.camp;
  const persona = dash?.persona as Record<string, unknown> | null;
  const lastWorld = (dash?.events ?? []).find((e) => e.kind === "world" || e.kind === "front");
  const draft = dash?.draft ?? null;
  const units = camp?.prefs.unitSystem ?? "metric";

  return (
    <ShellCtx.Provider value={shell}>
      <div className="app">
        <div className="opstrip">
          <div className="brandcell">
            <div className="t1">FRONTLINE</div>
            <div className="t2">Career Generator</div>
          </div>
          <div className="cell"><span className="k">Campaign</span><span className="v">{camp?.name}</span></div>
          <div className="cell"><span className="k">Date</span><span className="v">{camp ? fmtDate(camp.currentDate) : ""}</span></div>
          <div className="cell"><span className="k">Turn</span><span className="v">{camp?.turn}</span></div>
          <div className="cell"><span className="k">Pilot</span><span className="v">{persona ? String(persona.name) : "—"}</span></div>
          <div className="cell"><span className="k">Weather</span><span className="v">{draft ? `${draft.plan.weather.entry.name}, ${formatTemperature(draft.plan.weather.temperature, units)}` : "await orders"}</span></div>
          <div className="cell ticker"><span className="k">Situation</span><span className="v">{lastWorld ? String(lastWorld.title) : "Sector quiet."}</span></div>
          <div className="cell"><button className="btn sm brass" onClick={() => setScreen("newCampaign")}>New Campaign</button></div>
        </div>
        <div className="tabs">
          {TABS.map((t) => (
            <div key={t.id} className={"tab" + (tab === t.id ? " active" : "")} onClick={() => setTab(t.id)}>
              {t.label}
              {t.id === "aar" && draft?.status === "exported" ? <span className="dot" /> : null}
            </div>
          ))}
        </div>
        <div className="main">
          {tab === "campaign" && <CampaignTab />}
          {tab === "mission" && <MissionTab />}
          {tab === "map" && <MapTab />}
          {tab === "roster" && <RosterTab />}
          {tab === "aircraft" && <AircraftTab />}
          {tab === "intel" && <IntelTab />}
          {tab === "aar" && <AarTab />}
          {tab === "journal" && <JournalTab />}
          {tab === "settings" && <SettingsTab />}
          {tab === "diagnostics" && <DiagnosticsTab />}
        </div>
      </div>
    </ShellCtx.Provider>
  );
}
