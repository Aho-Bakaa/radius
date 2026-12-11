# Third-Party Notices

Radius Browser's own source code is licensed under the [MIT License](./LICENSE).
This repository and packaged Radius Browser releases also include or depend on
third-party open-source software, fonts, models, and optional SDKs governed by
their own licenses. Full copies of shipped license and notice texts are located
under [`radius/resources/licenses/`](./radius/resources/licenses/).

---

## 1. Vendored & Adapted Third-Party Source Code

| Component | License | Copyright / Upstream | Location & Scope | License File |
| --- | --- | --- | --- | --- |
| **Yab** (`yetanotherbrowser/yab` @ `5a9b57a94cdf`) | Apache-2.0 | Copyright 2026 Serafim Korablev | `radius/test/profiles/fixtures/upstream-import/yab/` (vendored test fixtures) and `radius/test/profiles/fixtures/yab-import-generator.ts` (adapted with Radius modifications). Yab began as a fork of Search by Office Commun (MIT). Separately licensed Central Icon System assets and Yab trademarks are not included. | [`Yab-Apache-2.0.txt`](./radius/resources/licenses/Yab-Apache-2.0.txt), [`Yab-NOTICE.txt`](./radius/resources/licenses/Yab-NOTICE.txt) |
| **YabDesign Toolbar Glyphs** (Search by Office Commun, via Yab) | MIT | Copyright (c) 2026 Office Commun | 5 toolbar SVG paths in `radius/native/macos-native-browser-shell/src/swift/Sources/RadiusNativeTabs/RadiusNativeNavigationChrome.swift`. | [`YabDesign-Office-Commun-MIT.txt`](./radius/resources/licenses/YabDesign-Office-Commun-MIT.txt) |
| **Ardia** (`7680d16979b3`) | Apache-2.0 | Copyright 2026 Mantra Patel | Adapted browser-import readers in `packages/profile-extractor/src/` and `radius/src/main/features/profiles/import/`, plus vendored test fixtures in `radius/test/profiles/fixtures/upstream-import/ardia/`. Ardia's separately licensed GPL-3.0 Helium engine patches are **not** included. | [`Ardia-Apache-2.0.txt`](./radius/resources/licenses/Ardia-Apache-2.0.txt), [`Ardia-NOTICE.txt`](./radius/resources/licenses/Ardia-NOTICE.txt) |
| **Ghostty (`libghostty-vt`)** (`5714ed07a101`) | MIT | Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors | `packages/ghostty-terminal/assets/ghostty-vt.wasm` | [`libghostty.txt`](./radius/resources/licenses/libghostty.txt) |
| **ghostty-web** (`coder/ghostty-web` @ `1858a5947767`) | MIT | Copyright (c) 2025 Coder | `packages/ghostty-terminal/vendor/ghostty-web/` | [`ghostty-web.txt`](./radius/resources/licenses/ghostty-web.txt) |
| **Wuffs** | MIT | Copyright 2023 The Wuffs Authors | `packages/ghostty-terminal/` | [`wuffs.txt`](./radius/resources/licenses/wuffs.txt) |
| **T3 Code** (`pingdotgg/t3code` @ `d2c440312e5f`) | MIT | Copyright (c) 2026 T3 Tools Inc. | Adapted composer picker in `packages/chat-ui/src/composer/t3-picker/` and `packages/chat-ui/src/styles/t3-picker.css`. | [`T3-Code-MIT.txt`](./radius/resources/licenses/T3-Code-MIT.txt) |
| **Cua Motion** | MIT | Copyright (c) 2025 Cua AI, Inc. | `radius/src/main/features/browser-harness/cursor/vendor/cua-motion/` | [`CUA-Motion-MIT.txt`](./radius/resources/licenses/CUA-Motion-MIT.txt) |
| **textfx Invisible Ink** (`pablogdcr/textfx` @ `3856689d5ed3`) | MIT | Copyright (c) 2026 Pablo Giraud-Carrier | Ported with Radius modifications in `radius/src/main/features/rampart/invisible-ink.ts`. | [`textfx-MIT.txt`](./radius/resources/licenses/textfx-MIT.txt) |
| **Microsoft Playwright** | Apache-2.0 | Copyright (c) Microsoft Corporation | Visibility and W3C accessible-name/description helper logic adapted with Radius modifications in `radius/src/main/features/browser-harness/page-session/helper-source.ts`. | [`Playwright-Apache-2.0.txt`](./radius/resources/licenses/Playwright-Apache-2.0.txt) |
| **Lucide** (0.500.0 & 1.17.0) / **Feather** | ISC / MIT | Copyright (c) Cole Bemis 2013–2022 (Feather); Lucide Contributors 2022 | `lucide-react`, native chrome glyphs (`RadiusNativeTabChromeGlyphs.generated.swift`), and `packages/chat-ui/src/visualization/assets/lucide.js.txt`. | [`Lucide-ISC.txt`](./radius/resources/licenses/Lucide-ISC.txt) |
| **Floating UI** (`@floating-ui/core` 1.7.4 / `dom` 1.7.3) | MIT | Copyright (c) 2021 Floating UI contributors | `packages/chat-ui/src/visualization/assets/floating-{core,dom}.js.txt` | [`Floating-UI-MIT.txt`](./radius/resources/licenses/Floating-UI-MIT.txt) |
| **Seti UI** | MIT | Copyright (c) 2014 Jesse Weed | `packages/chat-ui/src/styles/assets/seti.woff`, `radius/scripts/file-icons/seti-mapping.less`, and generated file-icon catalogs. | [`seti.txt`](./radius/resources/licenses/seti.txt) |
| **LobeHub Icons** (`@lobehub/icons` 5.10.1) | MIT | Copyright (c) 2023 LobeHub | Provider glyphs in `packages/brand-icons/` and `radius/assets/settings/provider-icons/`. | [`LobeHub-Icons-MIT.txt`](./radius/resources/licenses/LobeHub-Icons-MIT.txt) |
| **Motion** (`b3ll/Motion`) | BSD-2-Clause | Copyright (c) 2020 Adam Bell | SwiftPM dependency in `radius/native/macos-native-browser-shell/`. | [`Motion-LICENSE.txt`](./radius/resources/licenses/Motion-LICENSE.txt) |
| **Swift Numerics** (`apple/swift-numerics` 1.1.1) | Apache-2.0 w/ Runtime Library Exception | Copyright (c) Apple Inc. and the Swift project authors | SwiftPM dependency in `radius/native/macos-native-browser-shell/`. | [`Swift-Numerics-LICENSE.txt`](./radius/resources/licenses/Swift-Numerics-LICENSE.txt) |
| **Electron** (header & runtime) | MIT (+ Chromium `LICENSES.chromium.html`) | Copyright (c) Electron contributors; Copyright (c) 2013–2020 GitHub Inc. | `radius/native/macos-native-browser-shell/src/swift/Sources/CElectronNativeBrowser/include/native_browser_bridge.h` and packaged Electron runtime. Packaged binaries must include the fork build's `LICENSES.chromium.html`. | [`Electron-MIT.txt`](./radius/resources/licenses/Electron-MIT.txt) |
| **Mintlify Docs Scaffold** | MIT | Copyright (c) 2023 Mintlify | Documentation scaffold under `docs/`. | [`docs/LICENSE`](./docs/LICENSE) |

