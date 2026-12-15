@echo off
rem Sets up Drop on this PC from this folder.
where node >nul 2>&1 || (echo Drop needs Node.js 18 or newer. Install it from https://nodejs.org, then run this again. & pause & exit /b 1)
node "%~dp0server.js" --install
pause
