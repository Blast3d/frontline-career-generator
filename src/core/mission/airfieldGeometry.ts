import type { Airfield } from "../data/types.js";

export interface GroundPoint {
  x: number;
  z: number;
}

export const RUNWAY_SCENERY_CLEARANCE_M = 150;
export const TAXI_SCENERY_CLEARANCE_M = 100;

export function pointToSegmentDistance(
  point: GroundPoint,
  start: GroundPoint,
  end: GroundPoint
): number {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.z - start.z);

  const projection = Math.max(0, Math.min(
    1,
    ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared
  ));
  const nearestX = start.x + dx * projection;
  const nearestZ = start.z + dz * projection;
  return Math.hypot(point.x - nearestX, point.z - nearestZ);
}

export function airfieldRunwayEnd(field: Airfield): GroundPoint {
  if (field.runwayEnd) return field.runwayEnd;
  const heading = (field.heading * Math.PI) / 180;
  return {
    x: field.x + Math.cos(heading) * 1500,
    z: field.z + Math.sin(heading) * 1500
  };
}

export function airfieldMovementClearance(
  field: Airfield,
  point: GroundPoint
): { runwayM: number; taxiM: number } {
  const runwayM = pointToSegmentDistance(point, field, airfieldRunwayEnd(field));
  let taxiM = Number.POSITIVE_INFINITY;
  for (const path of field.taxiPaths ?? []) {
    for (let index = 0; index < path.length - 1; index++) {
      taxiM = Math.min(taxiM, pointToSegmentDistance(point, path[index], path[index + 1]));
    }
  }
  return { runwayM, taxiM };
}

export function clearsAirfieldMovement(
  field: Airfield,
  point: GroundPoint,
  runwayClearanceM = RUNWAY_SCENERY_CLEARANCE_M,
  taxiClearanceM = TAXI_SCENERY_CLEARANCE_M
): boolean {
  const clearance = airfieldMovementClearance(field, point);
  return clearance.runwayM >= runwayClearanceM && clearance.taxiM >= taxiClearanceM;
}
