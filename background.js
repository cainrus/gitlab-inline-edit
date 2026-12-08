// Background service worker (extension mode only).
//
// 1. Per-site toggle. The extension asks for no GitLab host up front. A click on the toolbar
//    button on a GitLab tab asks for that origin, registers the content script for its merge
//    request pages and runs it in the tab; a second click unregisters it and gives the origin
//    back. The badge says ON on tabs of an enabled origin.
//
// 2. Agent channel: carries the content script's posts to a local intake on 127.0.0.1. A content
//    script cannot: the page's CORS and Private Network Access rules apply to it, while this
//    worker has host permission for http://127.0.0.1/*. A post goes to each configured port in
//    turn; the intake that holds an open review of the MR answers, another answers 404, a port
//    with no intake refuses the connection.

import { badgeFor, isMrPage, matchesFor, originOf, originOfPermission, originOfScriptId, permissionFor, scriptIdFor } from './toggle.js';

// ---------- per-site toggle ----------

const CONTENT_JS = ['gitlab-inline-edit.user.js'];
const TITLE_OFF = 'GitLab MR inline edit: click to enable on this site';
const TITLE_ON = 'GitLab MR inline edit: enabled here, click to disable';

const hasPermission = (origin) => chrome.permissions.contains({ origins: [permissionFor(origin)] });

/** Enabled = the origin is granted AND its content script is registered. */
async function isEnabled(origin) {
  return (await hasPermission(origin)) && (await registeredOrigins()).has(origin);
}

async function registeredOrigins() {
  const scripts = await chrome.scripting.getRegisteredContentScripts();
  return new Set(scripts.map((s) => originOfScriptId(s.id)).filter(Boolean));
}

async function register(origin) {
  if ((await registeredOrigins()).has(origin)) return;
  await chrome.scripting.registerContentScripts([
    { id: scriptIdFor(origin), matches: matchesFor(origin), js: CONTENT_JS, runAt: 'document_idle', persistAcrossSessions: true },
  ]);
}

async function unregister(origin) {
  if (!(await registeredOrigins()).has(origin)) return;
  await chrome.scripting.unregisterContentScripts({ ids: [scriptIdFor(origin)] });
}

async function showBadge(tabId, url) {
  const origin = url && originOf(url);
  const on = origin ? await isEnabled(origin) : false;
  const { text, color } = badgeFor(on);
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setBadgeBackgroundColor({ tabId, color });
  await chrome.action.setTitle({ tabId, title: on ? TITLE_ON : TITLE_OFF });
}

chrome.action.onClicked.addListener((tab) => {
  const origin = tab.url && originOf(tab.url);
  if (!origin) return;
  // permissions.request needs the user gesture, which an earlier await would lose: start it at
  // once. For an origin already granted it resolves true without a prompt. The registered script
  // is the on/off marker: registered before the click means this click disables.
  const wasOn = registeredOrigins().then((set) => set.has(origin));
  const granted = chrome.permissions.request({ origins: [permissionFor(origin)] });
  (async () => {
    if (await wasOn) {
      await unregister(origin);
      await chrome.permissions.remove({ origins: [permissionFor(origin)] });
      // The script already running in open tabs stays until they reload.
    } else {
      if (!(await granted)) return;
      await register(origin);
      if (isMrPage(tab.url)) await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_JS });
    }
    await showBadge(tab.id, tab.url);
  })().catch((e) => console.error('toggle failed', e));
});

// An origin given back elsewhere (chrome://extensions → Site access) drops its script too.
chrome.permissions.onRemoved.addListener(async ({ origins = [] }) => {
  for (const pattern of origins) {
    const origin = originOfPermission(pattern);
    if (origin) await unregister(origin);
  }
});

// Startup: a registered script whose origin lost its permission is dropped.
chrome.runtime.onStartup.addListener(reconcile);
chrome.runtime.onInstalled.addListener(reconcile);
async function reconcile() {
  for (const origin of await registeredOrigins()) if (!(await hasPermission(origin))) await unregister(origin);
}

// tab.url is visible only on enabled origins (or after a click), which is exactly where ON shows.
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status === 'complete' || change.url) showBadge(tabId, tab.url).catch(() => {});
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId).then((tab) => showBadge(tabId, tab.url)).catch(() => {});
});

// ---------- agent channel ----------

const DEFAULT_PORTS = [49190, 49191];
const TOKEN_HEADER = 'x-diff-review-token';

async function settings() {
  const { token = '', ports = DEFAULT_PORTS } = await chrome.storage.local.get(['token', 'ports']);
  return { token, ports: Array.isArray(ports) && ports.length ? ports : DEFAULT_PORTS };
}

/** POSTs `body` to `path` of every intake until one accepts; the answer of the most telling refusal otherwise. */
async function post(path, body) {
  const { token, ports } = await settings();
  if (!token) return { ok: false, status: 0, error: 'not paired: get a pairing code from the intake, then press Pair in the extension options' };
  let refusal = { ok: false, status: 0, error: 'no intake is running, or none has this MR open' };
  for (const port of ports) {
    let res;
    try {
      res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [TOKEN_HEADER]: token },
        body: JSON.stringify(body),
      });
    } catch {
      continue; // nothing listens on this port
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, status: res.status, port, ...data };
    // A 404 says "not this intake"; any other refusal (401 token, 400 payload) says more.
    if (refusal.status === 0 || refusal.status === 404) refusal = { ok: false, status: res.status, port, error: data.error || `${res.status} ${res.statusText}` };
  }
  return refusal;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'ie-post' || typeof message.path !== 'string') return false;
  post(message.path, message.body).then(sendResponse, (error) => sendResponse({ ok: false, status: 0, error: String(error) }));
  return true; // answered asynchronously
});
