@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
chcp 65001 >nul 2>nul
title Agenda da Barbearia - demo local

rem ---------------------------------------------------------------
rem  Agenda da Barbearia - demonstracao local (Node 24 + SQLite)
rem  Usa o node do PATH, uma instalacao comum ou o caminho informado.
rem ---------------------------------------------------------------

set "NODE_EXE="
where node >nul 2>nul && set "NODE_EXE=node"

if not defined NODE_EXE for %%P in ("%ProgramFiles%\nodejs\node.exe" "%ProgramFiles(x86)%\nodejs\node.exe" "%LOCALAPPDATA%\Programs\nodejs\node.exe") do (
  if exist %%~P if not defined NODE_EXE set "NODE_EXE=%%~P"
)

if not defined NODE_EXE (
  echo.
  echo  [!] Node.js 24 ou mais recente nao foi encontrado neste computador.
  echo      Instale em https://nodejs.org ou informe abaixo o caminho
  echo      completo do node.exe ^(ex.: C:\Program Files\nodejs\node.exe^).
  echo.
  set /p "NODE_EXE=Caminho do node.exe: "
)

if /i not "!NODE_EXE!"=="node" if not exist "!NODE_EXE!" (
  echo.
  echo  [X] Nao foi possivel encontrar o Node.js informado.
  echo      Instale a versao 24 ou superior em https://nodejs.org e tente de novo.
  echo.
  pause
  exit /b 1
)

echo.
echo  ============================================================
echo   Agenda da Barbearia - demonstracao local
echo  ============================================================
echo.
echo   Cliente  : http://127.0.0.1:8787/
echo   Minha    : http://127.0.0.1:8787/minha-reserva
echo   Painel   : http://127.0.0.1:8787/painel
echo.
if defined ADMIN_KEY (
  echo   Chave do painel: a definida no .env ^(ADMIN_KEY^).
) else (
  echo   Chave do painel: piloto-local-chave-de-teste-2026
  echo   ^(chave fixa da demo; sem ADMIN_KEY no .env^).
)
echo.
echo   Use apenas dados ficticios. Feche esta janela para parar.
echo.

rem Abre o navegador depois que o servidor subir, sem travar este terminal.
start "" /min cmd /c "ping -n 3 127.0.0.1 >nul & start http://127.0.0.1:8787/"

"!NODE_EXE!" local\server.mjs %*
if errorlevel 1 (
  echo.
  echo  [X] O servidor terminou com erro. Leia as mensagens acima.
  pause
)