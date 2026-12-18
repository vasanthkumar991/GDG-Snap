import { drawProjectedName, loadNameFont } from './canvas.js';
import { distance, validQuad } from './perspective.js';
import { byId, message } from './ui.js';

const labels = ['top left', 'top right', 'bottom right', 'bottom left'];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function createPlacement(onConfirm) {
  const canvas = byId('placement-canvas');
  const context = canvas.getContext('2d');
  const photo = document.createElement('canvas');
  const zoom = byId('placement-zoom');
  const pan = byId('placement-pan');
  const confirm = byId('placement-confirm');
  const status = byId('placement-status');
  const error = byId('placement-error');
  let session, view, drag, animation;

  function close() {
    session = drag = null;
    cancelAnimationFrame(animation);
    animation = 0;
    canvas.width = canvas.height = photo.width = photo.height = 0;
  }

  function open(image, name, points, ratio) {
    close();
    const width = image.naturalWidth, height = image.naturalHeight;
    const scale = Math.min(1, 1600 / Math.max(width, height));
    photo.width = Math.max(1, Math.round(width * scale));
    photo.height = Math.max(1, Math.round(height * scale));
    photo.getContext('2d').drawImage(image, 0, 0, photo.width, photo.height);
    const center = points?.length
      ? { x: points.reduce((sum, p) => sum + p.x, 0) / 4, y: points.reduce((sum, p) => sum + p.y, 0) / 4 }
      : { x: width / 2, y: height / 2 };
    session = { width, height, name, initial: points?.map(point => ({ ...point })) ?? [], points: [], ratio, center, active: 0 };
    reset();
    refreshFont();
  }

  async function refreshFont() {
    const active = session;
    active.fontReady = false;
    try {
      await loadNameFont(active.name);
      if (session === active) active.fontReady = true;
    } catch (failure) {
      if (session === active) active.fontError = failure.message;
    }
    if (session === active) schedule();
  }

  function reset() {
    session.points = session.initial.map(point => ({ ...point }));
    session.focus = { ...session.center };
    session.cursor = { ...session.center };
    session.keyboard = false;
    session.active = 0;
    zoom.value = 1;
    pan.setAttribute('aria-pressed', 'false');
    schedule();
  }

  function schedule() {
    if (!session || animation) return;
    animation = requestAnimationFrame(() => {
      animation = 0;
      render();
    });
  }

  function place(p) {
    return { x: view.x + p.x * view.scaleX, y: view.y + p.y * view.scaleY };
  }

  function render() {
    const { width, height, points } = session;
    const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
    const bounds = canvas.getBoundingClientRect();
    const w = Math.round(bounds.width * pixelRatio), h = Math.round(bounds.height * pixelRatio);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const scale = Math.min(w / width, h / height) * Number(zoom.value);
    const clampOffset = (length, size, focus) => size <= length ? (length - size) / 2 : clamp(length / 2 - focus * scale, length - size, 0);
    view = {
      x: clampOffset(w, width * scale, session.focus.x), y: clampOffset(h, height * scale, session.focus.y),
      scaleX: scale, scaleY: scale,
    };
    context.clearRect(0, 0, w, h);
    context.drawImage(photo, view.x, view.y, width * scale, height * scale);
    const valid = validQuad(points, width, height);
    let problem = session.fontError ?? '';
    if (valid && session.fontReady) {
      try {
        drawProjectedName(context, session.name, points, session, view, session.ratio);
      } catch (failure) {
        problem = failure.message;
      }
    }
    if (points.length) {
      context.beginPath();
      points.forEach((point, index) => {
        const screen = place(point);
        if (index) context.lineTo(screen.x, screen.y);
        else context.moveTo(screen.x, screen.y);
      });
      if (points.length === 4) context.closePath();
      context.lineWidth = 2 * pixelRatio;
      context.strokeStyle = '#1967d2';
      context.stroke();
    }
    const marker = (point, index) => {
      const { x, y } = place(point);
      context.beginPath();
      context.arc(x, y, 11 * pixelRatio, 0, 2 * Math.PI);
      context.fillStyle = index === session.active ? '#1558d6' : '#202124';
      context.fill();
      context.strokeStyle = '#fff';
      context.lineWidth = 2 * pixelRatio;
      context.stroke();
      context.fillStyle = '#fff';
      context.font = '600 ' + 12 * pixelRatio + 'px system-ui';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(String(index + 1), x, y);
    };
    points.forEach(marker);
    if (session.keyboard && points.length < 4) marker(session.cursor, points.length);
    const hint = points.length < 4 ? 'Select the ' + labels[points.length] + ' corner.'
      : valid ? 'Drag a corner to refine the placement.' : 'Move the corners so they surround the strip in order.';
    if (status.textContent !== hint) status.textContent = hint;
    if (error.textContent !== problem) message(error, problem);
    confirm.disabled = !valid || !session.fontReady || Boolean(problem);
    byId('placement-font-retry').hidden = !session.fontError || !/load|verified/.test(session.fontError);
  }

  function position(event) {
    const box = canvas.getBoundingClientRect();
    return { x: (event.clientX - box.left) * canvas.width / box.width, y: (event.clientY - box.top) * canvas.height / box.height };
  }

  function imagePoint(point, bounded = true) {
    const x = (point.x - view.x) / view.scaleX, y = (point.y - view.y) / view.scaleY;
    return bounded ? { x: clamp(x, 0, session.width), y: clamp(y, 0, session.height) } : { x, y };
  }

  canvas.addEventListener('pointerdown', event => {
    if (!session || !view || drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const pointer = position(event);
    const p = imagePoint(pointer, false);
    const panning = pan.getAttribute('aria-pressed') === 'true';
    const radius = 24 * canvas.width / canvas.getBoundingClientRect().width;
    let nearest = radius;
    let corner = -1;
    session.points.forEach((point, index) => {
      const gap = distance(pointer, place(point));
      if (gap < nearest) { nearest = gap; corner = index; }
    });
    if (!panning && corner < 0) {
      if (session.points.length === 4 || p.x < 0 || p.y < 0 || p.x > session.width || p.y > session.height) return;
      corner = session.points.length;
      session.points.push(p);
    }
    const anchor = panning ? imagePoint({ x: canvas.width / 2, y: canvas.height / 2 }) : session.points[corner];
    drag = { id: event.pointerId, panning, corner, start: pointer, anchor, scale: view.scaleX };
    if (!panning) session.active = corner;
    session.keyboard = false;
    canvas.setPointerCapture(event.pointerId);
    schedule();
  });

  canvas.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const pointer = position(event);
    const dx = (pointer.x - drag.start.x) / drag.scale, dy = (pointer.y - drag.start.y) / drag.scale;
    const direction = drag.panning ? -1 : 1;
    const p = { x: clamp(drag.anchor.x + dx * direction, 0, session.width), y: clamp(drag.anchor.y + dy * direction, 0, session.height) };
    if (drag.panning) session.focus = p;
    else session.points[drag.corner] = p;
    schedule();
  });

  canvas.addEventListener('lostpointercapture', () => { drag = null; });
  canvas.addEventListener('keydown', event => {
    if (!session || !view) return;
    const shifts = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (/^[1-4]$/.test(event.key) && session.points.length === 4) {
      session.active = Number(event.key) - 1;
    } else if (event.key === 'Enter' && session.points.length < 4) {
      session.points.push({ ...session.cursor });
    } else if (shifts[event.key]) {
      const point = session.points.length < 4 ? session.cursor : session.points[session.active];
      const [x, y] = shifts[event.key];
      const step = (event.shiftKey ? 12 : 2) / view.scaleX;
      point.x = clamp(point.x + x * step, 0, session.width);
      point.y = clamp(point.y + y * step, 0, session.height);
    } else return;
    event.preventDefault();
    session.keyboard = true;
    schedule();
  });

  zoom.addEventListener('input', () => {
    if (session.points.length === 4 && !session.zoomed) {
      session.focus = {
        x: session.points.reduce((sum, p) => sum + p.x / 4, 0),
        y: session.points.reduce((sum, p) => sum + p.y / 4, 0),
      };
    }
    session.zoomed = Number(zoom.value) > 1;
    schedule();
  });
  pan.addEventListener('click', () => pan.setAttribute('aria-pressed', String(pan.getAttribute('aria-pressed') !== 'true')));
  byId('placement-reset').addEventListener('click', () => { session.zoomed = false; reset(); });
  byId('placement-font-retry').addEventListener('click', () => { session.fontError = ''; void refreshFont(); schedule(); });
  confirm.addEventListener('click', () => {
    if (!session || session.busy || confirm.disabled) return;
    onConfirm(session.points.map(point => ({ ...point })), session.ratio);
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(schedule).observe(canvas);
  else window.addEventListener('resize', schedule);
  return { open, close, draft: () => session?.points.length ? { points: session.points, ratio: session.ratio } : null };
}
