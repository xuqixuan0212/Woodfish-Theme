import {
  blurBackgroundImage,
  createBackgroundLayer,
  StyleManager,
} from '@woodfish/renderer-runtime';
import {
  CODEX_BACKGROUND_VIDEO_FRAME,
  CODEX_BACKGROUND_VIDEO_NODE_ID,
  CODEX_BACKGROUND_VIDEO_READY,
  CODEX_BACKGROUND_VIDEO_STILL,
  CODEX_BACKGROUND_VIDEO_TYPE,
} from '../backgroundVideo';
import {
  CODEX_DEFAULT_BACKGROUND_ID,
  CODEX_GRADIENT_BACKGROUND_ID,
  CodexCoreView,
} from '../settings';
import { BackgroundStore } from './background';

const VIDEO_CHECK_MS = 1000;
const VIDEO_MISSED_CHECKS = 5;
type BackgroundView = CodexCoreView['background'];

const isForeground = (): boolean => !document.hidden && document.hasFocus();

function captureVideoFrame(video: HTMLVideoElement, frame: HTMLCanvasElement): void {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return;
  const context = frame.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!context) return;
  try {
    if (frame.width !== video.videoWidth) frame.width = video.videoWidth;
    if (frame.height !== video.videoHeight) frame.height = video.videoHeight;
    context.drawImage(video, 0, 0);
    frame.setAttribute(CODEX_BACKGROUND_VIDEO_FRAME, '');
  } catch {
    // A decoded frame may become unavailable as the window loses focus. Keep the last copy.
  }
}

function watchVideoPlayback(
  node: HTMLVideoElement,
  frame: HTMLCanvasElement,
  pauseWhenUnfocused: () => boolean,
  showVideo: () => void,
  fail: (reason: string) => void
): { sync: () => Promise<void>; dispose: () => void } {
  const listeners = new AbortController();
  const { signal } = listeners;
  let ready = false;
  let starting = false;
  let previousFrames = 0;
  let missedChecks = 0;
  let lastCapture = 0;
  const shouldPause = (): boolean => pauseWhenUnfocused() && !isForeground();
  const shouldShowStill = (): boolean => document.hidden || shouldPause();

  function holdFrame(): void {
    if (node.hasAttribute(CODEX_BACKGROUND_VIDEO_STILL)) return;
    if (!document.hidden) captureVideoFrame(node, frame);
    node.setAttribute(CODEX_BACKGROUND_VIDEO_STILL, '');
  }

  async function sync(): Promise<void> {
    missedChecks = 0;
    if (shouldShowStill()) holdFrame();
    if (ready && shouldPause()) {
      if (!node.paused) node.pause();
      return;
    }
    if (starting) return;
    if (!node.paused) {
      if (!shouldShowStill()) node.removeAttribute(CODEX_BACKGROUND_VIDEO_STILL);
      return;
    }
    starting = true;
    try {
      await node.play();
    } catch (error) {
      const interruptedInBackground =
        !isForeground() && error instanceof DOMException && error.name === 'AbortError';
      if (!signal.aborted && !interruptedInBackground) {
        fail('视频无法开始播放');
      }
      return;
    } finally {
      starting = false;
    }
    if (signal.aborted) return;
    if (!ready) {
      ready = true;
      showVideo();
    }
    if (shouldShowStill()) holdFrame();
    else node.removeAttribute(CODEX_BACKGROUND_VIDEO_STILL);
    if (shouldPause()) node.pause();
  }

  const onActivityChange = (): void => {
    void sync();
  };
  node.addEventListener('error', () => fail('视频解码失败'), { signal });
  node.addEventListener('ended', () => fail('视频意外停止'), { signal });
  node.addEventListener('loadeddata', () => captureVideoFrame(node, frame), { signal });
  document.addEventListener('visibilitychange', onActivityChange, { signal });
  window.addEventListener('focus', onActivityChange, { signal });
  window.addEventListener('blur', onActivityChange, { signal });
  const timer = window.setInterval(() => {
    if (!isForeground()) {
      missedChecks = 0;
      return;
    }
    const quality = node.getVideoPlaybackQuality();
    const frames = quality.totalVideoFrames - quality.droppedVideoFrames;
    const now = performance.now();
    if (frames !== previousFrames && now - lastCapture >= 2000) {
      captureVideoFrame(node, frame);
      lastCapture = now;
    }
    missedChecks = frames !== previousFrames ? 0 : missedChecks + 1;
    previousFrames = frames;
    if (missedChecks >= VIDEO_MISSED_CHECKS) fail('视频连续 5 秒没有新画面');
  }, VIDEO_CHECK_MS);
  return {
    sync,
    dispose(): void {
      listeners.abort();
      window.clearInterval(timer);
    },
  };
}

