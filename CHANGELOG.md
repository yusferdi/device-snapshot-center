# Changelog

Notable changes are documented here.

## Unreleased

### Added

- Server-side pagination for task history and audit logs.
- Beginner-friendly dashboard navigation.
- Open-source governance, security policy, issue templates, and CI checks.
- Structured Secure Desktop and Session 0 pause recovery for HTTP and WebRTC frames.
- Native Windows session broker foundation that relaunches the Node worker in the active interactive session.
- Secure Desktop native bridge path for guarded capture, click, and pointer delegation when the broker service is installed.
- Low-latency WebRTC frame backpressure so stale frames are dropped instead of queued.
- Clear Secure Desktop bridge-unavailable messaging when the installed broker service is stale or not yet restarted.
- Secure Desktop bridge now tolerates Windows `SetThreadDesktop` error 170 instead of dropping the session immediately.
- Secure Desktop bridge accepts text, key taps, held keys, and common keyboard shortcuts for LogonUI interaction.
- Agent endpoints support ordered HTTPS failover with independent enrollment tokens per server.
- Agent 3 can be created as an isolated WebRTC instance while sharing the native Secure Desktop bridge.

### Changed

- Dashboard page sizes can be configured with `APP_HISTORY_PAGE_SIZE` and `APP_AUDIT_PAGE_SIZE`.
- Live control pauses without flooding logs and resumes automatically after the interactive desktop returns.
- Live defaults are tuned for faster polling, tighter pointer batches, quicker WebRTC signaling, and higher direct-frame FPS.
