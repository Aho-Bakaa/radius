---
name: radius-agent-harnesses
description: "Use when implementing, debugging, packaging, or reviewing Radius Browser full agent harnesses in `radius/`, especially the Radius-hosted Codex app-server harness pattern: Pi/Radius as harness host rather than agent, native harness-owned config/auth, app-server driven agent loops, bundled agent binaries, `radius/src/main/extensions/agent-harnesses/*`, `radius/src/main/lib/agent-runtime/extensions/*`, or avoiding Pi prompt-loop behavior for Codex-style harnesses."
---

# Radius Agent Harnesses

## Core Model

Treat Pi/Radius as the harness host, not as an agent. It is the "harness-harness": runtime selection, process launch, Radius chat/browser state conversion, dynamic browser tools, permission UI, event routing, and event normalization. Full harnesses are first-class runtime-managed extensions downstream of that host. Each harness owns its own auth, config files, provider-specific account/model/endpoint behavior, CLI/app-server conventions, and agent loop.

The Codex harness is the reference pattern: Radius hosts the runtime and orchestration layer, while Codex app-server reads its own `CODEX_HOME` / `~/.codex` auth and owns the thread, turn lifecycle, tool protocol, model-native planning, and event streaming.

When changing this area, read `references/radius-codex-app-server-pattern.md` before editing.

## Important Files

- `radius/src/main/extensions/agent-harnesses/codex/manifest.yaml`: bundled Codex harness manifest, capabilities, binary reference.
- `radius/src/main/extensions/agent-harnesses/codex/config.toml`: Codex settings-page metadata: harness row, native setup lanes, and advanced setup file action.
- `radius/src/main/extensions/agent-harnesses/codex/index.ts`: extension activation and Codex runtime configuration.
- `radius/src/main/extensions/agent-harnesses/bundled.ts`: bundled harness registration.
- `radius/src/shared/agent-runtime/harness-settings-catalog.ts`: parser and types for harness-owned Settings > Agents metadata.
- `radius/src/main/lib/agent-runtime/extensions/*`: manifest parsing, registry, extension contracts.
- `radius/src/main/lib/codex/codex-bridge-runner.ts`: Codex app-server runner, input mapping, tools, approvals, thread/turn calls.
- `radius/src/main/lib/codex/app-server-client.ts`: JSON-RPC stdio client for app-server.
- `radius/src/main/lib/codex/binary.ts`: staged-development and verified installed app-server binary resolution.
- `radius/src/main/lib/agent-runtime/binary-installer.ts`: pinned first-use download, SHA-512 verification, safe extraction, architecture validation, vendor Team ID validation, and atomic runtime caching.
- `radius/resources/agent-binaries.yaml`, `radius/scripts/stage-codex-runtime.mjs`, and `radius/scripts/verify-agent-runtime-downloads.ts`: pinned runtime distribution metadata, development staging, and real download smoke.

## Guardrails

- Do not route Codex through Pi's `before_agent_start`, Pi prompt builder, or Pi agent loop.
- Do not treat Pi as the agent for full harnesses. Pi/Radius only orchestrates harnesses and routes events between Radius UI and the downstream provider runtime.
- Do not flatten Radius/Pi system prompts, page context, or browser hints into Codex user input.
- Put app-server configuration in the harness extension and send it through app-server-native fields such as `developerInstructions`, `runtimeWorkspaceRoots`, `approvalPolicy`, `collaborationMode`, and `dynamicTools`.
- Put Settings > Agents setup lanes and advanced setup file actions in the harness `config.toml`; do not add top-level provider rows for harness-specific auth.
- Keep Radius's role explicit: runtime selection, native config affordances, process launch, browser tool hosting, input conversion, event routing, event normalization, and permission UI.
- Keep every harness's role explicit: own provider auth/config, account/model/endpoint behavior, native CLI/app-server conventions, and agent loop. Do not make Codex, Claude Code, or other harness auth Radius-owned by default.
- Keep user input native to the target app-server: text/image items, file mentions, skill mentions, and steering messages, not synthetic Pi transcript blocks.
- Resolve binaries only from staged development resources or the versioned Radius runtime cache populated from pinned manifest URLs after integrity/signature validation. Do not fall back to a user `codex` or `claude` on PATH or environment overrides.

## Workflow

1. Identify whether the task is changing the extension contract, the app-server runner, native config/auth behavior, binary packaging, or renderer/runtime selection.
2. Read the reference guide for the relevant architecture and file map.
3. Preserve the Radius/app-server boundary: Radius hosts, launches, converts, routes, and normalizes; the harness/app-server authenticates, configures, selects provider-specific behavior, and runs.
4. If adding a harness, create a manifest-backed extension under `radius/src/main/extensions/agent-harnesses/<id>/`, wire it into bundled registration, add a runner/client layer, and package any native binary through `resources/agent-binaries.yaml`.
5. Regenerate generated manifests/config modules after changing any harness `manifest.yaml` or `config.toml`.
6. Add focused tests for manifest parsing, capability enforcement, runtime configuration, input mapping, native config/auth behavior, and binary staging/resolution.

## Verification

Run focused checks from the repo root after edits:

```sh
corepack pnpm -C radius generate:agent-harness-manifests
corepack pnpm -C radius stage:codex-runtime
node --test radius/test/packaging/stage-codex-runtime.test.mjs
corepack pnpm -C radius verify:agent-runtime-downloads
```

For Codex bridge changes, also run the narrowest relevant `radius/test/codex-bridge` tests available on the branch. If the change touches React chat surfaces, use the existing chat-surface tests and React Doctor.
