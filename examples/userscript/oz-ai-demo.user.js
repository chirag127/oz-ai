// ==UserScript==
// @name         oz-ai demo
// @namespace    https://oriz.in/
// @version      1.0.0
// @description  Asks a free LLM through oz-ai. On oriz.in/settings it copies your oz-ai settings into this script.
// @match        https://example.com/*
// @match        https://oriz.in/settings/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @require      https://cdn.jsdelivr.net/npm/@chirag127/oz-ai@4.1.0/dist/oz-ai.userscript.js
// @connect      api.airforce
// @connect      api.anthropic.com
// @connect      api.blackbox.ai
// @connect      api.cloudflare.com
// @connect      api.cohere.ai
// @connect      api.deepinfra.com
// @connect      api.deepseek.com
// @connect      api.grexlabs.in
// @connect      api.groq.com
// @connect      api.kilo.ai
// @connect      api.llm7.io
// @connect      api.mistral.ai
// @connect      api.moonshot.ai
// @connect      g4f.space
// @connect      gen.pollinations.ai
// @connect      generativelanguage.googleapis.com
// @connect      integrate.api.nvidia.com
// @connect      localhost
// @connect      oai.aihorde.net
// @connect      open.bigmodel.cn
// @connect      openrouter.ai
// @connect      router.huggingface.co
// @connect      text.pollinations.ai
// ==/UserScript==

/* global ozAi */

// GM storage belongs to one script, so the oriz.in bridge runs in this same script (second @match line).
if (location.origin === 'https://oriz.in') {
  ozAi.startOrizUserscriptBridge();
} else {
  const ai = ozAi.createUserscriptClient();
  const stream = ai.chat({ messages: [{ role: 'user', content: 'Say hello in five words.' }], privacy: 'any' });
  stream.text.then(
    (text) => console.log('[oz-ai]', stream.provider, text),
    (err) => console.warn('[oz-ai]', err.message),
  );
}
