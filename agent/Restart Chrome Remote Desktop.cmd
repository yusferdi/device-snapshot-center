@echo off
setlocal
set "DSC_CHROME_REPAIR=%~dp0repair-remote-services.ps1"
echo Restarting Chrome Remote Desktop will disconnect its current remote session.
echo Approve the Windows administrator prompt to continue.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; try { $script=$env:DSC_CHROME_REPAIR; if (-not (Test-Path -LiteralPath $script)) { throw 'Repair script not found next to this launcher.' }; $arguments='-NoProfile -ExecutionPolicy Bypass -File '+[char]34+$script+[char]34+' -RestartChrome'; $identity=[Security.Principal.WindowsIdentity]::GetCurrent(); $principal=New-Object Security.Principal.WindowsPrincipal($identity); if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { & $script -RestartChrome } else { $child=Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList $arguments -PassThru -Wait; if ($child.ExitCode -ne 0) { throw ('Chrome service repair failed. Exit code: '+$child.ExitCode) } }; $service=Get-Service chromoting; if ($service.Status -ne 'Running') { throw 'Chrome Remote Desktop is not running.' }; Write-Host 'Chrome Remote Desktop service: Running' } catch { Write-Host $_.Exception.Message; exit 1 }"
if errorlevel 1 (
    echo Restart failed. See the message above.
    pause
    exit /b 1
)
echo Restart completed. You can reconnect now.
pause
exit /b 0
