# gitlab-inline-edit - roadmap

## Done
- 0.2.0: Rapid Diffs support; guard that the file on the page (may be the merge ref) equals the source-branch file before line numbers are trusted.
- The same file works as a Tampermonkey userscript and as an unpacked Chrome MV3 extension.
- 0.4.0: the agent channel. Edits stream to a local intake as unsent, a `// …` note is a request about its line, **→ Agent** sends and asks the agent to act. Verified live end to end against a local intake.
- 0.5.0: no fixed GitLab host in the manifest. The toolbar button turns the extension on and off per site (optional host permission + a registered content script); the badge shows ON.

## Design notes
- **What is posted:** the whole edit state of one file after every 0.7 s pause, not a diff per keystroke. The intake turns it into events against the last state it stored, so a repeated post is nothing, a line missing from a post is a revert, and a reload (new head sha) reverts what was typed on the old one and not sent yet. The start of an edit session posts an empty state, Cancel posts an empty state, Commit posts `committed`.
- **Fixed ports, not per review:** the extension cannot read a local registry file, so a per-review port would need a paste per review. The worker posts to each configured port; the intake that holds a review for the MR answers, others say 404.
- **One paired token:** the options page's **Pair** (a POST, so it carries the extension's `Origin`) sends the one-time code the user typed and takes the token, one try per code, so another installed extension racing the user's press gets nothing. A web page cannot post: the custom token header forces a CORS preflight that an intake should refuse.
- **Only the button sends:** streaming marks edits unsent; **→ Agent** is the explicit flush.

## Ideas
- `@agent` MR comments reaching the agent need no extension: a GitLab webhook or a poller covers them.
- GitLab draft notes (`POST …/merge_requests/:iid/draft_notes` with a ```` ```suggestion ```` body) as a reply path visible in GitLab.

## Not verified
- The actual commit (`POST /repository/commits`) on a real branch, so the `committed` post after it too.
- Rapid Diffs side-by-side view.
- Tampermonkey mode since 0.4.0 (the channel code is skipped there by design; Edit and Commit unchanged).
- 0.5.0 per-site toggle in a live Chrome (unit tests cover the helpers only).
