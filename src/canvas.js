import { limits } from './config.js';
import coverage from './google-sans-coverage.json';
import { inverse, project, quadSize, rectangleToQuad, validQuad } from './perspective.js';

const fontFamily = 'Google Sans';
const fontWeight = 700;
export const nameLayout = { paddingX: 0.085, paddingY: 0.23, minimumHeight: 9, color: [32, 33, 36] };
let fontPromise;

export function loadImage(src) {
  const image = new Image();
  return new Promise((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The image could not be opened.'));
    image.src = src;
  });
}

export function canvasToPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob?.size) resolve(blob);
      else reject(new Error('This device could not create the full-resolution PNG.'));
    }, 'image/png');
  });
}

export async function loadNameFont(name) {
  const unsupported = Array.from(name).find(character => {
    const point = character.codePointAt(0);
    return point !== 0x200c && point !== 0x200d && !coverage.some(([start, end]) => point >= start && point <= end);
  });
  if (unsupported) throw new Error('Google Sans does not support “' + unsupported + '”. Enter an alternate spelling to personalize the photo.');
  fontPromise ??= Promise.resolve().then(async () => {
    const face = new FontFace(fontFamily, 'url("/fonts/google-sans.woff2") format("woff2")', { weight: '400 700' });
    document.fonts.add(await face.load());
    return face;
  }).catch(() => {
    fontPromise = null;
    throw new Error('Google Sans could not load. Check your connection and try again.');
  });
  let timeout;
  try {
    const face = await Promise.race([fontPromise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Google Sans is still loading. Check your connection and try again.')), 8000);
    })]);
    const loaded = await document.fonts.load(fontWeight + ' 24px "' + fontFamily + '"', name);
    if (face.status !== 'loaded' || !loaded.includes(face)) throw new Error('Google Sans could not be verified.');
  } finally {
    clearTimeout(timeout);
  }
}

function fitName(context, name, width, height, minSize) {
  let low = minSize;
  let high = Math.ceil(height * 1.75);
  let result;
  while (low <= high) {
    const size = Math.floor((low + high) / 2);
    const font = fontWeight + ' ' + size + 'px "' + fontFamily + '"';
    context.font = font;
    const metrics = context.measureText(name);
    const left = metrics.actualBoundingBoxLeft;
    const inkWidth = left + metrics.actualBoundingBoxRight;
    const inkHeight = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
    if (inkWidth > 0 && inkHeight > 0 && inkWidth <= width && inkHeight <= height) {
      result = { font, inkWidth, inkHeight, left, ascent: metrics.actualBoundingBoxAscent };
      low = size + 1;
    } else {
      high = size - 1;
    }
  }
  if (!result) throw new Error('This name will not fit legibly. Edit the name or retake the photo closer to the frame.');
  return result;
}

