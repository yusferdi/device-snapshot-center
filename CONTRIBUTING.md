# Contributing

Device Snapshot Center accepts focused fixes and features that preserve explicit user consent, action allowlists, and clear security boundaries.

## Before Opening a Pull Request

1. Open an issue for behavior changes or new remote-control capabilities.
2. Keep credentials, `.env`, agent state, logs, and uploaded artifacts out of commits.
3. Do not add arbitrary shell execution, unrestricted filesystem access, stealth persistence, or security-control bypasses.
4. Keep the PHP dashboard deployable from a subfolder and keep environment-specific values configurable.
5. Add or update documentation for configuration and user-visible behavior.

## Local Checks

```powershell
C:\xampp\php\php.exe -l server\index.php
node --check agent\agent.js
node --check server\assets\app.js
node --check scripts\verify-deployment.mjs
C:\xampp\php\php.exe scripts\test-reliability.php
```

Test dashboard changes at desktop and mobile widths. Verify both a connected agent and the empty/offline state.

## Pull Requests

Describe the problem, security impact, test evidence, and any deployment steps. Keep unrelated refactors out of the same pull request.
