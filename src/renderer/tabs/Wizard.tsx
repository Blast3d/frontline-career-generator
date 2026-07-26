import React, { useContext, useState } from "react";
import { call, DiagnosticsReport } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Chip, ErrorBox } from "../ui.js";

export function Wizard() {
  const shell = useContext(ShellCtx);
  const [step, setStep] = useState(0);
  const [diag, setDiag] = useState<DiagnosticsReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const detect = async () => {
    setBusy(true); setErr(null);
    try {
      const found = await call<string | null>("app.detectIl2");
      if (!found) { setErr("No IL-2 install found in the usual folders. Use “Browse…” to point at it."); return; }
      setDiag(await call<DiagnosticsReport>("app.setIl2Root", { root: found }));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const browse = async () => {
    setBusy(true); setErr(null);
    try {
      const d = await call<DiagnosticsReport | null>("app.pickIl2Folder");
      if (d) setDiag(d);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const enableLogging = async () => {
    setBusy(true);
    try {
      const r = await call<{ ok: boolean; message: string }>("app.enableLogging");
      setErr(r.ok ? null : r.message);
      setDiag(await call<DiagnosticsReport>("app.diagnostics"));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const finish = async () => {
    await call("app.finishWizard");
    await shell.reload();
  };

  return (
    <div className="wizard">
      <div className="brandbig">FRONTLINE CAREER GENERATOR</div>
      <div className="sub">Unofficial dynamic-career companion for IL-2 Sturmovik: Great Battles</div>

      {step === 0 && (
        <Panel title="Welcome">
          <p>
            This tool builds a persistent squadron career around missions it generates for your own copy of
            IL-2 Sturmovik: Great Battles. You plan a sortie here, fly it in the game, then bring the combat
            log back for the debrief — pilots, aircraft, claims and the front all carry forward.
          </p>
          <p className="dim small">
            Setup takes about a minute: point the app at your IL-2 folder, confirm mission logging is on, and
            create your first campaign.
          </p>
          <div className="btnrow"><button className="btn primary" onClick={() => setStep(1)}>Begin setup</button></div>
          <div className="disclaimer">
            Fan-made software. Not affiliated with or endorsed by 1C Game Studios or 777 Studios. Inspired by the
            long tradition of community career generators, but an entirely independent work — it contains no game
            assets and no code from other projects. It writes only mission files into your game's Missions folder
            and (optionally, with a backup) one logging setting in startup.cfg.
          </div>
        </Panel>
      )}

      {step === 1 && (
        <Panel title="Step 1 · Locate IL-2 Sturmovik">
          <p className="dim small">Select the game's root folder — the one that contains <span className="mono">bin\</span> and <span className="mono">data\</span>.</p>
          <div className="btnrow">
            <button className="btn" onClick={detect} disabled={busy}>Auto-detect</button>
            <button className="btn" onClick={browse} disabled={busy}>Browse…</button>
          </div>
          <ErrorBox msg={err} />
          {diag && (
            <div style={{ marginTop: 12 }}>
              {diag.checks.map((c) => (
                <div key={c.id} style={{ marginBottom: 6 }}>
                  <Chip kind={c.ok ? "ok" : c.id === "resaver" || c.id === "exe" || c.id === "missions" ? "warn" : "bad"}>{c.ok ? "OK" : "Check"}</Chip>{" "}
                  {c.label} <span className="dim small mono"> {c.detail}</span>
                  {!c.ok && c.fix ? <div className="dim small" style={{ marginLeft: 46 }}>{c.fix}</div> : null}
                </div>
              ))}
              {!diag.startup || diag.startup.missionTextLog !== 1 ? (
                <div className="btnrow" style={{ marginTop: 8 }}>
                  <button className="btn brass" onClick={enableLogging} disabled={busy}>Enable mission logging (writes startup.cfg, keeps a backup)</button>
                </div>
              ) : null}
              <div className="btnrow" style={{ marginTop: 14 }}>
                <button className="btn primary" disabled={!diag.ready} onClick={() => setStep(2)}>
                  {diag.ready ? "Continue" : "Resolve the items above to continue"}
                </button>
              </div>
            </div>
          )}
        </Panel>
      )}

      {step === 2 && (
        <Panel title="Step 2 · Ready">
          <p>
            The operations room is set up. Next you'll create a campaign: pick a map, a squadron and a name for
            your pilot. You can revisit installation checks any time on the Diagnostics tab.
          </p>
          <div className="btnrow"><button className="btn primary" onClick={finish}>Create my first campaign</button></div>
        </Panel>
      )}
    </div>
  );
}
