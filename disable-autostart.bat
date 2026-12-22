@echo off
chcp 65001 >nul

set "LNK_PATH=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\VPS-Control-Panel.lnk"

if exist "%LNK_PATH%" (
  del /f /q "%LNK_PATH%"
  echo [完成] 已移除开机自启项。
) else (
  echo [提示] 未发现开机自启项。
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$conns = Get-NetTCPConnection -LocalPort 12138 -State Listen -ErrorAction SilentlyContinue; foreach ($c in $conns) { Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue }"
echo [完成] 已停止 12138 端口上的本地面板后台进程。
pause
