import React, { useContext, useEffect, useState } from "react";
import { call } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, ErrorBox, Chip } from "../ui.js";

const SERVICE_LABEL: Record<string, string> = { vvs: "VVS", usaaf: "USAAF", raf: "RAF", luftwaffe: "Luftwaffe" };

interface Options {
  maps: Array<{ id: string; name: string; start: string; end: string }>;
  squadrons: Array<{ id: string; name: string; code: string; side: string; role: string; service: string; mapId: string }>;
}

export function NewCampaign() {
  const shell = useContext(ShellCtx);
  const [opts, setOpts] = useState<Options | null>(null);
  const [mapId, setMapId] = useState("");
  const [squadronId, setSquadronId] = useState("");
  const [name, setName] = useState("");
  const [pilot, setPilot] = useState("");
  const [mode, setMode] = useState<"single" | "coop">("single");
  const [length, setLength] = useState<"short" | "medium" | "realistic">("medium");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void call<Options>("world.newCampaignOptions").then((o) => {
      setOpts(o);
      const m = o.maps[0];
      if (m) { setMapId(m.id); }
    }).catch((e) => setErr((e as Error).message));
  }, []);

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
        mode,
        prefs: { lengthPreset: length }
      });
      await shell.reload();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const activate = async (id: string) => {
    await call("campaign.activate", { id });
    await shell.reload();
  };

  if (!opts) return <div className="wizard dim">Loading dataset…</div>;
  const map = opts.maps.find((m) => m.id === mapId);
  const squadrons = opts.squadrons.filter((s) => s.mapId === mapId);

  return (
    <div className="wizard">
      <div className="brandbig">FOUND A CAMPAIGN</div>
      <div className="sub">Choose a front, a squadron, and a name to make your own</div>
      <ErrorBox msg={err} />
      <Panel title="Campaign">
        <label className="f"><span>Campaign name</span>
          <input type="text" value={name} placeholder="e.g. Winter over the Volga" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="f"><span>Theatre</span>
          <select value={mapId} onChange={(e) => setMapId(e.target.value)}>
            {opts.maps.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.start} → {m.end})</option>)}
          </select>
        </label>
        <label className="f"><span>Squadron</span>
          <select value={squadronId} onChange={(e) => setSquadronId(e.target.value)}>
            {squadrons.map((s) => (
              <option key={s.id} value={s.id}>{s.name} — {SERVICE_LABEL[s.service] ?? s.side} {s.role.replace("_", " ")}</option>
            ))}
          </select>
        </label>
        <label className="f"><span>Your pilot's name (blank = period-appropriate random)</span>
          <input type="text" value={pilot} onChange={(e) => setPilot(e.target.value)} />
        </label>
        <div className="cols c2">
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
        </div>
        {map && <p className="dim small">Campaign opens on {map.start}. The world advances every time you fly (or pass time).</p>}
        <div className="btnrow">
          <button className="btn primary" onClick={create} disabled={busy || !squadronId}>Found campaign</button>
        </div>
      </Panel>
      {shell.state.campaigns.length > 0 && (
        <Panel title="Or resume an existing campaign">
          {shell.state.campaigns.map((c) => (
            <div key={c.id} className="btnrow" style={{ marginBottom: 6 }}>
              <button className="btn" onClick={() => activate(c.id)}>{c.name}</button>
              <span className="dim small">turn {c.turn} · {c.date}</span> <Chip kind="info">{c.mode}</Chip>
            </div>
          ))}
        </Panel>
      )}
    </div>
  );
}
