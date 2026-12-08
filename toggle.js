// Pure helpers of the per-origin toggle (toolbar button). No chrome.* here: tested under node.

/** The origin of a page URL the toggle may act on (http/https only), or null. */
export function originOf(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
}

/** The host permission an origin needs. */
export const permissionFor = (origin) => `${origin}/*`;

/** The pages of an origin the content script runs on: merge request pages only. */
export const matchesFor = (origin) => [`${origin}/*/-/merge_requests/*`];

const ID_PREFIX = 'ie:';

/** The id of the registered content script of an origin. */
export const scriptIdFor = (origin) => `${ID_PREFIX}${origin}`;

/** The origin of a registered content script id, or null for an id this extension did not make. */
export const originOfScriptId = (id) => (id.startsWith(ID_PREFIX) ? id.slice(ID_PREFIX.length) : null);

/** The origin of a granted host permission pattern (`https://host/*`), or null for a broader pattern. */
export function originOfPermission(pattern) {
  const m = /^(https?:\/\/[^/*]+)\/\*$/.exec(pattern);
  return m ? m[1] : null;
}

/** True when the URL is a merge request page (the content script would act there). */
export const isMrPage = (url) => /^https?:\/\/[^/]+\/.+\/-\/merge_requests\/\d+/.test(url);

/** Badge for a tab: ON where the origin is enabled, empty elsewhere. */
export const badgeFor = (enabled) => (enabled ? { text: 'ON', color: '#108548' } : { text: '', color: '#737278' });
