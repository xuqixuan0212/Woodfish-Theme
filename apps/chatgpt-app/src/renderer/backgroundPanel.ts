import {
  DEFAULT_BACKGROUND,
  needsBackgroundCompression,
  readBackgroundImageInfo,
} from '@woodfish/theme-core';
import {
  BackgroundImageError,
  buildBackgroundFillImage,
  resizeBackgroundImage,
} from '@woodfish/renderer-runtime';
import {
  CODEX_BACKGROUND_VIDEO_MAX_BYTES,
  CODEX_BACKGROUND_VIDEO_TYPE,
  isBackgroundMp4,
} from '../backgroundVideo';
import { CodexBackgroundEntry } from '../protocol';
import {
  CODEX_DEFAULT_BACKGROUND_ID,
  CODEX_GRADIENT_BACKGROUND_ID,
  CodexBackgroundId,
} from '../settings';
import { BackgroundStore } from './background';
import { Look, element, labelBlock, switchControl } from './panelDom';

export interface BackgroundPanelOptions {
  image: () => CodexBackgroundId;
  choose: (image: CodexBackgroundId) => void;
  pauseVideoWhenUnfocused: () => boolean;
  setPauseVideoWhenUnfocused: (pause: boolean) => void;
  store: BackgroundStore;
}

export interface BackgroundSection {
  rows: HTMLElement[];
  sync: () => void;
  dispose: () => void;
}

export async function prepareBackgroundUpload(file: Blob): Promise<Blob> {
  const head = new Uint8Array(await file.slice(0, 30).arrayBuffer());
  if (isBackgroundMp4(head)) {
    if (file.size > CODEX_BACKGROUND_VIDEO_MAX_BYTES) {
      throw new BackgroundImageError('MP4 视频需在 40 MB 以内');
    }
    return file.slice(0, file.size, CODEX_BACKGROUND_VIDEO_TYPE);
  }
  const info = readBackgroundImageInfo(head);
  // Animated WebP uses a VP8X header with the animation flag set.
  if (
    info?.type === 'image/webp' &&
    String.fromCharCode(...head.subarray(12, 16)) === 'VP8X' &&
    (head[20] & 0x02) !== 0
  ) {
    if (needsBackgroundCompression(info, file.size)) {
      throw new BackgroundImageError('动态 WebP 需在 3 MB 以内，最长边不超过 2560 像素');
    }
    return file.slice(0, file.size, info.type);
  }
  return resizeBackgroundImage(file);
}

const isBackgroundFileType = (type: string): boolean =>
  type.startsWith('image/') || type === CODEX_BACKGROUND_VIDEO_TYPE;

