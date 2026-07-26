import React, { useContext, useEffect, useRef, useState } from "react";
import { call, type MissionDraft, type MissionPlan } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, ErrorBox } from "../ui.js";
import type { Waypoint } from "../../core/mission/plan.js";
import {
  altitudeFromDisplay,
  altitudeToDisplay,
  formatAltitude,
  formatSpeed,
  speedFromDisplay,
  speedToDisplay
} from "../../core/util/units.js";
import {
  clampMapView,
  fitMapView,
  zoomMapViewAt,
  type MapView
} from "../mapView.js";

interface FrontData {
  map: {
    id: string;
    name: string;
    sizeX: number;
    sizeZ: number;
    towns: Array<{ name: string; x: number; z: number }>;
  };
  front: Array<{ x: number; z: number }>;
  airfields: Array<{ id: string; name: string; x: number; z: number; side?: string }>;
  squadrons: Array<{ id: string; code: string; side: string; airfieldId: string }>;
}

type FlightSelection = "player" | `enemy:${number}` | `ambient:${number}`;

const W = 940;
const H = 640;
const MAP_BOUNDS: MapView = { x: 0, y: 0, width: W, height: H };
const EDITABLE_ACTIONS: Waypoint["action"][] = ["climb", "ingress", "patrol", "egress"];

function coordinateLocked(waypoint: Waypoint): boolean {
  return waypoint.action === "start" || waypoint.action === "target" || waypoint.action === "land";
}

