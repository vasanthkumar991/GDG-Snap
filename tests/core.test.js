import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { contain, fitName } from '../src/canvas.js';
import { photoFilename } from '../shared/filename.js';
import { validCaptureId, validateName } from '../shared/validation.js';
import { validPng } from '../server/png.js';
import { limits } from '../shared/event.js';

const id = '12345678-1234-4234-8234-123456789abc';

test('names require letters and support whitespace, normalization and Unicode', () => {
  assert.ok(validateName('  ').error);
  assert.ok(validateName('42').error);
  assert.ok(validateName('Ada\u202eLovelace').error);
  assert.ok(validateName('a'.repeat(limits.name + 1)).error);
  assert.equal(validateName('Z'.repeat(limits.name)).name.length, limits.name);
  assert.deepEqual(validateName('  Jose\u0301   李   नायर  '), { name: 'José 李 नायर' });
});

test('filenames preserve Unicode and remove unsafe filesystem characters', () => {
  assert.equal(photoFilename('../ José / 李 !', id, new Date('2026-12-19T00:00:00Z')),
    'GDG_2026_José_李_2026-12-19T00-00-00-000Z_' + id + '.png');
  assert.equal(validCaptureId(id), true);
  assert.equal(validCaptureId(id.replace('-4234-', '-5234-')), false);
});

test('portrait and landscape sources fit without clipping, stretching or mirroring', () => {
  const area = { x: 75, y: 206, width: 1450, height: 1035 };
  assert.deepEqual(contain(400, 800, area), { x: 541.25, y: 206, width: 517.5, height: 1035 });
  assert.deepEqual(contain(2000, 1000, { ...area, alignY: 'end' }), { x: 75, y: 516, width: 1450, height: 725 });
  assert.deepEqual(contain(1000, 2000, { ...area, alignX: 'start' }), { x: 75, y: 206, width: 517.5, height: 1035 });
});

test('name fitting shrinks a single line, wraps long names, and rejects impossible layouts', () => {
  const context = {
    font: '',
    measureText(text) {
      const size = Number(this.font.match(/(\d+)px/)[1]);
      return { width: Array.from(text).length * size, actualBoundingBoxAscent: size, actualBoundingBoxDescent: 0 };
    },
  };
  const area = { width: 50, height: 35, minSize: 6, maxSize: 18, family: 'sans-serif', weight: 700 };
  const small = fitName(context, 'Mira', area);
  assert.equal(small.height, 12);
  assert.equal(small.lines.length, 1);
  const wrapped = fitName(context, 'WWW'.repeat(6), area);
  assert.equal(wrapped.lines.map(line => line.text).join(''), 'WWW'.repeat(6));
  assert.ok(wrapped.lines.length > 1);
  assert.ok(wrapped.height <= area.height);
  assert.ok(wrapped.lines.every(line => line.width <= area.width));
  assert.throws(() => fitName(context, 'Mira', { ...area, width: 1 }), /does not fit/);
});

test('server accepts the 1600×1600 PNG and rejects truncated, corrupt or appended data', async () => {
  const png = await readFile(new URL('../public/frames/gdg-inauguration-2026-placeholder.png', import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1600, 1600]);
  assert.equal(validPng(png), true);
  assert.equal(validPng(png.subarray(0, png.length - 1)), false);
  assert.equal(validPng(Buffer.concat([png, Buffer.from('content')])), false);
  const corrupt = Buffer.from(png);
  corrupt[100] ^= 1;
  assert.equal(validPng(corrupt), false);
});