export function buildBackgroundSection(
  look: Look,
  options: BackgroundPanelOptions
): BackgroundSection {
  const { store } = options;
  let entries: CodexBackgroundEntry[] = [];
  let busy = false;
  let disposed = false;
  const thumbs = new Map<string, Promise<string>>();

  const status = element('div', 'woodfish-background-status', { role: 'status' });
  const tiles = element('div', 'woodfish-settings-tiles woodfish-background-tiles', {
    role: 'radiogroup',
    'aria-label': '背景素材',
  });
  const input = element('input', '', {
    type: 'file',
    accept: 'image/jpeg,image/png,image/webp,video/mp4,.mp4',
    hidden: '',
  });
  const pauseLabel = '失去焦点时暂停视频背景';
  const pauseSwitch = switchControl(pauseLabel, { 'data-woodfish-background-pause-video': '' });
  pauseSwitch.addEventListener('click', () => {
    options.setPauseVideoWhenUnfocused(!options.pauseVideoWhenUnfocused());
    sync();
  });
  const say = (text: string): void => {
    status.textContent = text;
  };

  function thumbnail(id: string): Promise<string> {
    let url = thumbs.get(id);
    if (!url) {
      url = store
        .get(id)
        .then((blob) => resizeBackgroundImage(blob, 240, 0.8))
        .then((thumb) => URL.createObjectURL(thumb));
      thumbs.set(id, url);
    }
    return url;
  }

  function tile({ id, name, video }: CodexBackgroundEntry, removable: boolean): HTMLElement {
    const preview = element(
      'span',
      'woodfish-settings-preview woodfish-background-thumb',
      { 'aria-hidden': 'true' },
      video ? ['MP4'] : []
    );
    if (id === CODEX_GRADIENT_BACKGROUND_ID) {
      preview.style.backgroundImage = buildBackgroundFillImage(DEFAULT_BACKGROUND.fill);
    } else if (!video) {
      void thumbnail(id)
        .then((url) => {
          preview.style.backgroundImage = `url("${url}")`;
        })
        .catch(() => undefined);
    }
    const button = element(
      'button',
      'woodfish-settings-tile',
      { type: 'button', role: 'radio', 'aria-checked': 'false', 'data-woodfish-background': id },
      [preview, element('span', '', {}, [name])]
    );
    if (!removable) return button;
    return element('div', 'woodfish-background-tile-wrap', {}, [
      button,
      element(
        'button',
        'woodfish-background-remove',
        { type: 'button', 'aria-label': `删除 ${name}`, 'data-woodfish-background-remove': id },
        ['×']
      ),
    ]);
  }

  function sync(): void {
    const image = options.image();
    pauseSwitch.setAttribute('aria-checked', String(options.pauseVideoWhenUnfocused()));
    for (const button of tiles.querySelectorAll<HTMLElement>('[data-woodfish-background]')) {
      button.setAttribute('aria-checked', String(button.dataset.woodfishBackground === image));
    }
  }

  function renderTiles(): void {
    const children: HTMLElement[] = [
      tile({ id: CODEX_DEFAULT_BACKGROUND_ID, name: '彩云' }, false),
      tile({ id: CODEX_GRADIENT_BACKGROUND_ID, name: '彩云渐变' }, false),
      ...entries.map((entry) => tile(entry, true)),
    ];
    if (store.canSave) {
      children.push(
        element(
          'button',
          'woodfish-settings-tile woodfish-background-upload',
          { type: 'button', 'data-woodfish-background-upload': '' },
          [
            element(
              'span',
              'woodfish-settings-preview woodfish-background-plus',
              { 'aria-hidden': 'true' },
              ['+']
            ),
            element('span', '', {}, ['上传图片或视频…']),
          ]
        )
      );
    }
    tiles.replaceChildren(...children);
    sync();
  }

  async function upload(file: File): Promise<void> {
    if (busy) return;
    busy = true;
    say('正在处理背景文件……');
    try {
      const id = await store.upload(
        file.name.slice(0, 60) || '背景',
        await prepareBackgroundUpload(file)
      );
      if (disposed) return;
      entries = await store.list().catch(() => entries);
      options.choose(id);
      say(`已使用 ${file.name}`);
      renderTiles();
    } catch (err) {
      say(
        err instanceof BackgroundImageError ? err.message : `上传失败：${(err as Error).message}`
      );
    } finally {
      busy = false;
    }
  }

  async function removeSaved(id: string): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await store.remove(id);
      entries = entries.filter((e) => e.id !== id);
      if (options.image() === id) options.choose(CODEX_DEFAULT_BACKGROUND_ID);
      say('已删除');
      renderTiles();
    } catch (err) {
      say(`删除失败：${(err as Error).message}`);
    } finally {
      busy = false;
    }
  }

  tiles.addEventListener('click', (event) => {
    const t = event.target instanceof Element ? event.target : null;
    if (!t) return;
    const rem = t.closest<HTMLElement>('[data-woodfish-background-remove]');
    if (rem) return void removeSaved(rem.dataset.woodfishBackgroundRemove ?? '');
    if (t.closest('[data-woodfish-background-upload]')) return input.click();
    const choice = t.closest<HTMLElement>('[data-woodfish-background]');
    if (choice) {
      options.choose(choice.dataset.woodfishBackground ?? CODEX_DEFAULT_BACKGROUND_ID);
      say('');
      sync();
    }
  });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) void upload(file);
  });

  const onDragOver = (e: DragEvent): void => {
    if (
      [...(e.dataTransfer?.items ?? [])].some(
        (i) => i.kind === 'file' && (isBackgroundFileType(i.type) || i.type === '')
      )
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    }
  };
  const onDrop = (e: DragEvent): void => {
    const file =
      [...(e.dataTransfer?.files ?? [])].find(
        (f) => isBackgroundFileType(f.type) || /\.mp4$/i.test(f.name)
      ) ?? null;
    if (file && store.canSave) {
      e.preventDefault();
      e.stopPropagation();
      void upload(file);
    }
  };
  if (store.canSave) {
    window.addEventListener('dragover', onDragOver, true);
    window.addEventListener('drop', onDrop, true);
  }

  renderTiles();
  void store
    .list()
    .then((list) => {
      if (!disposed) {
        entries = list;
        renderTiles();
      }
    })
    .catch(() => undefined);

  return {
    rows: [
      element('div', `${look.row} woodfish-settings-gallery-row`, {}, [
        labelBlock(
          look,
          '背景素材',
          store.canSave
            ? '支持最长边不超过 2560 像素、3 MB 以内的动态 WebP，以及 40 MB 以内的 MP4。视频会以原画质静音循环播放。'
            : 'Codex++ 用户脚本模式没有后台进程，只能使用默认背景和渐变'
        ),
        tiles,
        input,
        status,
      ]),
      ...(store.canSave
        ? [
            element('div', look.row, {}, [
              labelBlock(look, pauseLabel, '回到 Codex 后从暂停的位置继续。'),
              element('div', look.rowRight, {}, [pauseSwitch]),
            ]),
          ]
        : []),
    ],
    sync,
    dispose(): void {
      disposed = true;
      window.removeEventListener('dragover', onDragOver, true);
      window.removeEventListener('drop', onDrop, true);
      for (const url of thumbs.values()) {
        void url.then((v) => URL.revokeObjectURL(v)).catch(() => undefined);
      }
    },
  };
}
