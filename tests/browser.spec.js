import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import apiUpload from '../api/upload.js';
import apiHealth from '../api/health.js';
import { validPng } from '../server/png.js';
import { inverse, rectangleToQuad, project } from '../src/perspective.js';

const { chromium } = await import(process.env.GDG_PLAYWRIGHT_PATH
  ? pathToFileURL(resolve(process.env.GDG_PLAYWRIGHT_PATH)).href
  : 'playwright-core');
const root = resolve('dist');
const workerAsset = (await readdir(resolve(root, "assets"))).find(path => /^vision-worker-/.test(path));
const screenshotDir = process.env.GDG_SCREENSHOTS;
const { headers: headerRules } = JSON.parse(await readFile('vercel.json', 'utf8'));
const contentTypes = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webp': 'image/webp' };
let server;
let browser;
let base;

before(async () => {
  await readFile(resolve(root, 'index.html'));
  server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, base);
      if (url.pathname === '/api/upload' || url.pathname === '/api/health') {
        const handler = url.pathname.endsWith('upload') ? apiUpload : apiHealth;
        await handler(req, res);
        return;
      }
      const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (!file.startsWith(root + sep)) throw new Error('Outside dist');
      const body = await readFile(file);
      for (const { source, headers } of headerRules) {
        if (!new RegExp("^" + source + "$").test(url.pathname)) continue;
        for (const { key, value } of headers) res.setHeader(key, value);
      }
      res.setHeader('Content-Type', contentTypes[extname(file)] || 'application/octet-stream');
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });
  base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({
    ...(process.env.GDG_CHROME_PATH ? { executablePath: process.env.GDG_CHROME_PATH } : {}),
  });
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (server?.listening) await new Promise((done) => server.close(done));
});

