import './styles/base.css';
import './styles/components.css';
import './styles/screens.css';
import './styles/animations.css';
import { event, frame, limits } from './config.js';
import { validateName } from '../shared/validation.js';
import { photoFilename } from '../shared/filename.js';
import { cameraMessage, capturePhoto, createCamera } from './camera.js';
import { composePhoto, loadFrame } from './canvas.js';
import { inspectPhoto } from './validation.js';
import { startDownload } from './download.js';
import { shareableFile, sharePhoto } from './share.js';
import { newSession } from './state.js';
import { abortableDelay, maxAutomaticAttempts, maxUploadAttempts, uploadPhoto } from './upload.js';
import { all, byId, message, renderEvent, renderFrame, renderName, renderUpload, showScreen } from './ui.js';

let state = newSession();
const video = byId('camera-video');
const camera = createCamera(video, cameraDisconnected);
const input = byId('participant-name');
const consent = byId('consent');
const leaveDialog = byId('leave-dialog');
const privacy = byId('privacy-dialog');
const photoFile = byId('photo-file');

renderEvent(event, frame);
loadFrame(frame).then(image => renderFrame(image, frame)).catch(() => {
  byId('frame-caption').textContent = 'Event frame preview unavailable';
});

function current(revision, screen) {
  return state.revision === revision && state.screen === screen;
}

function startOver() {
  window.removeEventListener('beforeunload', warnDuringUpload);
  camera.stop();
  state.upload.controller?.abort();
  clearPhotos();
  state = newSession(state.revision + 1);
  input.value = '';
  consent.checked = false;
  photoFile.value = '';
  renderName('');
  setNameError('');
  showScreen(state, 'welcome');
}

function requestReset() {
  if (['pending', 'uploading', 'retrying'].includes(state.upload.status)) {
    if (!leaveDialog.open) {
      leaveDialog.returnValue = 'stay';
      leaveDialog.showModal();
    }
    return;
  }
  startOver();
}

function clearPhotos() {
  for (const id of ['captured-image', 'final-image', 'complete-image', 'save-image']) {
    const element = byId(id);
    element.removeAttribute(id === 'save-image' ? 'href' : 'src');
  }
  if (state.original) URL.revokeObjectURL(state.original);
  if (state.photo) URL.revokeObjectURL(state.photo.url);
  state.original = null;
  state.photo = null;
}

function setNameError(error) {
  state.error = error;
  input.setAttribute('aria-invalid', String(Boolean(error)));
  message(byId('name-error'), error);
}

function enterCamera() {
  state.revision += 1;
  state.generating = false;
  state.capturing = false;
  state.consent = false;
  state.download = null;
  state.upload = newSession().upload;
  state.error = '';
  consent.checked = false;
  clearPhotos();
  showScreen(state, 'camera');
  void startCamera(state.camera.facing);
}

async function startCamera(facing, previous) {
  const revision = ++state.revision;
  state.camera = { facing, status: 'loading' };
  renderCamera('Starting your camera…');
  try {
    let next = await camera.start(facing);
    if (previous?.alternative && next.deviceId === previous.deviceId && current(revision, 'camera')) {
      next = await camera.start(facing, previous.alternative);
    }
    if (!current(revision, 'camera')) return;
    state.camera = { ...next, status: 'ready' };
    renderCamera('');
  } catch (error) {
    if (!current(revision, 'camera')) return;
    state.camera = { facing, status: 'unavailable' };
    renderCamera(cameraMessage(error));
  }
}

function cameraDisconnected() {
  if (state.screen !== 'camera') return;
  state.revision += 1;
  state.capturing = false;
  state.camera.status = 'unavailable';
  byId('countdown').textContent = '';
  byId('viewfinder').classList.remove('shutter');
  renderCamera('The camera disconnected. Try again or choose a photo.');
}

function renderCamera(statusText = byId('camera-status').textContent) {
  const ready = state.camera.status === 'ready';
  const loading = state.camera.status === 'loading';
  const busy = state.capturing;
  const canSwitch = ready && state.camera.alternative;
  byId('viewfinder').setAttribute('aria-busy', String(loading));
  video.hidden = !ready && !loading;
  video.classList.toggle('mirror', state.camera.facing === 'user');
  byId('camera-guide').hidden = !ready;
  byId('camera-message').hidden = ready;
  byId('camera-spinner').hidden = !loading;
  byId('camera-status').textContent = statusText;
  byId('countdown').hidden = !busy || !byId('countdown').textContent;
  byId('retry-camera').hidden = state.camera.status !== 'unavailable';
  byId('switch-camera').disabled = busy || !canSwitch;
  byId('capture-button').disabled = busy || !ready;
  byId('timer-button').disabled = busy || !ready;
  byId('timer-button').setAttribute('aria-pressed', String(state.timer));
  byId('choose-photo').disabled = busy;
  byId('capture-text').textContent = busy ? 'Capturing…' : 'Capture photo';
  message(byId('camera-error'), state.error);
}

