param(
    [string] $ServiceName = "DeviceSnapshotBroker",
    [string] $LegacyTaskName = "DeviceSnapshotAgent",
    [switch] $EnableLegacyTask
)

$ErrorActionPreference = "Stop"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Uninstalling the broker service requires PowerShell as Administrator."
}

if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    sc.exe delete $ServiceName | Out-Null
}
Remove-Item -LiteralPath "HKLM:\SOFTWARE\DeviceSnapshotCenter\Broker" -Recurse -Force -ErrorAction SilentlyContinue

if ($EnableLegacyTask -and (Get-ScheduledTask -TaskName $LegacyTaskName -ErrorAction SilentlyContinue)) {
    Enable-ScheduledTask -TaskName $LegacyTaskName | Out-Null
}

Write-Output "Uninstalled $ServiceName"
