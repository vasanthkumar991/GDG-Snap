export { event, limits } from '../shared/event.js';

export const frame = {
  asset: '/frames/gdg-inauguration-2026-placeholder.png',
  placeholder: true,
  // Null uses the PNG's natural dimension. Coordinates are in output pixels.
  width: null,
  height: null,
  mode: 'underlay',
  photo: { x: 75, y: 206, width: 1450, height: 1035, alignX: 'center', alignY: 'center', background: '#EFF4FD' },
  name: {
    x: 95,
    y: 1294,
    width: 1410,
    height: 196,
    family: 'system-ui, sans-serif',
    asset: null,
    weight: 700,
    maxSize: 100,
    minSize: 32,
    color: '#202124',
    align: 'center',
  },
};