async function withPage(callback, setup, options = {}) {
  const context = await browser.newContext({ acceptDownloads: true, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (entry) => {
    if (entry.type() === 'error' && !/Failed to load resource: the server responded with a status of (404|429|502|503)/.test(entry.text())) {
      errors.push(entry.text());
    }
  });
  try {
    await setup?.(page);
    await page.goto(base);
    await callback(page);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function enter(page, name = 'Ada నాయర్') {
  await page.locator('#participant-name').fill(name);
  await page.locator('.start-button').click();
  await page.locator('#camera').waitFor();
}

const box = (l, t, r, b) => [{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }, { x: l, y: b }];
const fixture = {
  file: '/references/frame.jpg', width: 720, height: 600,
  strip: box(0.18, 0.49, 0.85, 0.61),
  secondaryStrip: box(0.19, 0.75, 0.83, 0.85),
  printed: [box(0.02, 0.02, 0.98, 0.98)],
  exclude: [box(0.26, 0.18, 0.74, 0.44)],
};

async function sourcePhoto(page, { noise = false, portrait = false, blocked, serveReference = true } = {}) {
  const width = noise ? 2500 : portrait ? 680 : 840;
  const height = noise ? 2200 : portrait ? 900 : 690;
  const data = await page.evaluate(({ width, height, noise, blocked, fixture }) => {
    const frame = document.createElement('canvas');
    frame.width = fixture.width;
    frame.height = fixture.height;
    const print = frame.getContext('2d');
    print.fillStyle = '#f5f1ef';
    print.fillRect(0, 0, frame.width, frame.height);
    let seed = 45;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 950; i++) {
      const x = random() * frame.width, y = random() * frame.height, size = 2 + random() * 18;
      print.fillStyle = ['#163377', '#7b291a', '#33803d', '#c4871c'][i % 4];
      print.fillRect(x, y, size, size * (0.5 + random()));
    }
    function fillArea([a, , c], color) {
      print.fillStyle = color;
      print.fillRect(a.x * frame.width, a.y * frame.height, (c.x - a.x) * frame.width, (c.y - a.y) * frame.height);
    }
    for (const area of [fixture.strip, fixture.secondaryStrip]) fillArea(area, '#f5f1ef');
    fillArea(fixture.exclude[0], '#709b7f');
    const jpeg = frame.toDataURL('image/jpeg', 0.96).split(',')[1];
    if (blocked === 'primary' || blocked === 'both') fillArea(fixture.strip, '#224f9c');
    if (blocked === 'both') fillArea(fixture.secondaryStrip, '#224f9c');

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (noise) {
      const pixels = ctx.createImageData(width, height);
      for (let offset = 0; offset < pixels.data.length; offset += 65536) {
        crypto.getRandomValues(pixels.data.subarray(offset, offset + 65536));
      }
      for (let i = 0; i < pixels.data.length; i += 4) {
        pixels.data[i] = 90 + pixels.data[i] % 32;
        pixels.data[i + 1] = 110 + pixels.data[i + 1] % 32;
        pixels.data[i + 2] = 130 + pixels.data[i + 2] % 32;
        pixels.data[i + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
    } else {
      ctx.fillStyle = '#1875b7';
      ctx.fillRect(0, 0, width, height);
    }
    const scale = Math.min(width / frame.width, height / frame.height) * 0.84;
    const left = (width - frame.width * scale) / 2;
    const top = (height - frame.height * scale) / 2;
    ctx.drawImage(frame, left, top, frame.width * scale, frame.height * scale);
    const area = blocked === 'primary' ? fixture.secondaryStrip : fixture.strip;
    const points = area.map(({ x, y }) => [(left + x * frame.width * scale) / width, (top + y * frame.height * scale) / height]);
    return { jpeg, photo: canvas.toDataURL('image/png').split(',')[1], points };
  }, { width, height, noise, blocked, fixture });
  if (serveReference) {
    await page.route('**/references/frame.jpg', route => route.fulfill({
      contentType: 'image/jpeg', body: Buffer.from(data.jpeg, 'base64'),
    }));
    await page.route('**/references/frame-calibration.json', route => route.fulfill({ json: fixture }));
  }
  await page.locator('#photo-file').setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(data.photo, 'base64') });
  return { width, height, points: data.points };
}

async function expectFinal(page) {
  await page.locator('#final:visible, #review-error:visible').waitFor();
  assert.equal(await page.locator('#final').isVisible(), true, await page.locator('#review-error').textContent());
}


async function download(page, { width, height }) {
  const started = page.waitForEvent('download');
  await page.locator('#download-button').click();
  const file = await started;
  await page.locator('#complete').waitFor();
  const payload = await readFile(await file.path());
  assert.equal(payload.readUInt32BE(16), width);
  assert.equal(payload.readUInt32BE(20), height);
  assert.ok(validPng(payload));
  return payload;
}

const noCamera = (page) => page.addInitScript(() => {
  Object.defineProperty(navigator, 'mediaDevices', { value: undefined });
});

test('mobile and desktop welcome layouts, name validation, privacy and responsive widths', async () => {
  await withPage(async (page) => {
    for (const [width, height] of [[1440, 900], ...[320, 360, 375, 390, 412, 430].map(width => [width, 760]), [844, 390]]) {
      await page.setViewportSize({ width, height });
      const overflows = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.ok(!overflows, width + 'px overflowed');
      if (screenshotDir && [1440, 390].includes(width)) {
        await page.screenshot({ path: resolve(screenshotDir, 'welcome-' + width + '.png'), fullPage: true });
      }
    }
    await page.locator('.start-button').click();
    assert.match(await page.locator('#name-error').innerText(), /Enter your name/);
    await page.locator('#participant-name').fill('山'.repeat(81));
    await page.locator('.start-button').click();
    assert.match(await page.locator('#name-error').innerText(), /80/);
    await page.locator('.privacy-link').click();
    assert.ok(await page.locator('#privacy-dialog').isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#privacy-dialog').isVisible(), false);
  });
});

function useCameraFixture(page) {
  return page.addInitScript(() => {
    window.testTracks = [];
    const devices = [{ kind: 'videoinput', deviceId: 'user' }, { kind: 'videoinput', deviceId: 'environment' }];
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      async enumerateDevices() { return devices; },
      async getUserMedia({ video }) {
        const facingMode = video.deviceId?.exact || video.facingMode.ideal || video.facingMode.exact;
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 120;
        const stream = canvas.captureStream(25);
        const ctx = canvas.getContext('2d');
        const timer = setInterval(() => ctx.fillRect(0, 0, 160, 120), 20);
        const track = stream.getVideoTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => { clearInterval(timer); stop(); };
        track.getSettings = () => ({ facingMode, deviceId: facingMode });
        window.testTracks.push(track);
        return stream;
      },
    } });
  });
}

