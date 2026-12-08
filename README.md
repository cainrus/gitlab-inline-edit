# gitlab-inline-edit

A Chrome extension (and Tampermonkey userscript) for **GitLab merge request pages**: edit new-side lines right in the MR diff, then either commit them to the MR source branch or stream them to a local agent (for example, an AI coding session that works on the MR). Works with Rapid Diffs (GitLab 18+) and the legacy diffs app, on gitlab.com and self-hosted GitLab.

## Install

**Chrome extension (MV3), unpacked:**

1. Clone or download this repository.
2. Open `chrome://extensions`, turn on **Developer mode**, press **Load unpacked** and pick this folder.
3. Pin the extension's toolbar button.
4. Open any page of your GitLab instance and **click the toolbar button**. Chrome asks for access to that site; allow it. The badge shows **ON** on that site. Click again to turn it off and give the access back.

The extension asks for no site up front: it runs only on origins you turned on with the button, and there only on `…/-/merge_requests/…` pages.

**Tampermonkey:** create a new script and paste `gitlab-inline-edit.user.js`. Edit and Commit only: a userscript has no background worker, so there is no agent channel and no **→ Agent** button.

Use only one of the two at a time, or each file gets two buttons.

## Use

1. Open an MR → Changes.
2. Click **✎ Edit inline** in a file header. New-side lines become editable; changed lines turn yellow.
3. **Commit** asks for a message and commits to the source branch via the GitLab REST API with your browser session (no token).

Safety: the commit is refused if the branch moved since the edit started, and editing is refused if the file shown on the page (Rapid Diffs may show the merge ref) differs from the source-branch file.

## Agent channel (extension only, optional)

The extension can stream your inline edits to a local HTTP intake on `127.0.0.1` - a small service you run next to your agent. The intake is not part of this repository; the protocol below is all it needs.

- Every pause in typing (0.7 s) posts the whole edit state of the file. The agent sees it as **unsent** and may look at it any time.
- A `// …` comment you add to a line (at its end, or as lines after it with Enter) is a **note** to the agent about that line, not a code edit.
- **→ Agent** sends everything typed so far and asks the agent to act on it now.
- **Cancel** tells the agent the edits are gone, **Commit** tells it they landed.

Pairing: the intake prints a one-time code; enter it in the extension's options (Details → Extension options) and press **Pair** within two minutes. One try per code. **Check** lists the reviews the intakes have open.

### Intake protocol

The background worker POSTs JSON to each configured port in turn (default `49190`, `49191`; set them in the options) until one answers 2xx; a 404 means "not this intake".

| request | body | answer |
|---|---|---|
| `POST /v1/pair` (no token; carries the extension `Origin`) | `{ "code": "<one-time code>" }` | `{ "token": "…", "profile": "…" }` |
| `GET /v1/hello` | - | `{ "profile": "…", "open": ["<mr url>", …] }` |
| `POST /v1/state` | `{ mr, file, headSha, author, lines: [{ n, before, after }], committed? }` | `{ holder, label, review, unsent }` |
| `POST /v1/send` | `{ mr }` | `{ holder, label, review, sent, ring }` |

Every request but `/v1/pair` carries the paired token in the `x-diff-review-token` header. `mr` is the MR URL, e.g. `https://gitlab.example.com/group/project/-/merge_requests/1`. `lines` is the full edit state of the file: a line missing from the next post is a revert; an empty `lines` discards the file's edits.

## Development

`npm test` (Node 22+) runs the unit tests of the toggle helpers. There is no build step.

Plans: [ROADMAP.md](ROADMAP.md).

## License

[MIT](LICENSE)
