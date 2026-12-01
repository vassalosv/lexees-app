import { useCallback, useEffect, useRef, useState } from "react";
import { HISTORY_KEY, FOLDERS_KEY, MAX_HISTORY } from "../lib/constants.js";
import { loadHistory, loadFolders, saveHistory, saveFolders, uploadSummary, deleteRecording, deleteSummary, renameRecording, deleteVideo, renameVideo, deleteScreenshot } from "../lib/api.js";
import { generateMarkdown, buildSummaryFilename } from "../lib/exporters.js";
import { fmtDateIso } from "../lib/format.js";
import { transliterateGreek, uniqueMediaBase, audioOnlyId } from "../lib/filenames.js";

const readLs = (key) => { try { return JSON.parse(localStorage.getItem(key) || "[]"); } catch { return []; } };
// localStorage is only a fast first-paint cache; the server is the source of truth.
const writeLs = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota exceeded */ } };

// History + folders. Bootstrap synchronously from localStorage so the UI
// renders something on first paint, then asynchronously load from the
// server (disk-backed JSON files at <dataDir>/history.json + folders.json)
// and replace local state with the server's copy. Why both:
//   - In an Electron build, the renderer's origin changes every launch
//     (random localhost port), so localStorage is reset on every startup.
//     The server-backed copy is the durable source of truth.
//   - In a browser, localStorage is persistent, so the bootstrap path
//     gives us instant render even if /api is slow.
// After mount, the bootstrap effect:
//   1. Fetches /api/history.
//   2. If non-empty -> use it, dropping anything from localStorage.
//   3. If empty BUT localStorage has entries -> POST those to the server
//      (one-time migration), then use them.
//   4. If both empty -> leave [] alone.
//
// `viewingMeeting` / `setViewingMeeting` / `setCurrentEntryId` are owned by
// App; mutations here keep the open meeting in sync with the list.
export function useHistory({ viewingMeeting, setViewingMeeting, setCurrentEntryId }) {
  const [history, setHistory] = useState(() => readLs(HISTORY_KEY));
  const [folders, setFolders] = useState(() => readLs(FOLDERS_KEY));
  // Once true, subsequent history/folders changes are also POSTed to the
  // server. Until the server load lands, writes only hit localStorage.
  const serverLoadedRef = useRef(false);
  const saveSeqRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [h, f] = await Promise.all([loadHistory(), loadFolders()]);
        if (cancelled) return;

        // History: server wins if it has entries; otherwise migrate from
        // whatever localStorage had (which we already loaded into state).
        if (Array.isArray(h) && h.length > 0) {
          setHistory(h);
        } else {
          const fromLs = readLs(HISTORY_KEY);
          if (fromLs.length > 0) saveHistory(fromLs).catch(() => {});
        }

        if (Array.isArray(f) && f.length > 0) {
          setFolders(f);
        } else {
          const fromLs = readLs(FOLDERS_KEY);
          if (fromLs.length > 0) saveFolders(fromLs).catch(() => {});
        }

        serverLoadedRef.current = true;
      } catch (e) {
        console.warn("Server-backed history/folders load failed:", e);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Whenever history or folders changes after the server load, mirror the new
  // state to disk via /api. Local state is set first (optimistic); the POST is
  // fire-and-forget. A failed POST means history.json is out of sync with the
  // in-memory list (the pre-0.6.1 "1 MB body limit" bug), so we surface it via
  // `persistError` instead of failing silently.
  const [persistError, setPersistError] = useState("");
  useEffect(() => {
    if (!serverLoadedRef.current) return;
    (async () => {
      try {
        const r = await saveHistory(history);
        if (!r.ok) {
          const detail = await r.text().catch(() => "");
          const msg = `history.json save failed (${r.status}). ${detail.slice(0, 200)}`;
          console.warn(msg);
          setPersistError(msg);
        } else {
          setPersistError((prev) => prev ? "" : prev);
        }
      } catch (e) {
        const msg = `history.json save network error: ${e?.message || e}`;
        console.warn(msg);
        setPersistError(msg);
      }
    })();
  }, [history]);
  useEffect(() => {
    if (!serverLoadedRef.current) return;
    (async () => {
      try {
        const r = await saveFolders(folders);
        if (!r.ok) console.warn(`folders.json save failed (${r.status})`);
      } catch (e) {
        console.warn("folders POST failed:", e);
      }
    })();
  }, [folders]);

  // Refs mirroring `history` and `viewingMeeting` so callbacks with empty
  // dependency arrays (saveToHistory, transcribeExistingMeeting) read the
  // latest value without going stale.
  const historyRef = useRef([]);
  const viewingMeetingRef = useRef(null);
  useEffect(() => { historyRef.current = history; }, [history]);
  useEffect(() => { viewingMeetingRef.current = viewingMeeting; }, [viewingMeeting]);

  // Apply `fn` to the history list and mirror it to localStorage.
  const updateHistory = useCallback((fn) => {
    setHistory((prev) => {
      const updated = fn(prev);
      writeLs(HISTORY_KEY, updated);
      return updated;
    });
  }, []);

  // Rename an entry's video file to match its recording's new name and
  // update the entry. Async, best-effort; on failure the old id stays valid.
  const renameEntryVideo = useCallback((entryId, oldVideoId, newVideoId) => {
    renameVideo(oldVideoId, newVideoId).then((res) => {
      if (!res?.id) return;
      const apply = (m) => ({ ...m, videoId: res.id, videoExt: res.ext || m.videoExt });
      updateHistory((prev) => prev.map((m) => m.id === entryId ? apply(m) : m));
      if (viewingMeetingRef.current?.id === entryId) setViewingMeeting((prev) => prev ? apply(prev) : prev);
    });
  }, [updateHistory, setViewingMeeting]);

  // --- Folder management ---
  const createFolder = useCallback((name) => {
    setFolders((prev) => {
      if (prev.includes(name)) return prev;
      const updated = [...prev, name].sort();
      writeLs(FOLDERS_KEY, updated);
      return updated;
    });
  }, []);

  const assignFolderToEntry = useCallback((id, folder) => {
    updateHistory((prev) => prev.map((m) => m.id === id ? { ...m, folder: folder || undefined } : m));
    if (viewingMeeting?.id === id) {
      setViewingMeeting((prev) => prev ? { ...prev, folder: folder || undefined } : prev);
    }
  }, [viewingMeeting, updateHistory, setViewingMeeting]);

  // saveToHistory has two modes:
  //   targetEntryId === null  -> create a fresh entry from a just-finished
  //                              recording or import.
  //   targetEntryId !== null  -> PATCH an existing entry in place, preserving
  //                              attachments, folder, chat_history, original
  //                              date and recording_id (used by "Transcribe
  //                              this audio" on an audio-only entry).
  // `extra` ({ videoId?, videoExt?, videoUpload?, language?, screenshots?, silent? })
  // only applies to new entries; videoUpload is a never-rejecting promise of
  // {videoId, videoExt}|null; screenshots are [{id, ext, t, caption, ai_caption?}]
  // already uploaded; silent leaves the "current entry" selection alone (a
  // background job finishing must not hijack what the user is looking at).
  const saveToHistory = useCallback((summaryData, transcriptData, elapsedTime, langCode, segs, diarInfo = null, recordingId = null, recordingExt = null, costData = null, targetEntryId = null, extra = null) => {
    const dateIso = new Date().toISOString();
    const title = summaryData.title || "Recording Notes";

    // The summary filename uses the meeting's date: "now" for new entries,
    // the original date for patches so the .md matches the existing audio
    // filename on disk (keeps the yyyy-mm-dd-slug pairing).
    const existingEntry = targetEntryId
      ? historyRef.current?.find((m) => m.id === targetEntryId) || null
      : null;
    const filenameDate = existingEntry?.date || dateIso;
    // Create path: the new entry id, generated up front so it can seed the
    // unique filename suffix.
    // Two background jobs can finish in the same millisecond: keep ids unique.
    const id = (Date.now() + (saveSeqRef.current++ % 997)).toString();
    // "yyyy-mm-dd-slug-<uniq>": Greek is transliterated first (the exporter
    // drops non-ASCII) and a per-recording/entry suffix keeps two same-day
    // meetings from colliding. Recording + video are renamed to the same base.
    const mediaBase = uniqueMediaBase(
      buildSummaryFilename(transliterateGreek(title), filenameDate),
      existingEntry ? (existingEntry.recording_id || targetEntryId) : (recordingId || id),
    );
    const summaryFilename = `${mediaBase}.md`;

    // Auto-save the rendered markdown to <dataDir>/summaries/<filename>.
    // Fire-and-forget; a server error doesn't block saving the history entry.
    try {
      const md = generateMarkdown(summaryData, transcriptData, elapsedTime, segs, extra?.screenshots || existingEntry?.screenshots);
      uploadSummary(summaryFilename, md).catch((e) => {
        console.warn("Auto-save markdown failed:", e);
      });
    } catch (e) {
      console.warn("Auto-save markdown failed:", e);
    }

    // PATCH path: update an existing entry in place.
    if (targetEntryId) {
      // A re-summarised entry gets a new .md name; drop the superseded one so
      // recover-history doesn't resurrect it as a duplicate.
      const oldSummary = existingEntry?.summary_filename;
      if (oldSummary && oldSummary !== summaryFilename) deleteSummary(oldSummary).catch(() => {});
      const patch = (m) => ({
        ...m,
        title,
        // Keep the original date: bumping it would orphan the audio/.md pair.
        duration: elapsedTime || m.duration,
        lang: langCode || m.lang,
        summary: summaryData,
        transcript: transcriptData,
        segments: segs || null,
        diarization: diarInfo || null,
        summary_filename: summaryFilename,
        cost: costData || m.cost || null,
        audio_only: false,
      });
      updateHistory((prev) => prev.map((m) => m.id === targetEntryId ? patch(m) : m));
      setCurrentEntryId(targetEntryId);
      if (viewingMeetingRef.current?.id === targetEntryId) {
        setViewingMeeting((prev) => prev ? patch(prev) : prev);
      }
      return targetEntryId;
    }

    // CREATE path: fresh entry.
    const entry = {
      id,
      title,
      date: dateIso,
      duration: elapsedTime,
      lang: langCode,
      summary: summaryData,
      transcript: transcriptData,
      segments: segs || null,
      diarization: diarInfo || null,
      recording_id: recordingId || null,
      recording_ext: recordingExt || null,
      summary_filename: summaryFilename,
      cost: costData || null,
      attachments: [],
      ...(extra?.videoId ? { videoId: extra.videoId, videoExt: extra.videoExt || "webm" } : {}),
      ...(extra?.language ? { language: extra.language } : {}),
      ...(extra?.screenshots?.length ? { screenshots: extra.screenshots } : {}),
    };
    updateHistory((prev) => [entry, ...prev].slice(0, MAX_HISTORY));
    if (!extra?.silent) setCurrentEntryId(id);

    // Rename the on-disk recording from "r<ts>_<rand>" to the title-derived
    // slug used by the markdown summary, transcoding to MP3 if the server has
    // ffmpeg. Async and non-blocking; on failure we keep the original file.
    // The server may suffix the name further on collision, so the returned
    // {id, ext} is the truth.
    if (recordingId) {
      renameRecording(recordingId, mediaBase, /* convertToMp3 */ true)
        .then((res) => {
          if (!res || !res.id) return;
          updateHistory((prev) => prev.map((m) => m.id === id
            ? { ...m, recording_id: res.id, recording_ext: res.ext || recordingExt }
            : m));
        })
        .catch((e) => console.warn("Rename recording failed:", e));
    }
    if (extra?.videoId) renameEntryVideo(id, extra.videoId, mediaBase);
    // A video upload still in flight (the entry is saved without waiting for
    // it): attach it when it lands, then rename it like above. The promise
    // never rejects; null means no video / upload failed.
    if (!extra?.videoId && extra?.videoUpload) {
      extra.videoUpload.then((v) => {
        if (!v?.videoId) return;
        const apply = (m) => ({ ...m, videoId: v.videoId, videoExt: v.videoExt || "webm" });
        updateHistory((prev) => prev.map((m) => m.id === id ? apply(m) : m));
        if (viewingMeetingRef.current?.id === id) setViewingMeeting((prev) => prev ? apply(prev) : prev);
        renameEntryVideo(id, v.videoId, mediaBase);
      });
    }
    return id;
  }, [updateHistory, setCurrentEntryId, setViewingMeeting, renameEntryVideo]);

  // Create a minimal audio-only entry ("Keep Audio Only"). Returns the new id.
  const saveAudioOnlyToHistory = useCallback(({ recId, ext, duration, lang, videoId = null, videoExt = null, language = null, screenshots = null }) => {
    const id = Date.now().toString();
    const dateIso = new Date().toISOString();
    const entry = {
      id,
      title: `Audio ${fmtDateIso(dateIso)}`,
      date: dateIso,
      duration,
      lang,
      summary: null,
      transcript: null,
      segments: null,
      diarization: null,
      recording_id: recId,
      recording_ext: ext,
      summary_filename: null,
      cost: null,
      attachments: [],
      audio_only: true,
      ...(videoId ? { videoId, videoExt: videoExt || "webm" } : {}),
      ...(language ? { language } : {}),
      ...(screenshots?.length ? { screenshots } : {}),
    };
    updateHistory((prev) => [entry, ...prev].slice(0, MAX_HISTORY));
    setCurrentEntryId(id);

    // Rename the recording to "audio-yyyy-mm-dd-<rand>" for tidiness.
    const newRecId = audioOnlyId(fmtDateIso(dateIso), recId);
    renameRecording(recId, newRecId, false)
      .then((res) => {
        if (!res?.id) return;
        updateHistory((prev) => prev.map((m) => m.id === id
          ? { ...m, recording_id: res.id, recording_ext: res.ext || ext }
          : m));
      })
      .catch(() => {});
    if (videoId) renameEntryVideo(id, videoId, newRecId);
    return id;
  }, [updateHistory, setCurrentEntryId, renameEntryVideo]);

  // Note: App also updates the in-session summary title when the renamed
  // entry is the current one.
  const renameEntry = useCallback((id, newTitle) => {
    updateHistory((prev) => prev.map((m) =>
      m.id === id ? { ...m, title: newTitle, summary: { ...m.summary, title: newTitle } } : m
    ));
    if (viewingMeeting?.id === id) {
      setViewingMeeting((prev) => prev ? { ...prev, title: newTitle, summary: { ...prev.summary, title: newTitle } } : prev);
    }
  }, [viewingMeeting, updateHistory, setViewingMeeting]);

  // Edit the user's note on one screenshot of an entry.
  const setScreenshotCaption = useCallback((entryId, shotId, caption) => {
    const apply = (m) => ({ ...m, screenshots: (m.screenshots || []).map((x) => (x.id === shotId ? { ...x, caption } : x)) });
    updateHistory((prev) => prev.map((m) => (m.id === entryId ? apply(m) : m)));
    if (viewingMeetingRef.current?.id === entryId) setViewingMeeting((prev) => (prev ? apply(prev) : prev));
  }, [updateHistory, setViewingMeeting]);

  // Persist chat-with-meeting history on the entry so it survives a refresh.
  const setMeetingChatHistory = useCallback((id, chatHistory) => {
    updateHistory((prev) => prev.map((m) => (m.id === id ? { ...m, chat_history: chatHistory } : m)));
    if (viewingMeeting?.id === id) {
      setViewingMeeting((prev) => prev ? { ...prev, chat_history: chatHistory } : prev);
    }
  }, [viewingMeeting, updateHistory, setViewingMeeting]);

  // Merge recovered-from-disk entries into the current history. Dedupe by
  // summary_filename + recording_id so re-running the scan is idempotent.
  // Returns the number of newly-added entries.
  const recoverHistoryFromDisk = useCallback(async (recovered) => {
    if (!Array.isArray(recovered) || recovered.length === 0) return 0;
    let addedCount = 0;
    updateHistory((prev) => {
      const existingFilenames    = new Set(prev.map((m) => m.summary_filename).filter(Boolean));
      const existingRecordingIds = new Set(prev.map((m) => m.recording_id).filter(Boolean));
      const toAdd = recovered.filter((r) => {
        if (r.summary_filename && existingFilenames.has(r.summary_filename)) return false;
        if (r.recording_id     && existingRecordingIds.has(r.recording_id)) return false;
        return true;
      });
      addedCount = toAdd.length;
      const merged = [...toAdd, ...prev].sort((a, b) => new Date(b.date) - new Date(a.date));
      return merged.slice(0, MAX_HISTORY);
    });
    return addedCount;
  }, [updateHistory]);

  const deleteFromHistory = useCallback((id) => {
    updateHistory((prev) => {
      const entry = prev.find((m) => m.id === id);
      // Best-effort: delete the persisted recording + summary files.
      if (entry?.recording_id) deleteRecording(entry.recording_id).catch(() => {});
      if (entry?.videoId) deleteVideo(entry.videoId);
      for (const shot of entry?.screenshots || []) deleteScreenshot(shot.id);
      if (entry?.summary_filename) deleteSummary(entry.summary_filename).catch(() => {});
      // A rename may still be in flight (entry holds the pre-rename id), so
      // also try the id it is being renamed to, unless another entry owns it.
      if (entry) {
        const owned = new Set(prev.filter((m) => m.id !== id).flatMap((m) => [m.recording_id, m.videoId]).filter(Boolean));
        const expected = entry.summary_filename
          ? entry.summary_filename.replace(/\.md$/, "")
          : entry.audio_only && /^r\d/.test(entry.recording_id || "") ? audioOnlyId(fmtDateIso(entry.date), entry.recording_id) : null;
        if (expected && !owned.has(expected)) {
          if (entry.recording_id && expected !== entry.recording_id) deleteRecording(expected).catch(() => {});
          if (entry.videoId && expected !== entry.videoId) deleteVideo(expected);
        }
      }
      return prev.filter((m) => m.id !== id);
    });
    if (viewingMeeting?.id === id) setViewingMeeting(null);
  }, [viewingMeeting, updateHistory, setViewingMeeting]);

  // Add an attachment (already-read {id,name,type,size,data}) to an entry.
  const addAttachmentToEntry = useCallback((meetingId, attachment) => {
    updateHistory((prev) => prev.map((m) => m.id === meetingId
      ? { ...m, attachments: [...(m.attachments || []), attachment] }
      : m));
    if (viewingMeeting?.id === meetingId) {
      setViewingMeeting((prev) => prev ? { ...prev, attachments: [...(prev.attachments || []), attachment] } : prev);
    }
  }, [viewingMeeting, updateHistory, setViewingMeeting]);

  const removeAttachmentFromEntry = useCallback((meetingId, attachmentId) => {
    updateHistory((prev) => prev.map((m) => m.id === meetingId
      ? { ...m, attachments: (m.attachments || []).filter((a) => a.id !== attachmentId) }
      : m));
    if (viewingMeeting?.id === meetingId) {
      setViewingMeeting((prev) => prev ? { ...prev, attachments: (prev.attachments || []).filter((a) => a.id !== attachmentId) } : prev);
    }
  }, [viewingMeeting, updateHistory, setViewingMeeting]);

  return {
    history, folders, historyRef,
    persistError, setPersistError,
    createFolder, assignFolderToEntry,
    saveToHistory, saveAudioOnlyToHistory, renameEntry, setMeetingChatHistory,
    recoverHistoryFromDisk, deleteFromHistory,
    addAttachmentToEntry, removeAttachmentFromEntry, setScreenshotCaption,
  };
}