export function MapTab() {
  const shell = useContext(ShellCtx);
  const [data, setData] = useState<FrontData | null>(null);
  const [draft, setDraft] = useState<MissionDraft | null>(shell.dash?.draft ?? null);
  const [show, setShow] = useState({
    front: true,
    airfields: true,
    towns: true,
    route: true,
    enemyAir: true,
    friendlyAir: true
  });
  const [selectedWaypoint, setSelectedWaypoint] = useState<number | null>(null);
  const [selectedFlight, setSelectedFlight] = useState<FlightSelection>("player");
  const [view, setView] = useState<MapView>({ ...MAP_BOUNDS });
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const draggingWaypoint = useRef<number | null>(null);
  const panning = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    view: MapView;
  } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    void call<FrontData>("campaign.frontline")
      .then(setData)
      .catch((error) => setErr((error as Error).message));
  }, [shell.dash?.camp.turn]);

  useEffect(() => {
    setDraft(shell.dash?.draft ?? null);
    setSelectedWaypoint(null);
    setSelectedFlight("player");
    setDirty(false);
  }, [shell.dash?.draft]);

  useEffect(() => {
    if (!data || !draft) return;
    const points = [
      ...draft.plan.waypoints.map((point) => ({
        x: (point.z / data.map.sizeZ) * W,
        y: H - (point.x / data.map.sizeX) * H
      })),
      {
        x: (draft.plan.target.z / data.map.sizeZ) * W,
        y: H - (draft.plan.target.x / data.map.sizeX) * H
      }
    ];
    setView(fitMapView(points, MAP_BOUNDS));
  }, [data, draft?.id]);

  if (!data) {
    return <div>{err ? <ErrorBox msg={err} /> : <span className="dim">Loading tactical map...</span>}</div>;
  }

  const units = shell.dash?.camp.prefs.unitSystem ?? "metric";
  const imperial = units === "imperial";
  const sx = (z: number) => (z / data.map.sizeZ) * W;
  const sy = (x: number) => H - (x / data.map.sizeX) * H;
  const invert = (px: number, py: number) => ({
    z: (px / W) * data.map.sizeZ,
    x: ((H - py) / H) * data.map.sizeX
  });
  const uiScale = view.width / W;
  const waypoints = draft?.plan.waypoints ?? [];
  const canEdit = Boolean(
    shell.dash?.missionPermissions.canEdit &&
    draft &&
    (draft.status === "draft" || draft.status === "exported")
  );
  const waypoint = selectedWaypoint === null ? null : waypoints[selectedWaypoint] ?? null;

  const pointerToMap = (clientX: number, clientY: number): { px: number; py: number } => {
    const rect = svgRef.current!.getBoundingClientRect();
    return {
      px: view.x + ((clientX - rect.left) / rect.width) * view.width,
      py: view.y + ((clientY - rect.top) / rect.height) * view.height
    };
  };

  const mutatePlan = (mutate: (plan: MissionPlan) => void) => {
    if (!draft || !canEdit) return;
    const next = { ...draft, plan: structuredClone(draft.plan) };
    mutate(next.plan);
    setDraft(next);
    setDirty(true);
  };

  const mutateWaypoint = (mutate: (waypoint: Waypoint) => void) => {
    if (selectedWaypoint === null) return;
    mutatePlan((plan) => {
      const selected = plan.waypoints[selectedWaypoint];
      if (selected) mutate(selected);
    });
  };

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (draggingWaypoint.current !== null && draft) {
      const index = draggingWaypoint.current;
      const current = draft.plan.waypoints[index];
      if (!current || coordinateLocked(current)) return;
      const { px, py } = pointerToMap(event.clientX, event.clientY);
      const position = invert(px, py);
      mutatePlan((plan) => {
        plan.waypoints[index].x = Math.max(0, Math.min(data.map.sizeX, position.x));
        plan.waypoints[index].z = Math.max(0, Math.min(data.map.sizeZ, position.z));
      });
      return;
    }

    const pan = panning.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const rect = svgRef.current!.getBoundingClientRect();
    const dx = ((event.clientX - pan.clientX) / rect.width) * pan.view.width;
    const dy = ((event.clientY - pan.clientY) / rect.height) * pan.view.height;
    setView(clampMapView({
      ...pan.view,
      x: pan.view.x - dx,
      y: pan.view.y - dy
    }, MAP_BOUNDS));
  };

  const endPointerAction = (event: React.PointerEvent<SVGSVGElement>) => {
    draggingWaypoint.current = null;
    panning.current = null;
    if (svgRef.current?.hasPointerCapture(event.pointerId)) {
      svgRef.current.releasePointerCapture(event.pointerId);
    }
  };

  const beginPan = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || draggingWaypoint.current !== null) return;
    panning.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      view
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  };

  const zoom = (factor: number) => {
    setView((current) => zoomMapViewAt(
      current,
      { x: current.x + current.width / 2, y: current.y + current.height / 2 },
      factor,
      MAP_BOUNDS
    ));
  };

  const fitRoute = () => {
    if (!draft) {
      setView({ ...MAP_BOUNDS });
      return;
    }
    const points = [
      ...draft.plan.waypoints.map((point) => ({ x: sx(point.z), y: sy(point.x) })),
      { x: sx(draft.plan.target.z), y: sy(draft.plan.target.x) }
    ];
    setView(fitMapView(points, MAP_BOUNDS));
  };

  const save = async () => {
    if (!draft || !dirty) return;
    setErr(null);
    try {
      const saved = await call<MissionDraft>("mission.updatePlan", {
        missionId: draft.id,
        plan: draft.plan
      });
      setDraft(saved);
      setDirty(false);
      await shell.reload();
    } catch (error) {
      setErr((error as Error).message);
    }
  };

  const resetDraft = () => {
    setDraft(shell.dash?.draft ?? null);
    setSelectedWaypoint(null);
    setSelectedFlight("player");
    setDirty(false);
  };

  const addAfterSelected = () => {
    if (!draft || selectedWaypoint === null || selectedWaypoint >= waypoints.length - 1) return;
    mutatePlan((plan) => {
      const first = plan.waypoints[selectedWaypoint];
      const second = plan.waypoints[selectedWaypoint + 1];
      plan.waypoints.splice(selectedWaypoint + 1, 0, {
        x: (first.x + second.x) / 2,
        z: (first.z + second.z) / 2,
        altM: Math.round((first.altM + second.altM) / 2),
        speedKph: first.speedKph,
        action: "ingress",
        label: `Route point ${selectedWaypoint + 2}`
      });
    });
    setSelectedWaypoint(selectedWaypoint + 1);
  };

  const removeSelected = () => {
    if (!draft || selectedWaypoint === null || !waypoint) return;
    if (coordinateLocked(waypoint) || draft.plan.waypoints.length <= 3) return;
    mutatePlan((plan) => {
      plan.waypoints.splice(selectedWaypoint, 1);
    });
    setSelectedWaypoint(null);
  };

  const selectedEnemyIndex = selectedFlight.startsWith("enemy:")
    ? Number(selectedFlight.slice("enemy:".length))
    : null;
  const selectedAmbientIndex = selectedFlight.startsWith("ambient:")
    ? Number(selectedFlight.slice("ambient:".length))
    : null;
  const selectedEnemy = selectedEnemyIndex === null
    ? null
    : draft?.plan.enemyFlights[selectedEnemyIndex] ?? null;
  const selectedAmbient = selectedAmbientIndex === null
    ? null
    : draft?.plan.ambientFlights?.[selectedAmbientIndex] ?? null;
  const selectedAi = selectedEnemy ?? selectedAmbient;

  const mutateSelectedAi = (
    mutate: (
      flight: MissionPlan["enemyFlights"][number] |
        NonNullable<MissionPlan["ambientFlights"]>[number]
    ) => void
  ) => {
    mutatePlan((plan) => {
      if (selectedEnemyIndex !== null) {
        const flight = plan.enemyFlights[selectedEnemyIndex];
        if (flight) mutate(flight);
      } else if (selectedAmbientIndex !== null) {
        const flight = plan.ambientFlights?.[selectedAmbientIndex];
        if (flight) mutate(flight);
      }
    });
  };

  return (
    <div>
      <div className="map-heading">
        <h2 className="screen">Tactical map - {data.map.name}</h2>
        {draft && (
          <div
            className="map-source"
            title="This map represents the active career mission. Separate validation missions are not shown here."
          >
            <span className="chip info">
              {draft.status === "draft" ? "ACTIVE DRAFT" : draft.status}
            </span>
            <span>{draft.templateName}</span>
            <span className="mono">{draft.fileBase ?? "NOT EXPORTED"}</span>
          </div>
        )}
      </div>
      <ErrorBox msg={err} />
      <div className="cols map-layout">
        <div className="mapwrap">
          <svg
            ref={svgRef}
            className="map"
            viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
            onPointerDown={beginPan}
            onPointerMove={onPointerMove}
            onPointerUp={endPointerAction}
            onPointerCancel={endPointerAction}
            onWheel={(event) => {
              event.preventDefault();
              const point = pointerToMap(event.clientX, event.clientY);
              setView((current) => zoomMapViewAt(
                current,
                { x: point.px, y: point.py },
                event.deltaY > 0 ? 1.22 : 0.82,
                MAP_BOUNDS
              ));
            }}
          >
            <defs>
              <marker
                id="player-route-arrow"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth={8 * uiScale}
                markerHeight={8 * uiScale}
                markerUnits="userSpaceOnUse"
                orient="auto"
              >
                <path d="M 0 0 L 8 4 L 0 8 z" fill="#9bbcf0" />
              </marker>
            </defs>
            <rect x={0} y={0} width={W} height={H} fill="#141a10" />
            {Array.from({ length: 11 }, (_, index) => (
              <g key={index} stroke="#273021" strokeWidth={uiScale}>
                <line x1={(index * W) / 10} y1={0} x2={(index * W) / 10} y2={H} />
                <line x1={0} y1={(index * H) / 10} x2={W} y2={(index * H) / 10} />
              </g>
            ))}

            {show.towns && data.map.towns.map((town) => (
              <g key={town.name} pointerEvents="none">
                <rect
                  x={sx(town.z) - 2 * uiScale}
                  y={sy(town.x) - 2 * uiScale}
                  width={4 * uiScale}
                  height={4 * uiScale}
                  fill="#77745d"
                />
                <text
                  x={sx(town.z) + 6 * uiScale}
                  y={sy(town.x) + 3 * uiScale}
                  fontSize={9 * uiScale}
                  fill="#aaa68c"
                >
                  {town.name}
                </text>
              </g>
            ))}

            {show.front && data.front.length > 1 && (
              <polyline
                points={data.front.map((point) => `${sx(point.z)},${sy(point.x)}`).join(" ")}
                fill="none"
                stroke="#d1442e"
                strokeWidth={2.5 * uiScale}
                strokeDasharray={`${7 * uiScale} ${4 * uiScale}`}
                pointerEvents="none"
              />
            )}

            {show.airfields && data.airfields.map((airfield) => {
              const squadrons = data.squadrons.filter((squadron) => squadron.airfieldId === airfield.id);
              const population = draft?.plan.airfieldPopulations?.find(
                (field) => field.airfieldId === airfield.id
              );
              const side = squadrons[0]?.side ?? airfield.side;
              const color = side === "allied" ? "#7fae62" : side === "axis" ? "#c9a35b" : "#888";
              const stateColor = population?.state === "recently_attacked"
                ? "#ef765f"
                : population?.state === "damaged"
                  ? "#d39b52"
                  : population?.state === "relocating"
                    ? "#7ec0c7"
                    : color;
              return (
                <g key={airfield.id} pointerEvents="none">
                  <circle
                    cx={sx(airfield.z)}
                    cy={sy(airfield.x)}
                    r={5 * uiScale}
                    fill="none"
                    stroke={stateColor}
                    strokeWidth={(population ? 2.6 : 2) * uiScale}
                    strokeDasharray={population?.state === "damaged" ? `${3 * uiScale} ${2 * uiScale}` : undefined}
                  />
                  <circle cx={sx(airfield.z)} cy={sy(airfield.x)} r={1.5 * uiScale} fill={stateColor} />
                  <text
                    x={sx(airfield.z) + 8 * uiScale}
                    y={sy(airfield.x) - 5 * uiScale}
                    fontSize={10 * uiScale}
                    fill={stateColor}
                  >
                    {airfield.name}{squadrons.length ? ` / ${squadrons.map((squadron) => squadron.code).join(", ")}` : ""}
                    {population && population.state !== "active" ? ` / ${population.state.replaceAll("_", " ")}` : ""}
                  </text>
                </g>
              );
            })}

            {show.route && draft && (
              <g>
                {waypoints.slice(0, -1).map((point, index) => {
                  const next = waypoints[index + 1];
                  const returning = next.action === "egress" || next.action === "land";
                  const objectiveLeg = next.action === "target";
                  return (
                    <line
                      key={`player-leg-${index}`}
                      x1={sx(point.z)}
                      y1={sy(point.x)}
                      x2={sx(next.z)}
                      y2={sy(next.x)}
                      stroke={objectiveLeg ? "#e0c56a" : returning ? "#8eb7f0" : "#5f91e8"}
                      strokeWidth={(returning ? 2.8 : 2.5) * uiScale}
                      strokeDasharray={returning ? `${7 * uiScale} ${4 * uiScale}` : undefined}
                      markerEnd="url(#player-route-arrow)"
                      pointerEvents="none"
                    />
                  );
                })}
                <circle
                  cx={sx(draft.plan.target.z)}
                  cy={sy(draft.plan.target.x)}
                  r={9 * uiScale}
                  fill="none"
                  stroke="#e0c56a"
                  strokeWidth={2 * uiScale}
                  pointerEvents="none"
                />
                {waypoints.map((point, index) => {
                  const locked = coordinateLocked(point);
                  return (
                    <g
                      key={index}
                      className={`wp-handle${locked ? " locked" : ""}`}
                      onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setSelectedWaypoint(index);
                        setSelectedFlight("player");
                        if (!canEdit) return;
                        if (!locked) {
                          draggingWaypoint.current = index;
                          svgRef.current?.setPointerCapture(event.pointerId);
                        }
                      }}
                    >
                      <circle
                        cx={sx(point.z)}
                        cy={sy(point.x)}
                        r={(selectedWaypoint === index ? 8 : 6) * uiScale}
                        fill={selectedWaypoint === index ? "#e0c56a" : locked ? "#4d4b3a" : "#2c3b57"}
                        stroke={locked ? "#d2be78" : "#a8c1ef"}
                        strokeWidth={1.5 * uiScale}
                      />
                      <text
                        x={sx(point.z)}
                        y={sy(point.x) + 3.2 * uiScale}
                        fontSize={8.5 * uiScale}
                        fill="#f0ead7"
                        textAnchor="middle"
                        pointerEvents="none"
                      >
                        {index + 1}
                      </text>
                    </g>
                  );
                })}
              </g>
            )}

            {draft?.plan.enemyFlights.map((flight, index) => show.enemyAir && (
              <polyline
                key={`enemy-${index}`}
                points={flight.route.map((point) => `${sx(point.z)},${sy(point.x)}`).join(" ")}
                fill="none"
                stroke="#cf6660"
                strokeWidth={(selectedFlight === `enemy:${index}` ? 3 : 1.8) * uiScale}
                strokeDasharray={`${4 * uiScale} ${4 * uiScale}`}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  setSelectedFlight(`enemy:${index}`);
                  setSelectedWaypoint(null);
                }}
              />
            ))}

            {(draft?.plan.ambientFlights ?? []).map((flight, index) => {
              const visible = flight.side === "allied" ? show.friendlyAir : show.enemyAir;
              if (!visible) return null;
              const color = flight.side === "allied" ? "#6fb6a2" : "#b87878";
              return (
                <polyline
                  key={`ambient-${index}`}
                  points={flight.route.map((point) => `${sx(point.z)},${sy(point.x)}`).join(" ")}
                  fill="none"
                  stroke={color}
                  strokeWidth={(selectedFlight === `ambient:${index}` ? 3 : 1.5) * uiScale}
                  strokeDasharray={`${2 * uiScale} ${5 * uiScale}`}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    setSelectedFlight(`ambient:${index}`);
                    setSelectedWaypoint(null);
                  }}
                />
              );
            })}
          </svg>

          <div className="map-tools">
            <button type="button" className="icon-btn" title="Zoom in" onClick={() => zoom(0.78)}>+</button>
            <button type="button" className="icon-btn" title="Zoom out" onClick={() => zoom(1.28)}>-</button>
            <button type="button" className="btn sm" onClick={fitRoute}>Fit route</button>
            <button type="button" className="btn sm" onClick={() => setView({ ...MAP_BOUNDS })}>Full map</button>
            <span className="map-scale mono">{Math.round((W / view.width) * 100)}%</span>
          </div>

          <div className="maplegend small">
            {([
              ["front", "Front"],
              ["airfields", "Airfields"],
              ["towns", "Towns"],
              ["route", "Player route"],
              ["enemyAir", "Enemy air"],
              ["friendlyAir", "Friendly air"]
            ] as const).map(([key, label]) => (
              <label key={key} className="checkline">
                <input
                  type="checkbox"
                  checked={show[key]}
                  onChange={(event) => setShow({ ...show, [key]: event.target.checked })}
                />
                {label}
              </label>
            ))}
          </div>
        </div>

        <div className="map-editor">
          <Panel title="Flight">
            {!draft && <p className="dim small">No mission draft.</p>}
            {draft && (
              <>
                <label className="f">
                  <span>Selected flight</span>
                  <select
                    value={selectedFlight}
                    onChange={(event) => {
                      setSelectedFlight(event.target.value as FlightSelection);
                      setSelectedWaypoint(null);
                    }}
                  >
                    <option value="player">
                      Player - {draft.plan.aircraftTypeId} - {draft.plan.crew.length} aircraft
                    </option>
                    {draft.plan.enemyFlights.map((flight, index) => (
                      <option key={`enemy-${index}`} value={`enemy:${index}`}>
                        Objective enemy {index + 1} - {flight.typeId} - {flight.count} aircraft
                      </option>
                    ))}
                    {(draft.plan.ambientFlights ?? []).map((flight, index) => (
                      <option key={`ambient-${index}`} value={`ambient:${index}`}>
                        {flight.purpose.replaceAll("_", " ")} {index + 1} - {flight.typeId} - {flight.count} aircraft
                      </option>
                    ))}
                  </select>
                </label>

                {selectedFlight === "player" && (
                  <div className="kv compact">
                    <span className="k">Aircraft</span><span>{draft.plan.aircraftTypeId}</span>
                    <span className="k">Flight size</span><span>{draft.plan.crew.length}</span>
                    <span className="k">Route points</span><span>{draft.plan.waypoints.length}</span>
                  </div>
                )}

                {selectedAi && (
                  <>
                    <div className="cols c2 compact-fields">
                      <label className="f">
                        <span>Aircraft</span>
                        <input type="number" min={1} max={8} step={1} value={selectedAi.count}
                          disabled={!canEdit}
                          onChange={(event) => mutateSelectedAi((flight) => {
                            flight.count = Math.max(1, Math.min(8, Number(event.target.value)));
                          })} />
                      </label>
                      <label className="f">
                        <span>Skill - {Math.round(selectedAi.skill * 100)}%</span>
                        <input type="range" min={20} max={100} step={5}
                          disabled={!canEdit}
                          value={Math.round(selectedAi.skill * 100)}
                          onChange={(event) => mutateSelectedAi((flight) => {
                            flight.skill = Number(event.target.value) / 100;
                          })} />
                      </label>
                      <label className="f">
                        <span>Route altitude ({imperial ? "ft" : "m"})</span>
                        <input type="number"
                          min={imperial ? 500 : 150}
                          max={imperial ? 30000 : 9000}
                          step={imperial ? 100 : 50}
                          disabled={!canEdit}
                          value={Math.round(altitudeToDisplay(selectedAi.route[0]?.altM ?? 0, units))}
                          onChange={(event) => mutateSelectedAi((flight) => {
                            const altitude = Math.round(altitudeFromDisplay(Number(event.target.value), units));
                            flight.route.forEach((point) => { point.altM = altitude; });
                          })} />
                      </label>
                      <label className="f">
                        <span>Route speed ({imperial ? "mph" : "km/h"})</span>
                        <input type="number"
                          min={imperial ? 90 : 150}
                          max={imperial ? 450 : 720}
                          step={imperial ? 5 : 10}
                          disabled={!canEdit}
                          value={Math.round(speedToDisplay(selectedAi.route[0]?.speedKph ?? 0, units))}
                          onChange={(event) => mutateSelectedAi((flight) => {
                            const speed = Math.round(speedFromDisplay(Number(event.target.value), units));
                            flight.route.forEach((point) => { point.speedKph = speed; });
                          })} />
                      </label>
                    </div>
                    {selectedAmbient && (
                      <label className="f">
                        <span>Start delay (seconds)</span>
                        <input type="number" min={0} max={1800} step={15}
                          disabled={!canEdit}
                          value={selectedAmbient.startDelaySec}
                          onChange={(event) => mutateSelectedAi((flight) => {
                            if ("startDelaySec" in flight) {
                              flight.startDelaySec = Math.max(0, Math.min(1800, Number(event.target.value)));
                            }
                          })} />
                      </label>
                    )}
                  </>
                )}
              </>
            )}
          </Panel>

          <Panel title="Player route">
            {draft && (
              <>
                <div className="waypoint-list" role="list">
                  {waypoints.map((point, index) => (
                    <button
                      type="button"
                      key={`${point.label}-${index}`}
                      className={selectedWaypoint === index ? "active" : ""}
                      onClick={() => {
                        setSelectedWaypoint(index);
                        setSelectedFlight("player");
                      }}
                    >
                      <span className="mono">{String(index + 1).padStart(2, "0")}</span>
                      <span>{point.label}</span>
                      <span>{formatAltitude(point.altM, units)}</span>
                    </button>
                  ))}
                </div>

                {waypoint && (
                  <div className="waypoint-fields">
                    <label className="f">
                      <span>Label</span>
                      <input type="text" value={waypoint.label}
                        disabled={!canEdit}
                        onChange={(event) => mutateWaypoint((point) => { point.label = event.target.value; })} />
                    </label>
                    <div className="cols c2 compact-fields">
                      <label className="f">
                        <span>Action</span>
                        <select
                          value={waypoint.action}
                          disabled={!canEdit || coordinateLocked(waypoint)}
                          onChange={(event) => mutateWaypoint((point) => {
                            point.action = event.target.value as Waypoint["action"];
                          })}
                        >
                          {!EDITABLE_ACTIONS.includes(waypoint.action) && (
                            <option value={waypoint.action}>{waypoint.action}</option>
                          )}
                          {EDITABLE_ACTIONS.map((action) => (
                            <option key={action} value={action}>{action}</option>
                          ))}
                        </select>
                      </label>
                      <label className="f">
                        <span>Altitude ({imperial ? "ft" : "m"})</span>
                        <input type="number"
                          min={waypoint.action === "start" ? 0 : imperial ? 300 : 100}
                          max={imperial ? 30000 : 9000}
                          step={imperial ? 100 : 50}
                          disabled={!canEdit}
                          value={Math.round(altitudeToDisplay(waypoint.altM, units))}
                          onChange={(event) => mutateWaypoint((point) => {
                            point.altM = Math.round(altitudeFromDisplay(Number(event.target.value), units));
                          })} />
                      </label>
                      <label className="f">
                        <span>Speed ({imperial ? "mph" : "km/h"})</span>
                        <input type="number"
                          min={imperial ? 90 : 150}
                          max={imperial ? 450 : 720}
                          step={imperial ? 5 : 10}
                          disabled={!canEdit}
                          value={Math.round(speedToDisplay(waypoint.speedKph, units))}
                          onChange={(event) => mutateWaypoint((point) => {
                            point.speedKph = Math.round(speedFromDisplay(Number(event.target.value), units));
                          })} />
                      </label>
                      <div className="route-readout">
                        <span className="k">Current</span>
                        <span>{formatAltitude(waypoint.altM, units)} / {formatSpeed(waypoint.speedKph, units)}</span>
                      </div>
                    </div>
                  </div>
                )}

                <div className="btnrow route-actions">
                  <button className="btn sm" onClick={addAfterSelected}
                    disabled={!canEdit || selectedWaypoint === null || selectedWaypoint >= waypoints.length - 1}>
                    Add after
                  </button>
                  <button className="btn sm danger" onClick={removeSelected}
                    disabled={!canEdit || !waypoint || coordinateLocked(waypoint)}>
                    Remove
                  </button>
                  <button className="btn sm" onClick={resetDraft} disabled={!dirty}>Reset</button>
                  <button className="btn primary" onClick={save} disabled={!canEdit || !dirty}>Save mission edits</button>
                </div>
                {draft.status === "exported" && dirty && (
                  <p className="dim small export-note">Saving returns this mission to draft status for re-export.</p>
                )}
              </>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
