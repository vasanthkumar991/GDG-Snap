import { validQuad } from './perspective.js';

export const referencePath = '/references/frame.jpg';
export const calibrationPath = '/references/frame-calibration.json';

export const confidence = {
  referenceEdge: 1152, captureEdge: 1440,
  ratio: 0.78, maxHamming: 62, minMatches: 22, minInliers: 17, minInlierRatio: 0.43,
  ransacPixels: 3.2, maxRms: 2.45, minLocalInliers: 7, minSecondaryLocalInliers: 6,
  minStripWidth: 55, minStripHeight: 12, maxSideRatio: 3,
  minLightness: 72, minLightRatio: 0.70, minBlankCells: 0.91, minBoundaryContrast: 20,
};

export function validateCalibration(config, width, height) {
  const polygon = points => Array.isArray(points) && points.length >= 3 &&
    points.every(p => p && Number.isFinite(p.x) && p.x >= 0 && p.x <= 1 &&
      Number.isFinite(p.y) && p.y >= 0 && p.y <= 1);
  const polygons = list => Array.isArray(list) && list.length > 0 && list.every(polygon);
  const quad = points => polygon(points) && validQuad(
    points.map(({ x, y }) => ({ x: x * width, y: y * height })), width, height,
  );
  return config?.file === referencePath && config.width === width && config.height === height &&
    quad(config.strip) && quad(config.secondaryStrip) &&
    (!config.secondaryBoundary || quad(config.secondaryBoundary)) &&
    polygons(config.printed) && polygons(config.exclude);
}
