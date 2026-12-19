import cv from '@techstark/opencv-js';
import { distance, project, rectangleToQuad, validQuad } from './perspective.js';

let runtime;
let templates;
let settings;

const detectionApis = ['Mat', 'ORB', 'BFMatcher', 'KeyPointVector', 'DMatchVectorVector', 'MatVector',
  'cvtColor', 'findHomography', 'resize', 'fillPoly', 'getStructuringElement', 'erode'];

function openCv() {
  runtime ??= new Promise((resolve, reject) => {
    if (!cv) return reject(new Error('OpenCV.js did not initialize.'));
    // The installed build has an Emscripten thenable which resolves to itself.
    // Wrap the module so Promise resolution does not assimilate it again.
    const ready = (module) => {
      const missing = detectionApis.filter(name => typeof module[name] !== 'function');
      if (typeof module.BFMatcher?.prototype.knnMatch !== 'function') missing.push('BFMatcher.knnMatch');
      for (const name of ['NORM_HAMMING', 'RANSAC', 'COLOR_RGBA2GRAY']) {
        if (typeof module[name] !== 'number') missing.push(name);
      }
      if (missing.length) reject(new Error('OpenCV lacks ' + missing.join(', ') + '.'));
      else resolve({ cv: module });
    };
    if (cv.Mat) ready(cv);
    else if (typeof cv.then === 'function') cv.then(ready, reject);
    else cv.onRuntimeInitialized = () => ready(cv);
  });
  return runtime;
}

function withMats(run) {
  const resources = [];
  try {
    return run(value => { resources.push(value); return value; });
  } finally {
    for (const value of resources.reverse()) value.delete();
  }
}

function features(cv, gray, mask, count) {
  return withMats(keep => {
    const orb = keep(new cv.ORB(count, 1.2, 9, 20, 0, 2, cv.ORB_HARRIS_SCORE, 31, 12));
    const keypoints = keep(new cv.KeyPointVector());
    const descriptors = new cv.Mat();
    try {
      orb.detectAndCompute(gray, mask, keypoints, descriptors);
      const points = Array.from({ length: keypoints.size() }, (_, index) => keypoints.get(index).pt);
      return { points, descriptors };
    } catch (error) {
      descriptors.delete();
      throw error;
    }
  });
}

function fill(cv, mask, polygon, value) {
  withMats(keep => {
    const coordinates = polygon.flatMap(({ x, y }) => [
      Math.round(x * (mask.cols - 1)), Math.round(y * (mask.rows - 1)),
    ]);
    const contour = keep(cv.matFromArray(polygon.length, 1, cv.CV_32SC2, coordinates));
    const polygons = keep(new cv.MatVector());
    polygons.push_back(contour);
    cv.fillPoly(mask, polygons, new cv.Scalar(value));
  });
}

function prepareReference(cv, image, config) {
  const result = [];
  const regions = [{ region: 'primary', points: config.strip }];
  if (config.secondaryStrip) {
    regions.push({ region: 'secondary', points: config.secondaryStrip, boundary: config.secondaryBoundary });
  }
  try {
    withMats(keep => {
      const rgba = keep(cv.matFromImageData(image));
      const gray = keep(new cv.Mat());
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
      for (const scale of [1, 0.60]) {
        const resized = keep(new cv.Mat());
        cv.resize(gray, resized, new cv.Size(Math.round(gray.cols * scale), Math.round(gray.rows * scale)), 0, 0, cv.INTER_AREA);
        const mask = keep(cv.Mat.zeros(resized.rows, resized.cols, cv.CV_8UC1));
        for (const polygon of config.printed) fill(cv, mask, polygon, 255);
        for (const polygon of config.exclude) fill(cv, mask, polygon, 0);
        for (const { points } of regions) fill(cv, mask, points, 0);
        // Keep ORB patches away from the silhouette, opening, and other exclusion boundaries.
        const kernel = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(21, 21)));
        cv.erode(mask, mask, kernel);
        const frame = features(cv, resized, mask, 3200);
        if (frame.points.length < config.confidence.minMatches || frame.descriptors.empty()) {
          frame.descriptors.delete();
          continue;
        }
        const toPixels = ({ x, y }) => ({ x: x * resized.cols, y: y * resized.rows });
        const strips = regions.map(({ region, points, boundary }) => ({
          region, points: points.map(toPixels), boundary: boundary?.map(toPixels),
        }));
        result.push({ ...frame, strips });
      }
    });
    if (!result.length) throw new Error('The calibrated artwork has too few usable reference features.');
    return result;
  } catch (error) {
    for (const frame of result) frame.descriptors.delete();
    throw error;
  }
}

