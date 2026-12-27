@echo off
setlocal
title Blockbench MCP
set "BBMCP_SELF=%~f0"
set "BBMCP_NODE=%USERPROFILE%\.blockbench-mcp\node\node.exe"
if defined BBMCP_HOME set "BBMCP_NODE=%BBMCP_HOME%\node\node.exe"
where node >nul 2>nul && node -e "process.exit(+process.versions.node.split('.')[0]>=20?0:1)" >nul 2>nul && set "BBMCP_NODE=node"
if "%BBMCP_NODE%"=="node" goto run
if exist "%BBMCP_NODE%" goto run
echo Node.js 20 or newer was not found. Fetching a copy for this program only from nodejs.org (about 80 MB)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; $f=$env:BBMCP_NODE; New-Item -ItemType Directory -Force (Split-Path $f) | Out-Null; Invoke-WebRequest -UseBasicParsing '__NODE_URL__' -OutFile ($f+'.partial'); if ((Get-FileHash ($f+'.partial') -Algorithm SHA256).Hash -ne '__NODE_SHA256__') { Remove-Item ($f+'.partial'); throw 'The download is damaged.' }; Move-Item -Force ($f+'.partial') $f"
if errorlevel 1 (
  echo Node.js could not be fetched. Install it from https://nodejs.org and start this file again.
  set "BBMCP_CODE=1"
  goto end
)
:run
"%BBMCP_NODE%" -e "const fs=require('fs'),path=require('path');const text=fs.readFileSync(process.env.BBMCP_SELF,'utf8');const mark=':'+'PROGRAM\n';const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'blockbench-mcp-'));const file=path.join(dir,'install.mjs');fs.writeFileSync(file,text.slice(text.indexOf(mark)+mark.length));const done=require('child_process').spawnSync(process.execPath,[file].concat(process.argv.slice(1)),{stdio:'inherit'});fs.rmSync(dir,{recursive:true,force:true});process.exit(done.status===null?1:done.status)" -- %*
set "BBMCP_CODE=%errorlevel%"
:end
echo.
if not defined BBMCP_NO_PAUSE pause
exit /b %BBMCP_CODE%
