import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import apiUpload from '../api/upload.js';
import apiHealth from '../api/health.js';
import { validPng } from '../server/png.js';
import { frame } from '../src/config.js';

const { chromium } = await import(process.env.GDG_PLAYWRIGHT_PATH
  ? pathToFileURL(resolve(process.env.GDG_PLAYWRIGHT_PATH)).href
  : 'playwright-core');
const root = resolve('dist');
const frameBytes = await readFile(resolve('public', '.' + frame.asset));
const screenshotDir = process.env.GDG_SCREENSHOTS;
const { headers: [{ headers }] } = JSON.parse(await readFile('vercel.json', 'utf8'));
const contentTypes = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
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
      for (const { key, value } of headers) res.setHeader(key, value);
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
    if (entry.type() === 'error' && !/Failed to load resource: the server responded with a status of (429|502|503)/.test(entry.text())) {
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

async function enter(page, name = 'Ada 山田') {
  await page.locator('#participant-name').fill(name);
  await page.locator('.start-button').click();
  await page.locator('#camera').waitFor();
}

async function sourcePhoto(page, noise = false) {
  const data = await page.evaluate((noisy) => {
    const canvas = document.createElement('canvas');
    canvas.width = noisy ? 1450 : 100;
    canvas.height = noisy ? 1035 : 300;
    const ctx = canvas.getContext('2d');
    if (noisy) {
      const image = ctx.createImageData(canvas.width, canvas.height);
      for (let offset = 0; offset < image.data.length; offset += 65536) {
        crypto.getRandomValues(image.data.subarray(offset, offset + 65536));
      }
      ctx.putImageData(image, 0, 0);
    } else {
      ctx.fillStyle = '#b90f2c';
      ctx.fillRect(0, 0, 50, 300);
      ctx.fillStyle = '#176bea';
      ctx.fillRect(50, 0, 50, 300);
    }
    return canvas.toDataURL().split(',')[1];
  }, noise);
  await page.locator('#photo-file').setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
  await page.locator('#review').waitFor();
}

async function generate(page) {
  await page.locator('#generate-button').click();
  await page.locator('#final').waitFor();
}

async function download(page) {
  const started = page.waitForEvent('download');
  await page.locator('#download-button').click();
  const file = await started;
  await page.locator('#complete').waitFor();
  const payload = await readFile(await file.path());
  assert.equal(payload.readUInt32BE(16), frame.width ?? frameBytes.readUInt32BE(16));
  assert.equal(payload.readUInt32BE(20), frame.height ?? frameBytes.readUInt32BE(20));
  assert.ok(await validPng(payload));
  return payload;
}

const noCamera = (page) => page.addInitScript(() => {
  Object.defineProperty(navigator, 'mediaDevices', { value: undefined });
});

test('mobile and desktop welcome layouts, name validation, privacy and responsive widths', async () => {
  await withPage(async (page) => {
    for (const [width, height] of [[1440, 900], [390, 844], [320, 660], [844, 390]]) {
      await page.setViewportSize({ width, height });
      const overflows = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.ok(!overflows, width + 'px overflowed');
      if (screenshotDir && [1440, 390].includes(width)) {
        await page.locator('#frame-preview').evaluate((image) => image.decode());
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

test('rear/front switching stops the previous track and mirrors only the front preview', async () => {
  await withPage(async (page) => {
    await enter(page);
    await page.waitForFunction(() => !document.querySelector('#switch-camera').disabled);
    assert.match(await page.locator('#camera-video').getAttribute('class'), /mirror/);
    await page.locator('#switch-camera').click();
    await page.waitForFunction(() => !document.querySelector('#switch-camera').disabled && window.testTracks.length === 2);
    assert.ok(!(await page.locator('#camera-video').getAttribute('class') || '').includes('mirror'));
    assert.deepEqual(await page.evaluate(() => window.testTracks.map((track) => track.readyState)), ['ended', 'live']);
    await page.locator('#switch-camera').click();
    await page.waitForFunction(() => document.querySelector('#camera-video').classList.contains('mirror') && window.testTracks.length === 3);
  }, useCameraFixture);
});

test('denied camera can use file fallback and leave the memories collection unchecked', async () => {
  await withPage(async (page) => {
    let uploads = 0;
    await page.route('**/api/upload', (route) => { uploads++; return route.fulfill({ status: 503 }); });
    await enter(page, '山'.repeat(80));
    await page.waitForFunction(() => document.querySelector('#camera-status').textContent.includes('blocked'));
    await sourcePhoto(page);
    await generate(page);
    assert.equal(await page.locator('#consent').isChecked(), false);
    assert.equal(await page.locator('#final [data-share]').isVisible(), false);
    const pixels = await page.locator('#final-image').evaluate(async (image) => {
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return [500, 660, 930, 1010].map((x) => [...ctx.getImageData(x, 600, 1, 1).data]);
    });
    assert.deepEqual(pixels, [[239, 244, 253, 255], [185, 15, 44, 255], [23, 107, 234, 255], [239, 244, 253, 255]]);
    await download(page);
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
    await sourcePhoto(page);
    await generate(page);
    await page.locator('#consent').check();
    await download(page);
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
      await sourcePhoto(page);
      await generate(page);
      await page.locator('#consent').check();
      const png = await download(page);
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

test('oversized framed PNG still downloads at full resolution', async () => {
  await withPage(async (page) => {
    await enter(page);
    await sourcePhoto(page, true);
    await generate(page);
    assert.equal(await page.locator('#consent').isDisabled(), true);
    assert.match(await page.locator('#consent-note').innerText(), /4 MiB/);
    const payload = await download(page);
    assert.ok(payload.length > 4 * 1024 * 1024);
    assert.match(await page.locator('#upload-status').innerText(), /No copy/);
  }, noCamera);
});


test('transparent frames layer original photo beneath static pixels and file sharing receives the PNG', async () => {
  await withPage(async (page) => {
    await page.route('**/test-composer.js', async (route) => route.fulfill({
      contentType: 'text/javascript',
      body: await readFile('src/canvas.js', 'utf8'),
    }));
    const layers = await page.evaluate(async () => {
      const { composePhoto } = await import('/test-composer.js');
      function draw(width, height, paint) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        paint(canvas.getContext('2d'));
        return new Promise((resolve) => canvas.toBlob((blob) => resolve(URL.createObjectURL(blob))));
      }
      const asset = await draw(100, 100, (ctx) => {
        ctx.fillStyle = '#ffa000';
        ctx.fillRect(0, 0, 100, 100);
        ctx.clearRect(10, 10, 80, 60);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 72, 100, 28);
      });
      const src = await draw(80, 80, (ctx) => {
        ctx.fillStyle = '#00b048';
        ctx.fillRect(0, 0, 80, 80);
      });
      const blob = await composePhoto(src, 'Ana', {
        asset,
        width: null,
        height: null,
        mode: 'overlay',
        photo: { x: 10, y: 10, width: 80, height: 60, background: '#eff4fd' },
        name: { x: 10, y: 78, width: 80, height: 18, minSize: 8, maxSize: 18, weight: 700, family: 'sans-serif', align: 'center', color: '#000000' },
      }, { canvasEdge: 4096, canvasPixels: 12_000_000 });
      const img = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 100;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const layers = [5, 12, 30].map((x) => [...ctx.getImageData(x, 35, 1, 1).data]);
      URL.revokeObjectURL(asset);
      URL.revokeObjectURL(src);
      img.close();
      return layers;
    });
    assert.deepEqual(layers, [[255, 160, 0, 255], [239, 244, 253, 255], [0, 176, 72, 255]]);
    await enter(page);
    await sourcePhoto(page);
    await generate(page);
    await page.locator('#final [data-share]').click();
    const shared = await page.evaluate(() => window.sharedFile);
    assert.equal(shared.type, 'image/png');
    assert.match(shared.name, /^GDG_2026_Ada_山田_.*\.png$/u);
    assert.ok(shared.size > 0);
  }, (page) => page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined });
    Object.defineProperty(navigator, 'canShare', { value: ({ files }) => files[0].type === 'image/png' });
    Object.defineProperty(navigator, 'share', { value: async ({ files: [file] }) => {
      window.sharedFile = { name: file.name, type: file.type, size: file.size };
    } });
  }));
});
