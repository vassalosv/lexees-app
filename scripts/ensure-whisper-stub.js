// Pre-flight checks that run BEFORE electron-builder packages the installer.
// Always invoked via `npm run ensure:whisper-stub` from electron:dist:win
// (and its variants). Two responsibilities:
//
//   1. If `whisper-bundle/` is missing or empty, drop a NOT_BUILT.txt marker
//      so electron-builder's `extraResources` entry has something to copy
//      and the build succeeds as an OpenAI-only installer. Without this,
//      `npm run electron:dist:win` on a fresh checkout (no bundle yet)
//      would fail with ENOENT.
//
//   2. If `whisper-bundle/hf-cache/` is present, resolve every symbolic-link
//      file to a real copy of its target's bytes, then delete the now-
//      unreferenced `blobs/` directories. This is mandatory because the
//      HuggingFace cache layout uses snapshot/<sha>/<file> reparse points
//      pointing at blobs/<sha256>. On Windows hosts with Developer Mode or
//      admin rights (which is what triggers HuggingFace to create REAL
//      symlinks instead of file copies), 7-Zip 21.07 — the version that
//      ships with `node_modules\7zip-bin\` for the nsis-web .7z packing —
//      can't compress those reparse points reliably. It reports each one
//      as "WARNING: The directory name is invalid" and exits non-zero.
//
// Previously the symlink resolver lived inside `scripts/build-whisper-bundle.py`
// (step 8), which meant `npm run dist:win:full:repack` (which skips
// build:whisper entirely) silently bypassed the fix. Moving it here makes
// every build path through electron-builder benefit from it.
//
// Both operations are idempotent and fast on a bundle without any symlinks
// (the case on stock non-elevated Windows hosts) — they're a no-op then.

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname  = dirname(fileURLToPath(import.meta.url));
const projectDir = dirname(__dirname);
const bundleDir  = join(projectDir, 'whisper-bundle');
const hfCacheDir = join(bundleDir, 'hf-cache');
const markerPath = join(bundleDir, 'NOT_BUILT.txt');

const markerText = `# Whisper bundle was not built for this installer.

To get Local (CPU) transcription working out of the box on this machine, the
Whisper bundle (portable Python + faster-whisper + the small Whisper model)
needs to be built first.

  1. Install Python 3.11 from https://python.org
  2. From the Lexees source tree, run:
       npm run dist:win:full
     which builds the bundle and then the installer in one step.

Without that step, the installer is OpenAI-only. Open Lexees → Settings →
Transcription engine and pick "OpenAI" to use it.

(This stub file is created by scripts/ensure-whisper-stub.js when electron-
builder is invoked without a real whisper-bundle/ directory next to it.)
`;

// ──────────────────────────────────────────────
// Step 1 — Bundle presence check + stub
// ──────────────────────────────────────────────
function emitStubIfNeeded() {
  const isBundlePopulated = existsSync(bundleDir)
    && existsSync(join(bundleDir, 'whisper_server.py'))
    && existsSync(join(bundleDir, 'python', 'python.exe'));

  if (isBundlePopulated) {
    console.log('  ✓ whisper-bundle/ is populated — will be packaged into the installer.');
    return true;
  }

  if (!existsSync(bundleDir)) mkdirSync(bundleDir, { recursive: true });
  if (readdirSync(bundleDir).length === 0) {
    writeFileSync(markerPath, markerText);
    console.log('  ! whisper-bundle/ not built — packaging a stub. Installer will be OpenAI-only.');
    console.log('    Run "npm run build:whisper" first, then re-run electron:dist:win, to ship a bundle.');
  } else {
    console.log('  ? whisper-bundle/ has content but is missing python.exe or whisper_server.py.');
    console.log('    Packaging it as-is. If Local (CPU) doesn\'t work, rebuild with "npm run build:whisper".');
  }
  return false;
}

