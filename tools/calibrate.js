import { validQuad, distance } from '../src/perspective.js';

const byId = id => document.getElementById(id);
const canvas = byId('preview'), ctx = canvas.getContext('2d');
const region = byId('region');
const colors = { strip: '#3b8aff', secondary: '#b97400', boundary: '#7344ce', printed: '#18a84f', exclude: '#e74339' };
let photo, drag;
let strip = [], secondary = [], boundary = [], printed = [], exclude = [], draft = [];

function nameRegion() {
  return { strip, secondary, boundary }[region.value] ?? null;
}

function render() {
  if (!photo) return;
  ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
  const groups = [['strip', [strip]], ['secondary', [secondary]], ['boundary', [boundary]],
    ['printed', printed], ['exclude', exclude], [region.value, [draft]]];
  for (const [type, polygons] of groups) {
    ctx.strokeStyle = ctx.fillStyle = colors[type];
    ctx.lineWidth = 2;
    for (const polygon of polygons) {
      if (!polygon.length) continue;
      ctx.beginPath();
      for (const p of polygon) ctx.lineTo(p.x * canvas.width, p.y * canvas.height);
      if (polygon.length >= 3) ctx.closePath();
      ctx.stroke();
      for (const p of polygon) {
        ctx.beginPath();
        ctx.arc(p.x * canvas.width, p.y * canvas.height, 5, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  }
  byId('add').disabled = Boolean(nameRegion()) || draft.length < 3;
  const validRegion = points => validQuad(points.map(({ x, y }) => ({
    x: x * photo.naturalWidth, y: y * photo.naturalHeight,
  })), photo.naturalWidth, photo.naturalHeight);
  const ready = validRegion(strip) && validRegion(secondary) && (!boundary.length || validRegion(boundary)) &&
    printed.length && exclude.length && !draft.length;
  byId('export').disabled = !ready;
  byId('status').textContent = 'Primary corners ' + strip.length + '/4 · Secondary corners ' + secondary.length +
    '/4 · Boundary corners ' + boundary.length + '/4 · Printed polygons ' + printed.length + ' · Exclusion polygons ' + exclude.length;
}

function reset() {
  strip = []; secondary = []; boundary = []; printed = []; exclude = []; draft = [];
  drag = null;
  render();
}

byId('reference').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    photo = image;
    const scale = Math.min(1, 1400 / Math.max(photo.naturalWidth, photo.naturalHeight));
    canvas.width = Math.round(photo.naturalWidth * scale);
    canvas.height = Math.round(photo.naturalHeight * scale);
    reset();
  } catch {
    byId('status').textContent = 'Choose a readable physical frame photograph.';
  } finally {
    URL.revokeObjectURL(url);
  }
});

function position(event) {
  const box = canvas.getBoundingClientRect();
  const bound = value => Math.max(0, Math.min(1, value));
  return { x: bound((event.clientX - box.left) / box.width), y: bound((event.clientY - box.top) / box.height) };
}

canvas.addEventListener('pointerdown', event => {
  if (!photo || drag) return;
  const point = position(event);
  const selected = nameRegion();
  const points = selected ?? draft;
  const committed = region.value === 'printed' ? printed : region.value === 'exclude' ? exclude : [];
  const box = canvas.getBoundingClientRect();
  const screen = ({ x, y }) => ({ x: x * box.width, y: y * box.height });
  const nearest = [...points, ...committed.flat()].map(p => ({ p, gap: distance(screen(p), screen(point)) }))
    .sort((a, b) => a.gap - b.gap)[0];
  if (nearest?.gap <= 11) drag = nearest.p;
  else if (!selected || points.length < 4) {
    drag = point;
    points.push(point);
  }
  if (drag) canvas.setPointerCapture(event.pointerId);
  render();
});
canvas.addEventListener('pointermove', event => {
  if (!drag) return;
  Object.assign(drag, position(event));
  render();
});
canvas.addEventListener('lostpointercapture', () => { drag = null; });
region.addEventListener('change', () => { draft = []; render(); });
byId('undo').addEventListener('click', () => {
  const selected = nameRegion();
  if (selected) selected.pop();
  else if (draft.length) draft.pop();
  else (region.value === 'printed' ? printed : exclude).pop();
  render();
});
byId('reset').addEventListener('click', reset);
byId('add').addEventListener('click', () => {
  (region.value === 'printed' ? printed : exclude).push(draft);
  draft = [];
  render();
});
byId('export').addEventListener('click', () => {
  const config = {
    file: '/references/frame.jpg', width: photo.naturalWidth, height: photo.naturalHeight,
    strip, secondaryStrip: secondary, printed, exclude,
  };
  if (boundary.length) config.secondaryBoundary = boundary;
  const blob = new Blob([JSON.stringify(config, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'frame-calibration.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
