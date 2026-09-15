# Automatic agent and bridge startup

Run `Install Device Snapshot Broker.cmd` once and accept the Windows UAC prompt.
The launcher waits for installation and verifies that DeviceSnapshotBroker is
Running with Automatic startup. Paths containing spaces are supported.

The Native Agent Manager permanent-startup button installs the same service.
The broker starts at Windows boot, supervises the secure bridge every five
seconds, and restarts failed workers. Windows service recovery restarts the
broker after a failure. No separate bridge launch is required.

The current agent worker uses a signed-in user's token. Broker startup at boot
does not guarantee remote login before the first user sign-in. A bridge being
present is also not proof that capture or input is available on every desktop.

Disconnecting a remote client does not log out the Windows user. The broker
keeps using that disconnected session, preferring its previous worker session,
so health checks and background work can continue. Screen capture may remain
unavailable while Windows has no usable display surface.

To repair Chrome Remote Desktop from an administrator PowerShell:

```powershell
.\repair-remote-services.ps1 -RestartChrome
```

Use `-RestartBroker` to restart the agent broker as well. Restarting Chrome
Remote Desktop disconnects its current remote connection. This local repair
script is available locally. Both dashboards also provide Restart Chrome Remote
Desktop in File & Bantuan. It requires Full support permission, allowPowerControl
and allowSecureDesktopBridge enabled in the agent, and the updated broker.
The result is stored in command history. Only the chromoting service is targeted.
A stopped agent cannot receive commands until its service is restored.

Manager status shows broker state, startup type, and whether the current
session's bridge pipe exists. Installation disables the legacy primary logon
task to avoid duplicate primary workers. Additional agent instances retain
their separate startup configuration.

Verify in PowerShell:

```powershell
Get-Service DeviceSnapshotBroker | Select-Object Name, Status, StartType
Get-Content "$env:ProgramData\DeviceSnapshotCenter\broker.log" -Tail 30
```

Uninstall with `uninstall-broker-service.ps1` from an administrator PowerShell.
