@echo off
rem Runs the pipeline from this folder. Usage: lancer.cmd --aide
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo node is required ^(22.9 or later^): https://nodejs.org 1>&2
  exit /b 1
)
node pipeline.js %*
exit /b %errorlevel%
