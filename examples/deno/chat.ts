// Deno: deno run --allow-net --allow-env=OZ_AI_KEY_GROQ examples/deno/chat.ts "your prompt"
import { createWorkerClient } from 'npm:@chirag127/oz-ai@4.1.0/worker';

const groq = Deno.env.get('OZ_AI_KEY_GROQ');
const ai = createWorkerClient({ env: groq ? { OZ_AI_KEY_GROQ: groq } : {} });
const stream = ai.chat({ messages: [{ role: 'user', content: Deno.args.join(' ') || 'Say hi.' }] });
for await (const delta of stream) await Deno.stdout.write(new TextEncoder().encode(delta.content));
console.log(`\n(answered by ${stream.provider})`);
