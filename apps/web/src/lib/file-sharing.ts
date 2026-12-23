export interface ShareableFile {
  name: string;
  blob: Blob;
}

export interface ShareableFileInfo {
  name: string;
  type: string;
}

export function supportsFileSharing(files: ShareableFileInfo[]): boolean {
  if (!navigator.share || !navigator.canShare) return false;
  return navigator.canShare({
    files: files.map(({ name, type }) => new File([], name, { type })),
  });
}

export async function copyShareText(text: string): Promise<boolean> {
  if (!text) return true;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Try the browser's synchronous clipboard command below.
    }
  }
  const input = document.createElement('textarea');
  input.value = text;
  input.setAttribute('readonly', '');
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.append(input);
  input.select();
  const copied = document.execCommand('copy');
  input.remove();
  return copied;
}

export async function shareOrDownloadFiles(
  files: ShareableFile[],
  title: string,
  text: string,
): Promise<{ method: 'shared' | 'downloaded'; textCopied: boolean }> {
  const nativeFiles = files.map(
    ({ name, blob }) => new File([blob], name, { type: blob.type }),
  );
  const shareData: ShareData = { title, text, files: nativeFiles };
  if (navigator.share && navigator.canShare?.({ files: nativeFiles })) {
    await navigator.share(shareData);
    return { method: 'shared', textCopied: true };
  }

  const copyPromise = copyShareText(text);
  for (const [index, file] of files.entries()) {
    const url = URL.createObjectURL(file.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    if (index < files.length - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
  }
  return { method: 'downloaded', textCopied: await copyPromise };
}

export function triggerBlobDownload(
  blob: Blob,
  filename: string,
  revokeDelayMs = 4_000,
): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), revokeDelayMs);
}

export async function downloadFiles(
  files: Array<{ name: string; url: string }>,
): Promise<void> {
  for (const [index, file] of files.entries()) {
    const link = document.createElement('a');
    link.href = file.url;
    link.download = file.name;
    link.click();
    if (index < files.length - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
  }
}
