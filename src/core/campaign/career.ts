import type { MissionTemplate, Role } from "../data/types.js";

export type FlightPosition =
  | "wingman"
  | "element_lead"
  | "flight_lead"
  | "squadron_commander";

export type MissionAuthority =
  | "orders_only"
  | "limited_request"
  | "flight_request"
  | "squadron_command";

export const ACE_VICTORY_THRESHOLD = 5;

const POSITION_PRIORITY: Record<FlightPosition, number> = {
  wingman: 0,
  element_lead: 1,
  flight_lead: 2,
  squadron_commander: 3
};

export function flightPositionPriority(position: FlightPosition): number {
  return POSITION_PRIORITY[position];
}

export function flightPositionLabel(position: FlightPosition): string {
  if (position === "squadron_commander") return "Squadron commander";
  if (position === "flight_lead") return "Flight leader";
  if (position === "element_lead") return "Element leader";
  return "Wingman";
}

export function seededFlightPosition(rosterIndex: number, isHistoricalPilot: boolean): FlightPosition {
  if (rosterIndex === 0) return "squadron_commander";
  if (isHistoricalPilot || rosterIndex < 3) return "flight_lead";
  if (rosterIndex < 7) return "element_lead";
  return "wingman";
}

export function earnedFlightPosition(
  current: FlightPosition,
  careerPoints: number,
  sorties: number,
  rankIndex: number
): FlightPosition {
  if (current === "squadron_commander") return current;
  if (sorties >= 35 && careerPoints >= 120 && rankIndex >= 2) return "squadron_commander";
  if (current === "flight_lead") return current;
  if (sorties >= 14 && careerPoints >= 42 && rankIndex >= 1) return "flight_lead";
  if (current === "element_lead") return current;
  if (sorties >= 5 && careerPoints >= 14 && rankIndex >= 1) return "element_lead";
  return current;
}

export function hasEarnedAceStatus(victories: number): boolean {
  return victories >= ACE_VICTORY_THRESHOLD;
}

export function missionAuthority(position: FlightPosition): MissionAuthority {
  if (position === "squadron_commander") return "squadron_command";
  if (position === "flight_lead") return "flight_request";
  if (position === "element_lead") return "limited_request";
  return "orders_only";
}

export function mayEditMission(position: FlightPosition): boolean {
  return missionAuthority(position) === "squadron_command";
}

const ELEMENT_REQUEST_TARGETS = new Set([
  "patrol_zone",
  "enemy_aircraft",
  "friendly_flight",
  "front_sector",
  "ferry"
]);

export function mayRequestMission(
  position: FlightPosition,
  template: MissionTemplate,
  squadronRole: Role
): boolean {
  const authority = missionAuthority(position);
  if (authority === "orders_only") return false;
  if (authority === "squadron_command") return true;
  if ((template.roles[squadronRole] ?? 0) <= 0) return false;
  if (authority === "limited_request") {
    return ELEMENT_REQUEST_TARGETS.has(template.targetKind);
  }
  return true;
}
