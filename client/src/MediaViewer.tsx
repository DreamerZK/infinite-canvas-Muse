// In-app media playback + fullscreen viewer.
//
// Why not the browser's native <video controls>? Its fullscreen button calls
// the platform fullscreen path, which inside the mobile WebView (sandboxed
// iframe, CSS-transformed canvas) hangs on a black, unresponsive page with no
// way out — the exact freeze reported on Android. So videos here use custom
// controls with no native fullscreen anywhere, and the expand button opens
// an in-app fullscreen overlay (portaled to the space root, outside the transformed
// canvas) with an always-visible exit button, Esc, and back-gesture support
// via a history entry. Exiting returns to the canvas exactly as it was,
// with playback position/state synced back to the inline player.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  Loader2,
  Maximize,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

/** Buffered percentage (0-100) or null when duration is unknown yet. */
function bufferedPct(el: HTMLVideoElement): number | null {
  if (!Number.isFinite(el.duration) || el.duration <= 0 || el.buffered.length === 0) return null;
  let end = 0;
  for (let i = 0; i < el.buffered.length; i++) end = Math.max(end, el.buffered.end(i));
  return Math.min(100, Math.round((end / el.duration) * 100));
}

/**
 * Capture the frame currently shown as a poster JPEG. Same-origin blob
 * URLs keep the canvas untainted; any failure is silent (poster is a
 * progressive enhancement, playback must never depend on it).
 */
function capturePosterFrame(el: HTMLVideoElement, cb: (blob: Blob) => void): boolean {
  try {
    if (!el.videoWidth || !el.videoHeight) return false;
    const scale = Math.min(1, 960 / el.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(el.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(el.videoHeight * scale));
    const g = canvas.getContext("2d");
    if (!g) return false;
    g.drawImage(el, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => { if (blob) cb(blob); }, "image/jpeg", 0.82);
    return true;
  } catch {
    return false; // tainted canvas: caller falls back to fetch capture
  }
}

/**
 * Fallback poster capture when drawing the inline <video> taints the
 * canvas (blob gateway serving media cross-origin): fetch the bytes,
 * play them from an object URL in a detached element, capture there.
 * One-time per video; the poster then serves every later open.
 */
async function capturePosterViaFetch(src: string, cb: (blob: Blob) => void) {
  let objectUrl: string | null = null;
  try {
    const res = await fetch(src);
    if (!res.ok) return;
    objectUrl = URL.createObjectURL(await res.blob());
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = objectUrl;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout")), 30000);
      video.addEventListener("loadedmetadata", () => {
        video.currentTime = Math.min(0.1, (video.duration || 1) / 2);
      }, { once: true });
      video.addEventListener("seeked", () => { clearTimeout(timer); resolve(); }, { once: true });
      video.addEventListener("error", () => { clearTimeout(timer); reject(new Error("load")); }, { once: true });
    });
    if (!capturePosterFrame(video, cb)) console.warn("poster fetch capture failed");
    video.removeAttribute("src");
    video.load();
  } catch (err) {
    console.warn("poster fetch fallback failed", err);
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

interface ViewerState {
  kind: "video" | "image";
  src: string;
  poster?: string | null;
  title: string;
  startTime: number;
  wasPlaying: boolean;
  muted: boolean;
  /** Sync playback position/state back to the inline player on exit. */
  onSync?: (time: number, playing: boolean, muted: boolean) => void;
}

/**
 * Fullscreen overlay state + exit paths (button / Esc / back gesture).
 * Each inline player owns one; only one overlay can be open at a time in
 * practice because the overlay covers the whole screen.
 */
function useMediaViewer() {
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const viewerRef = useRef<ViewerState | null>(null);
  viewerRef.current = viewer;
  const pushedRef = useRef(false);
  const lastFocusRef = useRef<HTMLElement | null>(null);
  // The overlay's video element registers its live state here so exit can
  // hand the position back to the inline player.
  const liveRef = useRef<{ time: number; playing: boolean; muted: boolean }>({
    time: 0,
    playing: false,
    muted: false,
  });

  const open = useCallback((v: ViewerState) => {
    lastFocusRef.current = document.activeElement as HTMLElement | null;
    liveRef.current = { time: v.startTime, playing: v.wasPlaying, muted: v.muted };
    setViewer(v);
    // A history entry makes the Android back gesture / browser back close
    // the viewer instead of leaving the space.
    try {
      window.history.pushState({ __mediaViewer: true }, "");
      pushedRef.current = true;
    } catch {
      pushedRef.current = false;
    }
  }, []);

  const close = useCallback((viaBackGesture: boolean) => {
    const v = viewerRef.current;
    if (!v) return;
    viewerRef.current = null;
    setViewer(null);
    if (v.kind === "video") {
      v.onSync?.(liveRef.current.time, liveRef.current.playing, liveRef.current.muted);
    }
    if (pushedRef.current) {
      pushedRef.current = false;
      // Exit via button/Esc: consume the entry we pushed. The resulting
      // popstate sees pushedRef already false and is ignored.
      if (!viaBackGesture) {
        try { window.history.back(); } catch { /* entry stays; harmless */ }
      }
    }
    lastFocusRef.current?.focus?.();
  }, []);

  useEffect(() => {
    if (!viewer) return;
    const onPop = () => {
      if (pushedRef.current) close(true);
    };
    // Capture phase + stopPropagation: while the viewer is open, keys must
    // not reach the canvas shortcuts behind it (Esc clearing the selection,
    // Delete removing the node, space scrolling, …).
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        close(false);
      }
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("keydown", onKey, true);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
    };
  }, [viewer, close]);

  // Portal to the space root (outside the CSS-transformed canvas, so fixed
  // positioning really covers the screen) rather than <body>: the root is
  // where the shell's safe-area insets live, keeping the exit button and
  // bottom controls clear of notches and the tab/navigation bar.
  const overlay = viewer
    ? createPortal(
        <MediaOverlay
          viewer={viewer}
          liveRef={liveRef}
          onClose={() => close(false)}
        />,
        document.querySelector("[data-hatch-space-root]") ?? document.body,
      )
    : null;

  return { open, overlay };
}

