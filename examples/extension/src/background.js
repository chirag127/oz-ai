// MV3 service worker: runs the chain with plain fetch (the hosts are in host_permissions).
// Build: npx esbuild src/background.js src/oriz-bridge.js src/popup.js --bundle --outdir=dist
import { createExtensionClient, serveAiMessages } from '@chirag127/oz-ai/extension';

const ai = createExtensionClient(); // settings from chrome.storage.local
serveAiMessages(ai);