export function createCodexBackgroundLayer(
  styles: StyleManager,
  store: BackgroundStore,
  reportVideoFailure: (reason: string) => void
): {
  show: (bg: BackgroundView) => Promise<void>;
  fallbackVideo: (backgroundId: string) => void;
  dispose: () => void;
} {
  const image = createBackgroundLayer(styles);
  let video: {
    id: string;
    node: HTMLVideoElement;
    frame: HTMLCanvasElement;
    url: string;
    playback: ReturnType<typeof watchVideoPlayback>;
  } | null = null;
  let selected: BackgroundView | null = null;
  let failedVideoId: string | null = null;
  let wanted: string | null = null;
  let revision = 0;

  const loadDefault = (): Promise<Blob> => store.get(CODEX_DEFAULT_BACKGROUND_ID);

  function showImage(bg: BackgroundView, key: string, load: () => Promise<Blob>): Promise<void> {
    return image.show(key, load, (picture) =>
      blurBackgroundImage(picture, bg, { width: window.innerWidth, height: window.innerHeight })
    );
  }

  function clearVideo(): void {
    if (!video) return;
    video.playback.dispose();
    video.node.pause();
    video.node.remove();
    video.frame.remove();
    video.node.removeAttribute('src');
    video.node.load();
    URL.revokeObjectURL(video.url);
    video = null;
  }

  function dispose(): void {
    revision += 1;
    selected = null;
    failedVideoId = null;
    wanted = null;
    clearVideo();
    image.dispose();
  }

  function useFallback(id: string, reason: string): void {
    if (selected?.image !== id || wanted === null || failedVideoId === id) return;
    revision += 1;
    failedVideoId = id;
    void showImage(selected, wanted, loadDefault).catch(() => undefined);
    reportVideoFailure(reason);
  }

  function failVideo(node: HTMLVideoElement, reason: string): void {
    if (video?.node !== node) return;
    const id = video.id;
    clearVideo();
    useFallback(id, reason);
  }

  return {
    async show(bg: BackgroundView): Promise<void> {
      if (!bg.enabled || bg.image === CODEX_GRADIENT_BACKGROUND_ID) return dispose();
      const pauseChanged = selected?.pauseVideoWhenUnfocused !== bg.pauseVideoWhenUnfocused;
      if (selected?.image !== bg.image) failedVideoId = null;
      selected = bg;
      if (video?.id === bg.image && pauseChanged) void video.playback.sync();
      const key = `${bg.image}|${bg.blur}|${bg.saturate}|${bg.size}`;
      if (wanted === key) return;
      wanted = key;
      const request = ++revision;
      if (video?.id === bg.image) return;

      const picture = await (failedVideoId === bg.image
        ? loadDefault()
        : store.get(bg.image).catch(loadDefault));
      if (revision !== request) return;
      clearVideo();
      if (picture.type !== CODEX_BACKGROUND_VIDEO_TYPE) {
        await showImage(bg, key, () => Promise.resolve(picture));
        return;
      }

      const node = document.createElement('video');
      const url = URL.createObjectURL(picture);
      node.id = CODEX_BACKGROUND_VIDEO_NODE_ID;
      node.style.display = 'none';
      node.muted = true;
      node.loop = true;
      node.playsInline = true;
      node.setAttribute('aria-hidden', 'true');
      node.src = url;
      const frame = document.createElement('canvas');
      frame.style.display = 'none';
      frame.setAttribute('aria-hidden', 'true');
      const playback = watchVideoPlayback(
        node,
        frame,
        () => selected?.pauseVideoWhenUnfocused === true,
        () => {
          image.dispose();
          node.setAttribute(CODEX_BACKGROUND_VIDEO_READY, '');
        },
        (reason) => failVideo(node, reason)
      );
      video = { id: bg.image, node, frame, url, playback };
      document.body.prepend(node, frame);
      await playback.sync();
    },
    fallbackVideo(backgroundId): void {
      if (selected?.image !== backgroundId || !isForeground()) return;
      clearVideo();
      useFallback(backgroundId, 'GPU 进程已重启');
    },
    dispose,
  };
}
