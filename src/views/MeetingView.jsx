import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LANGS, SECTION_KEYS, SECTION_COLORS } from "../lib/constants.js";
import { fmtTime, fmtDateTime } from "../lib/format.js";
import { migrateSummary, getItemText, getItemQuote, getItemStatus, colorForSpeaker } from "../lib/summary.js";
import { generateMarkdown, generateTranscriptTxt, generateTranscriptSrt, generateTranscriptVtt, generateTranscriptCsv, generateDocxHtml } from "../lib/exporters.js";
import { downloadFile } from "../lib/download.js";
import { ArrowLeftIcon, AudioIcon, ChevronIcon, CopyIcon, DownloadIcon, HistoryIcon, MicIcon, RefreshIcon } from "../components/icons.jsx";
import EditableTitle from "../components/EditableTitle.jsx";
import FolderPicker from "../components/FolderPicker.jsx";
import CostBadge from "../components/CostBadge.jsx";
import AttachmentPanel from "../components/AttachmentPanel.jsx";
import MeetingChat from "../components/MeetingChat.jsx";
import MediaPlayer from "../components/MediaPlayer.jsx";
import Section from "../components/Section.jsx";
import ListItem from "../components/ListItem.jsx";
import TranscriptPanel from "../components/TranscriptPanel.jsx";
import ScreenshotGallery, { ShotZoom } from "../components/ScreenshotGallery.jsx";
import { useT } from "../hooks/useI18n.js";

const slugify = (s) => (s || "").toLowerCase().replace(/[^a-zα-ωά-ώ0-9]+/gi, "-").slice(0, 40);

