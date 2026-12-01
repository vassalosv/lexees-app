; Custom NSIS macros for the Lexees.ai installer, included from electron-
; builder's generated installer script via build.nsis.include in
; package.json. Right now we only override `customInit` to sweep any
; orphaned bundled-Python processes that a previous Lexees session may
; have left running.
;
; Why this is needed (the long story):
;
;   Lexees spawns a bundled python.exe at <install>\resources\whisper-
;   bundle\python\ for the local Whisper transcription engine. Under normal
;   shutdown, Electron's app.on('before-quit') runs taskkill /T on the
;   child PID and the file handles get released. But under abnormal
;   shutdown — user force-closes via Task Manager, hard crash, OOM, AV
;   interruption — the parent dies and the child orphans. The orphan keeps
;   holding open handles on python.exe + every loaded DLL, which then
;   makes the next NSIS install fail with "Lexees.ai cannot be closed.
;   Please close it manually and click Retry to continue." Confusing for
;   users because no Lexees.ai.exe is visibly running.
;
;   0.8.7's runtime fix is a parent-watchdog thread inside whisper_server.py
;   that exits the Python process when the Electron parent dies. That covers
;   future shutdowns. But users upgrading FROM 0.8.6 or earlier still have
;   the no-watchdog version installed, so on the very first upgrade-install
;   AFTER 0.8.7 ships, the still-running 0.8.6-or-older Python might be
;   holding locks.
;
;   This NSIS macro covers that gap: before the file-copy phase, it kills
;   any python.exe whose image path is inside the install directory. From
;   0.8.7+ onward the watchdog usually handles cleanup before this kicks
;   in, but the macro is cheap, idempotent, and a useful safety net.
;
; Why PowerShell and not taskkill?
;
;   `taskkill /F /IM python.exe` would kill EVERY python.exe on the
;   system — bad if the user has unrelated Python work in progress. The
;   PowerShell one-liner uses Get-Process to filter on image path so only
;   the Lexees one gets killed.

!macro customInit
  DetailPrint "Lexees: checking for orphaned bundled-Python processes…"
  ; The ''$INSTDIR\*'' uses NSIS's double-quote-escape inside the single-
  ; quoted argument to PowerShell. ExecutionPolicy Bypass is fine here —
  ; we're inlining a tiny command, no script file is executed.
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Process python -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like ''$INSTDIR\*'' } | Stop-Process -Force -ErrorAction SilentlyContinue"'
  Pop $0
  ; Give the OS a moment to release file handles after the kill returns.
  Sleep 1000
!macroend
