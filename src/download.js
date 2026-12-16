export function startDownload(photo) {
  const link = document.createElement('a');
  if (!('download' in link)) return false;

  link.href = photo.url;
  link.download = photo.filename;
  document.body.append(link);
  try {
    link.click();
    return true;
  } finally {
    link.remove();
  }
}
