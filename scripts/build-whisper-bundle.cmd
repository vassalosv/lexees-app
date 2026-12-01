@echo off
rem Convenience wrapper for build-whisper-bundle.py.
rem Run from project root:  scripts\build-whisper-bundle.cmd
rem
rem Requires Python 3.11 on PATH (either as `py -3.11` via the launcher, or
rem just `python`). If you have multiple Python versions, prefer 3.11 — the
rem bundle ships 3.11 and we want the build host to match.
rem
rem IMPORTANT — exit code propagation
rem ---------------------------------
rem Before 0.8.3, this wrapper used `goto :done` after the Python invocation,
rem which threw away the Python process's exit code. When build-whisper-bundle.py
rem aborted (e.g. missing HUGGINGFACE_TOKEN for the gated pyannote download),
rem this wrapper still returned 0, npm thought build:whisper "succeeded", and
rem the chained `electron:dist:win` ran on a half-built bundle. Capturing
rem and re-raising the exit code via `exit /b %ERRORLEVEL%` is what makes
rem `npm run dist:win:full`'s `&&` actually stop on a bundle-build failure.

setlocal

rem The build script prints box-drawing characters. When stdout is redirected
rem (CI, `> log`, npm in a pipe) Python falls back to cp1252 and crashes with
rem UnicodeEncodeError on the first banner, so force UTF-8.
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8

rem NOTE: %ERRORLEVEL% inside a ( ... ) block is expanded when the whole block
rem is parsed, i.e. BEFORE the command runs, so `set X=%ERRORLEVEL%` there
rem captured a stale 0 and hid build failures. `if errorlevel 1` is evaluated
rem at run time, which is what we need.
where py >nul 2>nul
if not errorlevel 1 (
    py -3.11 "%~dp0build-whisper-bundle.py" %*
    if errorlevel 1 ( endlocal & exit /b 1 )
    endlocal & exit /b 0
)

where python >nul 2>nul
if not errorlevel 1 (
    python "%~dp0build-whisper-bundle.py" %*
    if errorlevel 1 ( endlocal & exit /b 1 )
    endlocal & exit /b 0
)

echo.
echo [!] Python is not on PATH. Install Python 3.11 from https://python.org
echo     and re-run this script.
echo.
endlocal & exit /b 1