function match(cv, reference, scene, settings) {
  return withMats(keep => {
    const matcher = keep(new cv.BFMatcher(cv.NORM_HAMMING, false));
    const candidates = keep(new cv.DMatchVectorVector());
    matcher.knnMatch(reference.descriptors, scene.descriptors, candidates, 2);
    const unique = new Map();
    for (let i = 0; i < candidates.size(); i++) {
      const neighbors = candidates.get(i);
      try {
        if (neighbors.size() < 2) continue;
        const best = neighbors.get(0), second = neighbors.get(1);
        if (best.distance <= settings.maxHamming && best.distance < second.distance * settings.ratio
            && best.distance < (unique.get(best.trainIdx)?.distance ?? Infinity)) {
          unique.set(best.trainIdx, best);
        }
      } finally {
        neighbors.delete();
      }
    }
    return [...unique.values()].map(link => [reference.points[link.queryIdx], scene.points[link.trainIdx]]);
  });
}

function supportedByInliers(inliers, strip, boundary, settings) {
  const xs = strip.map(p => p.x), ys = strip.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const width = right - left, height = bottom - top;
  const x = inliers.map(p => p.x), y = inliers.map(p => p.y);
  const localTop = top - height * (boundary ? 4.2 : 2.8);
  const local = inliers.filter(p => p.x >= left - width * 0.42 && p.x <= right + width * 0.42 &&
    p.y >= localTop && p.y <= bottom + height * 2.8);
  // The printed footer ends above the secondary area. Its visible seam provides the local check.
  const localX = local.map(p => p.x);
  const reachesRegion = boundary
    ? Math.max(...localX) - Math.min(...localX) >= width * 0.42
    : Math.max(...y) > top;
  const requiredLocal = boundary ? settings.minSecondaryLocalInliers : settings.minLocalInliers;
  return Math.max(...x) - Math.min(...x) >= width * 0.55 &&
    Math.max(...y) - Math.min(...y) >= height * 1.9 &&
    Math.min(...x) <= left + width * 0.28 && Math.max(...x) >= right - width * 0.28 &&
    Math.min(...y) < bottom && reachesRegion && local.length >= requiredLocal;
}

function pixelAt(sample, { x, y }) {
  const column = Math.round(x), row = Math.round(y);
  if (column < 0 || column >= sample.width || row < 0 || row >= sample.height) return {};
  const index = (row * sample.width + column) * 4;
  const [r, g, b, alpha] = sample.data.subarray(index, index + 4);
  return { light: 0.2126 * r + 0.7152 * g + 0.0722 * b, chroma: Math.max(r, g, b) - Math.min(r, g, b), alpha };
}

function blankStrip(sample, points, settings) {
  const transform = rectangleToQuad(points);
  const cells = [];
  for (let row = 0; row < 5; row++) {
    for (let column = 0; column < 16; column++) {
      const pixel = pixelAt(sample, project(transform, { x: 0.06 + column * 0.88 / 15, y: 0.17 + row * 0.66 / 4 }));
      if (pixel.alpha !== 255) return false;
      cells.push(pixel);
    }
  }
  const light = cells.map(cell => cell.light).sort((a, b) => a - b);
  const median = light[Math.floor(light.length / 2)];
  if (median < settings.minLightness) return false;
  let longestGap = 0;
  let gap = 0;
  let blank = 0;
  for (let col = 0; col < 16; col++) {
    let count = 0;
    for (let row = 0; row < 5; row++) {
      const cell = cells[row * 16 + col];
      if (cell.light >= median * settings.minLightRatio && cell.chroma <= Math.max(34, cell.light * 0.36)) count++;
    }
    blank += count;
    gap = count <= 2 ? gap + 1 : 0;
    longestGap = Math.max(longestGap, gap);
  }
  return longestGap < 2 && blank >= cells.length * settings.minBlankCells;
}

function matchesSecondaryBoundary(sample, points, settings) {
  if (!validQuad(points, sample.width - 1, sample.height - 1, settings.minStripWidth, 5)) return false;
  const transform = rectangleToQuad(points);
  let visibleColumns = 0;
  for (let i = 0; i < 9; i++) {
    const x = 0.10 + i * 0.10;
    const above = pixelAt(sample, project(transform, { x, y: 0.22 }));
    const below = pixelAt(sample, project(transform, { x, y: 0.85 }));
    if (above.alpha === 255 && below.alpha === 255 && below.light >= settings.minLightness &&
        below.light - above.light >= settings.minBoundaryContrast && above.light <= below.light * 0.72) visibleColumns++;
  }
  return visibleColumns >= 7;
}

