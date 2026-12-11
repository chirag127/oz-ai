// Bun: bun examples/bun/chat.ts "your prompt"   (keys from OZ_AI_KEY_<ID> variables)
import { createWorkerClient } from '@chirag127/oz-ai/worker';

const ai = createWorkerClient({ env: Bun.env });
const stream = ai.chat({ messages: [{ role: 'user', content: Bun.argv.slice(2).join(' ') || 'Say hi.' }] });
for await (const delta of stream) process.stdout.write(delta.content);
console.log(`\n(answered by ${stream.provider})`);
