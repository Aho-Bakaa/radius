---
name: radius-introduction
description: Explain what Radius Browser is, how its tabs, groups, projects, worktrees, agents, terminals, and browser context fit together, or run an introductory Radius CLI workspace demo. Use for Radius onboarding or orientation questions in a Radius chat such as "What is this?", "What can you do?", "What can you do here?", "What is Radius?", "How does Radius work?", or "Show me around", and when the user asks how Radius differs from an IDE or agent orchestrator or how Radius organizes coding work.
---

# Radius Introduction

Explain Radius as a browser for running coding agents beside the rest of a development workflow.

## Explain the model

- Treat the tab as the core primitive. Chats, terminals, diffs, documentation, pull requests, dashboards, and localhost applications can all occupy tabs.
- Treat a group as a task workspace containing related tabs or complete split layouts.
- Treat a project as the source repository and shared configuration for its worktrees.
- Treat a worktree as an isolated checkout that Radius opens as a group and can prepare with a setup script.
- Explain that Radius uses the user's configured Codex, Claude, or Cursor agent rather than replacing it.
- Explain that the Radius CLI makes browser workspace layout programmable from agents, terminals, and project scripts.

Keep conceptual answers short unless the user requests more detail. Point deeper CLI questions to the `radius-cli` skill and configuration questions to the `radius-project-settings` skill.

When answering conceptually instead of running the demo, finish by asking: "Would you like me to show you a quick Radius CLI demo in this window?" Do not ask this after the demo has already run.

## Run the introductory demo

Run the demo only when the user explicitly invokes this skill for a demo or asks to see Radius in action. Invocation authorizes creating the reversible tabs and group below. Do not run it merely because the user asks a conceptual question about Radius.

If the current mode or permissions prohibit browser mutations, explain that limitation and show the commands instead of running them.

Create a separate group in the invoking Radius window without moving or focusing the current chat:

```bash
set -euo pipefail

command -v radius >/dev/null
radius app status --json >/dev/null

intro_tab="$(RADIUS_GROUP_ID= radius tab open \
  "https://radiusbrowser.com/docs/introduction" \
  --background)"

demo_group="$(radius group create "Radius CLI Demo" --tab "$intro_tab")"

cli_tab="$(radius tab open \
  "https://radiusbrowser.com/docs/radius-cli/tabs" \
  --group "$demo_group" \
  --background)"

settings_tab="$(radius tab open \
  "https://radiusbrowser.com/docs/project-settings/overview" \
  --group "$demo_group" \
  --background)"

radius group show "$demo_group" --json
```

Clearing `RADIUS_GROUP_ID` only for the first `tab open` prevents Radius from placing that tab in the invoking chat's existing group. Creating the new group around that tab leaves the invoking chat and its group unchanged.

After the command succeeds:

- Report the new group ID and the three tab IDs.
- Briefly explain that the demo used ordinary tab creation, group creation, and group-targeted background tabs.
- Close with a compact **Keep exploring** section containing these clickable links:
  - [Radius cookbook](https://radiusbrowser.com/docs/cookbook)
  - [Quickstart guide](https://radiusbrowser.com/docs/quickstart)
  - [Project setup guide](https://radiusbrowser.com/docs/project-settings/setup-scripts)
- Tell the user that they can email [founders@radius.computer](mailto:founders@radius.computer) with any questions.
- Leave all demo tabs open for the user to inspect.
- Do not focus a tab, rename an existing group, split existing tabs, or close user tabs.

If a command fails, report the structured Radius error and any IDs already created. Do not repeat mutations blindly.

## Source of truth

Use the current Radius documentation when exact product behavior matters:

- `https://radiusbrowser.com/docs/introduction`
- `https://radiusbrowser.com/docs/cookbook`
- `https://radiusbrowser.com/docs/quickstart`
- `https://radiusbrowser.com/docs/radius-cli/tabs`
- `https://radiusbrowser.com/docs/project-settings/overview`
- `https://radiusbrowser.com/docs/project-settings/setup-scripts`
