@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "REPO_DIR=%~dp0"
if "%REPO_DIR:~-1%"=="\" set "REPO_DIR=%REPO_DIR:~0,-1%"
set "VBS_PATH=%REPO_DIR%\start-hidden.vbs"
set "LNK_PATH=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\VPS-Control-Panel.lnk"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $sc = $ws.CreateShortcut('%LNK_PATH%'); $sc.TargetPath = $env:SystemRoot + '\System32\wscript.exe'; $sc.Arguments = '\"%VBS_PATH%\"'; $sc.WorkingDirectory = '%REPO_DIR%'; $sc.Description = 'VPS Local Control Panel (127.0.0.1:12138)'; $sc.Save()"

if errorlevel 1 (
  echo [错误] 创建开机自启快捷方式失败。
  pause
  exit /b 1
)

wscript.exe "%VBS_PATH%"
echo [成功] 已开启开机自启（静默后台运行），并已启动本地服务：http://127.0.0.1:12138
pause
