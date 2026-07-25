import React, { useContext, useEffect, useRef, useState } from "react";
import { call, MissionDraft } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, ErrorBox } from "../ui.js";

interface FrontData {
  map: { id: string; name: string; sizeX: number; sizeZ: number; towns: Array<{ name: string; x: number; z: number }> };
  front: Array<{ x: number; z: number }>;
  airfields: Array<{ id: string; name: string; x: number; z: number; side?: string }>;
  squadrons: Array<{ id: string; code: string; side: string; airfieldId: string }>;
}

const W = 940, H = 640;

export function MapTab() {
  const shell = useContext(ShellCtx);
  const [data, setData] = useState<FrontData | null>(null);
  const [draft, setDraft] = useState<MissionDraft | null>(shell.dash?.draft ?? null);
  const [show, setShow] = useState({ front: true, airfields: true, towns: true, route: true, enemy: true });
  const [sel, setSel] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const dragging = useRef<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => { void call<FrontData>("campaign.frontline").then(setData).catch((e) => setErr((e as Error).message)); }, [shell.dash?.camp.turn]);
  useEffect(() => { setDraft(shell.dash?.draft ?? null); }, [shell.dash]);

  if (!data) return <div>{err ? <ErrorBox msg={err} /> : <span className="dim">Unrolling the map…</span>}</div>;

  const sx = (z: number) => (z / data.map.sizeZ) * W;
  const sy = (x: number) => H - (x / data.map.sizeX) * H;
  const invert = (px: number, py: number) => ({ z: (px / W) * data.map.sizeZ, x: ((H - py) / H) * data.map.sizeX });

  const toSvgPoint = (evt: React.PointerEvent): { px: number; py: number } => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { px: ((evt.clientX - rect.left) / rect.width) * W, py: ((evt.clientY - rect.top) / rect.height) * H };
  };

  const onDrag = (evt: React.PointerEvent) => {
    if (dragging.current === null || !draft) return;
    const { px, py } = toSvgPoint(evt);
    const wpt = invert(px, py);
    const next = { ...draft, plan: structuredClone(draft.plan) };
    const wp = next.plan.waypoints[dragging.current];
    wp.x = Math.max(0, Math.min(data.map.sizeX, wpt.x));
    wp.z = Math.max(0, Math.min(data.map.sizeZ, wpt.z));
    setDraft(next);
  };
  const endDrag = () => { dragging.current = null; };

  const save = async () => {
    if (!draft) return;
    setErr(null);
    try {
      const d = await call<MissionDraft>("mission.updatePlan", { missionId: draft.id, plan: draft.plan });
      setDraft(d);
      await shell.reload();
    } catch (e) { setErr((e as Error).message); }
  };

  const addAfterSelected = () => {
    if (!draft || sel === null || sel >= draft.plan.waypoints.length - 1) return;
    const next = { ...draft, plan: structuredClone(draft.plan) };
    const a = next.plan.waypoints[sel], b = next.plan.waypoints[sel + 1];
    next.plan.waypoints.splice(sel + 1, 0, {
      x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, altM: Math.round((a.altM + b.altM) / 2),
      speedKph: a.speedKph, action: "ingress", label: `Leg ${sel + 2}`
    });
    setDraft(next);
    setSel(sel + 1);
  };
  const removeSelected = () => {
    if (!draft || sel === null) return;
    const wp = draft.plan.waypoints[sel];
    if (wp.action === "start" || wp.action === "land" || draft.plan.waypoints.length <= 3) return;
    const next = { ...draft, plan: structuredClone(draft.plan) };
    next.plan.waypoints.splice(sel, 1);
    setDraft(next); setSel(null);
  };

  const wps = draft?.plan.waypoints ?? [];
  const canEdit = draft && (draft.status === "draft" || draft.status === "exported");

  return (
    <div>
      <h2 className="screen">Tactical map — {data.map.name}</h2>
      <ErrorBox msg={err} />
      <div className="cols c21">
        <div className="mapwrap">
          <svg ref={svgRef} className="map" viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", display: "block" }}
            onPointerMove={onDrag} onPointerUp={endDrag} onPointerLeave={endDrag}>
            <rect x={0} y={0} width={W} height={H} fill="#141a10" />
            {/* graticule */}
            {Array.from({ length: 10 }, (_, i) => (
              <g key={i} stroke="#232a1a" strokeWidth={1}>
                <line x1={(i * W) / 10} y1={0} x2={(i * W) / 10} y2={H} />
                <line x1={0} y1={(i * H) / 10} x2={W} y2={(i * H) / 10} />
              </g>
            ))}
            {show.towns && data.map.towns.map((t) => (
              <g key={t.name}>
                <rect x={sx(t.z) - 2} y={sy(t.x) - 2} width={4} height={4} fill="#6d6a54" />
                <text x={sx(t.z) + 5} y={sy(t.x) + 3} fontSize={9} fill="#8d8a70">{t.name}</text>
              </g>
            ))}
            {show.front && data.front.length > 1 && (
              <polyline
                points={data.front.map((p) => `${sx(p.z)},${sy(p.x)}`).join(" ")}
                fill="none" stroke="#d1442e" strokeWidth={2.5} strokeDasharray="7 4" />
            )}
            {show.airfields && data.airfields.map((a) => {
              const sqs = data.squadrons.filter((s) => s.airfieldId === a.id);
              const side = sqs[0]?.side;
              const col = side === "allied" ? "#7fae62" : side === "axis" ? "#c9a35b" : "#777";
              return (
                <g key={a.id}>
                  <circle cx={sx(a.z)} cy={sy(a.x)} r={5} fill="none" stroke={col} strokeWidth={2} />
                  <circle cx={sx(a.z)} cy={sy(a.x)} r={1.5} fill={col} />
                  <text x={sx(a.z) + 8} y={sy(a.x) - 5} fontSize={10} fill={col}>
                    {a.name}{sqs.length ? ` · ${sqs.map((s) => s.code).join(", ")}` : ""}
                  </text>
                </g>
              );
            })}
            {show.route && draft && (
              <g>
                <polyline points={wps.map((p) => `${sx(p.z)},${sy(p.x)}`).join(" ")}
                  fill="none" stroke="#4f7fd1" strokeWidth={2} />
                <circle cx={sx(draft.plan.target.z)} cy={sy(draft.plan.target.x)} r={9} fill="none" stroke="#e0c56a" strokeWidth={2} />
                {wps.map((p, i) => (
                  <g key={i} className="wp-handle"
                    onPointerDown={(e) => { if (!canEdit) return; e.preventDefault(); dragging.current = i; setSel(i); (e.target as Element).setPointerCapture?.(e.pointerId); }}>
                    <circle cx={sx(p.z)} cy={sy(p.x)} r={sel === i ? 8 : 6}
                      fill={sel === i ? "#e0c56a" : "#2c3b57"} stroke="#9db7e8" strokeWidth={1.5} />
                    <text x={sx(p.z)} y={sy(p.x) + 3.5} fontSize={8.5} fill="#e6dfc8" textAnchor="middle">{i + 1}</text>
                  </g>
                ))}
              </g>
            )}
            {show.enemy && draft?.plan.enemyFlights.map((ef, i) => (
              <polyline key={i} points={ef.route.map((p) => `${sx(p.z)},${sy(p.x)}`).join(" ")}
                fill="none" stroke="#a05252" strokeWidth={1.5} strokeDasharray="3 4" />
            ))}
          </svg>
          <div className="maplegend small">
            {(["front", "airfields", "towns", "route", "enemy"] as const).map((k) => (
              <label key={k} className="checkline" style={{ margin: 0 }}>
                <input type="checkbox" checked={show[k]} onChange={(e) => setShow({ ...show, [k]: e.target.checked })} /> {k}
              </label>
            ))}
          </div>
        </div>
        <div>
          <Panel title="Route editing">
            {!draft && <p className="dim small">Draft a mission first — its route becomes editable here.</p>}
            {draft && (
              <div>
                <p className="dim small">Drag numbered waypoints to reroute. The red dashes are the front line; the gold circle is the objective.</p>
                <div className="btnrow">
                  <button className="btn sm" onClick={addAfterSelected} disabled={sel === null}>Add waypoint after #{sel !== null ? sel + 1 : "—"}</button>
                  <button className="btn sm" onClick={removeSelected} disabled={sel === null}>Remove selected</button>
                </div>
                <div className="btnrow" style={{ marginTop: 10 }}>
                  <button className="btn primary" onClick={save} disabled={!canEdit}>Save route to mission</button>
                </div>
                {draft.status === "exported" && <p className="dim small" style={{ marginTop: 8 }}>This mission is already exported — saving reverts it to draft; export again afterwards.</p>}
              </div>
            )}
          </Panel>
          <Panel title="Reading the board">
            <p className="dim small">
              Green rings are friendly fields, brass rings enemy-held. Faint red dashes beyond the objective mark the
              expected enemy patrol line. Coordinates: north is up.
            </p>
          </Panel>
        </div>
      </div>
    </div>
  );
}
