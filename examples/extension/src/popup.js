// Popup (or content script): streams an answer from the service worker over a port.
import { AI_THIRD_PARTY_NOTICE, extensionChat } from '@chirag127/oz-ai/extension';

const out = document.getElementById('out');
document.getElementById('notice').textContent = AI_THIRD_PARTY_NOTICE;
document.getElementById('ask').addEventListener('click', async () => {
  out.textContent = '';
  const stream = extensionChat({ messages: [{ role: 'user', content: document.getElementById('q').value }] });
  try {
    for await (const delta of stream) out.textContent += delta.content;
  } catch (err) {
    out.textContent = err.message;
  }
});
