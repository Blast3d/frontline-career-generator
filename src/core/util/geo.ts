/** Map geometry. IL-2 GB missions use meters: XPos = south→north axis, ZPos = west→east
 *  axis, YPos = altitude. We mirror that convention: points are { x (north), z (east) }. */

export interface Pt {
  x: number;
  z: number;
}

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function lerp(a: Pt, b: Pt, t: number): Pt {
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}

export function add(a: Pt, b: Pt): Pt {
  return { x: a.x + b.x, z: a.z + b.z };
}

export function scale(a: Pt, s: number): Pt {
  return { x: a.x * s, z: a.z * s };
}

export function norm(a: Pt): Pt {
  const d = Math.hypot(a.x, a.z) || 1;
  return { x: a.x / d, z: a.z / d };
}

/** unit vector from a toward b */
export function dir(a: Pt, b: Pt): Pt {
  return norm({ x: b.x - a.x, z: b.z - a.z });
}

/** left-hand perpendicular of a unit vector */
export function perp(v: Pt): Pt {
  return { x: -v.z, z: v.x };
}

/** closest point on segment ab to p, plus distance */
export function closestOnSegment(p: Pt, a: Pt, b: Pt): { pt: Pt; d: number; t: number } {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const len2 = abx * abx + abz * abz || 1e-9;
  let t = ((p.x - a.x) * abx + (p.z - a.z) * abz) / len2;
  t = Math.max(0, Math.min(1, t));
  const pt = { x: a.x + abx * t, z: a.z + abz * t };
  return { pt, d: dist(p, pt), t };
}

/** distance from point to polyline plus nearest segment info */
export function distToPolyline(p: Pt, line: Pt[]): { d: number; pt: Pt; seg: number } {
  let best = { d: Infinity, pt: line[0], seg: 0 };
  for (let i = 0; i < line.length - 1; i++) {
    const c = closestOnSegment(p, line[i], line[i + 1]);
    if (c.d < best.d) best = { d: c.d, pt: c.pt, seg: i };
  }
  return best;
}

/** point at fraction t (0..1) along a polyline's arclength */
export function pointAlong(line: Pt[], t: number): { pt: Pt; seg: number } {
  const lens: number[] = [];
  let total = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const l = dist(line[i], line[i + 1]);
    lens.push(l);
    total += l;
  }
  let target = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < lens.length; i++) {
    if (target <= lens[i] || i === lens.length - 1) {
      return { pt: lerp(line[i], line[i + 1], lens[i] === 0 ? 0 : target / lens[i]), seg: i };
    }
    target -= lens[i];
  }
  return { pt: line[line.length - 1], seg: lens.length - 1 };
}

export function clampToMap(p: Pt, sizeX: number, sizeZ: number, margin = 2000): Pt {
  return {
    x: Math.max(margin, Math.min(sizeX - margin, p.x)),
    z: Math.max(margin, Math.min(sizeZ - margin, p.z))
  };
}

export function km(meters: number): string {
  return (meters / 1000).toFixed(1) + " km";
}
