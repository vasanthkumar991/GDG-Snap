import cv from '@techstark/opencv-js';
import { distance, project, rectangleToQuad, validQuad } from './perspective.js';

let runtime;
let templates;

function openCv() {
  runtime ??= new Promise((resolve, reject) => {
    if (!cv) return reject(new Error('OpenCV.js did not initialize.'));
    const ready = () => resolve({ cv });
    if (cv instanceof Promise) cv.then(value => resolve({ cv: value }), reject);
    else if (cv.Mat) ready();
    else cv.onRuntimeInitialized = ready;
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
        for (const polygon of [...config.exclude, config.strip]) fill(cv, mask, polygon, 0);
        // Keep ORB patches away from the silhouette, opening, and other exclusion boundaries.
        const kernel = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(21, 21)));
        cv.erode(mask, mask, kernel);
        const frame = features(cv, resized, mask, 3200);
        const strip = config.strip.map(({ x, y }) => ({ x: x * resized.cols, y: y * resized.rows }));
        result.push({ ...frame, strip });
      }
    });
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

function supportedByInliers(inliers, strip, settings) {
  const xs = strip.map(p => p.x), ys = strip.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const width = right - left, height = bottom - top;
  const x = inliers.map(p => p.x), y = inliers.map(p => p.y);
  const local = inliers.filter(p => p.x >= left - width * 0.42 && p.x <= right + width * 0.42 &&
    p.y >= top - height * 2.8 && p.y <= bottom + height * 2.8);
  return Math.max(...x) - Math.min(...x) >= width * 0.55 &&
    Math.max(...y) - Math.min(...y) >= height * 1.9 &&
    Math.min(...x) <= left + width * 0.28 && Math.max(...x) >= right - width * 0.28 &&
    Math.min(...y) < bottom && Math.max(...y) > top && local.length >= settings.minLocalInliers;
}

function blankStrip(sample, points, settings) {
  const transform = rectangleToQuad(points);
  const cells = [];
  for (let row = 0; row < 5; row++) {
    for (let column = 0; column < 16; column++) {
      const { x, y } = project(transform, { x: 0.06 + column * 0.88 / 15, y: 0.17 + row * 0.66 / 4 });
      const index = (Math.round(y) * sample.width + Math.round(x)) * 4;
      const [r, g, b, a] = sample.data.subarray(index, index + 4);
      if (a !== 255) return false;
      cells.push({ light: 0.2126 * r + 0.7152 * g + 0.0722 * b, chroma: Math.max(r, g, b) - Math.min(r, g, b) });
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
        !(Math.sqrt(error / inliers.length) <= settings.maxRms) ||
        !supportedByInliers(inliers, reference.strip, settings)) return null;
    const denominators = reference.strip.map(({ x, y }) => matrix[6] * x + matrix[7] * y + matrix[8]);
    if (denominators.some(value => value * denominators[0] <= 0) ||
        Math.max(...denominators.map(Math.abs)) > Math.min(...denominators.map(Math.abs)) * settings.maxSideRatio) return null;
    const points = reference.strip.map(point => project(matrix, point));
    if (!validQuad(points, sample.width - 1, sample.height - 1, settings.minStripWidth, settings.minStripHeight)) return null;
    const edges = points.map((point, i) => distance(point, points[(i + 1) % 4]));
    const sideRatio = Math.max(edges[0] / edges[2], edges[2] / edges[0], edges[1] / edges[3], edges[3] / edges[1]);
    const widthRatio = (edges[0] + edges[2]) / (edges[1] + edges[3]);
    const [a, b, c, d] = reference.strip;
    const referenceRatio = (distance(a, b) + distance(c, d)) / (distance(b, c) + distance(d, a));
    return sideRatio <= settings.maxSideRatio && Math.max(widthRatio / referenceRatio, referenceRatio / widthRatio) <= 2.5
      && blankStrip(sample, points, settings) ? points : null;
  });
}

self.onmessage = async ({ data: { sample, reference, config } }) => {
  try {
    const { cv } = await openCv();
    templates ??= prepareReference(cv, reference, config);
    const points = withMats(keep => {
      const rgba = keep(cv.matFromImageData(sample));
      const gray = keep(new cv.Mat());
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
      const scene = features(cv, gray, keep(new cv.Mat()), 3600);
      keep(scene.descriptors);
      for (const template of templates) {
        const result = estimate(cv, template, scene, sample, config.confidence);
        if (result) return result;
      }
      return null;
    });
    self.postMessage({ points });
  } catch (error) {
    self.postMessage({ error: error.message ?? 'OpenCV could not process this photograph.' });
  }
};
