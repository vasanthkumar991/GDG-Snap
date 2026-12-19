import { loadImage } from './canvas.js';
import { calibrationPath, confidence, referencePath, validateCalibration } from './reference-config.js';
import { quadSize, validQuad } from './perspective.js';

let session;
let requestId = 0;

class VisionError extends Error {
  constructor(message, retry = false) {
    super(message);
    this.retry = retry;
  }
}

function workingPixels(image, maxEdge) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new VisionError('This device could not prepare the image for frame detection.', true);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function loadReference(signal) {
  let response;
  try {
    response = await fetch(referencePath, { signal });
  } catch {
    throw new VisionError('The physical frame reference could not be downloaded.', true);
  }
  if (!response.ok) {
    throw new VisionError('The physical frame reference returned HTTP ' + response.status + '.', response.status >= 500);
  }
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mime !== 'image/jpeg') throw new VisionError('The physical frame reference must be served as image/jpeg.');
  const blob = await response.blob().catch(() => {
    throw new VisionError('The physical frame reference download was interrupted.', true);
  });
  if (!blob.size) throw new VisionError('The physical frame reference JPEG is empty. Ask the event organizer for help.');
  const signature = new Uint8Array(await blob.slice(0, 3).arrayBuffer());
  if (signature[0] !== 0xff || signature[1] !== 0xd8 || signature[2] !== 0xff) {
    throw new VisionError('The physical frame reference is an unreadable JPEG.');
  }
  const url = URL.createObjectURL(blob);
  try {
    let image;
    try {
      image = await loadImage(url);
      await image.decode();
    } catch {
      throw new VisionError('The physical frame reference is an unreadable JPEG.');
    }
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width < 128 || height < 128) throw new VisionError('The physical frame reference dimensions are too small.');
    let calibration;
    try {
      const response = await fetch(calibrationPath, { signal });
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error();
      calibration = await response.json();
    } catch {
      throw new VisionError('The physical frame calibration could not be loaded. Ask the event organizer for help.');
    }
    if (!validateCalibration(calibration, width, height)) {
      throw new VisionError('The physical frame reference does not match its calibration. Ask the event organizer for help.');
    }
    return { reference: workingPixels(image, confidence.referenceEdge), calibration };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function request(active, type, payload, transfer, signal, timeout) {
  const id = ++requestId;
  const worker = active.worker;
  return new Promise((resolve, reject) => {
    function finish(done, value) {
      clearTimeout(timer);
      worker.removeEventListener('message', received);
      worker.removeEventListener('error', failed);
      signal.removeEventListener('abort', aborted);
      done(value);
    }
    function received({ data }) {
      if (data.id !== id) return;
      if (data.error) finish(reject, new VisionError(data.error, data.retry));
      else finish(resolve, data);
    }
    function failed(event) {
      event?.preventDefault();
      active.failed = true;
      finish(reject, new VisionError('The frame detection worker could not run on this device.', true));
    }
    function aborted() {
      finish(reject, signal.reason);
    }
    const timer = setTimeout(() => {
      active.failed = true;
      const stage = type === 'initialize' ? 'Starting computer vision' : 'Frame detection';
      finish(reject, new VisionError(stage + ' took too long. Try again.', true));
    }, timeout);
    if (signal.aborted) return aborted();
    worker.addEventListener('message', received);
    worker.addEventListener('error', failed);
    signal.addEventListener('abort', aborted, { once: true });
    try {
      worker.postMessage({ id, type, ...payload }, transfer);
    } catch {
      failed();
    }
  });
}

function getSession() {
  if (session) return session;
  const active = { controller: new AbortController() };
  session = active;
  active.ready = (async () => {
    const { signal } = active.controller;
    const timer = setTimeout(() => active.controller.abort(), 15000);
    let assets;
    try {
      assets = await loadReference(signal);
    } catch (error) {
      if (signal.aborted) throw new VisionError('Loading the physical frame reference took too long. Try again.', true);
      throw error;
    } finally {
      clearTimeout(timer);
    }
    const { reference, calibration } = assets;
    if (signal.aborted) throw signal.reason;
    try {
      active.worker = new Worker(new URL('./vision-worker.js', import.meta.url), { type: 'module' });
    } catch {
      throw new VisionError('This browser could not start the frame detection worker.', true);
    }
    await request(active, 'initialize', { reference, config: { ...calibration, confidence } },
      [reference.data.buffer], signal, 20000);
    return calibration;
  })().catch(error => {
    if (session === active) releaseVision();
    throw error;
  });
  return active;
}

export async function detectFrame(image, signal) {
  let active;
  try {
    if (signal.aborted) return {};
    active = getSession();
    const calibration = await active.ready;
    if (signal.aborted) return {};
    const sample = workingPixels(image, confidence.captureEdge);
    const { points, region } = await request(active, 'detect', { sample }, [sample.data.buffer], signal, 12000);
    if (!points) return {};
    const width = image.naturalWidth, height = image.naturalHeight;
    const full = points.map(({ x, y }) => ({ x: x * width / sample.width, y: y * height / sample.height }));
    const strip = region === 'secondary' ? calibration.secondaryStrip : calibration.strip;
    const size = quadSize(strip.map(({ x, y }) => ({ x: x * calibration.width, y: y * calibration.height })));
    return validQuad(full, width, height) ? { points: full, ratio: size.width / size.height } : {};
  } catch (error) {
    if (active?.failed && session === active) releaseVision();
    if (signal.aborted) return {};
    return error instanceof VisionError
      ? { reason: error.message, retry: error.retry }
      : { reason: 'An unexpected error interrupted frame detection. Try again.', retry: true };
  }
}

export function releaseVision() {
  session?.controller.abort();
  session?.worker?.terminate();
  session = null;
}
