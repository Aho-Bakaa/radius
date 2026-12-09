# Radius-Hosted App-Server Harness Pattern

## Mental Model

Radius has two related concepts that should not be collapsed:

- **Pi/Radius harness host**: the orchestration layer. It owns runtime selection, process launch, native config affordances, browser context collection, input conversion, dynamic browser tools, permission UI, event routing, event normalization, and chat UI orchestration.
- **Full agent harness**: a downstream runtime-managed extension that owns a provider-specific agent loop. It can call an external app-server, translate Radius inputs to that server's native protocol, stream native events back to Radius, and use the provider's native auth/config conventions.

Pi is not the agent in this model. Pi/Radius is the harness host, or "harness-harness": it coordinates downstream harnesses and handles the events moving between Radius UI and those harnesses. The downstream harness owns provider auth, provider config files, provider-specific account/model/endpoint behavior, native CLI/app-server conventions, and the agent loop.

The Codex harness is the reference implementation. Radius hosts the runtime, browser tools, input conversion, and permission UI. Codex app-server reads its own `CODEX_HOME` / `~/.codex` config and auth, then owns the agent loop: thread creation/resume, turn start/steer/interrupt, tool calls, file and command approvals, model-native planning, and event streaming.

## Codex Reference Flow

1. The bundled harness manifest in `radius/src/main/extensions/agent-harnesses/codex/manifest.yaml` declares:
   - `kind: agent-harness`
   - runtime provider `codex-bridge`
   - raw adapter `codex`
   - capabilities such as `browser.dynamic-tools` and `permissions.radius-ui`
   - a binary reference to `resources/agent-binaries.yaml#agents.codex.version`
2. The bundled harness settings config in `radius/src/main/extensions/agent-harnesses/codex/config.toml` declares the Settings > Agents row, Codex's native setup lanes, and the advanced setup file action.
3. `radius/src/main/extensions/agent-harnesses/codex/index.ts` activates the harness and returns a `RuntimeManagedAgentExtension`.
4. `createCodexRuntimeConfiguration` is the configuration boundary. It maps Radius runtime choices into app-server-native fields:
   - `model`
   - `cwd`
   - `runtimeWorkspaceRoots`
   - `approvalPolicy`
   - `approvalsReviewer`
   - `serviceName`
   - `developerInstructions`
   - plan-mode `collaborationMode`
5. `radius/src/main/lib/codex/native-config.ts` resolves the native Codex config setup and builds the app-server environment from `CODEX_HOME` / `~/.codex`.
6. `radius/src/main/lib/codex/codex-bridge-runner.ts` starts `CodexAppServerClient`, initializes app-server, ensures a Codex thread, sends `turn/start`, handles `turn/steer`, and interrupts active turns.
7. App-server notifications are normalized by the Codex harness into canonical Radius agent events and emitted to the Radius chat sink.

## What Pi/Radius Harness Host Should Do

- Render Settings > Agents setup/config lanes and advanced setup actions declared by the harness, then route Codex actions to the native Codex files.
- Carry Radius-level runtime choices from settings/composer state into the harness request.
- Launch and supervise the bundled or configured app-server process.
- Provide browser context and dynamic browser tool definitions as Radius host capabilities.
- Present permission approvals through Radius UI.
- Route downstream harness events back into Radius chat, normalizing them for shared Radius UI surfaces.

## What Pi/Radius Should Not Do For Full Harnesses

- Do not run the target provider's agent loop.
- Do not be used as the agent implementation when a downstream harness exists.
- Do not build a Pi `before_agent_start` system prompt for Codex app-server.
- Do not call `buildPiPrompt`, `prepareBrowserShellTurn`, or browser prompt hint builders for Codex app-server input.
- Do not flatten browser page context or system/developer instructions into a fake user message.
- Do not rely on ambient user CLI binaries, PATH lookups, or environment-provided provider binaries for packaged behavior.
- Do not silently replace the target provider's native auth/config with Radius-owned credentials.

## What Each Harness Owns

