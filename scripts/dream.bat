@echo off
chcp 65001 >nul
cd /d "%~dp0.."
node cli.mjs dream
echo.
echo 下一步：node cli.mjs review
pause
