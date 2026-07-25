import React, { useContext, useEffect, useState } from "react";
import { call, DiagnosticsReport } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Chip, ErrorBox } from "../ui.js";

export function DiagnosticsTab() {
  const shell = useContext(ShellCtx);
  const [diag, setDiag] = useState<DiagnosticsReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const run = async () => {
    setErr(null);
    try { setDiag(await call<DiagnosticsReport>("app.diagnostics")); }
    catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { void run(); }, []);

  const enable = async () => {
    setErr(null); setMsg(null);
    try {
      const r = await call<{ ok: boolean; message: string }>("app.enableLogging");
      setMsg(r.message);
      await run();
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <div>
      <h2 className="screen">Diagnostics</h2>
      <ErrorBox msg={err} />
      {msg && <div className="success">{msg}</div>}
      <Panel title="Installation checks" right={<button className="btn sm" onClick={run}>Re-run</button>}>
        {!diag && <span className="dim">Run diagnostics to inspect the install.</span>}
        {diag && (
          <div>
            {diag.checks.map((c) => (
              <div key={c.id} style={{ marginBottom: 10 }}>
                <Chip kind={c.ok ? "ok" : ["resaver", "exe", "missions", "binlog"].includes(c.id) ? "warn" : "bad"}>{c.ok ? "OK" : "Attention"}</Chip>{" "}
                <b>{c.label}</b>
                <div className="mono small dim" style={{ marginLeft: 2 }}>{c.detail}</div>
                {!c.ok && c.fix && <div className="small" style={{ marginLeft: 2, color: "var(--brass)" }}>→ {c.fix}</div>}
              </div>
            ))}
            <div className="btnrow" style={{ marginTop: 6 }}>
              {diag.startup?.missionTextLog !== 1 && (
                <button className="btn brass" onClick={enable}>Enable mission logging (edits startup.cfg, keeps a backup)</button>
              )}
              {diag.logDir && <button className="btn sm" onClick={() => call("app.openPath", { path: diag.logDir! })}>Open log folder</button>}
              <button className="btn sm" onClick={() => call("app.openPath", { path: diag.missionOutDir })}>Open mission output folder</button>
            </div>
            <div className={"notice"} style={{ marginTop: 12 }}>
              Overall: {diag.ready
                ? "Ready — missions can be exported and combat reports imported."
                : "Not ready yet — resolve the red items above."}
            </div>
          </div>
        )}
      </Panel>
      <Panel title="How logging works">
        <p className="dim small">
          IL-2 writes plain-text combat logs named <span className="mono">missionReport(date)[n].txt</span> when
          <span className="mono"> mission_text_log = 1</span> is set in the <span className="mono">[KEY = system]</span> block of
          <span className="mono"> data\startup.cfg</span>. If <span className="mono">text_log_folder</span> is set there, logs go to that
          folder instead of <span className="mono">data\</span> — this app follows the same setting. Logs are read locally, matched to the
          mission you exported, and never modified.
        </p>
      </Panel>
    </div>
  );
}
