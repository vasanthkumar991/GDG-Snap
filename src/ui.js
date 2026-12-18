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

export function renderEvent(event) {
  document.title = event.appName;
  byId('home-button').setAttribute('aria-label', event.appName + ' home');
  for (const node of all('[data-event]')) node.textContent = event[node.dataset.event];
  if (event.logo) byId('brand-mark').src = event.logo;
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