test('camera permission accepted, video capture, retake and camera track cleanup', async () => {
  await withPage(async (page) => {
    await enter(page);
    await page.waitForFunction(() => !document.querySelector('#capture-button').disabled || !document.querySelector('#retry-camera').hidden);
    assert.equal(await page.locator('#capture-button').isDisabled(), false, await page.locator('#camera-status').textContent());
    for (const [width, height] of [...[320, 360, 375, 390, 412, 430].map(width => [width, 680]), [844, 390]]) {
      await page.setViewportSize({ width, height });
      const layout = await page.evaluate(() => ({
        contentWidth: document.documentElement.scrollWidth,
        controlBottom: document.querySelector("#choose-photo").getBoundingClientRect().bottom,
        contain: getComputedStyle(document.querySelector("#camera-video")).objectFit,
      }));
      assert.ok(layout.contentWidth <= width && layout.controlBottom <= height, JSON.stringify({ width, height, ...layout }));
      assert.equal(layout.contain, 'contain');
    }
    await page.locator('#timer-button').click();
    await page.locator('#capture-button').click();
    await page.locator('#countdown').waitFor();
    await page.locator('#review').waitFor();
    assert.equal(await page.locator('#camera-video').evaluate((video) => video.srcObject), null);
    assert.ok(await page.locator('#captured-image').evaluate(async (image) => { await image.decode(); return image.naturalWidth > 0; }));
    await page.locator('#review [data-retake]').click();
    await page.locator('#camera').waitFor();
    await page.waitForFunction(() => !document.querySelector('#capture-button').disabled || !document.querySelector('#retry-camera').hidden);
    assert.equal(await page.locator('#capture-button').isDisabled(), false, await page.locator('#camera-status').textContent());
    assert.deepEqual(await page.evaluate(() => window.testTracks.map(track => track.readyState)), ['ended', 'live']);
    await page.evaluate(() => {
      const track = window.testTracks.at(-1);
      track.stop();
      track.dispatchEvent(new Event('ended'));
    });
    await page.getByText('The camera disconnected.', { exact: false }).waitFor();
    assert.equal(await page.locator('#camera-video').evaluate(video => video.srcObject), null);
    await page.locator('#camera-back').click();
    await page.locator('#welcome').waitFor();
  }, useCameraFixture);
});

test('rear camera starts first and switching releases previous tracks without mirroring', async () => {
  await withPage(async (page) => {
    await enter(page);
    await page.waitForFunction(() => !document.querySelector('#switch-camera').disabled);
    assert.equal(await page.locator('#camera-video').evaluate(video => video.srcObject.getVideoTracks()[0].getSettings().facingMode), 'environment');
    await page.locator('#switch-camera').click();
    await page.waitForFunction(() => !document.querySelector('#switch-camera').disabled && window.testTracks.length === 2);
    assert.ok(!(await page.locator('#camera-video').getAttribute('class') || '').includes('mirror'));
    assert.deepEqual(await page.evaluate(() => window.testTracks.map((track) => track.readyState)), ['ended', 'live']);
    await page.locator('#switch-camera').click();
    await page.waitForFunction(() => !document.querySelector('#switch-camera').disabled && window.testTracks.length === 3);
    assert.equal(await page.locator('#camera-video').evaluate(video => video.srcObject.getVideoTracks()[0].getSettings().facingMode), 'environment');
  }, useCameraFixture);
});

