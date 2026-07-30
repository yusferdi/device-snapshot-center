param(
    [Parameter(Mandatory = $true)]
    [string] $PrimaryServerUri,
    [string] $FallbackServerUri = "https://lppsp.ui.ac.id/any/server",
    [string] $DeviceName = "Device Snapshot Agent 3 - Backup",
    [string] $NodePath = "C:\nvm4w\nodejs\node.exe",
    [switch] $InstallStartup
)

$ErrorActionPreference = "Stop"
$AgentRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$PrimaryConfigPath = Join-Path $AgentRoot "agent.config.json"
$InstanceRoot = Join-Path $AgentRoot "instances\agent-3"
$InstanceConfigPath = Join-Path $InstanceRoot "agent.config.json"
$SupervisorPath = Join-Path $AgentRoot "agent-supervisor.ps1"
$BrokerInstaller = Join-Path $AgentRoot "Install Device Snapshot Broker.cmd"
$ServiceName = "DeviceSnapshotBroker"

if (-not (Test-Path -LiteralPath $PrimaryConfigPath)) {
    throw "Primary agent config is missing: $PrimaryConfigPath"
}
if (-not (Test-Path -LiteralPath $NodePath)) {
    throw "Node.js is missing: $NodePath"
}

$primaryUri = $PrimaryServerUri.Trim().TrimEnd("/")
$fallbackUri = $FallbackServerUri.Trim().TrimEnd("/")
if ($primaryUri -notmatch "^https://") {
    throw "PrimaryServerUri must use HTTPS."
}
if ($fallbackUri -notmatch "^https://") {
    throw "FallbackServerUri must use HTTPS."
}

New-Item -ItemType Directory -Force -Path $InstanceRoot | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $InstanceRoot "logs") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $InstanceRoot "transfer") | Out-Null

$config = Get-Content -LiteralPath $PrimaryConfigPath -Raw | ConvertFrom-Json
function Set-ConfigValue {
    param([string] $Name, $Value)
    if ($config.PSObject.Properties.Name -contains $Name) {
        $config.$Name = $Value
    } else {
        $config | Add-Member -MemberType NoteProperty -Name $Name -Value $Value
    }
}

Set-ConfigValue "serverUri" $primaryUri
Set-ConfigValue "fallbackServerUris" @($fallbackUri)
Set-ConfigValue "serverFailoverThreshold" 3
Set-ConfigValue "deviceName" $DeviceName
Set-ConfigValue "logDirectory" "./logs"
Set-ConfigValue "fileTransferRoot" "./transfer"
Set-ConfigValue "allowWebRtcTransport" $true
Set-ConfigValue "allowSecureDesktopBridge" $true

$json = ($config | ConvertTo-Json -Depth 20) + [Environment]::NewLine
[System.IO.File]::WriteAllText($InstanceConfigPath, $json, [System.Text.UTF8Encoding]::new($false))

$broker = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $broker -or $broker.Status -ne "Running") {
    if (-not (Test-Path -LiteralPath $BrokerInstaller)) {
        throw "Broker installer is missing: $BrokerInstaller"
    }
    Start-Process -FilePath $BrokerInstaller -WorkingDirectory $AgentRoot
    $deadline = (Get-Date).AddSeconds(90)
    do {
        Start-Sleep -Seconds 2
        $broker = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    } until (($broker -and $broker.Status -eq "Running") -or (Get-Date) -ge $deadline)
    if (-not $broker -or $broker.Status -ne "Running") {
        throw "Secure Desktop broker did not become ready. Approve the UAC installer and run this launcher again."
    }
}

$lockPath = Join-Path $InstanceRoot "agent.instance.lock"
if (Test-Path -LiteralPath $lockPath) {
    try {
        $lock = Get-Content -LiteralPath $lockPath -Raw | ConvertFrom-Json
        if (Get-Process -Id ([int] $lock.pid) -ErrorAction SilentlyContinue) {
            Write-Output "Agent 3 is already running as PID $($lock.pid)."
            exit 0
        }
    } catch {}
    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
}

$powerShell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$arguments = @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-WindowStyle", "Hidden",
    "-File", "`"$SupervisorPath`"",
    "-AgentRoot", "`"$AgentRoot`"",
    "-InstanceRoot", "`"$InstanceRoot`"",
    "-InstanceName", "`"agent-3-backup`"",
    "-NodePath", "`"$NodePath`""
) -join " "
Start-Process -FilePath $powerShell -ArgumentList $arguments -WindowStyle Hidden

if ($InstallStartup) {
    $runPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
    $startupCommand = "`"$powerShell`" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" -PrimaryServerUri `"$primaryUri`" -FallbackServerUri `"$fallbackUri`" -NodePath `"$NodePath`""
    New-Item -Path $runPath -Force | Out-Null
    New-ItemProperty -Path $runPath -Name "DeviceSnapshotAgent3" -Value $startupCommand -PropertyType String -Force | Out-Null
}

Write-Output "Agent 3 started."
Write-Output "Primary: $primaryUri"
Write-Output "Fallback: $fallbackUri"
Write-Output "Secure Desktop broker: $($broker.Status)"
Write-Output "Instance: $InstanceRoot"
