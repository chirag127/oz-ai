// Builds the userscript IIFE (`dist/oz-ai.userscript.js`, global `ozAi`) and measures every entry as a minified,
// gzipped bundle. Run: node scripts/bundles.ts [--iife] [--size]. `test/runtimes.test.ts` checks the same budgets.

import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

export interface Entry {
  name: string;
  file: string;
  platform: 'browser' | 'node' | 'neutral';
  /** Budget for the minified and gzipped bundle, in bytes. */
  budget: number;
  /** The bundle must not import `node:` modules. */
  noNode: boolean;
}

export const ENTRIES: readonly Entry[] = [
  { name: '.', file: 'src/index.ts', platform: 'browser', budget: 14_000, noNode: true },
  { name: './node', file: 'src/node/index.ts', platform: 'node', budget: 16_000, noNode: false },
  { name: './userscript', file: 'src/userscript/index.ts', platform: 'browser', budget: 19_000, noNode: true },
  { name: './extension', file: 'src/extension/index.ts', platform: 'browser', budget: 19_000, noNode: true },
  { name: './worker', file: 'src/worker/index.ts', platform: 'neutral', budget: 18_000, noNode: true },
  { name: './vscode', file: 'src/vscode/index.ts', platform: 'node', budget: 18_000, noNode: false },
];

export interface Measured {
  name: string;
  bytes: number;
  gzip: number;
  budget: number;
  nodeImports: string[];
}

export async function measure(entry: Entry): Promise<Measured> {
  const out = await build({
    entryPoints: [entry.file],
    bundle: true,
    minify: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    platform: entry.platform,
    external: ['node:*', 'react', 'react/*'],
    logLevel: 'silent',
  });
  const code = out.outputFiles[0]?.text ?? '';
  const nodeImports = [...new Set([...code.matchAll(/["'](node:[\w/]+)["']/g)].map((m) => m[1] ?? ''))];
  return { name: entry.name, bytes: code.length, gzip: gzipSync(code).length, budget: entry.budget, nodeImports };
}

export async function buildIife(version: string): Promise<void> {
  await build({
    entryPoints: ['src/userscript/index.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'ozAi',
    target: 'es2022',
    platform: 'browser',
    outfile: 'dist/oz-ai.userscript.js',
    legalComments: 'none',
    banner: {
      js: `/*! @chirag127/oz-ai ${version} userscript build (global ozAi). MIT. https://github.com/chirag127/oz-ai */`,
    },
    logLevel: 'warning',
  });
}

async function main(argv: string[]): Promise<number> {
  const { readFileSync } = await import('node:fs');
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  if (argv.includes('--iife')) {
    await buildIife(version);
    console.log('built dist/oz-ai.userscript.js');
  }
  if (!argv.includes('--size')) return 0;
  let failed = 0;
  for (const e of ENTRIES) {
    const m = await measure(e);
    const over = m.gzip > m.budget || (e.noNode && m.nodeImports.length > 0);
    if (over) failed++;
    console.log(
      `${m.name.padEnd(13)} ${String(m.bytes).padStart(7)} B min  ${String(m.gzip).padStart(6)} B gzip  budget ${m.budget}${m.nodeImports.length ? `  node: ${m.nodeImports.join(',')}` : ''}${over ? '  OVER' : ''}`,
    );
  }
  const iife = readFileSync('dist/oz-ai.userscript.js', 'utf8');
  console.log(
    `${'iife'.padEnd(13)} ${String(iife.length).padStart(7)} B raw  ${String(gzipSync(iife).length).padStart(6)} B gzip`,
  );
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