// ──────────────────────────────────────────────
// Step 2 — HF cache symlink resolution
// ──────────────────────────────────────────────
function resolveSymlinksIn(rootDir) {
  // Walk rootDir recursively. For every symbolic-link file we find:
  //   1. Read the file via the link's target (using readlinkSync to find
  //      the target path, then readFileSync on the resolved path).
  //   2. Delete the symlink in place.
  //   3. Write the bytes back as a regular file at the same path.
  //
  // Read-then-unlink-then-write minimises the window where the file is
  // missing if the script is interrupted halfway. Errors on individual
  // files are logged and skipped — better to ship a slightly-broken
  // bundle than to crash the whole build.
  let nResolved = 0;
  let bytesAdded = 0;
  const errors = [];

  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      errors.push(`readdir ${dir}: ${e.message}`);
      return;
    }
    for (const ent of entries) {
      const full = join(dir, ent.name);
      let st;
      try {
        st = lstatSync(full);  // lstat does NOT follow symlinks
      } catch (e) {
        errors.push(`lstat ${full}: ${e.message}`);
        continue;
      }

      if (st.isSymbolicLink()) {
        try {
          const linkTarget = readlinkSync(full);
          // readlink returns a relative path on Windows for HF symlinks
          // (e.g. "../../blobs/<sha>"). Resolve relative to the symlink's
          // own directory, NOT the cwd.
          const absoluteTarget = resolve(dir, linkTarget);
          if (!existsSync(absoluteTarget)) {
            errors.push(`dangling symlink: ${full} → ${absoluteTarget}`);
            try { unlinkSync(full); } catch {}
            continue;
          }
          const data = readFileSync(absoluteTarget);
          unlinkSync(full);
          writeFileSync(full, data);
          nResolved++;
          bytesAdded += data.length;
        } catch (e) {
          errors.push(`resolve ${full}: ${e.message}`);
        }
      } else if (st.isDirectory()) {
        // Recurse. We don't worry about following symlinked directories
        // because the HF cache only uses symlinks for files (snapshot
        // entries pointing at blobs).
        walk(full);
      }
    }
  }

  walk(rootDir);
  return { nResolved, bytesAdded, errors };
}

function pruneHfBlobs(rootDir) {
  // After symlink resolution, each `blobs/<sha256>` file has been duplicated
  // into the `snapshots/<commit>/<filename>` path that referenced it. The
  // blobs/ directory then holds redundant data — pyannote / huggingface_hub
  // only read via the snapshots/ path at runtime. Deleting blobs/ saves
  // ~400 MB per bundled model.
  //
  // We scope the delete strictly: only `blobs/` directories whose immediate
  // parent name starts with `models--` (the canonical HF cache layout).
  let nRemoved = 0;
  let bytesRemoved = 0;

  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const full = join(dir, ent.name);
      const parentBase = dir.split(/[/\\]/).pop() || '';
      if (ent.name === 'blobs' && parentBase.startsWith('models--')) {
        try {
          // Sum sizes for the progress report, then remove recursively.
          function sumSizes(p) {
            for (const e of readdirSync(p, { withFileTypes: true })) {
              const f = join(p, e.name);
              if (e.isDirectory()) sumSizes(f);
              else { try { bytesRemoved += statSync(f).size; } catch {} }
            }
          }
          sumSizes(full);
          rmSync(full, { recursive: true, force: true });
          nRemoved++;
        } catch (e) {
          console.log(`  [!] Could not delete ${full}: ${e.message}`);
        }
      } else {
        walk(full);
      }
    }
  }

  walk(rootDir);
  return { nRemoved, bytesRemoved };
}

function fixHfCacheIfPresent() {
  if (!existsSync(hfCacheDir)) {
    return;  // No HF cache — nothing to fix. Common on --no-diarization builds.
  }
  console.log('  ↻ Resolving HF cache symlinks (required for Windows nsis-web 7-Zip pack)…');
  const { nResolved, bytesAdded, errors } = resolveSymlinksIn(hfCacheDir);
  if (nResolved === 0) {
    console.log('    ✓ No symlinks found — cache already uses file copies, fine.');
  } else {
    console.log(`    ✓ Resolved ${nResolved} symlinks (${(bytesAdded / 1024 / 1024).toFixed(0)} MB rewritten as real files).`);
  }
  if (errors.length > 0) {
    console.log(`    ⚠ ${errors.length} errors during resolution:`);
    for (const e of errors.slice(0, 5)) console.log(`      - ${e}`);
    if (errors.length > 5) console.log(`      …and ${errors.length - 5} more.`);
  }

  const { nRemoved, bytesRemoved } = pruneHfBlobs(hfCacheDir);
  if (nRemoved > 0) {
    console.log(`    ✓ Removed ${nRemoved} unreferenced blobs/ ${nRemoved === 1 ? 'directory' : 'directories'} (${(bytesRemoved / 1024 / 1024).toFixed(0)} MB reclaimed).`);
  }
}

// ──────────────────────────────────────────────
// Run both steps
// ──────────────────────────────────────────────
emitStubIfNeeded();
fixHfCacheIfPresent();
