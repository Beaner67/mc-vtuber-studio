@echo off
setlocal
cd /d "%~dp0"

if not exist "node_modules" (
  echo Installing dependencies...
  call npm install
)

if not exist "dist\index.html" (
  echo Building production bundle...
  call npm run build
)

echo Starting Minecraft VTuber server on http://localhost:8417 ...
start "" "http://localhost:8417/"
node server\index.mjs
