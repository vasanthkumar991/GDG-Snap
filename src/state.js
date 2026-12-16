export function newSession(revision = 0) {
  return {
    revision,
    screen: 'welcome',
    name: '',
    camera: { status: 'idle', facing: 'user' },
    timer: false,
    capturing: false,
    generating: false,
    original: null,
    photo: null,
    consent: false,
    download: null,
    upload: { status: 'not-requested', attempts: 0, controller: null, message: '' },
    error: '',
  };
}
