const assetCache = new Map();

export function loadImage(src) {
  const image = new Image();
  return new Promise((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The image could not be opened.'));
    image.src = src;
  });
}

function loadAsset(path, loader) {
  if (!assetCache.has(path)) {
    assetCache.set(path, loader().catch(error => {
      assetCache.delete(path);
      throw error;
    }));
  }
  return assetCache.get(path);
}

export function loadFrame(config) {
  return loadAsset(config.asset, () => loadImage(config.asset));
}

async function loadNameFont(config, name) {
  if (config.asset) {
    await loadAsset(config.asset, async () => {
      const face = new FontFace(config.family, 'url(' + JSON.stringify(config.asset) + ')', { weight: String(config.weight) });
      document.fonts.add(await face.load());
    });
  }
  await document.fonts?.load(font(config, config.maxSize), name);
}

export function canvasToPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob?.size) resolve(blob);
      else reject(new Error('The PNG could not be created. Please try again.'));
    }, 'image/png');
  });
}

const offsets = { left: 0, top: 0, start: 0, center: 0.5, right: 1, bottom: 1, end: 1 };

export function contain(width, height, area) {
  const scale = Math.min(area.width / width, area.height / height);
  const fittedWidth = width * scale;
  const fittedHeight = height * scale;
  return {
    x: area.x + (area.width - fittedWidth) * (offsets[area.alignX] ?? 0.5),
    y: area.y + (area.height - fittedHeight) * (offsets[area.alignY] ?? 0.5),
    width: fittedWidth,
    height: fittedHeight,
  };
}

function font(config, size) {
  const family = config.asset ? JSON.stringify(config.family) : config.family;
  return [config.weight, size + 'px', family].join(' ');
}

function textMetrics(context, text, size) {
  const metrics = context.measureText(text);
  const left = Math.max(0, metrics.actualBoundingBoxLeft ?? 0);
  return {
    left,
    width: left + Math.max(metrics.width, metrics.actualBoundingBoxRight ?? 0),
    ascent: Math.max(0, metrics.actualBoundingBoxAscent ?? size),
    descent: Math.max(0, metrics.actualBoundingBoxDescent ?? 0),
  };
}

function wrapName(context, text, size, width) {
  const lines = [];
  const segmenter = typeof Intl.Segmenter === 'function' && new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let line = '';
  for (const word of text.split(' ')) {
    const joined = line ? line + ' ' + word : word;
    if (textMetrics(context, joined, size).width <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    const letters = segmenter ? Array.from(segmenter.segment(word), part => part.segment) : Array.from(word);
    for (const letter of letters) {
      if (line && textMetrics(context, line + letter, size).width > width) {
        lines.push(line);
        line = '';
      }
      line += letter;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export function fitName(context, name, area) {
  const minimum = Math.ceil(area.minSize);
  for (let size = Math.floor(area.maxSize); size >= minimum; size -= 1) {
    context.font = font(area, size);
    const metrics = textMetrics(context, name, size);
    if (metrics.width <= area.width && metrics.ascent + metrics.descent <= area.height) {
      return { size, height: metrics.ascent + metrics.descent, gap: 0, lines: [{ text: name, ...metrics }] };
    }
  }

  const size = minimum;
  context.font = font(area, size);
  const gap = Math.ceil(size * 0.2);
  const lines = wrapName(context, name, size, area.width).map(text => ({ text, ...textMetrics(context, text, size) }));
  const height = lines.reduce((sum, line) => sum + line.ascent + line.descent, gap * (lines.length - 1));
  if (!lines.length || height > area.height || lines.some(line => line.width > area.width)) {
    throw new Error('This name does not fit in the frame. Go back and enter a shorter name.');
  }
  return { size, height, gap, lines };
}

function drawName(context, name, area) {
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  const firstLetter = name.match(/\p{L}/u)?.[0] ?? '';
  context.direction = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(firstLetter) ? 'rtl' : 'ltr';
  const { height, gap, lines } = fitName(context, name, area);
  const align = { left: 0, center: 0.5, right: 1, start: context.direction === 'rtl' ? 1 : 0, end: context.direction === 'rtl' ? 0 : 1 };
  let top = area.y + (area.height - height) / 2;
  context.fillStyle = area.color;
  for (const line of lines) {
    const x = area.x + (area.width - line.width) * (align[area.align] ?? 0.5) + line.left;
    context.fillText(line.text, x, top + line.ascent);
    top += line.ascent + line.descent + gap;
  }
}

export async function composePhoto(source, name, config, limits) {
  const [frame, photo] = await Promise.all([loadFrame(config), loadImage(source), loadNameFont(config.name, name)]);
  const width = config.width ?? (config.height ? Math.round(config.height * frame.naturalWidth / frame.naturalHeight) : frame.naturalWidth);
  const height = config.height ?? Math.round(width * frame.naturalHeight / frame.naturalWidth);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      Math.max(width, height) > limits.canvasEdge || width * height > limits.canvasPixels ||
      Math.abs(width - height * frame.naturalWidth / frame.naturalHeight) > 1) {
    throw new Error('The event frame dimensions are unsupported.');
  }

  const fits = area => area.x >= 0 && area.y >= 0 && area.width > 0 && area.height > 0 && area.x + area.width <= width && area.y + area.height <= height;
  const { photo: area, name: label } = config;
  const overlap = area.x < label.x + label.width && label.x < area.x + area.width
    && area.y < label.y + label.height && label.y < area.y + area.height;
  if (overlap || !fits(area) || !fits(label) || !['underlay', 'overlay'].includes(config.mode)) {
    throw new Error('The event frame layout needs to be configured.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot create the event photo.');
    context.imageSmoothingQuality = 'high';
    if (config.mode === 'underlay') context.drawImage(frame, 0, 0, width, height);
    const area = config.photo;
    if (area.background) {
      context.fillStyle = area.background;
      context.fillRect(area.x, area.y, area.width, area.height);
    }
    const target = contain(photo.naturalWidth, photo.naturalHeight, area);
    context.drawImage(photo, target.x, target.y, target.width, target.height);
    if (config.mode === 'overlay') context.drawImage(frame, 0, 0, width, height);
    drawName(context, name, config.name);
    return await canvasToPng(canvas);
  } finally {
    canvas.width = canvas.height = 0;
  }
}
