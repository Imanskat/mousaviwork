@echo off
setlocal
chcp 65001 >nul

REM ============================================================
REM  graph-map — build a project's code map and open it.
REM
REM  Two ways to use it:
REM    1. Drag a project folder onto this file's icon.
REM    2. Copy this file into a project folder and double-click it.
REM
REM  Output lands in <project>\graphify-out\graph.html
REM ============================================================

set "TARGET=%~1"
if "%TARGET%"=="" set "TARGET=%CD%"

echo.
echo   Building the map for:
echo   %TARGET%
echo.
echo   This can take a few seconds. Leave the window open.
echo.

graphify extract "%TARGET%" --code-only
if errorlevel 1 goto fail

graphify cluster-only "%TARGET%" --no-label
if errorlevel 1 goto fail

if not exist "%TARGET%\graphify-out\graph.html" goto nofile

echo.
echo   Done. Opening the map in your browser...
start "" "%TARGET%\graphify-out\graph.html"
timeout /t 3 >nul
exit /b 0

:nofile
echo.
echo   The graph was built but graph.html was not created.
echo   Open this folder and look inside:
echo   %TARGET%\graphify-out
echo.
pause
exit /b 1

:fail
echo.
echo   Something went wrong. The error is printed above.
echo   Copy that text and send it to Claude.
echo.
pause
exit /b 1
