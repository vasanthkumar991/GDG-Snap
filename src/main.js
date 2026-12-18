import './styles/base.css';
import './styles/components.css';
import './styles/screens.css';
import './styles/animations.css';
import { event, limits } from './config.js';
import { validateName } from '../shared/validation.js';
import { photoFilename } from '../shared/filename.js';
import { cameraMessage, capturePhoto, createCamera } from './camera.js';
import { composePhoto, loadImage } from './canvas.js';
import { detectFrame, releaseVision } from './frame-detector.js';
import { createPlacement } from './placement.js';
import { inspectPhoto } from './validation.js';
import { startDownload } from './download.js';
import { shareableFile, sharePhoto } from './share.js';
import { newSession } from './state.js';
import { abortableDelay, maxAutomaticAttempts, maxUploadAttempts, uploadPhoto } from './upload.js';
import { all, byId, message, renderEvent, renderUpload, showScreen } from './ui.js';

let state = newSession();
const video = byId('camera-video');
const camera = createCamera(video, cameraDisconnected);
const input = byId('participant-name');
const consent = byId('consent');
const leaveDialog = byId('leave-dialog');
const privacy = byId('privacy-dialog');
const photoFile = byId('photo-file');

const placement = createPlacement(personalize);
renderEvent(event);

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
  placement.close();
  state.processing?.abort();
  state.processing = null;
  for (const id of ['captured-image', 'final-image', 'complete-image']) byId(id).removeAttribute('src');
  for (const id of ['save-image', 'save-original']) byId(id).removeAttribute('href');
  if (state.original) URL.revokeObjectURL(state.original);
  if (state.photo) URL.revokeObjectURL(state.photo.url);
  state.original = state.photo = state.image = state.placement = null;
}

function setNameError(error) {
  state.error = error;
  input.setAttribute('aria-invalid', String(Boolean(error)));
  message(byId('name-error'), error);
}

