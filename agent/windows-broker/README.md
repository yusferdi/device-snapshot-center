# Windows Session Broker

The broker is a LocalSystem Windows service that keeps the existing Node.js agent worker in the currently active interactive Windows session.

It solves these lifecycle problems:

- the worker is relaunched after sign-in, unlock, session switch, or unexpected exit;
- the Node.js worker is never launched directly in Session 0;
- the broker remains running while no user session is active;
- the legacy interactive Scheduled Task is disabled to avoid duplicate agents.

The broker does not disable UAC, Windows Security, or Secure Desktop. During UAC or lock-screen transitions, the dashboard pauses capture/control and resumes automatically. Capturing and controlling the actual Secure Desktop requires a separately reviewed, signed native capture/input component; it must not be implemented by weakening Windows security policy.

Install from an elevated PowerShell:

```powershell
.\install-broker-service.ps1 -NodePath "C:\nvm4w\nodejs\node.exe"
```

Uninstall and optionally return to the legacy Scheduled Task:

```powershell
.\uninstall-broker-service.ps1 -EnableLegacyTask
```

Broker logs are written to:

```text
C:\ProgramData\DeviceSnapshotCenter\broker.log
```
