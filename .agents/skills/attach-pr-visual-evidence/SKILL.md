---
name: attach-pr-visual-evidence
description: Record, validate, upload, and embed visual runtime evidence in a GitHub pull request description. Use when a user asks for a screen recording, UI demo, before/after evidence, proof of a live app flow, or a video attached to a PR. Especially useful for Radius chat UI work that needs an isolated display, deterministic model interaction, sampled-frame review, GitHub user-attachment upload, and verification that the rendered PR body contains the playable video.
---

# Attach PR Visual Evidence

Produce evidence that proves the requested UI behavior, not merely a movie file. Stop only when the local recording is valid, sampled frames support the claim, the video is embedded in the PR description, and GitHub visibly renders it.

## Compose With Existing Skills

- Use `$macos-virtual-display-lab` for a privacy-contained display lease.
- Use `$drive-radius-chat-cdp` to stage deterministic chat prompts and observe live UI state.
- Record with any tool that captures one display to a `.mov` or `.mp4`. This repository
  does not include a recorder. `scripts/validate-capture.sh` applies only to a capture
  directory that has a `manifest.json` with the fields listed in step 4; for a plain
  movie, run `scripts/inspect-video.swift` and the frame review in step 5 instead.

Do not duplicate their launch internals here. This skill owns orchestration, evidence quality, and PR attachment.

## Platform

This skill's tooling is macOS-only. On any other OS, run
`node .agents/skills/resolve-platform.mjs attach-pr-visual-evidence` from the repo root and read
only the file it prints, instead of the rest of this document.

## Workflow

### 1. Define the proof sequence

Write the exact visible states that must appear, for example:

```text
Step 1 / 3 -> Step 2 / 3 -> Step 3 / 3 -> pill absent
```

Use deliberate waits in the test prompt so each state remains visible long enough to record. Include a unique completion marker. Prefer one clean run over stitching several partial attempts.

### 2. Isolate before recording

Prefer a virtual display. Start a lease long enough for setup, interaction, capture, review, and retries; ten minutes is a safer default than five.

After the display is ready:

1. Verify its ID, bounds, refresh rate, and metadata file.
2. Place the exact app PID fully inside its bounds.
3. Verify the target window bounds before capture.
4. Avoid global focus or cursor actions on a physical display.

If an earlier lease expired or the target window moved back to a physical display, discard that take.

### 3. Stage the interaction before capture

Prepare the prompt and model selection first. Confirm:

- the correct provider/model is active;
- the composer contains the exact prompt;
- the completion marker is not already present for this turn;
- the app and CDP endpoint are responsive.

Start recording, then send the prompt. Poll semantic UI state rather than guessing from elapsed time.

### 4. Capture with pre-roll and post-roll

Record the complete selected display containing only the isolated app. Leave enough pre-roll to show the initial state and enough post-roll to prove cleanup after completion.

Treat capture success output as provisional. A usable take requires:

- `manifest.json` exists and reports `"valid": true`;
- `failureReasons` is empty;
- at least one movie segment exists and is non-empty;
- the movie duration covers the full interaction;
- delivered and visually unique frame counts are non-zero;
- the target display remained alive for the full run.

Run `scripts/validate-capture.sh <capture-dir>`.
It reads duration and dimensions directly from the movie with AVFoundation, so
temporary or unindexed capture directories do not require Spotlight metadata.

### 5. Review sampled frames

Never upload an unreviewed recording. Extract frames around every expected transition:

```bash
swift scripts/extract-video-frames.swift \
  capture/video/segment-000.mov \
  capture/review-frames \
  10 20 30 40 50 60
```

Inspect the images visually. Confirm the requested states, correct model/provider label, absence of unrelated foreground apps, and final cleanup. Sampling is a review aid; watch the movie when transitions or timing remain ambiguous.

The extractor validates every timestamp against the movie's actual duration before
creating output. Timestamps must be finite, nonnegative, and strictly before the
end of the movie. Invalid requests exit 2; media, decoding, and filesystem errors
exit 1 with a diagnostic. Check the exit status: a failed extraction is not a
successful review. A capture that ended early must be recaptured before reviewing
transitions that are missing from the movie.

Run `python3 scripts/test-extract-video-frames.py` on macOS to exercise the
extractor and capture validator with a video fixture the test generates. The tests require Xcode command-line
tools and do not record the desktop.

Keep failed takes, but use a clearly named `final-capture` only after it passes review.

### 6. Open or locate the PR

Before creating the PR:

1. Fetch the named base branch.
2. Confirm the branch is based on the latest target.
3. Confirm no PR already exists for the head branch.
4. Create the PR with an explicit `Video evidence` section and a temporary marker.

Do not put local file paths in the public PR body.

### 7. Upload through GitHub's body editor

GitHub CLI cannot upload local attachments into Markdown. Use the logged-in GitHub browser session:

1. Open the PR description's action menu and choose `Edit`.
2. Locate the PR body textarea and its associated hidden file input.
3. Set the local `.mov` or `.mp4` file through the browser/CDP file-input API.
4. Poll the textarea until GitHub inserts a stable URL matching `https://github.com/user-attachments/assets/...`.

Important upload behavior:

- GitHub may insert the attachment URL at the current caret, often at the very start of the body.
- After upload, move that URL into the `Video evidence` section and remove the temporary marker.
- Keep exactly one copy of the attachment URL.
- Hidden generic upload-error templates may exist in the DOM. Treat the uploaded URL plus the final rendered video as authoritative, not those dormant strings.

Save with `Update comment` and wait for edit mode to close.

### 8. Verify the rendered PR, not the textarea

Record a decisive browser checkpoint asserting all of these:

- URL is the expected PR;
- PR title and base/head branches are correct;
- `Video evidence` heading is visible;
- a rendered `<video>` element exists in the PR body;
- the textual lifecycle claim is visible;
- the PR is open and not a draft unless requested otherwise.

Then verify with `gh pr view` that the body contains the attachment URL and inspect current checks.

Restore borrowed browser tabs and release every claimed/owned tab before finishing.

## Failure Rules

- Do not use a take interrupted by Slack, notifications, another foreground app, or an expired display lease.
- Do not claim hover evidence unless the hover panel is visibly present in reviewed frames.
- Do not call an upload successful merely because the file input accepted a path.
- Do not call the PR updated while the attachment exists only in the textarea.
- Do not upload multiple retries to the final PR body; keep one reviewed attachment.
- If a recording proves step transitions but not hover details, state that limitation rather than broadening the claim.

## Handoff

Report:

- PR number and URL;
- absolute local recording path;
- duration and resolution;
- visible sequence verified from sampled frames;
- PR check state;
- whether the dev server remains running.
