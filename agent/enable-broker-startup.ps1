param([string] $NodePath = "")

$ErrorActionPreference = "Stop"
if (-not $NodePath) {
    $NodePath = (Get-Command node.exe -ErrorAction Stop).Source
}
$NodePath = (Resolve-Path -LiteralPath $NodePath).Path
$installer = Join-Path $PSScriptRoot "install-broker-service.ps1"
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    & $installer -NodePath $NodePath
} else {
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -NodePath "{1}"' -f $installer, $NodePath
    $process = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Verb RunAs -WindowStyle Hidden -ArgumentList $arguments -PassThru -Wait
    if ($process.ExitCode -ne 0) {
        throw "Broker installer failed (exit $($process.ExitCode))."
    }
}
$service = Get-Service DeviceSnapshotBroker -ErrorAction Stop
if ($service.Status -ne "Running" -or $service.StartType -ne "Automatic") {
    throw "Broker is not running with Automatic startup."
}
Write-Output "Agent broker and secure bridge startup enabled: Running / Automatic."
