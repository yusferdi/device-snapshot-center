# Windows Session Broker

The broker is a LocalSystem Windows service that keeps the existing Node.js agent worker in the currently active interactive Windows session.

It solves these lifecycle problems:

- the worker is relaunched after sign-in, unlock, session switch, or unexpected exit;
- the Node.js worker is never launched directly in Session 0;
- the broker remains running while no user session is active;
- the legacy interactive Scheduled Task is disabled to avoid duplicate agents;
- a native secure-desktop bridge is launched in the active session for guarded capture/click/pointer delegation when Windows switches to the input desktop.

The broker does not disable UAC, Windows Security, or Secure Desktop. The bridge attempts to use the current Windows input desktop as LocalSystem, so protected prompts can keep rendering and accept guarded pointer and keyboard interaction without weakening Windows policy. Full parity across Windows editions and security policies still requires native review and targeted testing.

Install from an elevated PowerShell with a per-process execution-policy bypass:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\install-broker-service.ps1" -NodePath "C:\nvm4w\nodejs\node.exe"
```

You can also run `..\Install Device Snapshot Broker.cmd`, which opens an Administrator prompt for the installer.

Uninstall and optionally return to the legacy Scheduled Task:

```powershell
.\uninstall-broker-service.ps1 -EnableLegacyTask
```

Broker logs are written to:

```text
C:\ProgramData\DeviceSnapshotCenter\broker.log
```