---

## 2. Fonts, Models & Certificates

| Component | License | Copyright / Source | Distribution | License File |
| --- | --- | --- | --- | --- |
| **DM Sans** | SIL OFL-1.1 | Copyright 2014 The DM Sans Project Authors (`googlefonts/dm-fonts`) | Source & packaged app (`packages/brand/src/fonts/dm-sans/`) | [`DM-Sans-OFL-1.1.txt`](./radius/resources/licenses/DM-Sans-OFL-1.1.txt) |
| **DM Mono** | SIL OFL-1.1 | Copyright 2020 The DM Mono Project Authors (`googlefonts/dm-mono`) | Source & packaged app (`packages/brand/src/fonts/dm-mono/`) | [`DM-Mono-OFL-1.1.txt`](./radius/resources/licenses/DM-Mono-OFL-1.1.txt) |
| **Google Material Symbols Outlined v385** | Apache-2.0 | Copyright 2026 Google LLC | Source & packaged app (`radius/assets/settings/nux/external-links/google-docs-symbols.ttf`) | [`Material-Symbols-Apache-2.0.txt`](./radius/resources/licenses/Material-Symbols-Apache-2.0.txt) |
| **KaTeX Fonts** | SIL OFL-1.1 (code: MIT) | Copyright (c) 2013–2020 Khan Academy & Design Science, Inc. | Bundled renderer math typesetting (`katex`) | [`KaTeX-Fonts-OFL-1.1.txt`](./radius/resources/licenses/KaTeX-Fonts-OFL-1.1.txt), [`KaTeX-MIT.txt`](./radius/resources/licenses/KaTeX-MIT.txt) |
| **PDF.js Liberation / Standard Fonts** | SIL OFL-1.1 / Apache-2.0 | Google Corporation / Red Hat, Inc. / Mozilla Foundation | Packaged app (`pdfjs-dist`) | [`PDFjs-Fonts-OFL-1.1.txt`](./radius/resources/licenses/PDFjs-Fonts-OFL-1.1.txt), [`PDFjs-Apache-2.0.txt`](./radius/resources/licenses/PDFjs-Apache-2.0.txt) |
| **Rampart Edge ONNX Model** (`@nationaldesignstudio/rampart-edge` 2.0.5) | CC0-1.0 | National Design Studio | Source & packaged app (`radius/resources/rampart/`); note bundled ORT WASM is MIT (see ONNX Runtime below). | [`radius/resources/rampart/LICENSE`](./radius/resources/rampart/LICENSE) |
| **Mozilla CA Root Certificate Bundle** (`cacert-2026-10-20.pem`) | MPL-2.0 | Mozilla Foundation (via `curl.se/ca/cacert-2026-10-20.pem`) | Build-only (opt-in Sentry source-map uploads in `radius/build/sentry-trust/`). Source `certdata.txt` is available from Mozilla NSS. | [`Mozilla-CA-MPL-2.0.txt`](./radius/resources/licenses/Mozilla-CA-MPL-2.0.txt) |

