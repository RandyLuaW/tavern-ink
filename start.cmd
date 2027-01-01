@echo off
setlocal
node "%~dp0server.cjs" --open
if errorlevel 1 (
  echo Please check Node.js 24 and port 17642.
  pause
)


