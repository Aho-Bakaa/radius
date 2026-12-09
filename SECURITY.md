# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

Instead, report them privately using either:

1. **GitHub Private Vulnerability Reporting** (preferred): open the **Security** tab of this repository and select **Report a vulnerability**.
2. **Email:** Send details to **security@radius.computer**.

Include as much detail as possible:

- Affected version and macOS release
- Steps to reproduce or a minimal proof of concept
- Potential security impact

We aim to acknowledge reports within **48 hours** and coordinate remediation and disclosure with you.

## Scope

Security issues we treat as high priority include:

- Electron main/preload/renderer sandbox escapes or IPC privilege escalation
- Arbitrary code execution or command injection via web content, deep links, or browser automation
- Local CLI automation socket (`radius` CLI) authentication or access-control bypasses
- Browser profile / credential import handling and macOS Keychain storage issues
- Native macOS addon memory safety issues (`radius/native/`)

## Supported Versions

Security fixes are released on the latest `main` / stable and `nightly` builds of Radius Browser.
