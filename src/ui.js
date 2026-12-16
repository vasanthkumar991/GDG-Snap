export const byId = id => document.getElementById(id);
export const all = selector => Array.from(document.querySelectorAll(selector));

export function message(element, text) {
  element.textContent = text;
  element.hidden = !text;
}

export function showScreen(state, screen, focus = true) {
  state.screen = screen;
  for (const section of all('main > .screen')) section.hidden = section.id !== screen;
  if (focus) {
    byId(screen + '-title')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

export function renderEvent(event, frame) {
  document.title = event.appName;
  byId('home-button').setAttribute('aria-label', event.appName + ' home');
  for (const id of ['print-example', 'print-name']) byId(id).hidden = !frame.placeholder;
  for (const node of all('[data-event]')) node.textContent = event[node.dataset.event];
  for (const node of all('[data-event-date]')) node.dateTime = event.date;
  if (event.logo) byId('brand-mark').src = event.logo;
  byId('placeholder-note').hidden = !frame.placeholder;
  byId('frame-caption').textContent = frame.placeholder ? 'Temporary event frame' : event.name + ' event frame';

  const removal = byId('privacy-removal');
  removal.textContent = event.privacy.contactInstructions ?? 'Ask the event organizers to remove a photo from the collection.';
  if (event.privacy.contactEmail) {
    const email = document.createElement('a');
    email.href = 'mailto:' + event.privacy.contactEmail;
    email.textContent = event.privacy.contactEmail;
    removal.append(' ', email);
  }
  message(byId('privacy-retention'), event.privacy.retention ?? 'The organizers have yet to publish the retention period.');
}

export function renderName(name) {
  for (const node of all('[data-participant]')) {
    node.dir = 'auto';
    node.textContent = name;
  }
  byId('print-name').textContent = name || 'Your name here';
}

export function renderFrame(image, config) {
  const preview = byId('frame-preview');
  const print = preview.parentElement;
  const width = config.width ?? (config.height ? config.height * image.naturalWidth / image.naturalHeight : image.naturalWidth);
  const height = config.height ?? width * image.naturalHeight / image.naturalWidth;
  print.dataset.mode = config.mode;
  print.style.setProperty('--print-aspect', width + ' / ' + height);
  for (const [prefix, area] of [['photo', config.photo], ['name', config.name]]) {
    print.style.setProperty('--' + prefix + '-left', (area.x / width) * 100 + '%');
    print.style.setProperty('--' + prefix + '-top', (area.y / height) * 100 + '%');
    print.style.setProperty('--' + prefix + '-width', (area.width / width) * 100 + '%');
    print.style.setProperty('--' + prefix + '-height', (area.height / height) * 100 + '%');
  }
  preview.src = image.src;
  print.classList.add('has-frame');
}

const uploadText = {
  'not-requested': 'No copy was requested.',
  pending: 'Preparing your upload…',
  uploading: 'Saving your photo to the event collection…',
  uploaded: 'Saved to the official event collection.',
  retrying: 'Retrying the upload…',
  failed: 'The event collection could not save your photo.',
};

export function renderUpload(upload, maxAttempts) {
  const status = byId('upload-status');
  status.textContent = upload.message || uploadText[upload.status];
  status.dataset.status = upload.status;
  status.classList.toggle('error', upload.status === 'failed');
  byId('retry-upload').hidden = upload.status !== 'failed' || !upload.retryable || upload.attempts >= maxAttempts;
}
