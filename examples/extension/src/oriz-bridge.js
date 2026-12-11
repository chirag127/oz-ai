// Content script on https://oriz.in/settings/*: copies the oriz.in settings into chrome.storage.local.
// Keys are copied only when you chose to share them on oriz.in.
import { startOrizExtensionBridge } from '@chirag127/oz-ai/extension';

startOrizExtensionBridge();