function locateRegion(matrix, inliers, { region, points: strip, boundary }, sample, settings) {
  if (!supportedByInliers(inliers, strip, boundary, settings)) return null;
  const denominators = strip.map(({ x, y }) => matrix[6] * x + matrix[7] * y + matrix[8]);
  if (denominators.some(value => value * denominators[0] <= 0) ||
      Math.max(...denominators.map(Math.abs)) > Math.min(...denominators.map(Math.abs)) * settings.maxSideRatio) return null;
  const points = strip.map(point => project(matrix, point));
  if (!validQuad(points, sample.width - 1, sample.height - 1, settings.minStripWidth, settings.minStripHeight)) return null;
  const edges = points.map((point, i) => distance(point, points[(i + 1) % 4]));
  const sideRatio = Math.max(edges[0] / edges[2], edges[2] / edges[0], edges[1] / edges[3], edges[3] / edges[1]);
  const widthRatio = (edges[0] + edges[2]) / (edges[1] + edges[3]);
  const [a, b, c, d] = strip;
  const referenceRatio = (distance(a, b) + distance(c, d)) / (distance(b, c) + distance(d, a));
  if (sideRatio > settings.maxSideRatio || Math.max(widthRatio / referenceRatio, referenceRatio / widthRatio) > 2.5 ||
      !blankStrip(sample, points, settings)) return null;
  if (boundary && !matchesSecondaryBoundary(sample, boundary.map(point => project(matrix, point)), settings)) return null;
  return { points, region };
}

function estimate(cv, reference, scene, sample, settings) {
  if (reference.points.length < 2 || scene.points.length < 2) return null;
  const pairs = match(cv, reference, scene, settings);
  if (pairs.length < settings.minMatches) return null;
  return withMats(keep => {
    const coordinates = index => pairs.flatMap(pair => [pair[index].x, pair[index].y]);
    const source = keep(cv.matFromArray(pairs.length, 1, cv.CV_32FC2, coordinates(0)));
    const target = keep(cv.matFromArray(pairs.length, 1, cv.CV_32FC2, coordinates(1)));
    const mask = keep(new cv.Mat());
    const homography = keep(cv.findHomography(source, target, cv.RANSAC, settings.ransacPixels, mask));
    if (homography.empty()) return null;
    const matrix = homography.data64F;
    const inliers = [];
    let error = 0;
    for (let i = 0; i < pairs.length; i++) {
      if (!mask.data[i]) continue;
      const [a, b] = pairs[i];
      error += distance(project(matrix, a), b) ** 2;
      inliers.push(a);
    }
    if (inliers.length < settings.minInliers || inliers.length / pairs.length < settings.minInlierRatio ||
        !(Math.sqrt(error / inliers.length) <= settings.maxRms)) return null;
    for (const strip of reference.strips) {
      const result = locateRegion(matrix, inliers, strip, sample, settings);
      if (result) return result;
    }
    return null;
  });
}

self.onmessage = async ({ data: { id, type, sample, reference, config } }) => {
  let engine;
  try {
    engine = (await openCv()).cv;
  } catch (error) {
    self.postMessage({ id, error: 'Computer vision could not initialize. ' + error.message, retry: true });
    return;
  }
  if (type === 'initialize') {
    try {
      templates ??= prepareReference(engine, reference, config);
      settings = config.confidence;
      self.postMessage({ id, ready: true });
    } catch (error) {
      self.postMessage({ id, error: 'Could not generate physical frame reference descriptors. ' + error.message });
    }
    return;
  }
  try {
    const cv = engine;
    const result = withMats(keep => {
      const rgba = keep(cv.matFromImageData(sample));
      const gray = keep(new cv.Mat());
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
      const scene = features(cv, gray, keep(new cv.Mat()), 3600);
      keep(scene.descriptors);
      let secondary;
      for (const template of templates) {
        const detected = estimate(cv, template, scene, sample, settings);
        if (detected?.region === 'primary') return detected;
        secondary ??= detected;
      }
      return secondary ?? { points: null };
    });
    self.postMessage({ id, ...result });
  } catch {
    self.postMessage({ id, error: 'Computer vision could not process this photograph. Try again or retake it.', retry: true });
  }
};
