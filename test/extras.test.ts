import { afterEach, describe, expect, it, vi } from 'vitest';
import { diff, ENDPOINTS, healthOf, probe, stable } from '../scripts/probe-endpoints.js';
import {
  chromeDetectLanguage,
  chromeTranslate,
  codeChallenge,
  createOnDevice,
  downloadAdvice,
  finishOpenRouterConnect,
  formatBytes,
  NotDownloadedError,
  networkInfo,
  OPENROUTER_KEYS_URL,
  onDeviceModel,
  openRouterAuthUrl,
  startOpenRouterConnect,
} from '../src/index.js';
import { MemoryStorage, mockFetch } from './helpers.js';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g.Translator;
  delete g.LanguageDetector;
});

describe('download advice', () => {
  it('shows the size and suggests Wi-Fi above 50 MB', () => {
    const fast = { saveData: false, effectiveType: '4g', slow: false };
    expect(downloadAdvice(6_632_188, fast)).toEqual({ size: '6.6 MB', wifiHint: false, autoAllowed: true });
    const big = downloadAdvice(188_843_109, fast);
    expect(big.size).toBe('189 MB');
    expect(big.wifiHint).toBe(true);
    expect(big.warning).toContain('Wi-Fi');
  });

  it('never allows an automatic download on 2G or with Data Saver', () => {
    expect(networkInfo({ connection: { effectiveType: 'slow-2g' } }).slow).toBe(true);
    expect(downloadAdvice(1000, { saveData: true, effectiveType: '4g', slow: false }).autoAllowed).toBe(false);
    expect(downloadAdvice(1000, { saveData: false, effectiveType: '2g', slow: true }).autoAllowed).toBe(false);
  });

  it('formats bytes', () => {
    expect(formatBytes(500)).toBe('1 KB');
    expect(formatBytes(2_500_000_000)).toBe('2.5 GB');
  });
});

describe('on-device helpers', () => {
  it('refuses to run a model that was not downloaded, and loads nothing', async () => {
    const transformers = vi.fn();
    const od = createOnDevice({ transformers, storage: null });
    await expect(od.removeBackground('img')).rejects.toBeInstanceOf(NotDownloadedError);
    expect(transformers).not.toHaveBeenCalled();
  });

  it('downloads from the HF repo after a tap, reports progress, and remembers it', async () => {
    const run = vi.fn(async () => ({ text: ' hello ' }));
    const pipeline = vi.fn(async (_task: string, _model: string, opts?: Record<string, unknown>) => {
      const cb = opts?.progress_callback as ((e: object) => void) | undefined;
      cb?.({ file: 'a.onnx', loaded: 20_000_000 });
      return run;
    });
    const storage = new MemoryStorage();
    const od = createOnDevice({ transformers: async () => ({ pipeline }), storage });
    const seen: number[] = [];
    await od.download('whisper-tiny', { onProgress: (p) => seen.push(p.fraction) });
    expect(pipeline).toHaveBeenCalledWith(
      'automatic-speech-recognition',
      'onnx-community/whisper-tiny',
      expect.objectContaining({ dtype: 'q8' }),
    );
    expect(seen.at(-1)).toBe(1);
    expect(seen[0]).toBeCloseTo(20_000_000 / 40_844_231);
    expect(await od.transcribe('audio')).toBe('hello');
    expect(createOnDevice({ storage }).isDownloaded('whisper-tiny')).toBe(true);
  });

  it('OCR uses a Tesseract worker per language', async () => {
    const recognize = vi.fn(async () => ({ data: { text: 'नमस्ते\n' } }));
    const createWorker = vi.fn(async () => ({ recognize, terminate: async () => undefined }));
    const od = createOnDevice({ tesseract: async () => ({ createWorker }), storage: null });
    expect(onDeviceModel('tesseract-hin').bytes).toBe(1_100_000);
    await od.download('tesseract-hin');
    expect(await od.ocr('img', { lang: 'hin' })).toBe('नमस्ते');
    expect(createWorker).toHaveBeenCalledWith('hin');
  });
});

describe('Chrome built-in helpers', () => {
  it('translate returns undefined while the model still needs a download', async () => {
    const create = vi.fn();
    g.Translator = { availability: async () => 'downloadable', create };
    expect(await chromeTranslate('hi', 'en', 'hi')).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it('translate and detect use the APIs when ready', async () => {
    g.Translator = { availability: async () => 'available', create: async () => ({ translate: async () => 'नमस्ते' }) };
    g.LanguageDetector = {
      availability: async () => 'available',
      create: async () => ({ detect: async () => [{ detectedLanguage: 'hi', confidence: 0.9 }] }),
    };
    expect(await chromeTranslate('hello', 'en', 'hi')).toBe('नमस्ते');
    expect(await chromeDetectLanguage('नमस्ते')).toBe('hi');
  });
});

describe('OpenRouter PKCE connect', () => {
  it('builds the S256 auth URL (RFC 7636 test vector)', async () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(await codeChallenge(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    const url = new URL(await openRouterAuthUrl('https://oriz.in/settings/', verifier));
    expect(url.origin + url.pathname).toBe('https://openrouter.ai/auth');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('callback_url')).toBe('https://oriz.in/settings/');
  });

  it('trades the code for a key and clears the verifier', async () => {
    const storage = new MemoryStorage();
    await startOpenRouterConnect('https://oriz.in/settings/', storage);
    let sent: Record<string, unknown> = {};
    const { fetch } = mockFetch([
      [
        OPENROUTER_KEYS_URL,
        (init) => {
          sent = JSON.parse(String(init?.body));
          return Response.json({ key: 'sk-or-123' });
        },
      ],
    ]);
    const key = await finishOpenRouterConnect({ url: 'https://oriz.in/settings/?code=abc', storage, fetch });
    expect(key).toBe('sk-or-123');
    expect(sent.code).toBe('abc');
    expect(typeof sent.code_verifier).toBe('string');
    expect(storage.length).toBe(0);
    expect(await finishOpenRouterConnect({ url: 'https://oriz.in/settings/', storage, fetch })).toBeUndefined();
  });
});

describe('monthly endpoint probe', () => {
  it('maps status codes to health', () => {
    expect(healthOf(401)).toBe('up');
    expect(healthOf(429)).toBe('up');
    expect(healthOf(404)).toBe('gone');
    expect(healthOf(503)).toBe('down');
  });

  it('reads CORS from the preflight and the response', async () => {
    const e = ENDPOINTS.find((x) => x.id === 'gemini');
    if (!e) throw new Error('missing endpoint');
    const fetch = vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'OPTIONS'
        ? new Response(null, { status: 204, headers: { 'access-control-allow-origin': 'https://oriz.in' } })
        : new Response('{}', { status: 400 }),
    ) as unknown as typeof globalThis.fetch;
    expect(await probe(e, fetch)).toEqual({
      id: 'gemini',
      preflightCors: true,
      responseCors: false,
      status: 400,
      health: 'up',
    });
  });

  it('reports only real changes', () => {
    const base = [{ id: 'groq', preflightCors: true, responseCors: true, health: 'up' as const }];
    expect(diff(base, base)).toEqual([]);
    const now = stable({ id: 'groq', preflightCors: false, responseCors: true, status: 401, health: 'up' });
    expect(diff(base, [now])).toEqual(['- groq: preflightCors was true, now false']);
  });
});