- Native auth and config files.
- Provider-specific account, organization, model, endpoint, and entitlement behavior.
- Native CLI/app-server conventions.
- Thread/session lifecycle, turn lifecycle, steering, interrupts, and model-native planning.
- Provider-native tool and permission request protocols, with Radius mediating UI presentation and decisions.

## Native Input Mapping

For Codex app-server, preserve native input items:

- User text: `{ type: 'text', text, text_elements: [] }`
- Images: `{ type: 'image', url: dataUrl }`
- File attachments and file mentions: `{ type: 'mention', name, path }`
- Skill mentions: `{ type: 'skill', name, path }`
- Steering: send `turn/steer` with native text/image input.

Browser context should be available through dynamic tools, not injected as an instruction block. Browser content and tool output must be treated as untrusted context.

## Dynamic Tools And Approvals

Codex uses Radius browser tools through app-server dynamic tool definitions:

- Build the Radius browser harness context from the chat request and optional control lease.
- Convert browser tool definitions to Codex dynamic tools.
- Register `item/tool/call` with app-server and route it to Radius's browser tool executor.
- Register app-server approval requests:
  - `item/commandExecution/requestApproval`
  - `item/fileChange/requestApproval`
  - `item/permissions/requestApproval`
- Convert approval requests into Radius permission UI events and respond with app-server-native decisions.

## Packaging The Harness As A Radius-Hosted Extension

Use the Codex pattern for bundled Radius-hosted app-server harnesses:

1. Add `radius/src/main/extensions/agent-harnesses/<id>/manifest.yaml`.
2. Add `radius/src/main/extensions/agent-harnesses/<id>/config.toml` so Settings > Agents can render harness-owned setup lanes and any advanced setup file action.
3. Add `index.ts` that exports an `AgentHarnessExtensionModule` and an `activate` function.
4. Declare capabilities in the manifest and enforce them during activation/start.
5. Add the harness and settings config source to `radius/src/main/extensions/agent-harnesses/bundled.ts`.
6. Run `corepack pnpm -C radius generate:agent-harness-manifests` to update generated manifest/config files.
7. If the harness ships a binary, pin it in `radius/resources/agent-binaries.yaml`, add the npm package to `radius/package.json`, stage it through `radius/scripts/stage-codex-runtime.mjs` or a generalized staging script, copy it with `electron-builder.yml` `extraResources`, and verify it in packaged-runtime tests.
8. Ensure dev uses the same staged resources tree as packaged Radius. For Codex this is `radius/resources/codex`, refreshed by `pnpm stage:codex-runtime` during `predev`.

In this repo's current naming, prefer "Radius-hosted" or "runtime-managed" for app-server harnesses because Codex owns its native auth and app-server loop.

## Adding Another Full Harness

When adding another app-server-backed harness:

1. Decide the Radius runtime provider id and raw adapter id.
2. Add the provider id wherever `BrowserShellRuntimeProvider` and `KNOWN_RUNTIME_PROVIDERS` are enumerated.
3. Add a harness-local normalizer from the app-server's native notifications into canonical Radius agent events.
4. Create a small app-server client layer with explicit binary resolution.
5. Create a runner that maps Radius requests to native app-server input and maps app-server notifications back to Radius events.
6. Add setup/config lanes to `config.toml` for native provider setup, and use `advancedSetupFile` for custom endpoints, cloud deployments, or other file-backed setup. Default to harness-owned native auth/config unless there is a deliberate product reason to offer an explicit Radius-owned lane.
7. Keep configuration in the harness extension, not in Pi prompt construction.
8. Add tests for manifest loading, settings config parsing, capability checks, runtime config, input mapping, native config/auth behavior, binary staging, and packaged runtime verification.

## Verification Targets

Prefer focused checks:

```sh
corepack pnpm -C radius generate:agent-harness-manifests
corepack pnpm -C radius stage:codex-runtime
node --test radius/test/packaging/stage-codex-runtime.test.mjs
```

For Codex-specific logic, use `radius/test/codex-bridge/codex-bridge.test.ts` or narrower resolver/input/auth tests on the active branch. For packaged binary changes, also run `radius/test/packaging/packaged-runtime.test.mjs`.
