import { describe, expect, it } from "vitest";
import { clampMapView, fitMapView, zoomMapViewAt } from "../src/renderer/mapView.js";

const bounds = { x: 0, y: 0, width: 940, height: 640 };

describe("tactical map viewport", () => {
  it("zooms around the pointer and clamps to the map", () => {
    const zoomed = zoomMapViewAt(bounds, { x: 700, y: 200 }, 0.5, bounds);
    expect(zoomed).toEqual({ x: 350, y: 100, width: 470, height: 320 });

    const edge = zoomMapViewAt(zoomed, { x: 900, y: 20 }, 0.5, bounds);
    expect(edge.x + edge.width).toBeLessThanOrEqual(bounds.width);
    expect(edge.y).toBeGreaterThanOrEqual(0);
  });

  it("fits route points with the map aspect ratio and useful padding", () => {
    const fitted = fitMapView([
      { x: 400, y: 260 },
      { x: 520, y: 340 },
      { x: 470, y: 300 }
    ], bounds);

    expect(fitted.width / fitted.height).toBeCloseTo(bounds.width / bounds.height, 6);
    expect(fitted.x).toBeLessThan(400);
    expect(fitted.x + fitted.width).toBeGreaterThan(520);
    expect(fitted.y).toBeLessThan(260);
    expect(fitted.y + fitted.height).toBeGreaterThan(340);
  });

  it("never allows a viewport outside the map", () => {
    expect(clampMapView(
      { x: -100, y: 500, width: 500, height: 300 },
      bounds
    )).toEqual({ x: 0, y: 340, width: 500, height: 300 });
  });
});