---

## 3. Packaged App Runtime Dependencies (Notable Notices & Weak-Copyleft)

| Component | License | Notes | License / Notice File |
| --- | --- | --- | --- |
| **Pi** (`@earendil-works/pi-{ai,coding-agent,agent-core,tui}` 0.79.1) | MIT | Unpacked runtime dependency; includes local Radius patch `patches/@earendil-works__pi-coding-agent@0.79.1.patch` (mid-turn compaction). | [`Pi-MIT.txt`](./radius/resources/licenses/Pi-MIT.txt) |
| **Sharp** (0.34.5) & **`@img/sharp-libvips-darwin-*`** (1.2.4, libvips 8.17.3) | Apache-2.0 (`sharp`); **LGPL-3.0-or-later** + **MPL-2.0** (Cairo) + BSD/MIT/zlib (`sharp-libvips`) | Unpacked dynamically linked `.dylib` (`libvips-cpp.8.17.3.dylib`), user-replaceable per LGPL-3.0 §4(d). Upstream source & build scripts: `https://github.com/lovell/sharp-libvips`. | [`Sharp-Apache-2.0.txt`](./radius/resources/licenses/Sharp-Apache-2.0.txt), [`sharp-libvips-NOTICE.md`](./radius/resources/licenses/sharp-libvips-NOTICE.md), [`LGPL-3.0.txt`](./radius/resources/licenses/LGPL-3.0.txt), [`GPL-3.0.txt`](./radius/resources/licenses/GPL-3.0.txt) |
| **Pierre Diffs & Theme** (`@pierre/diffs`, `@pierre/theme` 2.0.0) | Apache-2.0 (+ Primer MIT `NOTICE.md`) | Retains inherited Primer / GitHub VS Code theme notice per Apache-2.0 §4(d). | [`Pierre-Diffs-Apache-2.0.txt`](./radius/resources/licenses/Pierre-Diffs-Apache-2.0.txt), [`Pierre-Theme-NOTICE.md`](./radius/resources/licenses/Pierre-Theme-NOTICE.md) |
| **`import-in-the-middle`** (2.0.6) | Apache-2.0 | Retains upstream Node.js contributors & Datadog `NOTICE` per Apache-2.0 §4(d). | [`import-in-the-middle-NOTICE.txt`](./radius/resources/licenses/import-in-the-middle-NOTICE.txt) |
| **ONNX Runtime** (`onnxruntime-{node,web,common}` 1.30.0) | MIT | Includes Microsoft ONNX Runtime binaries and `ort-wasm-simd-threaded.wasm`. | [`ONNX-Runtime-MIT.txt`](./radius/resources/licenses/ONNX-Runtime-MIT.txt) |
| **PDF.js** (`pdfjs-dist` 5.7.284) | Apache-2.0 (+ component notices) | PDF rendering runtime. | [`PDFjs-Apache-2.0.txt`](./radius/resources/licenses/PDFjs-Apache-2.0.txt) |
| **Tesseract.js / Tesseract.js-core** (7.0.0) | Apache-2.0 | OCR runtime (`@tesseract.js-data/eng` language data fetched on demand). | [`Tesseract-Apache-2.0.txt`](./radius/resources/licenses/Tesseract-Apache-2.0.txt) |
| **DOMPurify** | Apache-2.0 (dual-licensed MPL-2.0 OR Apache-2.0) | Used under Apache-2.0. | — |
| **Amika CLI, amika-hostd, amikad** (0.29.1 / 0.9.1 / 0.5.0) | Apache-2.0 | Bundled unmodified from Amika's GitHub releases (`https://github.com/gofixpoint/amika`), pinned by SHA-256 in `radius/resources/amika-runtime.json`. Reach a person's other Macs, and make a Mac reachable. | [`Amika-Apache-2.0.txt`](./radius/resources/licenses/Amika-Apache-2.0.txt) |

