import React, { useContext, useEffect, useState } from "react";
import { call } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, ErrorBox } from "../ui.js";

export function JournalTab() {
  const shell = useContext(ShellCtx);
  const [entries, setEntries] = useState<Array<Record<string, unknown>>>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const load = () => void call<typeof entries>("campaign.journal").then(setEntries).catch(() => {});
  useEffect(load, [shell.dash?.camp.turn]);

  const add = async () => {
    setErr(null);
    try {
      await call("campaign.journalAdd", { title: title || "Entry", body });
      setTitle(""); setBody("");
      load();
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <div>
      <h2 className="screen">Pilot's journal</h2>
      <ErrorBox msg={err} />
      <div className="cols c21">
        <div>
          {entries.length === 0 && <div className="notice">Blank pages so far. The first sortie will write itself in.</div>}
          {entries.map((e) => (
            <div key={String(e.id)} className="panel">
              <div className="hd"><h3>{String(e.date)} — {String(e.title)}</h3><span className="chip info">{String(e.kind)}</span></div>
              <div className="bd"><div className="paperdoc">{String(e.body)}</div></div>
            </div>
          ))}
        </div>
        <Panel title="Write an entry">
          <label className="f"><span>Title</span><input type="text" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="f"><span>Entry</span><textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} /></label>
          <button className="btn primary" onClick={add} disabled={!body.trim()}>Add to journal</button>
        </Panel>
      </div>
    </div>
  );
}
