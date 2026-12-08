import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgeFor, isMrPage, matchesFor, originOf, originOfPermission, originOfScriptId, permissionFor, scriptIdFor } from './toggle.js';

test('originOf keeps http(s) origins with their port and refuses other schemes', () => {
  assert.equal(originOf('https://gitlab.example.com/group/project/-/merge_requests/1'), 'https://gitlab.example.com');
  assert.equal(originOf('http://gitlab.local:8080/a/b'), 'http://gitlab.local:8080');
  assert.equal(originOf('chrome://extensions'), null);
  assert.equal(originOf('file:///tmp/x.html'), null);
  assert.equal(originOf('not a url'), null);
});

test('permission and matches cover the origin, the script runs on MR pages only', () => {
  assert.equal(permissionFor('https://gitlab.example.com'), 'https://gitlab.example.com/*');
  assert.deepEqual(matchesFor('https://gitlab.example.com'), ['https://gitlab.example.com/*/-/merge_requests/*']);
});

test('script id round-trips to its origin; foreign ids map to null', () => {
  const origin = 'http://gitlab.local:8080';
  assert.equal(originOfScriptId(scriptIdFor(origin)), origin);
  assert.equal(originOfScriptId('other-script'), null);
});

test('originOfPermission reads exact origin patterns only', () => {
  assert.equal(originOfPermission('https://gitlab.example.com/*'), 'https://gitlab.example.com');
  assert.equal(originOfPermission('http://127.0.0.1/*'), 'http://127.0.0.1');
  assert.equal(originOfPermission('https://*/*'), null);
  assert.equal(originOfPermission('https://gitlab.example.com/group/*'), null);
});

test('isMrPage', () => {
  assert.ok(isMrPage('https://gitlab.example.com/group/sub/project/-/merge_requests/12/diffs'));
  assert.ok(!isMrPage('https://gitlab.example.com/group/project/-/merge_requests'));
  assert.ok(!isMrPage('https://gitlab.example.com/group/project/-/issues/3'));
});

test('badge', () => {
  assert.equal(badgeFor(true).text, 'ON');
  assert.equal(badgeFor(false).text, '');
});