test('denied camera can use file fallback and leave the memories collection unchecked', async () => {
  await withPage(async (page) => {
    let uploads = 0;
    await page.route('**/api/upload', (route) => { uploads++; return route.fulfill({ status: 503 }); });
    await enter(page, 'Mira José నాయర్');
    await page.waitForFunction(() => document.querySelector('#camera-status').textContent.includes('blocked'));
    const size = await sourcePhoto(page, { portrait: true });
    await expectFinal(page);
    assert.equal(await page.locator('#consent').isChecked(), false);
    assert.equal(await page.locator('#final [data-share]').isVisible(), false);
    const comparison = await page.evaluate(async points => {
      const src = document.querySelector("#captured-image"), out = document.querySelector("#final-image");
      await Promise.all([src.decode(), out.decode()]);
      const canvas = document.createElement("canvas");
      canvas.width = src.naturalWidth;
      canvas.height = src.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const pixels = image => { ctx.drawImage(image, 0, 0); return ctx.getImageData(0, 0, canvas.width, canvas.height).data; };
      const before = pixels(src), after = pixels(out);
      let changed = 0, outside = 0;
      for (let i = 0; i < before.length; i += 4) {
        if (before[i] === after[i] && before[i + 1] === after[i + 1] && before[i + 2] === after[i + 2]) continue;
        changed++;
        const x = (i / 4 % canvas.width) / canvas.width, y = Math.floor(i / 4 / canvas.width) / canvas.height;
        if (points.some(([xa, ya], j) => {
          const [xb, yb] = points[(j + 1) % 4];
          return (xb - xa) * (y - ya) - (yb - ya) * (x - xa) < 0;
        })) outside++;
      }
      return { changed, outside, font: [...document.fonts].some(face => face.family.replace(/["']/g, "") === "Google Sans" && face.status === "loaded") };
    }, size.points);
    assert.ok(comparison.changed > 250);
    assert.equal(comparison.outside, 0);
    assert.equal(comparison.font, true);
    await download(page, size);
    assert.match(await page.locator('#download-status').innerText(), /Download requested/);
    assert.match(await page.locator('#upload-status').innerText(), /No copy/);
    assert.equal(uploads, 0);
    await page.locator('#new-session').click();
    assert.equal(await page.locator('#participant-name').inputValue(), '');
    assert.equal(await page.locator('#complete-image').getAttribute('src'), null);
  }, (page) => page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      async getUserMedia() { throw new DOMException('Denied in test', 'NotAllowedError'); },
    } });
    Object.defineProperty(navigator, 'canShare', { value: () => false });
  }), { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
});

test('camera unavailable and real unconfigured API still permit a local download', async () => {
  await withPage(async (page) => {
    await enter(page);
    await page.waitForFunction(() => document.querySelector('#camera-status').textContent.includes('secure connection'));
    const size = await sourcePhoto(page);
    await expectFinal(page);
    await page.locator('#consent').check();
    await download(page, size);
    await page.waitForFunction(() => document.querySelector('#upload-status').textContent.includes('organizer setup'));
    assert.equal(await page.locator('#retry-upload').isVisible(), false);
  }, noCamera);
});

test('slow and failed uploads leave download independent, show retry, and reuse the capture ID', async () => {
  await withPage(async (page) => {
    const requests = [];
    let release;
    const gate = new Promise((done) => { release = done; });
    await page.route('**/api/upload', async (route) => {
      const request = route.request();
      requests.push({ id: request.headers()['x-capture-id'], consent: request.headers()['x-photo-consent'], body: request.postDataBuffer() });
      if (requests.length === 1) await gate;
      const success = requests.length === 4;
      await route.fulfill({ status: success ? 201 : 502, json: success ? { status: 'uploaded', fileId: 'test-receipt' } : { retryable: true } });
    });
    try {
      await enter(page);
      const size = await sourcePhoto(page);
      await expectFinal(page);
      await page.locator('#consent').check();
      const png = await download(page, size);
      await page.locator('#new-session').click();
      assert.ok(await page.locator('#leave-dialog').isVisible());
      await page.getByRole('button', { name: 'Keep waiting' }).click();
      await page.locator('#download-button').evaluate((button) => { button.click(); button.dispatchEvent(new Event('click')); });
      assert.equal(requests.length, 1);
      assert.match(await page.locator('#upload-status').innerText(), /Saving/);
      release();
      await page.locator('#retry-upload').waitFor();
      assert.equal(requests.length, 3);
      await page.locator('#retry-upload').click();
      await page.waitForFunction(() => document.querySelector('#upload-status').textContent.includes('Saved to'));
      assert.equal(requests.length, 4);
      assert.ok(requests.every(({ id, consent, body }) => id === requests[0].id && consent === 'yes' && body.equals(png)));
    } finally {
      release();
    }
  }, noCamera);
});

test('oversized personalized PNG still downloads at full resolution', async () => {
  await withPage(async (page) => {
    await enter(page);
    const size = await sourcePhoto(page, { noise: true });
    await expectFinal(page);
    assert.equal(await page.locator('#consent').isDisabled(), true);
    assert.match(await page.locator('#consent-note').innerText(), /4 MiB/);
    const payload = await download(page, size);
    assert.ok(payload.length > 4 * 1024 * 1024);
    assert.match(await page.locator('#upload-status').innerText(), /No copy/);
  }, noCamera);
});



test('production calibration places ink on the real frame and checks the secondary seam', async () => {
  await withPage(async page => {
    await enter(page, 'Ada Lovelace');
    const calibrationResponse = await page.request.get(base + '/references/frame-calibration.json');
    assert.equal(calibrationResponse.status(), 200);
    const actual = await calibrationResponse.json();
    const reference = await page.request.get(base + actual.file);
    assert.equal(reference.status(), 200);
    assert.equal(reference.headers()['content-type'], 'image/jpeg');
    const jpeg = await reference.body();
    assert.ok(jpeg.length > 0);
    await page.locator('#photo-file').setInputFiles({ name: 'frame.jpg', mimeType: 'image/jpeg', buffer: jpeg });
    await expectFinal(page);
    await checkOnlyRegionChanged(page, actual.strip);

    for (const hideSeam of [false, true]) {
      await page.locator('#final [data-retake]').click();
      const capture = await page.evaluate(async ({ actual, hideSeam }) => {
        const image = new Image();
        image.src = actual.file;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 920;
        canvas.height = 1700;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#6e7775';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.translate(172, 18);
        ctx.rotate(0.07);
        ctx.drawImage(image, 0, 0);
        function cover(points, color, margin) {
          const x = points.map(p => p.x * actual.width), y = points.map(p => p.y * actual.height);
          const left = Math.min(...x) - margin, top = Math.min(...y) - margin;
          ctx.fillStyle = color;
          ctx.fillRect(left, top, Math.max(...x) - left + margin, Math.max(...y) - top + margin);
        }
        cover(actual.strip, '#20438b', 3);
        if (hideSeam) cover(actual.secondaryBoundary, '#808080', 4);
        const matrix = ctx.getTransform();
        const region = actual.secondaryStrip.map(point => {
          const p = matrix.transformPoint({ x: point.x * actual.width, y: point.y * actual.height });
          return { x: p.x / canvas.width, y: p.y / canvas.height };
        });
        return { region, png: canvas.toDataURL('image/png').split(',')[1] };
      }, { actual, hideSeam });
      await page.locator('#photo-file').setInputFiles({
        name: 'angled-frame.png', mimeType: 'image/png', buffer: Buffer.from(capture.png, 'base64'),
      });
      if (!hideSeam) {
        await expectFinal(page);
        await checkOnlyRegionChanged(page, capture.region);
      } else {
        await page.getByText('We couldn’t accurately locate the name area.').waitFor();
        assert.equal(await page.locator('#final').isVisible(), false);
      }
    }
  }, noCamera);
});

async function checkOnlyRegionChanged(page, points) {
  const result = await page.evaluate(async points => {
    const before = document.querySelector('#captured-image');
    const after = document.querySelector('#final-image');
    await Promise.all([before.decode(), after.decode()]);
    const width = before.naturalWidth, height = before.naturalHeight;
    if (after.naturalWidth !== width || after.naturalHeight !== height) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const pixels = image => { ctx.drawImage(image, 0, 0); return ctx.getImageData(0, 0, width, height).data; };
    const original = pixels(before), personalized = pixels(after);
    let ink = 0, outside = 0;
    for (let i = 0; i < original.length; i += 4) {
      if (original[i] === personalized[i] && original[i + 1] === personalized[i + 1] &&
          original[i + 2] === personalized[i + 2]) continue;
      ink++;
      const x = (i / 4 % width) / width, y = Math.floor(i / 4 / width) / height;
      if (points.some((a, j) => {
        const b = points[(j + 1) % 4];
        return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < 0;
      })) outside++;
    }
    return { ink, outside };
  }, points);
  assert.ok(result?.ink > 100);
  assert.equal(result.outside, 0);
}

test('blocked primary uses the calibrated secondary area; two blocked areas never export', async () => {
  await withPage(async page => {
    const workers = [];
    page.on('worker', worker => workers.push(worker));
    let references = 0;
    page.on('request', request => { if (request.url().endsWith('/references/frame.jpg')) references++; });
    await enter(page, 'Alexandria Marie Elizabeth Cunningham-Smythe');
    assert.equal(references, 0);
    const size = await sourcePhoto(page, { blocked: 'primary' });
    await expectFinal(page);
    const inkInside = await page.evaluate(async points => {
      const image = document.querySelector('#final-image');
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const [a, , c] = points;
      const { data } = ctx.getImageData(Math.ceil(a[0] * canvas.width) + 2, Math.ceil(a[1] * canvas.height) + 2,
        Math.floor((c[0] - a[0]) * canvas.width) - 4, Math.floor((c[1] - a[1]) * canvas.height) - 4);
      return data.some((value, i) => i % 4 === 0 && value < 60 && data[i + 1] < 60 && data[i + 2] < 60);
    }, size.points);
    assert.equal(inkInside, true);
    await page.locator('#final [data-retake]').click();
    await sourcePhoto(page, { blocked: 'both', serveReference: false });
    await page.getByText('We couldn’t accurately locate the name area.').waitFor();
    assert.equal(await page.locator('#final').isVisible(), false);
    assert.equal(await page.locator('#placement, [data-adjust]').count(), 0);
    assert.equal(references, 1);
    assert.equal(workers.length, 1);
  }, noCamera, { viewport: { width: 390, height: 824 }, isMobile: true, hasTouch: true });
});

test('empty, misrouted, and invalid reference JPEGs report initialization failures explicitly', async () => {
  await withPage(async page => {
    const path = '**/references/frame.jpg';
    await enter(page);
    for (const [contentType, body, message] of [
      ['image/jpeg', '', /reference JPEG is empty/],
      ['text/html', '<html>Not the reference</html>', /must be served as image\/jpeg/],
      ['image/jpeg', 'Not a JPEG', /unreadable JPEG/],
    ]) {
      await page.route(path, route => route.fulfill({ contentType, body }));
      await sourcePhoto(page, { serveReference: false });
      await page.getByText(message).waitFor();
      assert.equal(await page.locator('#save-original').isVisible(), true);
      assert.equal(await page.locator('#final').isVisible(), false);
      await page.locator('#review [data-retake]').click();
      await page.unroute(path);
    }
  }, noCamera);
});

test('failed Google Sans load blocks export and a subsequent load enables the same placement', async () => {
  await withPage(async page => {
    const font = '**/fonts/google-sans.woff2';
    await page.route(font, route => route.fulfill({ status: 404 }));
    await enter(page, 'Ada Lovelace');
    await sourcePhoto(page);
    await page.getByText('Google Sans could not load.', { exact: false }).waitFor();
    assert.equal(await page.locator('#final').isVisible(), false);
    await page.unroute(font);
    await page.locator('#retry-personalize').click();
    await expectFinal(page);
  }, noCamera);
});

test('unsupported glyphs can be corrected and sharing uses the full PNG', async () => {
  await withPage(async page => {
    await enter(page, 'Ada 山田');
    const size = await sourcePhoto(page);
    await page.getByText('Google Sans does not support', { exact: false }).waitFor();
    assert.equal(await page.locator('#final').isVisible(), false);
    await page.locator('#edit-name').fill('Ada Élodie');
    await page.getByRole('button', { name: 'Use this name' }).click();
    await expectFinal(page);
    await page.locator('#final [data-share]').click();
    await page.waitForFunction(() => Boolean(window.sharedFile));
    const shared = await page.evaluate(() => window.sharedFile);
    assert.equal(shared.type, 'image/png');
    assert.match(shared.name, /^GDG_2026_Ada_Élodie_/u);
    assert.deepEqual([shared.width, shared.height], [size.width, size.height]);
  }, page => page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined });
    Object.defineProperty(navigator, 'canShare', { value: ({ files }) => files[0].type === 'image/png' });
    Object.defineProperty(navigator, 'share', { value: async ({ files: [file] }) => {
      const image = await createImageBitmap(file);
      window.sharedFile = { name: file.name, type: file.type, width: image.width, height: image.height };
      image.close();
    } });
  }));
});

