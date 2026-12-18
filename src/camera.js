import { limits } from './config.js';
import { canvasToPng } from './canvas.js';

function stopTracks(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

export function cameraMessage(error) {
  const messages = {
    NotAllowedError: 'Camera access was blocked. Allow it in your browser settings or choose a photo.',
    NotFoundError: 'No camera was found. You can choose a photo from your device.',
    OverconstrainedError: 'That camera is unavailable. Try again or choose a photo.',
    NotReadableError: 'The camera is busy or unavailable. Close other camera apps and try again.',
    TimeoutError: 'The camera took too long to respond. Try again or choose a photo.',
    UnsupportedError: 'Camera access requires a supported browser on a secure connection. You can choose a photo instead.',
  };
  return messages[error.name] ?? 'The camera could not start. Try again or choose a photo.';
}

export function createCamera(video, onEnded, devices = navigator.mediaDevices) {
  let stream;
  let request;
  let lastRelease = -Infinity;

  function stop() {
    request?.abort();
    request = null;
    video.pause();
    if (stream) lastRelease = performance.now();
    stopTracks(stream);
    stream = null;
    video.srcObject = null;
  }

  async function start(facing = 'environment', deviceId) {
    stop();
    if (!devices?.getUserMedia) throw new DOMException('Camera unavailable', 'UnsupportedError');

    const controller = new AbortController();
    request = controller;
    const selected = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: facing } };
    try {
      const size = { width: { ideal: 1920 }, resizeMode: { ideal: 'none' } };
      let nextStream;
      try {
        nextStream = await devices.getUserMedia({ audio: false, video: { ...size, ...selected } });
      } catch (error) {
        const reopening = performance.now() - lastRelease < 2500 && ['NotFoundError', 'NotReadableError'].includes(error.name);
        if (!reopening) throw error;
        // Give the browser time to release the previous stream before reopening.
        await new Promise((resolve) => setTimeout(resolve, 300));
        controller.signal.throwIfAborted();
        nextStream = await devices.getUserMedia({ audio: false, video: deviceId ? { ...size, ...selected } : size });
      }
      if (controller.signal.aborted) {
        stopTracks(nextStream);
        controller.signal.throwIfAborted();
      }
      stream = nextStream;
      video.srcObject = stream;
      await waitForVideo(video, controller.signal);
      const track = nextStream.getVideoTracks()[0];
      const settings = track.getSettings();
      const inputs = await videoInputs(devices);
      controller.signal.throwIfAborted();
      if (track.readyState !== 'live') throw new DOMException('Camera disconnected', 'NotReadableError');
      track.addEventListener('ended', () => {
        stop();
        onEnded();
      }, { once: true, signal: controller.signal });
      const activeId = settings.deviceId ?? deviceId;
      const other = inputs.length > 1 && inputs.find(input => input.deviceId && input.deviceId !== activeId);
      return { facing: settings.facingMode ?? facing, deviceId: activeId, alternative: other?.deviceId };
    } catch (error) {
      if (request === controller) stop();
      throw error;
    }
  }

  return { start, stop };
}

async function videoInputs(devices) {
  try {
    return (await devices.enumerateDevices()).filter(device => device.kind === 'videoinput');
  } catch {
    return [];
  }
}

function waitForVideo(video, signal) {
  return new Promise((resolve, reject) => {
    const events = ['loadeddata', 'playing', 'resize'];
    const timeout = setTimeout(() => finish(reject, new DOMException('Camera timed out', 'TimeoutError')), 12000);
    const onAbort = () => finish(reject, signal.reason);

    function finish(complete, value) {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      for (const event of events) video.removeEventListener(event, checkReady);
      complete(value);
    }

    function checkReady() {
      if (video.readyState >= 2 && video.videoWidth && video.videoHeight && !video.paused) finish(resolve);
    }

    signal.addEventListener('abort', onAbort, { once: true });
    for (const event of events) video.addEventListener(event, checkReady);
    video.play().then(checkReady, (error) => finish(reject, error));
  });
}

export async function capturePhoto(video, onCaptured) {
  if (!video.videoWidth || !video.videoHeight) throw new Error('The camera is still getting ready. Try again.');
  if (Math.max(video.videoWidth, video.videoHeight) > limits.canvasEdge || video.videoWidth * video.videoHeight > limits.canvasPixels) {
    throw new Error('This camera resolution is too large for this device. Choose a photo from your gallery.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This device could not allocate the camera photo.');
    context.drawImage(video, 0, 0);
    onCaptured();
    return await canvasToPng(canvas);
  } finally {
    canvas.width = canvas.height = 0;
  }
}