function makeNameLayer(name, size, ratio, layout) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 2400 / Math.max(size.width, size.height, size.width / ratio));
  canvas.width = Math.max(16, Math.round(size.width * scale));
  canvas.height = Math.min(2400, Math.max(12, Math.round(canvas.width / ratio)));
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const width = canvas.width * (1 - 2 * layout.paddingX);
    const height = canvas.height * (1 - 2 * layout.paddingY);
    context.textBaseline = 'alphabetic';
    context.textAlign = 'center';
    context.direction = 'ltr';
    // Canvas direction controls neutral punctuation and the base level for mixed-script names.
    const bidi = name.match(/\p{L}/u)?.[0] ?? '';
    if (/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(bidi)) context.direction = 'rtl';
    const minSize = Math.max(8, Math.ceil(layout.minimumHeight * canvas.height / size.height));
    const metrics = fitName(context, name, width, height, minSize);
    context.font = metrics.font;
    context.fillStyle = 'rgb(' + layout.color.join(',') + ')';
    const centerX = (canvas.width - metrics.inkWidth) / 2 + metrics.left;
    const baseline = (canvas.height - metrics.inkHeight) / 2 + metrics.ascent;
    context.fillText(name, centerX, baseline);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function compositeLayer(context, bounds, transform, layer, color) {
  const { width, height, data } = layer;
  const [a, b, c, d, e, f, g, h, i] = inverse(transform);
  const alpha = (x, y) => x < 0 || x >= width || y < 0 || y >= height ? 0 : data[(y * width + x) * 4 + 3];
  const tile = document.createElement('canvas');
  tile.width = bounds.right - bounds.left;
  tile.height = Math.min(96, bounds.bottom - bounds.top);
  if (!tile.width || !tile.height) return;
  try {
    const pixels = tile.getContext('2d');
    const band = pixels.createImageData(tile.width, tile.height);
    for (let top = bounds.top; top < bounds.bottom; top += tile.height) {
      const rows = Math.min(tile.height, bounds.bottom - top);
      band.data.fill(0);
      for (let row = 0; row < rows; row++) {
        const y = top + row + 0.5;
        for (let col = 0; col < tile.width; col++) {
          const x = bounds.left + col + 0.5;
          const w = g * x + h * y + i;
          const u = (a * x + b * y + c) / w * width - 0.5;
          const v = (d * x + e * y + f) / w * height - 0.5;
          if (u < -0.5 || v < -0.5 || u >= width - 0.5 || v >= height - 0.5) continue;
          const ix = Math.floor(u), iy = Math.floor(v);
          const dx = u - ix, dy = v - iy;
          // Interpolate only alpha. Ink stays charcoal, including at antialiased edges.
          const opacity = (alpha(ix, iy) * (1 - dx) + alpha(ix + 1, iy) * dx) * (1 - dy)
            + (alpha(ix, iy + 1) * (1 - dx) + alpha(ix + 1, iy + 1) * dx) * dy;
          if (opacity < 0.5) continue;
          const offset = (row * tile.width + col) * 4;
          band.data[offset] = color[0];
          band.data[offset + 1] = color[1];
          band.data[offset + 2] = color[2];
          band.data[offset + 3] = opacity;
        }
      }
      pixels.putImageData(band, 0, 0);
      context.drawImage(tile, bounds.left, top);
    }
  } finally {
    tile.width = tile.height = 0;
  }
}

export function drawProjectedName(context, name, points, imageSize, view, ratio, layout = nameLayout) {
  if (!validQuad(points, imageSize.width, imageSize.height)) {
    throw new Error('The detected name area is invalid. Retake the photo with the full frame visible.');
  }
  const size = quadSize(points);
  const renderedPoints = points.map(({ x, y }) => ({ x: x * view.scaleX + view.x, y: y * view.scaleY + view.y }));
  const transform = rectangleToQuad(renderedPoints);
  const left = layout.paddingX / 2, top = layout.paddingY / 2;
  const corners = [{ x: left, y: top }, { x: 1 - left, y: top }, { x: 1 - left, y: 1 - top }, { x: left, y: 1 - top }]
    .map(point => project(transform, point));
  const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
  const bounds = {
    left: Math.max(0, Math.floor(Math.min(...xs))), right: Math.min(context.canvas.width, Math.ceil(Math.max(...xs))),
    top: Math.max(0, Math.floor(Math.min(...ys))), bottom: Math.min(context.canvas.height, Math.ceil(Math.max(...ys))),
  };
  if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) return;
  const layer = makeNameLayer(name, size, ratio ?? size.width / size.height, layout);
  compositeLayer(context, bounds, transform, layer, layout.color);
}

export async function composePhoto(image, name, points, ratio) {
  const width = image.naturalWidth, height = image.naturalHeight;
  if (!width || !height || Math.max(width, height) > limits.canvasEdge || width * height > limits.canvasPixels) {
    throw new Error('This photo is too large for full-resolution export. Retake it or save the original.');
  }
  await loadNameFont(name);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This device could not allocate a full-resolution photo.');
    context.drawImage(image, 0, 0);
    drawProjectedName(context, name, points, { width, height }, { x: 0, y: 0, scaleX: 1, scaleY: 1 }, ratio);
    return await canvasToPng(canvas);
  } finally {
    canvas.width = canvas.height = 0;
  }
}