---

## 4. On-Demand Downloaded Agent Runtimes

In packaged builds, these external agent runtimes are **not** bundled inside the `.app` archive; they are downloaded on demand on first use from pinned URLs in `radius/resources/agent-binaries.yaml` with SHA-512 and Apple Team signature verification:

- **OpenAI Codex CLI** (`@openai/codex` 0.171.0) — Apache-2.0 (`https://github.com/openai/codex`). The downloaded macOS archive preserves its own `codex-resources/voice/NOTICE.md` and bundled LGPL-2.1+/MIT/BSD/zlib licenses. See [`Codex-Apache-2.0.txt`](./radius/resources/licenses/Codex-Apache-2.0.txt).
- **Antigravity CLI** (1.5.23) — Optional on-demand binary downloaded from Google (`antigravity-public`), governed by its upstream terms.

---

## 5. Proprietary Optional SDKs & Third-Party Trademarks (Excluded from MIT)

The following components are **not** licensed under Radius's MIT License:

- **`@anthropic-ai/claude-agent-sdk`** — Proprietary (`© Anthropic PBC. All rights reserved`; governed by Anthropic's Commercial/Consumer Terms). See [`Claude-Agent-SDK-LICENSE.md`](./radius/resources/licenses/Claude-Agent-SDK-LICENSE.md).
- **`@cursor/sdk`** — Proprietary (`© Anysphere Inc. All rights reserved`; governed by Cursor's Terms of Service). See [`Cursor-SDK-LICENSE.md`](./radius/resources/licenses/Cursor-SDK-LICENSE.md).
- **`@sentry/cli`** (dev/build-time only, not shipped) — Functional Source License 1.1 (`FSL-1.1-MIT`).
- **Third-Party Trademarks & Product Icons:** Provider, browser, and editor names, logos, and icons referenced for interoperability or nominative identification belong to their respective owners and are excluded from the MIT License. See also [TRADEMARK.md](./TRADEMARK.md).
