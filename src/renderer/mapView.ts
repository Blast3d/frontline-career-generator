export interface MapView {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MapPoint {
  x: number;
  y: number;
}

export function clampMapView(view: MapView, bounds: MapView): MapView {
  const width = Math.min(bounds.width, Math.max(1, view.width));
  const height = Math.min(bounds.height, Math.max(1, view.height));
  return {
    x: Math.min(bounds.x + bounds.width - width, Math.max(bounds.x, view.x)),
    y: Math.min(bounds.y + bounds.height - height, Math.max(bounds.y, view.y)),
    width,
    height
  };
}

export function zoomMapViewAt(
  view: MapView,
  anchor: MapPoint,
  factor: number,
  bounds: MapView,
  maxZoom = 8
): MapView {
  const nextWidth = Math.min(bounds.width, Math.max(bounds.width / maxZoom, view.width * factor));
  const nextHeight = Math.min(bounds.height, Math.max(bounds.height / maxZoom, view.height * factor));
  const widthRatio = nextWidth / view.width;
  const heightRatio = nextHeight / view.height;
  return clampMapView({
    x: anchor.x - (anchor.x - view.x) * widthRatio,
    y: anchor.y - (anchor.y - view.y) * heightRatio,
    width: nextWidth,
    height: nextHeight
  }, bounds);
}

export function fitMapView(
  points: MapPoint[],
  bounds: MapView,
  paddingRatio = 0.14,
  minimumWidthRatio = 0.18
): MapView {
  if (!points.length) return { ...bounds };
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxY = Math.max(...points.map((point) => point.y));
  const aspect = bounds.width / bounds.height;
  let width = Math.max(bounds.width * minimumWidthRatio, (maxX - minX) * (1 + paddingRatio * 2));
  let height = Math.max(bounds.height * minimumWidthRatio, (maxY - minY) * (1 + paddingRatio * 2));
  if (width / height < aspect) width = height * aspect;
  else height = width / aspect;
  return clampMapView({
    x: (minX + maxX) / 2 - width / 2,
    y: (minY + maxY) / 2 - height / 2,
    width,
    height
  }, bounds);
}
