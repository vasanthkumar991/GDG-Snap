import assert from 'node:assert/strict';
import test from 'node:test';
import { inverse, project, rectangleToQuad, validQuad } from '../src/perspective.js';
import { photoFilename } from '../shared/filename.js';
import { validCaptureId, validateName } from '../shared/validation.js';
import { validPng } from '../server/png.js';
import { limits } from '../shared/event.js';
import { png } from './fixtures/png.js';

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

test('projective mapping preserves all corners and round-trips inside the strip', () => {
  const source = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const strip = [{ x: 17, y: 40 }, { x: 269, y: 12 }, { x: 290, y: 80 }, { x: 28, y: 97 }];
  const matrix = rectangleToQuad(strip);
  assert.ok(validQuad(strip, 300, 110));
  source.forEach((point, i) => {
    const { x, y } = project(matrix, point);
    assert.ok(Math.hypot(x - strip[i].x, y - strip[i].y) < 1e-9);
  });
  const interior = { x: 0.36, y: 0.51 };
  const roundTrip = project(inverse(matrix), project(matrix, interior));
  assert.ok(Math.hypot(roundTrip.x - interior.x, roundTrip.y - interior.y) < 1e-9);
  assert.equal(validQuad(strip.toReversed(), 300, 110), false);
  assert.equal(validQuad([strip[0], strip[2], strip[1], strip[3]], 300, 110), false);
  assert.equal(validQuad(strip, 280, 110), false);
});

test('server accepts PNG and rejects truncated, corrupt or appended data', () => {
  assert.equal(validPng(png), true);
  assert.equal(validPng(png.subarray(0, png.length - 1)), false);
  assert.equal(validPng(Buffer.concat([png, Buffer.from('content')])), false);
  const corrupt = Buffer.from(png);
  corrupt[34] ^= 1;
  assert.equal(validPng(corrupt), false);
});