test('production OpenCV worker matches transformed features and rejects obstructed and unrelated samples', async t => {
  await withPage(async page => {
    const sceneCorners = [{ x: 117, y: 96 }, { x: 733, y: 53 }, { x: 803, y: 632 }, { x: 60, y: 567 }];
    const matrix = rectangleToQuad(sceneCorners);
    const strip = [{ x: 0.18, y: 0.51 }, { x: 0.85, y: 0.51 }, { x: 0.85, y: 0.60 }, { x: 0.18, y: 0.60 }];
    const expected = strip.map(point => project(matrix, point));
    const results = await page.evaluate(async ({ asset, backward, strip }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 600;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f3f1e9';
      ctx.fillRect(0, 0, 720, 600);
      let seed = 45;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let i = 0; i < 800; i++) {
        const x = random() * 700, y = random() * 580, size = 2 + random() * 17;
        ctx.fillStyle = ['#163377', '#7b291a', '#33803d', '#c4871c'][i % 4];
        ctx.fillRect(x, y, size, size * (0.5 + random()));
      }
      ctx.fillStyle = '#f3f1e9';
      ctx.fillRect(0.16 * 720, 0.49 * 600, 0.71 * 720, 0.13 * 600);
      const reference = ctx.getImageData(0, 0, 720, 600);
      const sample = new ImageData(880, 690);
      const blocked = new ImageData(880, 690);
      const unrelated = new ImageData(880, 690);
      for (let y = 0; y < sample.height; y++) {
        for (let x = 0; x < sample.width; x++) {
          const w = backward[6] * x + backward[7] * y + backward[8];
          const u = (backward[0] * x + backward[1] * y + backward[2]) / w;
          const v = (backward[3] * x + backward[4] * y + backward[5]) / w;
          const index = (y * sample.width + x) * 4;
          if (u >= 0 && u < 1 && v >= 0 && v < 1) {
            const source = (Math.floor(v * 600) * 720 + Math.floor(u * 720)) * 4;
            sample.data.set(reference.data.subarray(source, source + 4), index);
          } else sample.data.set([97, 117, 145, 255], index);
          blocked.data.set(sample.data.subarray(index, index + 4), index);
          if (u > 0.37 && u < 0.65 && v > 0.49 && v < 0.62) blocked.data.set([35, 59, 150, 255], index);
          unrelated.data.set([117, 92, 63, 255], index);
        }
      }
      const box = (l, t, r, b) => [{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }, { x: l, y: b }];
      const config = { strip, printed: [box(0.02, 0.02, 0.98, 0.98)], exclude: [box(0.26, 0.18, 0.74, 0.48)],
        confidence: { ratio: 0.78, maxHamming: 62, minMatches: 22, minInliers: 17, minInlierRatio: 0.43,
          ransacPixels: 3.2, maxRms: 2.45, minLocalInliers: 7, minStripWidth: 55, minStripHeight: 12,
          maxSideRatio: 3, minLightness: 72, minLightRatio: 0.70, minBlankCells: 0.91 } };
      const worker = new Worker('/assets/' + asset, { type: 'module' });
      const run = (data) => new Promise((resolve, reject) => {
        const begin = performance.now();
        worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve({ ...data, ms: performance.now() - begin });
        worker.onerror = reject;
        worker.postMessage(data);
      });
      try {
        const ready = await run({ type: 'initialize', reference, config });
        if (!ready.ready) throw new Error('The worker did not initialize.');
        const results = [ready];
        for (const image of [sample, blocked, unrelated]) results.push(await run({ type: 'detect', sample: image }));
        return results;
      }
      finally { worker.terminate(); }
    }, { asset: workerAsset, backward: inverse(matrix), strip });
    assert.equal(results[1].points?.length, 4);
    expected.forEach((p, i) => assert.ok(Math.hypot(p.x - results[1].points[i].x, p.y - results[1].points[i].y) < 5));
    assert.equal(results[2].points, null);
    assert.equal(results[3].points, null);
    t.diagnostic(results.map(result => Math.round(result.ms) + ' ms').join(', ') + ' on desktop Chromium');
  });
});
