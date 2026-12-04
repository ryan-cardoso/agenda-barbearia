@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Instale o Node.js 24 ou superior e tente novamente.
  pause
  exit /b 1
)
node local\server.mjs
if errorlevel 1 pause
