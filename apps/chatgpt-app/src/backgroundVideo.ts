export const CODEX_BACKGROUND_VIDEO_TYPE = 'video/mp4';
export const CODEX_BACKGROUND_VIDEO_MAX_BYTES = 40 * 1024 * 1024;
export const CODEX_BACKGROUND_VIDEO_NODE_ID = 'woodfish-codex-background-video';
export const CODEX_BACKGROUND_VIDEO_READY = 'data-woodfish-background-video-ready';
export const CODEX_BACKGROUND_VIDEO_STILL = 'data-woodfish-background-video-still';
export const CODEX_BACKGROUND_VIDEO_FRAME = 'data-woodfish-background-video-frame';

export function isBackgroundMp4(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp') {
    return false;
  }
  const brand = String.fromCharCode(...bytes.subarray(8, 12));
  return /^(isom|iso[2-9]|mp4[12]|M4V |avc1|dash|MSNV)$/.test(brand);
}
