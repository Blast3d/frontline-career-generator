export type UnitSystem = "metric" | "imperial";

const FEET_PER_METER = 3.280839895;
const MILES_PER_KILOMETER = 0.621371192;
const MPH_PER_MPS = 2.236936292;

export function defaultUnitSystemForService(service: string): UnitSystem {
  return service === "usaaf" || service === "raf" ? "imperial" : "metric";
}

export function altitudeToDisplay(meters: number, units: UnitSystem): number {
  return units === "imperial" ? meters * FEET_PER_METER : meters;
}

export function altitudeFromDisplay(value: number, units: UnitSystem): number {
  return units === "imperial" ? value / FEET_PER_METER : value;
}

export function speedToDisplay(kph: number, units: UnitSystem): number {
  return units === "imperial" ? kph * MILES_PER_KILOMETER : kph;
}

export function speedFromDisplay(value: number, units: UnitSystem): number {
  return units === "imperial" ? value / MILES_PER_KILOMETER : value;
}

export function formatAltitude(meters: number, units: UnitSystem): string {
  if (units === "imperial") {
    const feet = Math.round(altitudeToDisplay(meters, units) / 100) * 100;
    return `${feet.toLocaleString("en-US")} ft`;
  }
  const roundedMeters = Math.round(meters / 50) * 50;
  return `${roundedMeters.toLocaleString("en-US")} m`;
}

export function formatDistance(meters: number, units: UnitSystem, decimals = 1): string {
  const value = units === "imperial"
    ? (meters / 1000) * MILES_PER_KILOMETER
    : meters / 1000;
  return `${value.toFixed(decimals)} ${units === "imperial" ? "mi" : "km"}`;
}

export function formatSpeed(kph: number, units: UnitSystem): string {
  return `${Math.round(speedToDisplay(kph, units))} ${units === "imperial" ? "mph" : "km/h"}`;
}

export function formatClimbRate(metersPerSecond: number, units: UnitSystem): string {
  if (units === "imperial") {
    const feetPerMinute = Math.round(metersPerSecond * FEET_PER_METER * 60 / 50) * 50;
    return `${feetPerMinute.toLocaleString("en-US")} ft/min`;
  }
  return `${metersPerSecond.toFixed(1)} m/s`;
}

export function formatTemperature(celsius: number, units: UnitSystem): string {
  const value = units === "imperial" ? celsius * 9 / 5 + 32 : celsius;
  return `${Math.round(value)}\u00b0${units === "imperial" ? "F" : "C"}`;
}

export function formatWindSpeed(metersPerSecond: number, units: UnitSystem): string {
  if (units === "imperial") return `${Math.round(metersPerSecond * MPH_PER_MPS)} mph`;
  return `${Math.round(metersPerSecond)} m/s`;
}
