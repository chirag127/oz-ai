/**
 * On-device helpers with transformers.js and Tesseract.js. Nothing downloads on its own: `download()` runs only
 * after the user taps, shows the size first, and the run helpers refuse a model that was not downloaded.
 * Models load from the Hugging Face CDN and stay in the browser cache.
 */

export type OnDeviceTask = 'background-removal' | 'speech-to-text' | 'image-caption' | 'ocr';

export interface OnDeviceModel {
  id: string;
  task: OnDeviceTask;
  label: string;
  /** Hugging Face repo, or the Tesseract language code for OCR. */
  repo: string;
  dtype?: string;
  device?: 'wasm' | 'webgpu';
  /** Download size in bytes (sum of the files the pipeline loads). */
  bytes: number;
  license: string;
  /** Offered only after an extra opt-in (large or WebGPU only). */
  optIn: boolean;
}

/** Sizes were read from the Hugging Face and GitHub file listings on 2026-12-11. */
export const ON_DEVICE_MODELS: readonly OnDeviceModel[] = [
  {
    id: 'modnet',
    task: 'background-removal',
    label: 'MODNet (portraits)',
    repo: 'Xenova/modnet',
    dtype: 'q8',
    bytes: 6_632_188,
    license: 'Apache-2.0',
    optIn: false,
  },
  {
    id: 'birefnet-lite',
    task: 'background-removal',
    label: 'BiRefNet lite (HD, needs WebGPU)',
    repo: 'onnx-community/BiRefNet_lite-ONNX',
    dtype: 'fp16',
    device: 'webgpu',
    bytes: 114_538_221,
    license: 'MIT',
    optIn: true,
  },
  {
    id: 'whisper-tiny',
    task: 'speech-to-text',
    label: 'Whisper tiny (many languages)',
    repo: 'onnx-community/whisper-tiny',
    dtype: 'q8',
    bytes: 40_844_231,
    license: 'MIT',
    optIn: false,
  },
  {
    id: 'smolvlm-256m',
    task: 'image-caption',
    label: 'SmolVLM 256M (image descriptions)',
    repo: 'HuggingFaceTB/SmolVLM-256M-Instruct',
    dtype: 'q4f16',
    bytes: 188_843_109,
    license: 'Apache-2.0',
    optIn: true,
  },
];

/** Tesseract `tessdata_fast` sizes in bytes. English was read from GitHub; the rest are rounded from the listing. */
export const TESSERACT_LANG_BYTES: Readonly<Record<string, number>> = {
  eng: 4_113_088,
  hin: 1_100_000,
  ben: 900_000,
  tam: 3_200_000,
  tel: 2_800_000,
  mar: 2_100_000,
  kan: 3_600_000,
  guj: 1_400_000,
  mal: 5_300_000,
  pan: 500_000,
  urd: 1_400_000,
};

/** Above this size, suggest Wi-Fi before the download. */
export const WIFI_HINT_BYTES = 50_000_000;

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

export interface NetworkInfo {
  saveData: boolean;
  effectiveType: string | undefined;
  /** 2G or slower. */
  slow: boolean;
}

type NavLike = { connection?: { saveData?: boolean; effectiveType?: string } } | undefined;

export function networkInfo(nav: NavLike = globalThis.navigator as NavLike): NetworkInfo {
  const c = nav?.connection;
  const effectiveType = c?.effectiveType;
  return { saveData: Boolean(c?.saveData), effectiveType, slow: effectiveType === '2g' || effectiveType === 'slow-2g' };
}

export interface DownloadAdvice {
  size: string;
  /** Suggest Wi-Fi (above 50 MB). */
  wifiHint: boolean;
  /** False on 2G or with Data Saver: never start a download without a tap there. */
  autoAllowed: boolean;
  /** A short sentence to show next to the Download button, if any. */
  warning?: string;
}

