@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Electron 未安装，请先运行: npm install
  pause
  exit /b 1
)
start "" "node_modules\electron\dist\electron.exe" "desktop\main.cjs"
