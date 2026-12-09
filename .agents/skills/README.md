# Agent skills for working on Radius

Each folder is a skill: a `SKILL.md` with instructions for one kind of task, plus
any scripts or references it needs. Coding agents that support skills load the
frontmatter `description` and open the file when a task matches. People can read
them as short design notes.

| Skill | Use it when |
|---|---|
| `radius-native-tabs` | Changing tab behaviour: creation, order, groups, pinning, splits, close. States which tab list is the authority. |
| `radius-chat-surface-bindings` | Changing sidechat, `radius://chat` pages, drafts or attachments. |
| `radius-agent-harnesses` | Adding or changing an agent harness (Codex, Claude Code and others). |
| `radius-contentview-overlays` | Building a popup or dialog that must draw above web content. |
| `drive-radius-chat-cdp` | Driving the chat UI of a running dev build over the Chrome DevTools Protocol. |
| `macos-virtual-display-lab` | Running the app on a throwaway virtual display so tests do not take over your screen. Several tests call its `virtual-display-run` script. |
| `attach-pr-visual-evidence` | Recording a UI change and attaching the video to a pull request. |

## Platforms

Radius currently runs on macOS only. `macos-virtual-display-lab` and
`attach-pr-visual-evidence` use macOS tooling. On Linux or Windows run:

```sh
node .agents/skills/resolve-platform.mjs <skill-name>
```

It prints the one file to read for your OS. The Linux and Windows notes name the
equivalent tools but have not been run against Radius, because Radius does not
build there yet.
