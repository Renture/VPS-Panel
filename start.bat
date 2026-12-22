@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist "node_modules\ssh2" (
  echo [提示] 正在安装依赖 ssh2...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo [错误] 依赖安装失败。
    pause
    exit /b 1
  )
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "if (-not (Get-NetTCPConnection -LocalPort 12138 -State Listen -ErrorAction SilentlyContinue)) { exit 1 }"
if errorlevel 1 (
  wscript.exe "%~dp0start-hidden.vbs"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "for ($i = 0; $i -lt 25; $i++) { if (Get-NetTCPConnection -LocalPort 12138 -State Listen -ErrorAction SilentlyContinue) { exit 0 }; Start-Sleep -Milliseconds 200 }; exit 1"
  if errorlevel 1 (
    echo [错误] 本地面板服务未能在 12138 端口启动，请检查 panel.log 或运行 npm start 查看报错。
    pause
    exit /b 1
  )
)

start "" "http://127.0.0.1:12138"
