// ==UserScript==
// @name         GitLab MR inline edit
// @namespace    https://github.com/cainrus
// @version      0.5.0
// @description  Edit new-side lines right in the MR diff (contenteditable) and commit to the source branch. As an extension, also streams the edits to a local agent.
// @match        *://*/*/-/merge_requests/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // Run once per page: the toolbar toggle may inject into a tab the registered script already reached.
  if (window.__gitlabInlineEdit) return;
  window.__gitlabInlineEdit = true;

  // Act only on GitLab pages.
  const isGitLab =
    document.querySelector('meta[property="og:site_name"][content="GitLab"]') ||
    window.gon?.gitlab_url;
  if (!isGitLab) return;

  const m = location.pathname.match(/^\/(.+?)\/-\/merge_requests\/(\d+)/);
  if (!m) return;
  const projectPath = m[1];
  const mrIid = m[2];
  const api = (p) => `${location.origin}/api/v4${p}`;
  const csrf = () => document.querySelector('meta[name="csrf-token"]')?.content || '';

  // ---------- state ----------
  /** @type {Map<string, {fileEl: Element, raw: string[], headSha: string, sourceProjectId: number, branch: string, edits: Map<number, string>, prefix: Map<number, string>, timer: number | null, posting: Promise<unknown> | null}>} */
  const sessions = new Map();
  let mrCache = null;

  // ---------- agent channel (extension mode only) ----------
  // The background worker posts to a local intake on 127.0.0.1 (a content script may not:
  // the page's CORS rules apply to it). Every pause in typing posts the whole edit state of the
  // file; the agent sees it as unsent. "→ Agent" sends the batch and
  // rings the agent. A Tampermonkey userscript has no worker: no channel, no "→ Agent" button.
  const channel = typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime : null;
  const mrUrl = `${location.origin}/${projectPath}/-/merge_requests/${mrIid}`;
  const STATE_DEBOUNCE_MS = 700;
  let username = null;

  function toAgent(path, body) {
    return new Promise((resolve) => {
      try {
        channel.sendMessage({ type: 'ie-post', path, body }, (answer) =>
          resolve(answer || { ok: false, error: chrome.runtime.lastError?.message || 'no answer from the extension' }),
        );
      } catch (e) {
        resolve({ ok: false, error: `${e.message} (extension reloaded? reload the page)` });
      }
    });
  }

  /** Posts the whole edit state of a file now; `extra` overrides fields (`lines: []` discards, `committed: true` forgets). */
  function postState(path, extra = {}) {
    const s = sessions.get(path);
    if (!channel || !s) return Promise.resolve(null);
    clearTimeout(s.timer);
    s.timer = null;
    const lines = [...s.edits].map(([n, after]) => ({ n, before: s.raw[n - 1] ?? '', after }));
    const body = { mr: mrUrl, file: path, headSha: s.headSha, author: username, lines, ...extra };
    s.posting = toAgent('/v1/state', body).then((answer) => {
      showAgent(path, answer);
      return answer;
    });
    return s.posting;
  }

  function scheduleState(path) {
    const s = sessions.get(path);
    if (!channel || !s) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => postState(path), STATE_DEBOUNCE_MS);
  }

  /** "→ Agent": post what still waits for its pause, then send the batch and ring the session. */
  async function sendToAgent(path) {
    for (const [p, s] of sessions) if (s.timer) postState(p);
    await Promise.all([...sessions.values()].map((s) => s.posting));
    showAgent(path, await toAgent('/v1/send', { mr: mrUrl }), true);
  }

  function showAgent(path, answer, sent = false) {
    const el = sessions.get(path)?.fileEl.querySelector('.ie-agent');
    if (!el || !answer) return;
    if (answer.ok) {
      el.textContent = sent ? `→ ${answer.holder}: ${answer.sent} sent` : `${answer.holder}: ${answer.unsent} unsent`;
      el.title = `${answer.label} (${answer.review})${sent ? `, doorbell: ${answer.ring}` : ''}`;
      el.style.color = '';
    } else {
      el.textContent = 'agent ✗';
      el.title = answer.error || 'failed';
      el.style.color = '#dd2b0e';
    }
  }

  /** Posts the state and waits for it, at most `ms` (before a reload, which would cut the post). */
  function postStateBriefly(path, extra, ms = 1500) {
    return Promise.race([postState(path, extra), new Promise((resolve) => setTimeout(resolve, ms))]);
  }

  async function getJson(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...opts,
      headers: { 'X-CSRF-Token': csrf(), 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  }

  async function fetchMr() {
    return getJson(api(`/projects/${encodeURIComponent(projectPath)}/merge_requests/${mrIid}`));
  }

  // ---------- DOM helpers ----------
  // Two diff apps: Rapid Diffs (GitLab 18+/19, <diff-file data-file-data=...>) and the
  // legacy Vue diffs app (.diff-file, tr.line_holder) in inline and parallel views.
  const FILE_SELECTOR = 'diff-file[data-file-data], .diff-file.file-holder, .diff-file';
  const isRapid = (fileEl) => fileEl.localName === 'diff-file';

  function rapidData(fileEl) {
    try {
      return JSON.parse(fileEl.dataset.fileData || '{}');
    } catch {
      return {};
    }
  }

  function filePathOf(fileEl) {
    if (isRapid(fileEl)) return rapidData(fileEl).new_path || '';
    return (
      fileEl.dataset.path ||
      fileEl.querySelector('.file-title-name')?.getAttribute('title')?.trim() ||
      fileEl.querySelector('.file-title-name')?.textContent?.trim() ||
      ''
    );
  }

  /** New-side editable cells of a file: [{n, cell}] */
  function newSideCells(fileEl) {
    const out = [];
    if (isRapid(fileEl)) {
      // Each new-side number cell is followed by its content cell (inline: the only one,
      // parallel: the right half). Edit the <pre>, not the cell: the cell also holds
      // coverage and inline-findings widgets.
      for (const link of fileEl.querySelectorAll('td.rd-line-number[data-position="new"] a[data-line-number]')) {
        const n = Number(link.dataset.lineNumber);
        const content = link.closest('td').nextElementSibling;
        if (!n || !content?.classList.contains('rd-line-content')) continue;
        const cell = content.querySelector('pre.rd-line-text') || content;
        out.push({ n, cell });
      }
      return out;
    }
    for (const row of fileEl.querySelectorAll('tr.line_holder, .diff-grid-row, .line_holder')) {
      // parallel view: right side; inline view: the single content cell
      const numCell =
        row.querySelector('.diff-line-num.new_line[data-linenumber], td.new_line[data-linenumber]') ||
        row.querySelector('.new_line [data-linenumber]');
      const n = Number(numCell?.dataset.linenumber || numCell?.getAttribute('data-linenumber'));
      if (!n) continue;
      if (row.classList.contains('old') && !row.querySelector('.right-side')) continue; // removed line in inline view
      const cell =
        row.querySelector('.line_content.right-side:not(.old)') ||
        row.querySelector('.line_content.parallel.right-side') ||
        row.querySelector('td.line_content:not(.old):not(.left-side)') ||
        row.querySelector('.line_content:not(.old):not(.left-side)');
      if (cell) out.push({ n, cell });
    }
    return out;
  }

  function cellText(cell) {
    return (cell.innerText ?? cell.textContent).replace(/\n$/, '');
  }

  // ---------- edit mode ----------
  async function startEdit(fileEl, btn) {
    const path = filePathOf(fileEl);
    if (!path) return alert('inline-edit: could not find the file path');
    btn.disabled = true;
    btn.textContent = '…';
    try {
      mrCache = await fetchMr();
      const headSha = mrCache.diff_refs?.head_sha || mrCache.sha;
      const rawAt = async (projectId, sha) => {
        const res = await fetch(
          api(`/projects/${projectId}/repository/files/${encodeURIComponent(path)}/raw?ref=${sha}`),
          { credentials: 'same-origin' },
        );
        if (!res.ok) throw new Error(`raw ${res.status} @ ${sha.slice(0, 8)}`);
        return res.text();
      };
      const text = await rawAt(mrCache.source_project_id, headSha);
      // Rapid Diffs may render the merge ref (source merged into target) or an older push.
      // Line numbers on screen belong to that sha; they are valid for the source branch
      // only while the file is identical in both.
      const pageSha = isRapid(fileEl) && rapidData(fileEl).diff_refs?.head_sha;
      if (pageSha && pageSha !== headSha) {
        const shown = await rawAt(mrCache.target_project_id, pageSha);
        if (shown !== text) {
          throw new Error(
            `the file on the page (${pageSha.slice(0, 8)}) differs from branch ${mrCache.source_branch} ` +
              `(${headSha.slice(0, 8)}): line numbers would not match. Reload the page; if that does not help, ` +
              `the file changed in the target branch too - edit it in the Web IDE.`,
          );
        }
      }
      if (channel && username === null) username = await getJson(api('/user')).then((u) => u.username, () => null);
      const s = {
        fileEl,
        raw: text.split('\n'),
        headSha,
        sourceProjectId: mrCache.source_project_id,
        branch: mrCache.source_branch,
        edits: new Map(),
        prefix: new Map(),
        timer: null,
        posting: null,
      };
      sessions.set(path, s);
      armCells(path);
      renderToolbar(path, btn);
      // An empty first state: whatever an earlier page load of this file left in the inbox is gone.
      postState(path);
    } catch (e) {
      alert('inline-edit: ' + e.message);
      btn.disabled = false;
      btn.textContent = '✎ Edit inline';
    }
  }

  // Quiet look: nothing per line at rest, a tint on hover, only the caret on the line
  // being typed in, a blue bar on the left of a file in edit mode.
  function ensureStyle() {
    if (document.getElementById('ie-style')) return;
    const st = document.createElement('style');
    st.id = 'ie-style';
    st.textContent = `
      [data-ie-armed] { white-space: pre; cursor: text; border-radius: 2px; }
      [data-ie-armed]:hover { background-color: rgba(31,117,203,.10); }
      [data-ie-armed]:focus { outline: none; }
      [data-ie-armed][data-ie-changed] { background-color: rgba(255,200,0,.18); }
      [data-ie-file] { box-shadow: inset 3px 0 0 #1f75cb; }
    `;
    document.head.appendChild(st);
  }

  function armCells(path) {
    const s = sessions.get(path);
    if (!s) return;
    ensureStyle();
    s.fileEl.dataset.ieFile = '1';
    for (const { n, cell } of newSideCells(s.fileEl)) {
      if (cell.dataset.ieArmed) continue;
      const shown = cellText(cell);
      const rawLine = s.raw[n - 1] ?? '';
      // Old GitLab renders a "+"/" " marker as text; remember it so it is not committed.
      if (!s.prefix.has(n)) s.prefix.set(n, shown.endsWith(rawLine) ? shown.slice(0, shown.length - rawLine.length) : '');
      if (s.edits.has(n)) cell.textContent = s.prefix.get(n) + s.edits.get(n);
      cell.dataset.ieArmed = '1';
      cell.contentEditable = 'plaintext-only';
      cell.spellcheck = false;
      // keep GitLab keyboard shortcuts and diff-comment handlers away
      for (const ev of ['keydown', 'keyup', 'keypress', 'mousedown', 'click']) cell.addEventListener(ev, (e) => e.stopPropagation());
      cell.addEventListener('input', () => {
        let t = cellText(cell);
        const p = s.prefix.get(n);
        if (p && t.startsWith(p)) t = t.slice(p.length);
        if (t === rawLine) s.edits.delete(n);
        else s.edits.set(n, t);
        cell.toggleAttribute('data-ie-changed', s.edits.has(n));
        updateCounter(path);
        scheduleState(path);
      });
    }
  }

  function disarm(path) {
    const s = sessions.get(path);
    if (!s) return;
    for (const { cell } of newSideCells(s.fileEl)) {
      if (!cell.dataset.ieArmed) continue;
      cell.contentEditable = 'false';
      delete cell.dataset.ieArmed;
      cell.removeAttribute('data-ie-changed');
    }
    delete s.fileEl.dataset.ieFile;
    sessions.delete(path);
  }

  /** Pure: apply {lineNo -> text} to file lines, bottom-up so numbers stay valid. A "\n" in text
   *  (Enter inside a cell) inserts extra lines after that line. */
  function applyEdits(lines, edits) {
    const out = lines.slice();
    for (const n of [...edits.keys()].sort((a, b) => b - a)) {
      out.splice(n - 1, 1, ...edits.get(n).split('\n'));
    }
    return out.join('\n');
  }

  async function commit(path) {
    const s = sessions.get(path);
    if (!s || s.edits.size === 0) return alert('inline-edit: no changes');
    const fresh = await fetchMr();
    const freshHead = fresh.diff_refs?.head_sha || fresh.sha;
    if (freshHead !== s.headSha) {
      return alert(`inline-edit: branch ${s.branch} moved on (${s.headSha.slice(0, 8)} → ${freshHead.slice(0, 8)}). Reload the page: line numbers may have shifted.`);
    }
    const msg = prompt('Commit message', `Inline edit: ${path}`);
    if (!msg) return;
    const content = applyEdits(s.raw, s.edits);
    const res = await getJson(api(`/projects/${s.sourceProjectId}/repository/commits`), {
      method: 'POST',
      body: JSON.stringify({
        branch: s.branch,
        commit_message: msg,
        actions: [{ action: 'update', file_path: path, content, last_commit_id: s.headSha }],
      }),
    }).catch((e) => alert('inline-edit: commit failed\n' + e.message));
    if (!res) return;
    // Committed: these edits are in the branch now, no longer pending words for the agent.
    await postStateBriefly(path, { committed: true, lines: [] });
    if (confirm(`Committed ${res.short_id} to ${s.branch}. Reload the diff?`)) location.reload();
    else disarm(path);
  }

  // ---------- toolbar ----------
  function renderToolbar(path, btn) {
    const bar = document.createElement('span');
    bar.className = 'ie-bar';
    bar.style.cssText = 'display:inline-flex;gap:4px;margin-left:8px;align-items:center';
    const counter = document.createElement('span');
    counter.className = 'ie-counter';
    counter.style.cssText = 'font-size:12px;opacity:.7';
    const agent = document.createElement('span');
    agent.className = 'ie-agent';
    agent.style.cssText = 'font-size:12px;opacity:.7';
    const mk = (label, fn, variant = 'default') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn btn-sm gl-button btn-${variant}`;
      b.textContent = label;
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        fn();
      });
      return b;
    };
    bar.append(
      counter,
      ...(channel ? [agent, mk('→ Agent', () => sendToAgent(path))] : []),
      mk('Commit', () => commit(path), 'confirm'),
      mk('Cancel', async () => {
        const s = sessions.get(path);
        if (s?.edits.size && !confirm('Discard the edits?')) return;
        await postStateBriefly(path, { lines: [] });
        location.reload();
      }),
    );
    btn.replaceWith(bar);
    updateCounter(path);
  }

  function updateCounter(path) {
    const s = sessions.get(path);
    const c = s?.fileEl.querySelector('.ie-counter');
    if (c) c.textContent = `${s.edits.size} line(s) changed`;
  }

  // ---------- inject buttons ----------
  function inject() {
    for (const fileEl of document.querySelectorAll(FILE_SELECTOR)) {
      if (fileEl.querySelector('.ie-btn, .ie-bar')) {
        const path = filePathOf(fileEl);
        const s = sessions.get(path);
        if (s) {
          s.fileEl = fileEl; // Vue may have remounted the file
          armCells(path);
        }
        continue;
      }
      const header = isRapid(fileEl)
        ? fileEl.querySelector('.rd-diff-file-header-main')
        : fileEl.querySelector('.file-header-content, .js-file-title, .file-title');
      if (!header) continue;
      if (isRapid(fileEl) ? !rapidData(fileEl).new_path : fileEl.querySelector('.deleted-file, .diff-file-is-deleted')) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ie-btn btn btn-sm gl-button btn-default';
      btn.style.marginLeft = '8px';
      btn.textContent = '✎ Edit inline';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation(); // header click collapses the file otherwise
        startEdit(fileEl, btn);
      });
      header.appendChild(btn);
    }
  }

  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      inject();
    });
  }).observe(document.body, { childList: true, subtree: true });
  inject();

  window.addEventListener('beforeunload', (e) => {
    for (const s of sessions.values()) if (s.edits.size) return e.preventDefault();
  });
})();
