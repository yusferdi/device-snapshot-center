param([switch] $RestartChrome, [switch] $RestartBroker)

$ErrorActionPreference = "Stop"
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Run this repair script in an administrator PowerShell."
}
if (-not $RestartChrome -and -not $RestartBroker) {
    Get-Service -Name chromoting, DeviceSnapshotBroker | Select-Object Name, Status, StartType
    return
}
if ($RestartChrome) {
    Set-Service -Name chromoting -StartupType Automatic
    Restart-Service -Name chromoting -ErrorAction Stop
    (Get-Service chromoting).WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
}
if ($RestartBroker) {
    Set-Service -Name DeviceSnapshotBroker -StartupType Automatic
    Restart-Service -Name DeviceSnapshotBroker -ErrorAction Stop
    (Get-Service DeviceSnapshotBroker).WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
}
Get-Service -Name chromoting, DeviceSnapshotBroker | Select-Object Name, Status, StartType