function showOriginal(url) {
  state.revision += 1;
  camera.stop();
  state.capturing = false;
  state.error = '';
  byId('countdown').textContent = '';
  byId('viewfinder').classList.remove('shutter');
  state.original = url;
  byId('captured-image').src = url;
  renderGeneration();
  showScreen(state, 'review');
}

async function takePhoto() {
  if (state.capturing || state.camera.status !== 'ready') return;
  const revision = state.revision;
  state.capturing = true;
  state.error = '';
  const countdown = byId('countdown');
  renderCamera();
  try {
    if (state.timer) {
      for (let second = 3; second > 0; second -= 1) {
        countdown.textContent = String(second);
        renderCamera();
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (!current(revision, 'camera')) return;
      }
    }
    countdown.textContent = '';
    renderCamera();
    byId('viewfinder').classList.add('shutter');
    const photo = await capturePhoto(video);
    if (current(revision, 'camera')) showOriginal(URL.createObjectURL(photo));
  } catch (error) {
    if (current(revision, 'camera')) state.error = error.message;
  } finally {
    if (current(revision, 'camera')) {
      state.capturing = false;
      countdown.textContent = '';
      byId('viewfinder').classList.remove('shutter');
      renderCamera();
    }
  }
}

async function chooseFile(file) {
  if (!file || state.capturing || state.screen !== 'camera') return;
  if (!file.size || file.size > limits.sourceBytes || (file.type && !file.type.startsWith('image/')) ||
      file.type === 'image/svg+xml' || /\.svgz?$/i.test(file.name)) {
    state.error = 'Choose a photo smaller than 25 MB. JPEG, PNG or WebP work on most devices.';
    renderCamera();
    return;
  }

  const revision = ++state.revision;
  camera.stop();
  state.camera.status = 'loading';
  state.capturing = true;
  state.error = '';
  renderCamera('Opening your photo…');
  let url;
  try {
    url = await inspectPhoto(file);
    if (current(revision, 'camera')) {
      showOriginal(url);
      return;
    }
  } catch {
    if (current(revision, 'camera')) {
      state.capturing = false;
      state.camera.status = 'unavailable';
      state.error = 'This photo could not be opened. Choose a JPEG, PNG or WebP image.';
      renderCamera('Choose another photo or try the camera.');
    }
  }
  if (url) URL.revokeObjectURL(url);
}

function renderGeneration() {
  byId('generate-button').disabled = state.generating;
  byId('generate-spinner').hidden = !state.generating;
  byId('generate-text').textContent = state.generating ? 'Generating…' : 'Generate My Photo';
  byId('generation-status').textContent = state.generating ? 'Generating your event photograph.' : '';
  message(byId('review-error'), state.error);
}

async function generatePhoto() {
  if (state.generating || !state.original) return;
  const revision = state.revision;
  state.generating = true;
  state.error = '';
  renderGeneration();

  try {
    const blob = await composePhoto(state.original, state.name, frame, limits);
    if (!current(revision, 'review')) return;
    const id = captureIdentifier();
    const filename = photoFilename(state.name, id);
    state.photo = { blob, id, filename, url: URL.createObjectURL(blob) };
    state.photo.shareFile = shareableFile(state.photo);
    URL.revokeObjectURL(state.original);
    state.original = null;
    byId('captured-image').removeAttribute('src');
    byId('final-image').src = state.photo.url;
    consent.disabled = blob.size > limits.uploadBytes;
    byId('consent-note').textContent = consent.disabled
      ? 'Cloud upload is unavailable for this PNG (4 MiB limit). Download the full-resolution photo below.'
      : 'Optional. You can download your photo either way.';
    byId('download-button').disabled = false;
    for (const button of all('[data-share]')) button.hidden = !state.photo.shareFile;
    for (const error of all('[data-share-error]')) message(error, '');
    showScreen(state, 'final');
  } catch (error) {
    if (current(revision, 'review')) state.error = error.message;
  } finally {
    if (state.revision === revision) {
      state.generating = false;
      renderGeneration();
    }
  }
}

function downloadPhoto() {
  if (state.screen !== 'final' || !state.photo || state.download) return;
  byId('download-button').disabled = true;
  try {
    state.download = startDownload(state.photo) ? 'initiated' : 'fallback';
  } catch {
    state.download = 'fallback';
  }

  byId('complete-image').src = state.photo.url;
  byId('save-image').href = state.photo.url;
  byId('download-status').textContent = state.download === 'initiated'
    ? 'Download requested. Check your browser’s downloads.'
    : 'Open the PNG below and use your browser’s save option.';
  state.upload.status = state.consent ? 'pending' : 'not-requested';
  renderUpload(state.upload, maxUploadAttempts);
  showScreen(state, 'complete');
  if (state.consent) void saveToDrive();
}

function warnDuringUpload(event) {
  event.preventDefault();
  event.returnValue = '';
}

function captureIdentifier() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