function MediaOverlay(props: {
  viewer: ViewerState;
  liveRef: RefObject<{ time: number; playing: boolean; muted: boolean }>;
  onClose: () => void;
}) {
  const { viewer } = props;
  const exitRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    exitRef.current?.focus();
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${viewer.title} 全屏${viewer.kind === "video" ? "播放" : "查看"}`}
      className="fixed inset-0 z-[200] flex flex-col bg-black text-white"
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* top bar: title + always-visible exit */}
      <div className="pt-safe relative z-10 flex items-center gap-3 bg-gradient-to-b from-black/80 to-transparent px-4 pb-3">
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{viewer.title}</p>
        <button
          ref={exitRef}
          type="button"
          aria-label="退出全屏"
          onClick={props.onClose}
          className="flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-white/15 px-4 text-sm font-medium backdrop-blur transition-colors hover:bg-white/25 active:bg-white/30"
        >
          <X className="h-5 w-5" aria-hidden />
          退出全屏
        </button>
      </div>

      {viewer.kind === "video" ? (
        <OverlayVideo viewer={viewer} liveRef={props.liveRef} />
      ) : (
        <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-safe">
          <img
            src={viewer.src}
            alt={viewer.title}
            className="max-h-full max-w-full object-contain"
            draggable={false}
          />
        </div>
      )}
    </div>
  );
}

function OverlayVideo(props: {
  viewer: ViewerState;
  liveRef: RefObject<{ time: number; playing: boolean; muted: boolean }>;
}) {
  const { viewer } = props;
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(viewer.startTime);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(viewer.muted);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  const [ended, setEnded] = useState(false);

  const syncLive = useCallback((t: number, p: boolean, m: boolean) => {
    props.liveRef.current = { time: t, playing: p, muted: m };
  }, [props.liveRef]);

  // Seek to where the inline player was and continue its play state.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const start = () => {
      if (viewer.startTime > 0 && Number.isFinite(el.duration)) {
        el.currentTime = Math.min(viewer.startTime, Math.max(0, el.duration - 0.05));
      }
      if (viewer.wasPlaying) {
        el.play().catch(() => setPlaying(false));
      }
    };
    if (el.readyState >= 1) start();
    else el.addEventListener("loadedmetadata", start, { once: true });
    return () => el.removeEventListener("loadedmetadata", start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused || el.ended) {
      if (el.ended) el.currentTime = 0;
      el.play().catch(() => { /* autoplay refusal: stay paused, button shows */ });
    } else {
      el.pause();
    }
  }, []);

  // Space / arrows inside the overlay (canvas shortcuts are blocked by the
  // capture handler in useMediaViewer; this one only handles playback keys).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = videoRef.current;
      if (!el) return;
      if (e.key === " " || e.key.toLowerCase() === "k") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        el.currentTime = Math.min(el.duration || 0, el.currentTime + 5);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        el.currentTime = Math.max(0, el.currentTime - 5);
      } else if (e.key.toLowerCase() === "m") {
        el.muted = !el.muted;
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [togglePlay]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1 items-center justify-center" onClick={togglePlay}>
        <video
          ref={videoRef}
          src={viewer.src}
          poster={viewer.poster ?? undefined}
          playsInline
          preload="auto"
          muted={muted}
          disablePictureInPicture
          className="max-h-full w-full object-contain"
          aria-label={`${viewer.title} 视频`}
          onPlay={() => { setPlaying(true); setEnded(false); syncLive(videoRef.current?.currentTime ?? time, true, muted); }}
          onPause={() => { setPlaying(false); syncLive(videoRef.current?.currentTime ?? time, false, muted); }}
          onEnded={() => { setPlaying(false); setEnded(true); syncLive(videoRef.current?.duration ?? time, false, muted); }}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            setTime(t);
            syncLive(t, !e.currentTarget.paused, muted);
          }}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
          onDurationChange={(e) => setDuration(e.currentTarget.duration || 0)}
          onWaiting={() => setWaiting(true)}
          onPlaying={() => setWaiting(false)}
          onCanPlay={() => setWaiting(false)}
          onVolumeChange={(e) => {
            setMuted(e.currentTarget.muted);
            syncLive(e.currentTarget.currentTime, !e.currentTarget.paused, e.currentTarget.muted);
          }}
          onError={() => { setError(true); setWaiting(false); }}
        />
        {waiting && !error ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2">
            <Loader2 className="spin-slow h-10 w-10 text-white/80" aria-hidden />
            <p className="text-sm text-white/85">正在加载视频…</p>
          </div>
        ) : null}
        {!playing && !waiting && !error ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur">
              {ended
                ? <RotateCcw className="h-7 w-7" aria-hidden />
                : <Play className="ml-1 h-7 w-7" aria-hidden />}
            </span>
          </div>
        ) : null}
        {error ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center" onClick={(e) => e.stopPropagation()}>
            <p className="text-sm text-white/85">视频加载失败，网络或文件可能有问题。</p>
            <button
              type="button"
              className="rounded-full bg-white px-4 py-2 text-sm font-medium text-black"
              onClick={() => { setError(false); videoRef.current?.load(); }}
            >
              重新加载
            </button>
          </div>
        ) : null}
      </div>

      {/* bottom controls */}
      <div className="pb-safe relative z-10 bg-gradient-to-t from-black/85 to-transparent px-4 pt-2">
        <div className="flex items-center gap-2 pb-2">
          <button
            type="button"
            aria-label={playing ? "暂停" : ended ? "重新播放" : "播放"}
            onClick={togglePlay}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/15 backdrop-blur transition-colors hover:bg-white/25 active:bg-white/30"
          >
            {playing
              ? <Pause className="h-5 w-5" aria-hidden />
              : ended
                ? <RotateCcw className="h-5 w-5" aria-hidden />
                : <Play className="ml-0.5 h-5 w-5" aria-hidden />}
          </button>
          <span className="shrink-0 text-xs tabular-nums text-white/85">
            {fmtTime(time)} / {fmtTime(duration)}
          </span>
          <input
            type="range"
            aria-label="播放进度"
            min={0}
            max={duration || 0}
            step={0.1}
            value={Math.min(time, duration || 0)}
            disabled={!duration}
            onChange={(e) => {
              const el = videoRef.current;
              const t = Number(e.target.value);
              setTime(t);
              if (el) {
                el.currentTime = t;
                syncLive(t, !el.paused, muted);
              }
            }}
            className="h-11 min-w-0 flex-1 cursor-pointer accent-white"
          />
          <button
            type="button"
            aria-label={muted ? "取消静音" : "静音"}
            onClick={() => { const el = videoRef.current; if (el) el.muted = !el.muted; }}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/15 backdrop-blur transition-colors hover:bg-white/25 active:bg-white/30"
          >
            {muted ? <VolumeX className="h-5 w-5" aria-hidden /> : <Volume2 className="h-5 w-5" aria-hidden />}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Inline video with custom controls (play/pause, seek, mute, expand).
 * The expand button opens the in-app fullscreen overlay — never the native
 * fullscreen path that froze the page in the mobile WebView.
 *
 * Loading behaviour matters on phones: a generated file can be several MB,
 * and a bare black box with a spinner reads as "never loads". So the node
 * shows its poster frame immediately, loading shows buffered progress, and
 * a stall watchdog reloads once automatically before offering a manual
 * retry — the user always sees what is happening.
 */
export function VideoPlayer(props: {
  src: string;
  /** Poster frame shown before/without video data; node never starts black. */
  poster?: string | null;
  title: string;
  /** Wrapper classes (sizing/positioning from the host layout). */
  className?: string;
  /** Video element classes (object-fit etc.). */
  videoClassName?: string;
  /**
   * Called once per src with a captured frame when this video has no
   * poster yet, so the host can store it and future opens show it at once.
   */
  onPosterCapture?: (blob: Blob) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [metaLoaded, setMetaLoaded] = useState(false);
  const [slowMeta, setSlowMeta] = useState(false);
  const [buffered, setBuffered] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const { open, overlay } = useMediaViewer();
  // Stall watchdog bookkeeping (refs: read from an interval, not rendered).
  const playWantedRef = useRef(false);
  const retriesRef = useRef(0);
  const lastProgressRef = useRef({ at: 0, value: -1 });
  const posterCapturedForRef = useRef<string | null>(null);
  const frameSeekForRef = useRef<string | null>(null);
  const stateRef = useRef({ playing, waiting, ended, error });
  stateRef.current = { playing, waiting, ended, error };

  // A new source (regenerated / re-uploaded) starts from a clean state.
  useEffect(() => {
    setPlaying(false);
    setTime(0);
    setDuration(0);
    setError(null);
    setEnded(false);
    setWaiting(false);
    setMetaLoaded(false);
    setSlowMeta(false);
    setBuffered(null);
    playWantedRef.current = false;
    retriesRef.current = 0;
    lastProgressRef.current = { at: Date.now(), value: -1 };
    const slowTimer = setTimeout(() => setSlowMeta(true), 1500);
    return () => clearTimeout(slowTimer);
  }, [props.src]);

  // Watchdog: while the user wants playback but nothing is progressing
  // (no buffered growth, no time advance) for 12s, reload the stream once
  // automatically; a second stall surfaces a retry instead of an endless
  // spinner. Slow-but-progressing loads are left alone.
  useEffect(() => {
    const timer = setInterval(() => {
      const el = videoRef.current;
      if (!el) return;
      const progress = el.currentTime + (el.buffered.length ? el.buffered.end(el.buffered.length - 1) : 0);
      if (Math.abs(progress - lastProgressRef.current.value) > 0.05) {
        lastProgressRef.current = { at: Date.now(), value: progress };
        return;
      }
      const s = stateRef.current;
      const stuck = playWantedRef.current && !s.playing && !s.ended && !s.error;
      if (!stuck || Date.now() - lastProgressRef.current.at < 12000) return;
      if (retriesRef.current < 1) {
        retriesRef.current += 1;
        lastProgressRef.current = { at: Date.now(), value: -1 };
        el.load();
        el.play().catch(() => { /* watchdog/error UI takes it from here */ });
      } else {
        setWaiting(false);
        setError("视频加载太慢，网络可能不稳定。");
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const maybeCapturePoster = useCallback(() => {
    const el = videoRef.current;
    if (!el || props.poster || !props.onPosterCapture) return;
    if (posterCapturedForRef.current === props.src) return;
    posterCapturedForRef.current = props.src;
    if (!capturePosterFrame(el, props.onPosterCapture)) {
      void capturePosterViaFetch(props.src, props.onPosterCapture);
    }
  }, [props.poster, props.onPosterCapture, props.src]);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused || el.ended) {
      if (el.ended) el.currentTime = 0;
      playWantedRef.current = true;
      lastProgressRef.current = { at: Date.now(), value: -1 };
      setError(null);
      el.play().catch(() => { /* stay paused; the play button remains */ });
    } else {
      playWantedRef.current = false;
      el.pause();
    }
  }, []);

  const retryLoad = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    setError(null);
    retriesRef.current = 0;
    playWantedRef.current = true;
    lastProgressRef.current = { at: Date.now(), value: -1 };
    el.load();
    el.play().catch(() => { /* watchdog will surface a retry again */ });
  }, []);

  const openFullscreen = () => {
    const el = videoRef.current;
    const wasPlaying = Boolean(el && !el.paused && !el.ended);
    const startTime = el?.currentTime ?? 0;
    el?.pause();
    open({
      kind: "video",
      src: props.src,
      poster: props.poster,
      title: props.title,
      startTime,
      wasPlaying,
      muted,
      onSync: (t, p, m) => {
        const v = videoRef.current;
        if (!v) return;
        v.muted = m;
        setMuted(m);
        if (Number.isFinite(v.duration) && v.duration > 0) {
          v.currentTime = Math.min(t, Math.max(0, v.duration - 0.05));
        }
        setTime(t);
        playWantedRef.current = p;
        if (p) v.play().catch(() => setPlaying(false));
      },
    });
  };

  const btn =
    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white transition-colors hover:bg-white/20 active:bg-white/30";

  return (
    <div
      data-interactive
      data-no-edit
      className={`group/player relative overflow-hidden bg-black ${props.className ?? ""}`}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <video
        ref={videoRef}
        src={props.src}
        poster={props.poster ?? undefined}
        playsInline
        preload="metadata"
        muted={muted}
        disablePictureInPicture
        className={props.videoClassName ?? "h-full w-full object-cover"}
        aria-label={`${props.title} 视频`}
        onClick={togglePlay}
        onPlay={() => { setPlaying(true); setEnded(false); }}
        onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); setEnded(true); playWantedRef.current = false; }}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          setDuration(el.duration || 0);
          setMetaLoaded(true);
          // With preload="metadata" a paused video paints no frame at all —
          // the node sits black and looks like it never loads. A tiny seek
          // forces the first frame to fetch and paint (and lets us capture
          // it as the poster), without downloading the whole file.
          if (!props.poster && el.paused && el.currentTime === 0
            && frameSeekForRef.current !== props.src
            && Number.isFinite(el.duration) && el.duration > 0.2) {
            frameSeekForRef.current = props.src;
            el.currentTime = 0.1;
          }
        }}
        onSeeked={() => { setMetaLoaded(true); maybeCapturePoster(); }}
        onLoadedData={() => { setMetaLoaded(true); maybeCapturePoster(); }}
        onCanPlay={() => { setWaiting(false); maybeCapturePoster(); }}
        onProgress={(e) => setBuffered(bufferedPct(e.currentTarget))}
        onDurationChange={(e) => setDuration(e.currentTarget.duration || 0)}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
        onError={() => { setError("视频加载失败，网络或文件可能有问题。"); setWaiting(false); }}
      />

      {waiting && !error ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/35">
          <Loader2 className="spin-slow h-7 w-7 text-white/90" aria-hidden />
          <p className="text-xs text-white/90">
            正在加载视频…{buffered !== null && buffered > 0 ? ` 已缓冲 ${buffered}%` : ""}
          </p>
        </div>
      ) : null}
      {!metaLoaded && slowMeta && !waiting && !error && !props.poster ? (
        <div className="pointer-events-none absolute bottom-12 left-2 flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-1 text-[11px] text-white/90 backdrop-blur">
          <Loader2 className="spin-slow h-3 w-3" aria-hidden />
          视频加载中，点播放即可观看
        </div>
      ) : null}
      {!playing && !waiting && !error ? (
        <button
          type="button"
          aria-label={`${ended ? "重新播放视频" : "播放视频"}：${props.title}`}
          onClick={togglePlay}
          className="absolute inset-0 flex items-center justify-center"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur transition-transform active:scale-95">
            {ended
              ? <RotateCcw className="h-5 w-5" aria-hidden />
              : <Play className="ml-0.5 h-5 w-5" aria-hidden />}
          </span>
        </button>
      ) : null}
      {error ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70 px-4 text-center">
          <p className="text-xs leading-relaxed text-white/90">{error}</p>
          <button
            type="button"
            className="rounded-full bg-white px-3 py-1.5 text-xs font-medium text-black"
            onClick={retryLoad}
          >
            重新加载
          </button>
        </div>
      ) : null}

      {/* control bar */}
      <div className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/75 via-black/35 to-transparent px-1.5 pb-1 pt-5">
        <button
          type="button"
          aria-label={`${playing ? "暂停" : ended ? "重新播放" : "播放"}：${props.title}`}
          onClick={togglePlay}
          className={btn}
        >
          {playing
            ? <Pause className="h-4 w-4" aria-hidden />
            : ended
              ? <RotateCcw className="h-4 w-4" aria-hidden />
              : <Play className="ml-0.5 h-4 w-4" aria-hidden />}
        </button>
        <span className="shrink-0 text-[11px] tabular-nums text-white/85">
          {fmtTime(time)}/{fmtTime(duration)}
        </span>
        <input
          type="range"
          aria-label={`${props.title} 播放进度`}
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(time, duration || 0)}
          disabled={!duration}
          onChange={(e) => {
            const t = Number(e.target.value);
            setTime(t);
            const el = videoRef.current;
            if (el) el.currentTime = t;
          }}
          className="h-8 min-w-0 flex-1 cursor-pointer accent-white"
        />
        <button
          type="button"
          aria-label={`${muted ? "取消静音" : "静音"}：${props.title}`}
          onClick={() => { const el = videoRef.current; if (el) el.muted = !el.muted; }}
          className={btn}
        >
          {muted ? <VolumeX className="h-4 w-4" aria-hidden /> : <Volume2 className="h-4 w-4" aria-hidden />}
        </button>
        <button
          type="button"
          aria-label={`全屏播放：${props.title}`}
          title="全屏播放"
          onClick={openFullscreen}
          className={btn}
        >
          <Maximize className="h-4 w-4" aria-hidden />
        </button>
      </div>
      {overlay}
    </div>
  );
}

/** Image with an expand button opening the same in-app fullscreen overlay. */
export function ExpandableImage(props: {
  src: string;
  title: string;
  className?: string;
  imgClassName?: string;
  children?: ReactNode;
}) {
  const { open, overlay } = useMediaViewer();
  return (
    <div
      data-interactive
      data-no-edit
      className={`group/player relative overflow-hidden ${props.className ?? ""}`}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <img
        src={props.src}
        alt={props.title}
        draggable={false}
        className={props.imgClassName ?? "h-full w-full object-cover"}
      />
      {props.children}
      <button
        type="button"
        aria-label={`全屏查看：${props.title}`}
        title="全屏查看"
        onClick={() => open({
          kind: "image",
          src: props.src,
          title: props.title,
          startTime: 0,
          wasPlaying: false,
          muted: false,
        })}
        className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur transition-colors hover:bg-black/75 active:bg-black/85"
      >
        <Maximize className="h-4 w-4" aria-hidden />
      </button>
      {overlay}
    </div>
  );
}
