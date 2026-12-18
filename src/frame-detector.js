import { loadImage } from './canvas.js';
import { confidence, referenceSettings } from './reference-config.js';
import { quadSize, validQuad } from './perspective.js';

let worker;

function workingPixels(image, maxEdge) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function detectFrame(image, signal) {
  if (!referenceSettings) return { reason: 'The physical frame reference is unavailable. Select the strip corners to continue.' };
  let timer;
  let cancel;
  let activeWorker;
  let finished = false;
  const unavailable = 'Automatic detection is unavailable. Select the strip corners to continue.';
  try {
    return await Promise.race([new Promise(resolve => {
      timer = setTimeout(() => resolve({ reason: 'Detection took too long. Select the strip corners to continue.' }), 10000);
      cancel = () => resolve({});
      signal.addEventListener('abort', cancel, { once: true });
    }), (async () => {
      let reference;
      if (!worker) {
        const { file, width, height, strip } = referenceSettings;
        const template = await loadImage(file);
        if (template.naturalWidth !== width || template.naturalHeight !== height ||
            !validQuad(strip.map(p => ({ x: p.x * width, y: p.y * height })), width, height)) {
          throw new Error('The reference does not match its calibration.');
        }
        signal.throwIfAborted();
        if (!timer) return {};
        reference = workingPixels(template, confidence.referenceEdge);
        worker = new Worker(new URL('./vision-worker.js', import.meta.url), { type: 'module' });
      }
      activeWorker = worker;
      const sample = workingPixels(image, confidence.captureEdge);
      const result = await new Promise((resolve, reject) => {
        activeWorker.onmessage = ({ data }) => {
          if (data.error) reject(new Error(data.error));
          else { finished = true; resolve(data); }
        };
        activeWorker.onerror = reject;
        const transfer = [sample.data.buffer];
        if (reference) transfer.push(reference.data.buffer);
        activeWorker.postMessage({ sample, reference, config: referenceSettings }, transfer);
      });
      if (!result.points) return {};
      const width = image.naturalWidth, height = image.naturalHeight;
      const points = result.points.map(({ x, y }) => ({ x: x * width / sample.width, y: y * height / sample.height }));
      const strip = referenceSettings.strip.map(({ x, y }) => ({ x: x * referenceSettings.width, y: y * referenceSettings.height }));
      const stripSize = quadSize(strip);
      return validQuad(points, width, height) ? { points, ratio: stripSize.width / stripSize.height } : {};
    })()]);
  } catch {
    return { reason: unavailable };
  } finally {
    clearTimeout(timer);
    timer = null;
    signal.removeEventListener('abort', cancel);
    // Successful or low-confidence runs leave cached reference descriptors in the worker.
    if (activeWorker && worker === activeWorker) {
      activeWorker.onmessage = activeWorker.onerror = null;
      if (!finished) releaseVision();
    }
  }
}

export function releaseVision() {
  worker?.terminate();
  worker = null;
}
