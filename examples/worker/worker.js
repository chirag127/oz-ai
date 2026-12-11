// Cloudflare Worker: POST {"prompt": "..."} and get the answer as a text stream.
// Keys come from Worker secrets named OZ_AI_KEY_<ID>, for example `wrangler secret put OZ_AI_KEY_GROQ`.
import { createWorkerClient } from '@chirag127/oz-ai/worker';

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('POST {"prompt": "..."}', { status: 405 });
    const { prompt } = await request.json();
    const ai = createWorkerClient({ env });
    const stream = ai.chat({ messages: [{ role: 'user', content: String(prompt ?? '') }], signal: request.signal });
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      async start(ctl) {
        try {
          for await (const delta of stream) ctl.enqueue(encoder.encode(delta.content));
        } catch (err) {
          ctl.enqueue(encoder.encode(`\n[oz-ai] ${err.message}`));
        }
        ctl.close();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
};