function enterCamera(openStream = true) {
  state.revision += 1;
  state.capturing = false;
  state.consent = false;
  state.download = null;
  state.upload = newSession().upload;
  state.error = '';
  consent.checked = false;
  clearPhotos();
  showScreen(state, 'camera');
  if (openStream) void startCamera(state.camera.facing);
  else {
    state.camera.status = 'unavailable';
    renderCamera('Choose a photo from your device.');
  }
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

async function showOriginal(url, decodedImage) {
  const revision = ++state.revision;
  camera.stop();
  state.capturing = false;
  state.error = '';
  byId('countdown').textContent = '';
  byId('viewfinder').classList.remove('shutter');
  state.original = url;
  byId('captured-image').src = url;
  byId('save-original').href = url;
  review('Detecting the GDG frame…');
  const controller = new AbortController();
  state.processing = controller;
  try {
    const image = decodedImage ?? await loadImage(url);
    if (!current(revision, 'review')) return;
    const { naturalWidth: width, naturalHeight: height } = image;
    if (Math.max(width, height) > limits.canvasEdge || width * height > limits.canvasPixels) {
      reviewFailure('This photo is too large for full-resolution personalization. Open the original or retake the photo.');
      return;
    }
    state.image = image;
    const result = await detectFrame(image, controller.signal);
    if (!current(revision, 'review')) return;
    if (result.points) {
      state.processing = null;
      await personalize(result.points, result.ratio);
    } else {
      reviewFailure("We couldn't accurately locate the name area.", result.reason);
    }
  } catch (error) {
    if (current(revision, 'review')) reviewFailure(error.message);
  } finally {
    if (state.processing === controller) state.processing = null;
  }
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
    const photo = await capturePhoto(video, camera.stop);
    if (current(revision, 'camera')) void showOriginal(URL.createObjectURL(photo));
  } catch (error) {
    if (current(revision, 'camera')) {
      state.error = error.message;
      if (!video.srcObject) {
        state.camera.status = 'unavailable';
        renderCamera('Try the camera again or choose a photo.');
      }
    }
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
  let original;
  try {
    original = await inspectPhoto(file);
    if (current(revision, 'camera')) {
      void showOriginal(original.url, original.image);
      return;
    }
  } catch (error) {
    if (current(revision, 'camera')) {
      state.capturing = false;
      state.camera.status = 'unavailable';
      state.error = error.message;
      renderCamera('Choose another photo or try the camera.');
    }
  }
  if (original) URL.revokeObjectURL(original.url);
}

function review(status) {
  byId('review-title').textContent = 'Processing photo';
  byId('generation-status').textContent = status;
  message(byId('review-error'), '');
  for (const id of ['review-adjust', 'edit-name-form', 'retry-personalize', 'save-original']) byId(id).hidden = true;
  showScreen(state, 'review', state.screen !== 'review');
}

function reviewFailure(error, detail = '', edit = false) {
  byId('review-title').textContent = 'Check photo placement';
  byId('generation-status').textContent = detail;
  message(byId('review-error'), error);
  byId('review-adjust').hidden = !state.image;
  byId('save-original').hidden = !state.original;
  byId('retry-personalize').hidden = !state.placement || edit;
  byId('edit-name-form').hidden = !edit;
  byId('edit-name').value = state.name;
  message(byId('edit-error'), '');
  if (state.screen !== 'review') showScreen(state, 'review');
}

function adjustPlacement() {
  if (!state.image || state.processing) return;
  showScreen(state, 'placement');
  placement.open(state.image, state.name, state.placement?.points, state.placement?.ratio);
}

async function personalize(points, ratio) {
  if (state.processing || !state.image) return;
  const revision = state.revision;
  const controller = new AbortController();
  state.processing = controller;
  state.placement = { points, ratio };
  placement.close();
  review('Personalizing your photo…');
  try {
    // Let the processing state paint before allocating the full-size export canvas.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (!current(revision, 'review')) return;
    const blob = await composePhoto(state.image, state.name, points, ratio);
    if (!current(revision, 'review')) return;
    if (state.photo) URL.revokeObjectURL(state.photo.url);
    const id = captureIdentifier();
    const filename = photoFilename(state.name, id);
    state.photo = { blob, id, filename, url: URL.createObjectURL(blob) };
    state.photo.shareFile = shareableFile(state.photo);
    byId('final-image').src = state.photo.url;
    state.consent = consent.checked = false;
    consent.disabled = blob.size > limits.uploadBytes;
    byId('consent-note').textContent = consent.disabled
      ? 'Drive backup is unavailable for this PNG (4 MiB limit). Your full-resolution download is available.'
      : 'Optional. You can download your photo either way.';
    byId('download-button').disabled = false;
    for (const button of all('[data-share]')) button.hidden = !state.photo.shareFile;
    for (const error of all('[data-share-error]')) message(error, '');
    showScreen(state, 'final');
  } catch (error) {
    if (current(revision, 'review')) reviewFailure(error.message, '', /fit legibly|alternate spelling/.test(error.message));
  } finally {
    if (state.processing === controller) state.processing = null;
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
  byId('final-image').removeAttribute('src');
  byId('captured-image').removeAttribute('src');
  byId('save-original').removeAttribute('href');
  URL.revokeObjectURL(state.original);
  state.original = state.image = state.placement = null;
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

function acceptName() {
  const result = validateName(input.value);
  setNameError(result.error ?? '');
  if (!result.name) {
    input.focus();
    return false;
  }
  state.name = input.value = result.name;
  input.blur();
  return true;
}

byId('name-form').addEventListener('submit', event => {
  event.preventDefault();
  if (acceptName()) enterCamera();
});
byId('welcome-upload').addEventListener('click', () => {
  if (!acceptName()) return;
  enterCamera(false);
  photoFile.click();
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
for (const button of all('[data-retake]')) button.addEventListener('click', () => enterCamera());

for (const button of all('[data-adjust]')) button.addEventListener('click', adjustPlacement);
byId('retry-personalize').addEventListener('click', () => {
  if (state.placement) void personalize(state.placement.points, state.placement.ratio);
});
byId('placement-edit').addEventListener('click', () => {
  const draft = placement.draft();
  if (draft) state.placement = draft;
  placement.close();
  reviewFailure('', '', true);
  byId('edit-name').focus();
});
byId('edit-name-form').addEventListener('submit', event => {
  event.preventDefault();
  const result = validateName(byId('edit-name').value);
  message(byId('edit-error'), result.error ?? '');
  if (!result.name) return;
  state.name = input.value = result.name;
  byId('edit-name').blur();
  adjustPlacement();
});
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
  if (state.processing) {
    state.interrupted = true;
    state.processing.abort();
  }
  releaseVision();
  if (state.screen === 'placement') {
    state.placement = placement.draft() ?? state.placement;
    placement.close();
  }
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
  if (state.interrupted) {
    state.interrupted = false;
    state.processing = null;
    reviewFailure('Processing was interrupted. Adjust the placement or retake the photo.');
  }
  if (state.screen === 'placement') adjustPlacement();
  if (['pending', 'uploading', 'retrying'].includes(state.upload.status)) {
    state.upload.status = 'failed';
    state.upload.retryable = true;
    state.upload.message = 'Upload tracking was interrupted. You can retry.';
    renderUpload(state.upload, maxUploadAttempts);
  }
});