export function downloadAdvice(bytes: number, net: NetworkInfo = networkInfo()): DownloadAdvice {
  const size = formatBytes(bytes);
  const wifiHint = bytes > WIFI_HINT_BYTES;
  const autoAllowed = !net.saveData && !net.slow;
  let warning: string | undefined;
  if (net.saveData) warning = `Data Saver is on. This download is ${size}.`;
  else if (net.slow) warning = `Your connection is slow. This download is ${size}.`;
  else if (wifiHint) warning = `This download is ${size}. Wi-Fi is better.`;
  return { size, wifiHint, autoAllowed, ...(warning && { warning }) };
}

export async function hasWebGPU(nav: unknown = globalThis.navigator): Promise<boolean> {
  const gpu = (nav as { gpu?: { requestAdapter(): Promise<unknown> } } | undefined)?.gpu;
  if (!gpu) return false;
  try {
    return Boolean(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

type Pipe = (input: unknown, opts?: Record<string, unknown>) => Promise<unknown>;

/** The part of `@huggingface/transformers` used here. Pass `() => import('@huggingface/transformers')`. */
export interface TransformersModule {
  pipeline(task: string, model: string, opts?: Record<string, unknown>): Promise<Pipe>;
  env?: { allowLocalModels?: boolean };
}

export interface TesseractWorker {
  recognize(image: unknown): Promise<{ data: { text: string } }>;
  terminate(): Promise<unknown>;
}

/** The part of `tesseract.js` used here. Pass `() => import('tesseract.js')`. */
export interface TesseractModule {
  createWorker(lang: string, oem?: number, opts?: Record<string, unknown>): Promise<TesseractWorker>;
}

export interface DownloadProgress {
  loaded: number;
  total: number;
  /** 0 to 1. */
  fraction: number;
}

export class NotDownloadedError extends Error {
  override name = 'NotDownloadedError';
}

export interface OnDeviceOptions {
  transformers?: () => Promise<TransformersModule>;
  tesseract?: () => Promise<TesseractModule>;
  /** Where the "downloaded" marks live. Defaults to `localStorage`; `null` keeps them in memory. */
  storage?: Storage | null;
}

const READY_KEY = 'oz-ai:on-device-ready';

function defaultLocal(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Returns the model entry for an id, including `tesseract-<lang>` ids for OCR. */
export function onDeviceModel(id: string): OnDeviceModel {
  const found = ON_DEVICE_MODELS.find((m) => m.id === id);
  if (found) return found;
  const lang = /^tesseract-([a-z]{3})$/.exec(id)?.[1];
  const bytes = lang ? TESSERACT_LANG_BYTES[lang] : undefined;
  if (lang && bytes) {
    return {
      id,
      task: 'ocr',
      label: `Tesseract OCR (${lang})`,
      repo: lang,
      bytes,
      license: 'Apache-2.0',
      optIn: false,
    };
  }
  throw new TypeError(`Unknown on-device model: ${id}`);
}

export interface OnDevice {
  isDownloaded(id: string): boolean;
  /** Call only from a user tap. Loads the model (from the cache when it is there) and marks it downloaded. */
  download(id: string, opts?: { onProgress?: (p: DownloadProgress) => void }): Promise<void>;
  /** Removes the downloaded mark (the browser cache keeps the files until it is cleared). */
  forget(id: string): void;
  /** Returns the transformers.js output (a RawImage with the background removed). */
  removeBackground(image: unknown, opts?: { model?: 'modnet' | 'birefnet-lite' }): Promise<unknown>;
  transcribe(audio: unknown, opts?: { language?: string }): Promise<string>;
  describeImage(image: unknown, opts?: { prompt?: string }): Promise<string>;
  ocr(image: unknown, opts?: { lang?: string }): Promise<string>;
}

export function createOnDevice(opts: OnDeviceOptions = {}): OnDevice {
  const storage = opts.storage === null ? undefined : (opts.storage ?? defaultLocal());
  let ready = new Set<string>();
  try {
    ready = new Set(JSON.parse(storage?.getItem(READY_KEY) ?? '[]') as string[]);
  } catch {
    // Unreadable marks: treat every model as not downloaded.
  }
  const save = () => {
    try {
      storage?.setItem(READY_KEY, JSON.stringify([...ready]));
    } catch {
      // Storage blocked: the in-memory mark still applies for this page.
    }
  };
  const pipes = new Map<string, Promise<Pipe>>();
  const workers = new Map<string, Promise<TesseractWorker>>();

  const loadPipe = (model: OnDeviceModel, onProgress?: (p: DownloadProgress) => void): Promise<Pipe> => {
    let pipe = pipes.get(model.id);
    if (pipe) return pipe;
    if (!opts.transformers) return Promise.reject(new Error('transformers.js is not set up'));
    const files = new Map<string, number>();
    const task = model.task === 'image-caption' ? 'image-text-to-text' : model.task;
    const pipeTask = task === 'speech-to-text' ? 'automatic-speech-recognition' : task;
    pipe = opts.transformers().then((tf) => {
      if (tf.env) tf.env.allowLocalModels = false;
      return tf.pipeline(pipeTask, model.repo, {
        ...(model.dtype && { dtype: model.dtype }),
        ...(model.device && { device: model.device }),
        progress_callback: (e: { file?: string; loaded?: number }) => {
          if (!e.file || typeof e.loaded !== 'number') return;
          files.set(e.file, e.loaded);
          const loaded = [...files.values()].reduce((a, b) => a + b, 0);
          onProgress?.({ loaded, total: model.bytes, fraction: Math.min(1, loaded / model.bytes) });
        },
      });
    });
    pipe.catch(() => pipes.delete(model.id));
    pipes.set(model.id, pipe);
    return pipe;
  };

  const loadWorker = (lang: string): Promise<TesseractWorker> => {
    let worker = workers.get(lang);
    if (worker) return worker;
    if (!opts.tesseract) return Promise.reject(new Error('Tesseract.js is not set up'));
    worker = opts.tesseract().then((t) => t.createWorker(lang));
    worker.catch(() => workers.delete(lang));
    workers.set(lang, worker);
    return worker;
  };

  const requireReady = (id: string) => {
    if (!ready.has(id)) throw new NotDownloadedError(`Download ${onDeviceModel(id).label} first`);
  };

  return {
    isDownloaded: (id) => ready.has(id),
    async download(id, o = {}) {
      const model = onDeviceModel(id);
      if (model.task === 'ocr') await loadWorker(model.repo);
      else await loadPipe(model, o.onProgress);
      o.onProgress?.({ loaded: model.bytes, total: model.bytes, fraction: 1 });
      ready.add(id);
      save();
    },
    forget(id) {
      ready.delete(id);
      pipes.delete(id);
      save();
    },
    async removeBackground(image, o = {}) {
      const id = o.model ?? 'modnet';
      requireReady(id);
      return (await loadPipe(onDeviceModel(id)))(image);
    },
    async transcribe(audio, o = {}) {
      requireReady('whisper-tiny');
      const out = (await (
        await loadPipe(onDeviceModel('whisper-tiny'))
      )(audio, {
        ...(o.language && { language: o.language }),
        task: 'transcribe',
        chunk_length_s: 30,
      })) as { text?: string };
      return (out.text ?? '').trim();
    },
    async describeImage(image, o = {}) {
      requireReady('smolvlm-256m');
      const pipe = await loadPipe(onDeviceModel('smolvlm-256m'));
      const prompt = o.prompt ?? 'Describe this image in one short sentence for alt text.';
      const out = (await pipe(
        [
          {
            role: 'user',
            content: [
              { type: 'image', image },
              { type: 'text', text: prompt },
            ],
          },
        ],
        { max_new_tokens: 64 },
      )) as Array<{ generated_text?: unknown }>;
      const gen = out[0]?.generated_text;
      if (typeof gen === 'string') return gen.trim();
      const last = Array.isArray(gen) ? (gen.at(-1) as { content?: unknown } | undefined) : undefined;
      return typeof last?.content === 'string' ? last.content.trim() : '';
    },
    async ocr(image, o = {}) {
      const lang = o.lang ?? 'eng';
      requireReady(`tesseract-${lang}`);
      const { data } = await (await loadWorker(lang)).recognize(image);
      return data.text.trim();
    },
  };
}
