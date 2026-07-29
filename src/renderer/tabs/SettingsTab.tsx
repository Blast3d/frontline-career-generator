import React, { useContext, useEffect, useMemo, useState } from "react";
import { call, CampaignPrefs, DiagnosticsReport, pct } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, ErrorBox } from "../ui.js";
import { missionPreferencePreview } from "../../core/mission/preferenceEffects.js";
import { CONTENT_PACKS } from "../../core/config/contentPacks.js";
import { theaterLogisticsProfile } from "../../core/campaign/theater.js";
import { parseIso } from "../../core/util/dates.js";

export function SettingsTab() {
  const shell = useContext(ShellCtx);
  const [owned, setOwned] = useState<string[]>(shell.state.config.ownedPacks);
  const [prefs, setPrefs] = useState<CampaignPrefs | null>(shell.dash?.camp.prefs ?? null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [personaName, setPersonaName] = useState("");
  const [personaLabel, setPersonaLabel] = useState("");
  const preview = useMemo(() => prefs ? missionPreferencePreview(prefs) : null, [prefs]);

  useEffect(() => { setPrefs(shell.dash?.camp.prefs ?? null); }, [shell.dash]);

  const saveOwned = async (next: string[]) => {
    setOwned(next);
    await call("app.setOwnedPacks", { packs: next });
  };
  const savePrefs = async () => {
    if (!prefs) return;
    setErr(null); setMsg(null);
    try {
      await call("campaign.prefs", { prefs });
      setMsg("Preferences saved. Display units refresh now; generation density changes apply to the next orders.");
      await shell.reload();
    }
    catch (e) { setErr((e as Error).message); }
  };
  const pickIl2 = async () => {
    setErr(null);
    try { const d = await call<DiagnosticsReport | null>("app.pickIl2Folder"); if (d) { setMsg(`IL-2 folder set: ${d.il2Root}`); await shell.reload(); } }
    catch (e) { setErr((e as Error).message); }
  };
  const addPersona = async () => {
    setErr(null);
    try {
      await call("campaign.addPersona", { userLabel: personaLabel || personaName, pilotName: personaName, squadronId: shell.dash?.draft?.squadronId ?? shell.dash?.boards[0]?.squadron.id });
      setPersonaName(""); setPersonaLabel("");
      setMsg("Persona added to the roster — assign them a seat on the Crew step.");
      await shell.reload();
    } catch (e) { setErr((e as Error).message); }
  };

  const s = (k: keyof CampaignPrefs) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (!prefs) return;
    const t = e.target;
    const v: unknown = t.type === "checkbox" ? (t as HTMLInputElement).checked : t.type === "range" || t.type === "number" ? Number(t.value) : t.value;
    setPrefs({ ...prefs, [k]: v } as CampaignPrefs);
  };

  return (
    <div>
      <h2 className="screen">Settings</h2>
      <ErrorBox msg={err} />
      {msg && <div className="success">{msg}</div>}
      <div className="cols c2">
        <div>
          <Panel title="IL-2 installation">
            <div className="kv">
              <span className="k">Folder</span><span className="mono small">{shell.state.config.il2Root ?? "not set"}</span>
            </div>
            <div className="btnrow" style={{ marginTop: 8 }}>
              <button className="btn" onClick={pickIl2}>Change folder…</button>
              <button className="btn" onClick={() => shell.go("diagnostics")}>Run diagnostics</button>
            </div>
          </Panel>
          <Panel title="Content you own">
            <p className="dim small">Missions only use aircraft and vehicles from packs you tick. BOS covers the sample Stalingrad data.</p>
            {CONTENT_PACKS.map((pack) => (
              <label key={pack.id} className="checkline">
                <input type="checkbox" checked={owned.includes(pack.id)}
                  onChange={(e) => saveOwned(
                    e.target.checked
                      ? [...owned, pack.id]
                      : owned.filter((ownedId) => ownedId !== pack.id)
                  )} /> {pack.id} — {pack.label}
                {pack.readiness === "planned" && <span className="dim small"> (scaffolded)</span>}
              </label>
            ))}
          </Panel>
          <Panel title="Dataset packs">
            <p className="dim small">
              Everything historical — squadrons, aircraft, front lines, weather, aces, mission types — lives in editable
              JSON. Export the active pack, edit it, and import it back as a new pack.
            </p>
            <div className="btnrow">
              <button className="btn" onClick={async () => { const p = await call<string | null>("app.exportDataset"); if (p) setMsg(`Dataset copied to ${p}`); }}>Export editable copy…</button>
              <button className="btn" onClick={async () => {
                try { const id = await call<string | null>("app.importDataset"); if (id) { await call("app.loadPack", { id }); setMsg(`Pack "${id}" imported and activated (new campaigns will use it).`); await shell.reload(); } }
                catch (e) { setErr((e as Error).message); }
              }}>Import pack…</button>
            </div>
            <div className="dim small" style={{ marginTop: 6 }}>Active pack: <b>{shell.state.activePack}</b></div>
          </Panel>
        </div>
        <div>
          {prefs && (
            <Panel title="Campaign preferences">
              <label className="f"><span>Display units</span>
                <div className="segmented" role="group" aria-label="Display units">
                  <button type="button" className={prefs.unitSystem === "metric" ? "active" : ""}
                    aria-pressed={prefs.unitSystem === "metric"}
                    onClick={() => setPrefs({ ...prefs, unitSystem: "metric" })}>Metric</button>
                  <button type="button" className={prefs.unitSystem === "imperial" ? "active" : ""}
                    aria-pressed={prefs.unitSystem === "imperial"}
                    onClick={() => setPrefs({ ...prefs, unitSystem: "imperial" })}>Imperial</button>
                </div>
              </label>
              <label className="f"><span>Mission length</span>
                <select value={prefs.lengthPreset} onChange={s("lengthPreset")}>
                  <option value="short">Short — targets close to the field</option>
                  <option value="medium">Medium</option>
                  <option value="realistic">Realistic — full-range taskings</option>
                </select>
              </label>
              <label className="f"><span>Air activity and assets — {pct(prefs.enemyDensity)}</span>
                <input type="range" min={0} max={1} step={0.05} value={prefs.enemyDensity} onChange={s("enemyDensity")} />
              </label>
              <label className="f"><span>Flak density — {pct(prefs.aaaDensity)}</span>
                <input type="range" min={0} max={1} step={0.05} value={prefs.aaaDensity} onChange={s("aaaDensity")} />
              </label>
              <label className="f"><span>Airfield activity and detail — {pct(prefs.airfieldDensity)}</span>
                <input type="range" min={0} max={1} step={0.05} value={prefs.airfieldDensity} onChange={s("airfieldDensity")} />
              </label>
              <label className="f"><span>Enemy pilot quality — {pct(prefs.enemySkill)}</span>
                <input type="range" min={0} max={1} step={0.05} value={prefs.enemySkill} onChange={s("enemySkill")} />
              </label>
              <label className="f"><span>AI reconnaissance success — {pct(prefs.aiReconSuccessChance)}</span>
                <input type="range" min={0} max={1} step={0.05}
                  value={prefs.aiReconSuccessChance} onChange={s("aiReconSuccessChance")} />
              </label>
              {preview && (
                <div className="preference-preview">
                  <div className="kv compact">
                    <span className="k">Task range</span>
                    <span>{Math.round(preview.lengthFactor * 100)}% of historical template range</span>
                    <span className="k">Objective air response</span>
                    <span>{pct(preview.objectiveResponseMin)}-{pct(preview.objectiveResponseMax)}</span>
                    <span className="k">Enemy patrol package</span>
                    <span>{pct(preview.ambientEnemyPatrolChance)} chance, up to {preview.friendlyPatrolCount} x {preview.fighterAircraftPerGroup}</span>
                    <span className="k">Escorted home-field raid</span>
                    <span>{pct(preview.homeAirfieldRaidChance)}</span>
                    <span className="k">Friendly-airspace fighter probe</span>
                    <span>{pct(preview.enemyFighterProbeChance)} at neutral momentum (5%-25% war range)</span>
                    <span className="k">Friendly AO patrols</span>
                    <span>{preview.friendlyPatrolCount} x {preview.fighterAircraftPerGroup}</span>
                    <span className="k">Bomber formation</span>
                    <span>up to {preview.maximumBomberFormation} aircraft</span>
                    <span className="k">Moving road convoys</span>
                    <span>{preview.convoyCount}</span>
                    <span className="k">Objective flak</span>
                    <span>up to {preview.objectiveAaaCount} guns</span>
                    <span className="k">Home field aircraft</span>
                    <span>about {preview.homeAirfieldStaticTarget}</span>
                    <span className="k">Other active fields</span>
                    <span>about {preview.operationalAirfieldStaticTarget} aircraft</span>
                    <span className="k">Typical enemy skill</span>
                    <span>{pct(preview.typicalEnemySkillMin)}-{pct(preview.typicalEnemySkillMax)}</span>
                    <span className="k">Daily AI recon baseline</span>
                    <span>{pct(prefs.aiReconSuccessChance)} before weather, resources, aircraft capability, and return risk</span>
                  </div>
                </div>
              )}
              <div className="cols c2">
                <label className="f"><span>Turn length</span>
                  <select value={prefs.daysPerTurn}
                    onChange={(e) => setPrefs({ ...prefs, daysPerTurn: Number(e.target.value) })}>
                    <option value={1}>1 day</option>
                    <option value={2}>2 days</option>
                    <option value={3}>3 days</option>
                    <option value={4}>4 days</option>
                    <option value={5}>5 days</option>
                    <option value={6}>6 days</option>
                    <option value={7}>1 week</option>
                  </select>
                </label>
                <div>
                  <label className="checkline"><input type="checkbox" checked={prefs.airStart} onChange={s("airStart")} /> Air start</label>
                  <label className="checkline"><input type="checkbox" checked={prefs.autoResave} onChange={s("autoResave")} /> Run resaver on export</label>
                </div>
              </div>
              {shell.dash && (() => {
                const window = theaterLogisticsProfile(shell.dash.camp.mapId).window;
                const remainingDays = Math.max(0, Math.round(
                  (parseIso(window.end).getTime() - parseIso(shell.dash.camp.currentDate).getTime()) / 86_400_000
                ));
                const turns = Math.max(1, Math.ceil(remainingDays / Math.max(1, prefs.daysPerTurn)));
                return (
                  <p className="dim small">
                    Longer turns pass the same calendar days with the same day-by-day economics — a
                    weekly turn is one sitting, not a faster war. About {turns} turns remain to cover
                    this theater's window (through {window.end}).
                  </p>
                );
              })()}
              <button className="btn primary" onClick={savePrefs}>Save preferences</button>
            </Panel>
          )}
          {shell.dash?.camp.mode !== "single" && (
            <Panel title="Coop personas">
              <p className="dim small">Each friend gets a named pilot in your squadron; seat them on the Crew step, send them the coop package, then merge everyone's logs in the debrief.</p>
              <label className="f"><span>Player label</span><input type="text" value={personaLabel} onChange={(e) => setPersonaLabel(e.target.value)} placeholder="e.g. Alex" /></label>
              <label className="f"><span>Pilot name</span><input type="text" value={personaName} onChange={(e) => setPersonaName(e.target.value)} placeholder="e.g. A. Morozov" /></label>
              <button className="btn" onClick={addPersona} disabled={!personaName.trim()}>Add persona</button>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
