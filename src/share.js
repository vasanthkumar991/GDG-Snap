export function shareableFile(photo) {
  if (!navigator.share || !navigator.canShare || typeof File !== 'function') return null;
  try {
    const file = new File([photo.blob], photo.filename, { type: 'image/png' });
    return navigator.canShare({ files: [file] }) ? file : null;
  } catch {
    return null;
  }
}

export async function sharePhoto(file) {
  await navigator.share({ files: [file] });
}
