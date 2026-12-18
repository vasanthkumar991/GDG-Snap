import { nameLayout } from './canvas.js';

const files = import.meta.glob('./reference-calibration.json', { eager: true, import: 'default' });
export const calibration = files['./reference-calibration.json'] ?? null;

export const confidence = {
  referenceEdge: 1152, captureEdge: 1440,
  ratio: 0.78, maxHamming: 62, minMatches: 22, minInliers: 17, minInlierRatio: 0.43,
  ransacPixels: 3.2, maxRms: 2.45, minLocalInliers: 7,
  minStripWidth: 55, minStripHeight: 12, maxSideRatio: 3,
  minLightness: 72, minLightRatio: 0.70, minBlankCells: 0.91,
};

export const referenceSettings = calibration ? { ...calibration, confidence, nameLayout } : null;
