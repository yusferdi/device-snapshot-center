param(
    [string] $ServiceName = "DeviceSnapshotBroker",
    [string] $AgentRoot = $PSScriptRoot,
    [string] $NodePath = "C:\nvm4w\nodejs\node.exe",
    [string] $LegacyTaskName = "DeviceSnapshotAgent"
)

$ErrorActionPreference = "Stop"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Installing the broker service requires PowerShell as Administrator."
}

$AgentRoot = (Resolve-Path -LiteralPath $AgentRoot).Path
$NodePath = (Resolve-Path -LiteralPath $NodePath).Path
$source = Join-Path $AgentRoot "windows-broker\DeviceSnapshotBroker.cs"
$csc = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$installRoot = Join-Path $env:ProgramFiles "DeviceSnapshotCenter\Broker"
$exe = Join-Path $installRoot "DeviceSnapshotBroker.exe"
$buildExe = Join-Path $env:TEMP "DeviceSnapshotBroker.exe"

if (-not (Test-Path -LiteralPath $source)) { throw "Broker source not found at $source" }
if (-not (Test-Path -LiteralPath $csc)) { throw ".NET Framework C# compiler not found at $csc" }

& $csc `
    /nologo `
    /target:exe `
    /out:$buildExe `
    /reference:System.ServiceProcess.dll `
    /reference:System.Drawing.dll `
    /reference:System.Web.Extensions.dll `
    $source
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $buildExe)) {
    throw "Broker compilation failed."
}

if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    sc.exe delete $ServiceName | Out-Null
    Start-Sleep -Seconds 1
}

New-Item -ItemType Directory -Force -Path $installRoot | Out-Null
Copy-Item -LiteralPath $buildExe -Destination $exe -Force
Remove-Item -LiteralPath $buildExe -Force -ErrorAction SilentlyContinue

$registryPath = "HKLM:\SOFTWARE\DeviceSnapshotCenter\Broker"
New-Item -Path $registryPath -Force | Out-Null
New-ItemProperty -Path $registryPath -Name AgentRoot -Value $AgentRoot -PropertyType String -Force | Out-Null
New-ItemProperty -Path $registryPath -Name NodePath -Value $NodePath -PropertyType String -Force | Out-Null

sc.exe create $ServiceName binPath= "`"$exe`"" start= auto obj= LocalSystem DisplayName= "Device Snapshot Session Broker" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Failed to create broker service." }
sc.exe description $ServiceName "Maintains the Device Snapshot worker in the active interactive Windows session." | Out-Null
sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Failed to configure broker recovery." }
sc.exe failureflag $ServiceName 1 | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Failed to enable broker failure recovery." }

$legacyTask = Get-ScheduledTask -TaskName $LegacyTaskName -ErrorAction SilentlyContinue
if ($legacyTask) {
    Stop-ScheduledTask -TaskName $LegacyTaskName -ErrorAction SilentlyContinue
    Disable-ScheduledTask -TaskName $LegacyTaskName | Out-Null
}

$primaryLock = Join-Path $AgentRoot "agent.instance.lock"
if (Test-Path -LiteralPath $primaryLock) {
    try {
        $primaryPid = [int] ((Get-Content -LiteralPath $primaryLock -Raw | ConvertFrom-Json).pid)
        $primaryProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $primaryPid" -ErrorAction SilentlyContinue
        if ($primaryProcess -and $primaryProcess.CommandLine -match "agent\.js") {
            taskkill.exe /PID $primaryPid /T /F | Out-Null
            Start-Sleep -Milliseconds 600
        }
    } catch {
        Write-Warning "Could not stop the previous primary worker: $($_.Exception.Message)"
    }
}

Start-Service -Name $ServiceName
$service = Get-Service -Name $ServiceName
$service.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Running, [TimeSpan]::FromSeconds(30))
$service.Refresh()
Write-Output "Installed ${ServiceName}: $($service.Status)"
Write-Output "Broker log: $env:ProgramData\DeviceSnapshotCenter\broker.log"
