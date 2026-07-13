@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
set "NODE_PATH=%~1"
if "%NODE_PATH%"=="" set "NODE_PATH=C:\nvm4w\nodejs\node.exe"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$script = '%SCRIPT_DIR%install-broker-service.ps1'; $node = '%NODE_PATH%'; Start-Process -FilePath powershell.exe -Verb RunAs -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$script,'-NodePath',$node)"
if errorlevel 1 (
    echo Failed to open the elevated broker installer.
    pause
    exit /b 1
)

echo Broker installer opened with Administrator privileges.
echo Approve the UAC prompt, then check C:\ProgramData\DeviceSnapshotCenter\broker.log.
ping -n 6 127.0.0.1 >nul