async function saveToDrive() {
  const { photo, name, consent: approved, upload } = state;
  if (!approved || !photo || upload.controller || upload.attempts >= maxUploadAttempts) return;

  const controller = new AbortController();
  upload.controller = controller;
  window.addEventListener('beforeunload', warnDuringUpload);
  try {
    for (let attempt = 0; attempt < maxAutomaticAttempts && upload.attempts < maxUploadAttempts; attempt += 1) {
      upload.status = upload.attempts ? 'retrying' : 'uploading';
      upload.message = '';
      upload.attempts += 1;
      renderUpload(upload, maxUploadAttempts);
      try {
        upload.fileId = await uploadPhoto(photo, name, approved, controller.signal);
        if (controller.signal.aborted) return;
        upload.status = 'uploaded';
        break;
      } catch (error) {
        if (controller.signal.aborted) return;
        upload.retryable = Boolean(error.retryable);
        if (!upload.retryable || (error.wait ?? 0) > 8000 ||
            attempt + 1 >= maxAutomaticAttempts || upload.attempts >= maxUploadAttempts) {
          upload.status = 'failed';
          upload.message = error.message;
          break;
        }
        upload.status = 'retrying';
        renderUpload(upload, maxUploadAttempts);
        const backoff = 800 * 2 ** attempt + Math.random() * 400;
        await abortableDelay(Math.max(error.wait ?? 0, backoff), controller.signal);
      }
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      upload.status = 'failed';
      upload.message = error.message;
    }
  } finally {
    upload.controller = null;
    if (state.upload === upload) window.removeEventListener('beforeunload', warnDuringUpload);
    if (!controller.signal.aborted) renderUpload(upload, maxUploadAttempts);
  }
}

byId('name-form').addEventListener('submit', event => {
  event.preventDefault();
  const result = validateName(input.value);
  setNameError(result.error ?? '');
  if (!result.name) {
    input.focus();
    return;
  }
  state.name = result.name;
  input.value = result.name;
  renderName(result.name);
  enterCamera();
});
input.addEventListener('input', () => {
  if (state.error) setNameError('');
});

byId('camera-back').addEventListener('click', () => {
  state.revision += 1;
  state.capturing = false;
  state.error = '';
  camera.stop();
  byId('countdown').textContent = '';
  byId('viewfinder').classList.remove('shutter');
  showScreen(state, 'welcome');
  input.focus({ preventScroll: true });
});
byId('retry-camera').addEventListener('click', () => {
  state.error = '';
  void startCamera(state.camera.facing);
});
byId('switch-camera').addEventListener('click', () => {
  state.error = '';
  const previous = state.camera;
  const opposite = previous.facing === 'user' ? 'environment' : 'user';
  void startCamera(opposite, previous);
});
byId('capture-button').addEventListener('click', takePhoto);
byId('timer-button').addEventListener('click', () => {
  state.timer = !state.timer;
  renderCamera();
});
byId('choose-photo').addEventListener('click', () => photoFile.click());
photoFile.addEventListener('change', () => {
  const [file] = photoFile.files;
  photoFile.value = '';
  void chooseFile(file);
});
for (const button of all('[data-retake]')) button.addEventListener('click', enterCamera);

byId('generate-button').addEventListener('click', generatePhoto);
consent.addEventListener('change', () => { state.consent = consent.checked; });
byId('download-button').addEventListener('click', downloadPhoto);
byId('retry-upload').addEventListener('click', saveToDrive);
for (const button of all('[data-share]')) {
  button.addEventListener('click', async () => {
    if (!state.photo?.shareFile) return;
    const errorMessage = button.closest('.screen').querySelector('[data-share-error]');
    message(errorMessage, '');
    button.disabled = true;
    try {
      await sharePhoto(state.photo.shareFile);
    } catch (error) {
      if (error.name !== 'AbortError') message(errorMessage, 'Sharing is unavailable. Use the PNG download or save option.');
    } finally {
      button.disabled = false;
    }
  });
}

for (const button of all('[data-privacy]')) button.addEventListener('click', () => privacy.showModal());
byId('home-button').addEventListener('click', requestReset);
byId('new-session').addEventListener('click', requestReset);
leaveDialog.addEventListener('close', () => {
  if (leaveDialog.returnValue === 'leave') startOver();
});

window.addEventListener('pagehide', () => {
  state.revision += 1;
  camera.stop();
  state.upload.controller?.abort();
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  if (state.screen === 'camera') {
    state.capturing = false;
    state.camera.status = 'unavailable';
    byId('countdown').textContent = '';
    byId('viewfinder').classList.remove('shutter');
    renderCamera('The camera paused. Try again or choose a photo.');
  }
  if (state.generating) {
    state.generating = false;
    renderGeneration();
  }
  if (['pending', 'uploading', 'retrying'].includes(state.upload.status)) {
    state.upload.status = 'failed';
    state.upload.retryable = true;
    state.upload.message = 'Upload tracking was interrupted. You can retry.';
    renderUpload(state.upload, maxUploadAttempts);
  }
});
