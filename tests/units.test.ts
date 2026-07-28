import { describe, expect, it } from "vitest";
import {
  altitudeFromDisplay,
  altitudeToDisplay,
  defaultUnitSystemForService,
  formatAltitude,
  formatClimbRate,
  formatDistance,
  formatSpeed,
  formatTemperature,
  formatWindSpeed,
  speedFromDisplay,
  speedToDisplay
} from "../src/core/util/units.js";

describe("display units", () => {
  it("defaults US and British services to imperial display units", () => {
    expect(defaultUnitSystemForService("usaaf")).toBe("imperial");
    expect(defaultUnitSystemForService("raf")).toBe("imperial");
    expect(defaultUnitSystemForService("vvs")).toBe("metric");
    expect(defaultUnitSystemForService("luftwaffe")).toBe("metric");
  });

  it("round-trips editable imperial altitude and speed values", () => {
    const altitudeFeet = altitudeToDisplay(1524, "imperial");
    expect(altitudeFeet).toBeCloseTo(5000, 3);
    expect(altitudeFromDisplay(altitudeFeet, "imperial")).toBeCloseTo(1524, 6);

    const speedMph = speedToDisplay(402.336, "imperial");
    expect(speedMph).toBeCloseTo(250, 3);
    expect(speedFromDisplay(speedMph, "imperial")).toBeCloseTo(402.336, 6);
  });

  it("formats metric and imperial values with aviation-friendly labels", () => {
    expect(formatAltitude(1524, "imperial")).toBe("5,000 ft");
    expect(formatClimbRate(10.16, "imperial")).toBe("2,000 ft/min");
    expect(formatDistance(1609.344, "imperial")).toBe("1.0 mi");
    expect(formatSpeed(160.9344, "imperial")).toBe("100 mph");
    expect(formatTemperature(0, "imperial")).toBe("32\u00b0F");
    expect(formatWindSpeed(10, "imperial")).toBe("22 mph");

    expect(formatAltitude(1500, "metric")).toBe("1,500 m");
    expect(formatClimbRate(6.604, "metric")).toBe("6.6 m/s");
    expect(formatDistance(1500, "metric")).toBe("1.5 km");
    expect(formatSpeed(400, "metric")).toBe("400 km/h");
    expect(formatTemperature(0, "metric")).toBe("0\u00b0C");
    expect(formatWindSpeed(10, "metric")).toBe("10 m/s");
  });
});
