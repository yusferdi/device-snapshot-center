# Open-Source Readiness Plan

## Current Baseline

- MIT license, contribution rules, security policy, code of conduct, changelog, issue templates, pull request template, and CI are present.
- Remote actions use an allowlist and explicit capability toggles.
- Dashboard deployment is configurable through `.env`.

## Phase 1: Safe Public Preview

- Add automated integration tests for enrollment, authentication, polling, command expiry, and artifact authorization.
- Publish a threat model covering dashboard compromise, agent token theft, replay, NAT traversal, and file transfer.
- Add release signing, checksums, and a reproducible agent package.
- Add first-run setup that refuses default credentials and validates HTTPS.

## Phase 2: Operator-Ready

- Add role-based access control, per-session approval, expiring support links, and device-side consent indicators.
- Add audit export, retention controls, rate limits, and database migration tooling.
- Provide Docker Compose and documented reverse-proxy examples.
- Add localization and accessibility testing.

## Phase 3: Community Release

- Publish versioned releases and upgrade notes.
- Define maintainer and review responsibilities.
- Track compatibility across Windows versions, PHP runtimes, browsers, and NAT scenarios.
- Commission an independent security review before recommending internet-facing production use.

## Feature Priorities

1. Connection diagnostics that explain whether latency comes from capture, upload, server, browser decode, or input delivery.
2. Explicit device-side session consent and a visible session indicator.
3. Adaptive quality that changes FPS, JPEG quality, and transport based on measured latency and packet loss.
4. Multi-monitor selection, remote cursor visibility, and keyboard-layout negotiation.
5. Safe collaborative sessions with view-only guests and expiring access.
