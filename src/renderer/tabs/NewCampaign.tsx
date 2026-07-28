import React, { useContext, useEffect, useRef, useState } from "react";
import { call, type AppState } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, ErrorBox, Chip } from "../ui.js";
import { defaultUnitSystemForService, type UnitSystem } from "../../core/util/units.js";

const SERVICE_LABEL: Record<string, string> = { vvs: "VVS", usaaf: "USAAF", raf: "RAF", luftwaffe: "Luftwaffe" };

interface Options {
  maps: Array<{
    id: string;
    name: string;
    start: string;
    end: string;
    status: "active" | "planned";
    selectable: boolean;
    blockedReason?: string;
    requiredContentPacks: string[];
  }>;
  squadrons: Array<{
    id: string; name: string; code: string; side: string; role: string; service: string; mapId: string;
    aircraftTypeId: string; aircraftName: string;
  }>;
}

type CampaignSummary = AppState["campaigns"][number];

export function NewCampaign() {
  const shell = useContext(ShellCtx);
  const nameInput = useRef<HTMLInputElement | null>(null);
  const [opts, setOpts] = useState<Options | null>(null);
  const [mapId, setMapId] = useState("");
  const [squadronId, setSquadronId] = useState("");
  const [name, setName] = useState("");
  const [pilot, setPilot] = useState("");
  const [startAsFlightLeader, setStartAsFlightLeader] = useState(false);
  const [mode, setMode] = useState<"single" | "coop">("single");
  const [length, setLength] = useState<"short" | "medium" | "realistic">("medium");
  const [unitSystem, setUnitSystem] = useState<UnitSystem>("metric");
  const [unitSystemExplicit, setUnitSystemExplicit] = useState(false);
  const [campaigns, setCampaigns] = useState(shell.state.campaigns);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<CampaignSummary | null>(null);

  useEffect(() => { setCampaigns(shell.state.campaigns); }, [shell.state.campaigns]);
  useEffect(() => {
    if (campaigns.length === 0) window.requestAnimationFrame(() => nameInput.current?.focus());
  }, [campaigns.length]);

  useEffect(() => {
    void call<Options>("world.newCampaignOptions").then((o) => {
      setOpts(o);
      const m = o.maps.find((candidate) => candidate.selectable) ?? o.maps[0];
      if (m) { setMapId(m.id); }
    }).catch((e) => setErr((e as Error).message));
  }, []);

  useEffect(() => {
    if (unitSystemExplicit || !opts) return;
    const squadron = opts.squadrons.find((candidate) => candidate.id === squadronId);
    if (squadron) setUnitSystem(defaultUnitSystemForService(squadron.service));
  }, [opts, squadronId, unitSystemExplicit]);

  useEffect(() => {
    if (!opts) return;
    const first = opts.squadrons.find((s) => s.mapId === mapId);
    setSquadronId(first?.id ?? "");
  }, [mapId, opts]);

  const create = async () => {
    setBusy(true); setErr(null);
    try {
      await call("campaign.create", {
        name: name || "My Campaign",
        mapId, squadronId,
        pilotName: pilot || undefined,
        startAsFlightLeader,
        mode,
        prefs: { lengthPreset: length, unitSystem }
      });
      await shell.reload();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const activate = async (id: string) => {
    await call("campaign.activate", { id });
    await shell.reload();
  };

  const remove = async (campaign: CampaignSummary) => {
    setDeletingId(campaign.id);
    setErr(null);
    try {
      await call("campaign.delete", { id: campaign.id });
      setConfirmDelete(null);
      if (shell.state.config.activeCampaignId === campaign.id) {
        await shell.reload();
      } else {
        setCampaigns((current) => current.filter((item) => item.id !== campaign.id));
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setDeletingId(null);
    }
  };

  if (!opts) return <div className="wizard dim">Loading dataset…</div>;
  const map = opts.maps.find((m) => m.id === mapId);
  const squadrons = opts.squadrons.filter((s) => s.mapId === mapId);

  return (
    <div className="wizard">
      <div className="brandbig">CREATE A CAMPAIGN</div>
      <div className="sub">Choose a front, a squadron, and a name to make your own</div>
      <ErrorBox msg={err} />
      {shell.state.config.activeCampaignId && (
        <div className="btnrow" style={{ marginBottom: 14 }}>
          <button className="btn" onClick={() => void shell.reload()}>Return to active campaign</button>
        </div>
      )}
      <Panel title="New campaign">
        <label className="f"><span>Campaign name</span>
          <input ref={nameInput} type="text" value={name} placeholder="e.g. Winter over the Volga" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="f"><span>Theatre</span>
          <select value={mapId} onChange={(e) => setMapId(e.target.value)}>
            {opts.maps.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} — {m.selectable ? `${m.start} → ${m.end}` : m.blockedReason ?? "Coming soon"}
              </option>
            ))}
          </select>
        </label>
        <label className="f"><span>Squadron</span>
          <select value={squadronId} onChange={(e) => setSquadronId(e.target.value)}>
            {squadrons.map((s) => (
              <option key={s.id} value={s.id}>{s.name} — {s.aircraftName} ({s.aircraftTypeId}) — {SERVICE_LABEL[s.service] ?? s.side} {s.role.replace("_", " ")}</option>
            ))}
          </select>
        </label>
        <label className="f"><span>Your pilot's name (blank = period-appropriate random)</span>
          <input type="text" value={pilot} onChange={(e) => setPilot(e.target.value)} />
        </label>
        <label className="checkline">
          <input
            type="checkbox"
            checked={startAsFlightLeader}
            onChange={(e) => setStartAsFlightLeader(e.target.checked)}
          />
          Start as flight leader
        </label>
        <div className="cols c3">
          <label className="f"><span>Mode</span>
            <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="single">Single player</option>
              <option value="coop">Cooperative (add friends' personas later)</option>
            </select>
          </label>
          <label className="f"><span>Mission length preference</span>
            <select value={length} onChange={(e) => setLength(e.target.value as typeof length)}>
              <option value="short">Short — get to the action</option>
              <option value="medium">Medium</option>
              <option value="realistic">Realistic — full transits</option>
            </select>
          </label>
          <label className="f"><span>Display units</span>
            <div className="segmented" role="group" aria-label="Display units">
              <button type="button" className={unitSystem === "metric" ? "active" : ""}
                aria-pressed={unitSystem === "metric"} onClick={() => {
                  setUnitSystemExplicit(true);
                  setUnitSystem("metric");
                }}>Metric</button>
              <button type="button" className={unitSystem === "imperial" ? "active" : ""}
                aria-pressed={unitSystem === "imperial"} onClick={() => {
                  setUnitSystemExplicit(true);
                  setUnitSystem("imperial");
                }}>Imperial</button>
            </div>
          </label>
        </div>
        {map && (
          <p className="dim small">
            {map.selectable
              ? `Campaign opens on ${map.start}. The world advances every time you fly (or pass time).`
              : map.blockedReason}
          </p>
        )}
        <div className="btnrow">
          <button className="btn primary" onClick={create}
            disabled={busy || !squadronId || !map?.selectable}>Create Campaign</button>
        </div>
      </Panel>
      {campaigns.length > 0 && (
        <Panel title="Or resume an existing campaign">
          {campaigns.map((c) => (
            <React.Fragment key={c.id}>
              <div className="career-row">
                <button className="btn career-open" onClick={() => activate(c.id)}>{c.name}</button>
                <span className="dim small">turn {c.turn} · {c.date}</span> <Chip kind="info">{c.mode}</Chip>
                {shell.state.config.activeCampaignId === c.id && <Chip kind="ok">active</Chip>}
                <button className="btn sm danger" onClick={() => setConfirmDelete(c)}
                  disabled={deletingId !== null}>{deletingId === c.id ? "Deleting..." : "Delete"}</button>
              </div>
              {confirmDelete?.id === c.id && (
                <div className="delete-confirm">
                  <span>Delete <b>{c.name}</b>? A database backup will be created first.</span>
                  <button className="btn sm" onClick={() => setConfirmDelete(null)} disabled={deletingId !== null}>Cancel</button>
                  <button className="btn sm danger" onClick={() => void remove(c)} disabled={deletingId !== null}>
                    {deletingId === c.id ? "Deleting..." : "Delete Career"}
                  </button>
                </div>
              )}
            </React.Fragment>
          ))}
        </Panel>
      )}
    </div>
  );
}
