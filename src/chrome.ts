/**
 * Chrome built-in AI helpers (Translator, Summarizer, LanguageDetector). Each returns `undefined` when the API
 * is missing or its model is not on the device yet, so the caller can fall back to the chat chain.
 * None of them starts a model download unless `allowDownload` is set (call that only from a user tap).
 */

interface Availability {
  availability(opts?: Record<string, unknown>): Promise<string>;
}
interface TranslatorApi extends Availability {
  create(opts: {
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<{ translate(text: string): Promise<string> }>;
}
interface SummarizerApi extends Availability {
  create(
    opts?: Record<string, unknown>,
  ): Promise<{ summarize(text: string, o?: Record<string, unknown>): Promise<string> }>;
}
interface DetectorApi extends Availability {
  create(): Promise<{ detect(text: string): Promise<Array<{ detectedLanguage: string; confidence: number }>> }>;
}
type ChromeGlobals = { Translator?: TranslatorApi; Summarizer?: SummarizerApi; LanguageDetector?: DetectorApi };

const g = () => globalThis as typeof globalThis & ChromeGlobals;

async function usable(api: Availability | undefined, opts: Record<string, unknown>, allowDownload: boolean) {
  if (!api) return false;
  try {
    const state = await api.availability(opts);
    return state === 'available' || (allowDownload && (state === 'downloadable' || state === 'downloading'));
  } catch {
    return false;
  }
}

export interface ChromeAiOptions {
  /** Let Chrome download its model if needed. Only from a user tap. Default false. */
  allowDownload?: boolean;
}

/** Translates with Chrome's Translator. `undefined` when it cannot run here. */
export async function chromeTranslate(
  text: string,
  sourceLanguage: string,
  targetLanguage: string,
  opts: ChromeAiOptions = {},
): Promise<string | undefined> {
  const api = g().Translator;
  if (!(await usable(api, { sourceLanguage, targetLanguage }, Boolean(opts.allowDownload))) || !api) return undefined;
  return (await api.create({ sourceLanguage, targetLanguage })).translate(text);
}

/** Summarizes English text with Chrome's Summarizer. `undefined` when it cannot run here. */
export async function chromeSummarize(
  text: string,
  opts: ChromeAiOptions & {
    type?: 'tldr' | 'key-points' | 'teaser' | 'headline';
    length?: 'short' | 'medium' | 'long';
  } = {},
): Promise<string | undefined> {
  const api = g().Summarizer;
  const config = {
    type: opts.type ?? 'tldr',
    length: opts.length ?? 'short',
    format: 'plain-text',
    expectedInputLanguages: ['en'],
    outputLanguage: 'en',
  };
  if (!(await usable(api, config, Boolean(opts.allowDownload))) || !api) return undefined;
  return (await api.create(config)).summarize(text);
}

/** Detects the language with Chrome's LanguageDetector. `undefined` when it cannot run here. */
export async function chromeDetectLanguage(text: string, opts: ChromeAiOptions = {}): Promise<string | undefined> {
  const api = g().LanguageDetector;
  if (!(await usable(api, {}, Boolean(opts.allowDownload))) || !api) return undefined;
  const [best] = await (await api.create()).detect(text);
  return best && best.confidence >= 0.5 ? best.detectedLanguage : undefined;
}

export interface ChromeAiSupport {
  prompt: string;
  summarizer: string;
  translator: string;
  languageDetector: string;
}

/** Reports `availability()` for each API without downloading anything. `unavailable` when an API is missing. */
export async function chromeAiSupport(): Promise<ChromeAiSupport> {
  const G = globalThis as typeof globalThis & ChromeGlobals & { LanguageModel?: Availability };
  const check = async (api: Availability | undefined, opts: Record<string, unknown> = {}) => {
    try {
      return api ? await api.availability(opts) : 'unavailable';
    } catch {
      return 'unavailable';
    }
  };
  const [prompt, summarizer, translator, languageDetector] = await Promise.all([
    check(G.LanguageModel),
    check(G.Summarizer),
    check(G.Translator, { sourceLanguage: 'en', targetLanguage: 'hi' }),
    check(G.LanguageDetector),
  ]);
  return { prompt, summarizer, translator, languageDetector };
}