// The six export formats: two summary+transcript bundles, four transcript-only.
function ExportMenu({ summary, transcript, duration, segments, screenshots }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const slug = (fallback) => slugify(summary?.title || fallback);
  const hasTranscript = Boolean(transcript) || (Array.isArray(segments) && segments.length > 0);
  const run = (fn) => () => { fn(); setOpen(false); };
  const items = [
    { key: "md", label: "Markdown (.md)", hint: tr("export_md_hint"), needs: "summary",
      fn: () => downloadFile(generateMarkdown(summary, transcript, duration, segments, screenshots), `${slug("notes")}.md`, "text/markdown;charset=utf-8") },
    { key: "doc", label: "Word (.doc)", hint: tr("export_doc_hint"), needs: "summary",
      fn: () => downloadFile(generateDocxHtml(summary, transcript, duration, segments, screenshots), `${slug("notes")}.doc`, "application/msword;charset=utf-8") },
    { key: "txt", label: tr("plain_text") + " (.txt)", hint: tr("export_txt_hint"), needs: "transcript",
      fn: () => downloadFile(generateTranscriptTxt(transcript, segments), `${slug("transcript")}.txt`, "text/plain;charset=utf-8") },
    { key: "srt", label: "SubRip (.srt)", hint: tr("export_srt_hint"), needs: "transcript",
      fn: () => downloadFile(generateTranscriptSrt(transcript, segments), `${slug("transcript")}.srt`, "text/plain;charset=utf-8") },
    { key: "vtt", label: "WebVTT (.vtt)", hint: tr("export_vtt_hint"), needs: "transcript",
      fn: () => downloadFile(generateTranscriptVtt(transcript, segments), `${slug("transcript")}.vtt`, "text/vtt;charset=utf-8") },
    { key: "csv", label: "CSV (.csv)", hint: tr("export_csv_hint"), needs: "transcript",
      fn: () => downloadFile(generateTranscriptCsv(transcript, segments), `${slug("transcript")}.csv`, "text/csv;charset=utf-8") },
  ];
  if (!summary && !hasTranscript) return null;
  return (
    <div className="menu-wrap" ref={ref}>
      <button type="button" className="btn btn-accent-outline" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <DownloadIcon /> {tr("export")} <ChevronIcon open={open} />
      </button>
      {open && (
        <div className="menu" role="menu">
          {items.map((it, i) => (
            <div key={it.key}>
              {i === 2 && <><div className="menu-sep" /><div className="menu-heading">{tr("transcript_only")}</div></>}
              <button type="button" role="menuitem" className="menu-item" onClick={run(it.fn)}
                disabled={it.needs === "summary" ? !summary : !hasTranscript}>
                <div><div style={{ fontWeight: 600 }}>{it.label}</div><small>{it.hint}</small></div>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Meeting detail: header (rename, folder, cost, export), media player,
// tabs Summary / Actions / Decisions / Key points / Transcript / Chat,
// and attachments. Used for library entries and for the just-finished session.
export default function MeetingView({ meeting, folders, hist, settings, updateSettings, onRename, onTranscribe, onResummarize, transcribeDisabled = false, onBack, notice, extraActions }) {
  const tr = useT();
  const [tab, setTab] = useState("summary");
  const [copied, setCopied] = useState("");
  const [activeQuoteId, setActiveQuoteId] = useState(null);
  const [seekTo, setSeekTo] = useState(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [zoomShot, setZoomShot] = useState(null);
  const screenshots = meeting.screenshots || [];

  useEffect(() => { setTab("summary"); setActiveQuoteId(null); setCurrentTime(0); setZoomShot(null); }, [meeting.id]);

  const summary = useMemo(() => migrateSummary(meeting.summary), [meeting.summary]);
  const transcript = meeting.transcript || "";
  const segments = meeting.segments;
  const lang = meeting.lang || "en-US";
  const langInfo = LANGS.find((l) => l.code === lang) || LANGS[0];
  const hasMedia = Boolean(meeting.recording_id || meeting.videoId);

  // Quotes in SECTION_KEYS order; ids q0..qN match quoteIds below.
  const { allQuotes, quoteIds } = useMemo(() => {
    const quotes = [];
    const ids = {};
    if (summary) {
      let idx = 0;
      for (const key of SECTION_KEYS) {
        (summary[key] || []).forEach((item, i) => {
          quotes.push({ id: `q${idx}`, quote: getItemQuote(item), color: SECTION_COLORS[key] });
          ids[`${key}-${i}`] = `q${idx}`;
          idx++;
        });
      }
    }
    return { allQuotes: quotes, quoteIds: ids };
  }, [summary]);

  const speakerOrder = useMemo(() => {
    if (Array.isArray(segments) && segments.some((s) => s.speaker)) return Array.from(new Set(segments.map((s) => s.speaker).filter(Boolean)));
    if (Array.isArray(summary?.speakers)) return Array.from(new Set(summary.speakers.map((x) => x?.speaker).filter(Boolean)));
    return [];
  }, [segments, summary]);
  const speakerIndexOf = (spk) => Math.max(0, speakerOrder.indexOf(spk));

  const flash = (label) => { setCopied(label); setTimeout(() => setCopied(""), 1500); };
  const copySection = (label, content) => {
    const text = Array.isArray(content) ? content.map((c, i) => `${i + 1}. ${getItemText(c)}`).join("\n") : content;
    navigator.clipboard.writeText(text).then(() => flash(label));
  };
  const copyAll = () => {
    if (!summary) return;
    navigator.clipboard.writeText(generateMarkdown(summary, transcript, meeting.duration, segments, meeting.screenshots)).then(() => flash("all"));
  };

  const goToQuote = useCallback((quoteId) => {
    setTab("transcript");
    setActiveQuoteId(quoteId);
    setTimeout(() => document.getElementById(`quote-${quoteId}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 120);
    setTimeout(() => setActiveQuoteId(null), 2200);
  }, []);

  const seek = useCallback((time) => setSeekTo({ time, nonce: Date.now() }), []);

  const renderItems = (key) => {
    const items = summary?.[key] || [];
    if (!items.length) return <div className="empty">{tr("none_recorded")}</div>;
    const label = tr(key);
    const attributable = key === "decisions" || key === "next_steps";
    return (
      <Section label={label} accentColor={SECTION_COLORS[key]} onCopy={() => copySection(key, items)} copied={copied === key}>
        {items.map((item, i) => {
          const qId = quoteIds[`${key}-${i}`];
          const speaker = attributable && speakerOrder.length && typeof item === "object" && item?.speaker ? item.speaker : null;
          return (
            <ListItem
              key={i}
              text={getItemText(item)}
              status={key === "issues" ? getItemStatus(item) : null}
              speaker={speaker}
              speakerIndex={speaker ? speakerIndexOf(speaker) : 0}
              onGoTo={getItemQuote(item) && qId ? () => goToQuote(qId) : null}
            />
          );
        })}
      </Section>
    );
  };

  const tabs = [
    { id: "summary", label: tr("summary") },
    { id: "next_steps", label: tr("actions") },
    { id: "decisions", label: tr("decisions") },
    { id: "key_points", label: tr("key_points") },
    { id: "transcript", label: tr("transcript") },
    ...(screenshots.length ? [{ id: "screenshots", label: `${tr("screenshots")} (${screenshots.length})` }] : []),
    { id: "chat", label: tr("chat") },
  ];

  return (
    <div>
      {onBack && (
        <button type="button" className="btn btn-ghost btn-sm mb-4" onClick={onBack}><ArrowLeftIcon /> {tr("back_to_library")}</button>
      )}
      <div className="meeting-header">
        <div className="grow">
          <div className="mono dim text-xs row mb-2">
            {notice
              ? <span className="text-success">{notice}</span>
              : <>{meeting.audio_only ? <AudioIcon /> : <HistoryIcon />}<span>{meeting.audio_only ? tr("audio_only_no_transcript") : tr("from_library")}</span></>}
          </div>
          <EditableTitle
            title={meeting.title || (meeting.audio_only ? tr("audio_recording") : tr("recording_notes"))}
            onSave={(t) => onRename(meeting.id, t)}
          />
          <div className="meeting-meta">
            {fmtTime(meeting.duration || 0)} · {langInfo.flag} {langInfo.label} · {fmtDateTime(meeting.date || new Date().toISOString())}
          </div>
          <div className="row">
            <FolderPicker entryId={meeting.id} currentFolder={meeting.folder} folders={folders}
              onAssign={hist.assignFolderToEntry} onCreate={hist.createFolder} />
            {extraActions}
          </div>
        </div>
        <div className="meeting-actions">
          {meeting.cost && <CostBadge cost={meeting.cost} />}
          <div className="row">
            {onResummarize && transcript.trim() && (
              <button type="button" className="btn btn-ghost" disabled={transcribeDisabled} title={tr("resummarize_hint")}
                onClick={() => {
                  if (summary?.summary && !window.confirm(tr("resummarize_confirm"))) return;
                  onResummarize(meeting.id);
                }}>
                <RefreshIcon /> {tr("resummarize")}
              </button>
            )}
            {summary && (
              <button type="button" className={`btn btn-ghost ${copied === "all" ? "text-success" : ""}`} onClick={copyAll}>
                <CopyIcon /> {copied === "all" ? tr("copied") : tr("copy_all")}
              </button>
            )}
            <ExportMenu summary={summary} transcript={transcript} duration={meeting.duration} segments={segments} screenshots={meeting.screenshots} />
          </div>
        </div>
      </div>

      {hasMedia && (
        <MediaPlayer recordingId={meeting.recording_id} recordingExt={meeting.recording_ext}
          videoId={meeting.videoId} videoExt={meeting.videoExt} seekTo={seekTo} onTime={setCurrentTime} />
      )}

      {!summary && (
        <div className="card center muted mb-4">
          <div style={{ fontSize: 28 }} aria-hidden="true">🎙️</div>
          <div className="mt-2" style={{ fontWeight: 600 }}>{tr("audio_only_recording")}</div>
          <div className="text-xs dim mt-2 mb-4">{tr("no_transcript_generated")}</div>
          {meeting.recording_id ? (
            <button type="button" className="btn btn-primary" onClick={() => onTranscribe(meeting.id)} disabled={transcribeDisabled} title={tr("transcribe_this_hint")}>
              <MicIcon /> {tr("transcribe_this")}
            </button>
          ) : (
            <div className="text-xs dim" style={{ fontStyle: "italic" }}>{tr("no_audio_on_disk")}</div>
          )}
        </div>
      )}

      {summary && (
        <>
          <div className="tabs" role="tablist" aria-label={tr("meeting_sections")}>
            {tabs.map((tb) => (
              <button key={tb.id} type="button" role="tab" id={`tab-${tb.id}`} className="tab"
                aria-selected={tab === tb.id} aria-controls={`panel-${tb.id}`} onClick={() => setTab(tb.id)}>
                {tb.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
            {tab === "summary" && (
              <>
                {summary.summary
                  ? <Section label={tr("summary")} accentColor="var(--accent)" onCopy={() => copySection("summary", summary.summary)} copied={copied === "summary"}><p style={{ whiteSpace: "pre-line" }}>{summary.summary}</p></Section>
                  : <div className="empty">{tr("no_ai_summary")}</div>}
                {speakerOrder.length > 0 && Array.isArray(summary.speakers) && summary.speakers.length > 0 && (
                  <Section label={tr("speakers")} accentColor={SECTION_COLORS.key_points} copied={copied === "speakers"}
                    onCopy={() => copySection("speakers", summary.speakers.map((s) => `${s?.speaker || ""}: ${s?.contribution || ""}`))}>
                    {summary.speakers.map((sp, i) => {
                      const spk = sp?.speaker || `SPEAKER_${String(i).padStart(2, "0")}`;
                      return (
                        <div key={i} className="item">
                          <span className="speaker-badge" style={{ "--spk": colorForSpeaker(spk, speakerIndexOf(spk)) }}>{spk}</span>
                          <span className="item-text">{sp?.contribution || ""}</span>
                        </div>
                      );
                    })}
                  </Section>
                )}
                {(summary.issues || []).length > 0 && renderItems("issues")}
              </>
            )}
            {(tab === "next_steps" || tab === "decisions" || tab === "key_points") && renderItems(tab)}
            {tab === "transcript" && (
              <TranscriptPanel transcript={transcript} segments={segments} allQuotes={allQuotes} activeQuoteId={activeQuoteId}
                currentTime={currentTime} onSeek={hasMedia ? seek : undefined}
                onCopy={() => copySection("transcript", transcript)} copied={copied === "transcript"}
                screenshots={screenshots} onZoom={setZoomShot} />
            )}
            {tab === "screenshots" && (
              <ScreenshotGallery screenshots={screenshots} onSeek={hasMedia ? seek : undefined}
                onCaption={(shotId, caption) => hist.setScreenshotCaption(meeting.id, shotId, caption)} />
            )}
            {tab === "chat" && (
              <MeetingChat summary={summary} transcript={transcript} segments={segments} lang={lang}
                chatHistory={meeting.chat_history || []} onChatHistoryChange={(h) => hist.setMeetingChatHistory(meeting.id, h)}
                settings={settings} updateSettings={updateSettings} />
            )}
          </div>
        </>
      )}

      <ShotZoom shot={zoomShot} onClose={() => setZoomShot(null)} />

      <AttachmentPanel
        attachments={meeting.attachments || []}
        onAdd={(att) => hist.addAttachmentToEntry(meeting.id, att)}
        onRemove={(attId) => hist.removeAttachmentFromEntry(meeting.id, attId)}
      />
    </div>
  );
}
