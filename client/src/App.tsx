// LibTV-style AI video creation space: prompt-first home, full-bleed dark
// infinite canvas, left tool rail, bottom generation dock attached to the
// node being edited (double-click; single click only selects), slide-over
// panels for assets / shots / history / assistant.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fileToBase64, setFailureNoticeText } from "@hatch/space-sdk/client";
import {
  ArrowLeft,
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  Crosshair,
  Download,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  Library,
  Loader2,
  Music,
  Pencil,
  Play,
  Plus,
  Redo2,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  Video,
  Wand2,
  X,
} from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { Canvas, NODE_ICONS, type CanvasHandle, type NodeAction } from "./Canvas";
import { ExpandableImage, VideoPlayer } from "./MediaViewer";
import { TEMPLATES, type Template } from "./templates";
import {
  ASPECT_RATIOS,
  CAMERA_MOVES,
  DEFAULT_RESOLUTION,
  NODE_META,
  NODE_TYPES,
  PROMPT_FIELDS,
  REFERENCE_KIND_LABELS,
  REFERENCE_MAPPING_MARKER,
  RESOLUTIONS,
  SHOT_STATUSES,
  SHOT_TYPES,
  buildGenerationReferences,
  displayNodeName,
  formatDuration,
  mentionLabelsIn,
  numberedNodeNames,
  orientationForAspect,
  prepareReferencePrompt,
  referenceMappingLines,
  resolutionOf,
  sortedShots,
  syncAutoReferenceEdges,
  translateMentionsForGeneration,
  uid,
  type Asset,
  type CanvasEdge,
  type CanvasNode,
  type GenerationReference,
  type Job,
  type NodeData,
  type NodeType,
  type Project,
  type RefSnapshot,
  type Resolution,
} from "./types";

setFailureNoticeText((_error, message) => `操作失败：${message}`);
const FIELDS = actionFields<typeof Actions>();

type Panel = "assets" | "shots" | "jobs" | "assistant" | "prompts" | null;
interface Snapshot { nodes: CanvasNode[]; edges: CanvasEdge[] }

/** A canvas module that can be @-mentioned from the generation dock. */
interface Mentionable {
  nodeId: string;
  /** Canvas numbered name written after @, e.g. 图片1 / 音频1. */
  numberedName: string;
  title: string;
  type: NodeType;
  imageUrl: string | null;
  videoUrl: string | null;
  audioUrl: string | null;
  /** Already connected to the node being edited. */
  connected: boolean;
}
const clone = <T,>(v: T): T => structuredClone(v);

// ------------------------------------------------------ bottom AI assistant
// When nothing is selected the bottom dock is an AI command console: the
// user gives a natural-language instruction, the assistant plans canvas
// operations server-side and the client executes them here, logging each
// step in the dock. Selecting / double-clicking a node switches back to
// that node's generation dock.
interface AssistantStep {
  id: string;
  label: string;
  status: "running" | "done" | "error";
  /** Created / affected node, for the 定位 button. */
  nodeId?: string;
}
interface AssistantMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  steps?: AssistantStep[];
  error?: boolean;
}
type DirectorPlan = Awaited<ReturnType<typeof api.aiDirectorPlan>>;
type DirectorAction = DirectorPlan["actions"][number];

function toCanvasNode(raw: {
  id: string; type: string; title: string; x: number; y: number; w: number; h: number;
  zIndex: number; data: NodeData; imageUrl: string | null; videoUrl: string | null; audioUrl: string | null;
  posterUrl?: string | null;
}): CanvasNode {
  return { ...raw, type: (NODE_TYPES as string[]).includes(raw.type) ? (raw.type as NodeType) : "note" };
}

// ------------------------------------------------------------ 视频尾帧
// Capture a video's last frame in the browser: seek to just before the end
// and draw that frame to a canvas. The bytes are then stored through the
// normal uploadMedia action, so the tail frame is a real owned image node
// that can be @-referenced as the next segment's first frame.
function captureLastFrame(src: string, crossOrigin: boolean): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    if (crossOrigin) video.crossOrigin = "anonymous";
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
    };
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail("读取视频超时"), 45000);
    const draw = () => {
      if (settled) return;
      if (!video.videoWidth || !video.videoHeight) {
        fail("视频画面尺寸为空");
        return;
      }
      const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const ctx2d = canvas.getContext("2d");
      if (!ctx2d) {
        fail("浏览器不支持截取视频帧");
        return;
      }
      try {
        ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
      } catch {
        fail("视频跨域受限，无法截取尾帧");
        return;
      }
      canvas.toBlob((blob) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (blob) resolve(blob);
        else reject(new Error("尾帧图片生成失败"));
      }, "image/jpeg", 0.92);
    };
    const seekToEnd = () => {
      const duration = video.duration;
      if (!Number.isFinite(duration) || duration <= 0) {
        fail("无法确定视频时长");
        return;
      }
      // A hair before the end: seeking to exactly `duration` shows a blank
      // frame in some browsers.
      const target = Math.max(0, duration - Math.min(0.08, duration / 20));
      if (Math.abs(video.currentTime - target) < 0.01 && video.readyState >= 2) draw();
      else video.currentTime = target;
    };
    video.onerror = () => fail("视频文件读取失败");
    video.onseeked = draw;
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration)) {
        seekToEnd();
      } else {
        // Some WebM files report Infinity until seeked; force the real
        // duration out, then seek to the end.
        video.ondurationchange = () => {
          video.ondurationchange = null;
          seekToEnd();
        };
        video.currentTime = Number.MAX_SAFE_INTEGER;
      }
    };
    video.src = src;
  });
}

async function extractVideoLastFrame(videoUrl: string): Promise<Blob> {
  let objectUrl: string | null = null;
  try {
    const res = await fetch(videoUrl);
    if (!res.ok) throw new Error(`视频下载失败（${res.status}）`);
    const blob = await res.blob();
    objectUrl = URL.createObjectURL(blob);
    return await captureLastFrame(objectUrl, false);
  } catch (err) {
    // Fetching the bytes first avoids canvas taint; if the fetch itself is
    // blocked, fall back to loading the URL directly with CORS.
    if (objectUrl) throw err;
    return captureLastFrame(videoUrl, true);
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function downloadText(filename: string, text: string, mime = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function buildPromptPack(
  project: Project,
  nodes: CanvasNode[],
  edges: CanvasEdge[] = [],
  assets: Asset[] = [],
): string {
  const shots = sortedShots(nodes);
  const lines = [
    `# ${project.name} · 提示词包`,
    `画幅：${project.aspectRatio}${project.stylePrompt ? `\n全局风格：${project.stylePrompt}` : ""}`,
    "",
  ];
  shots.forEach((s, i) => {
    const d = s.data;
    lines.push(`## 镜头 ${i + 1}：${s.title}（${d.shotType ?? ""} · ${d.camera ?? ""} · ${d.durationSec ?? 5}秒 · 画幅 ${d.aspectRatio || project.aspectRatio} · 目标清晰度 ${resolutionOf(d)}）`);
    if (d.description) lines.push(`画面：${d.description}`);
    if (d.visualPrompt) lines.push(`生图提示词：${d.visualPrompt}`);
    if (d.videoPrompt) lines.push(`生视频提示词：${d.videoPrompt}`);
    if (d.negativePrompt) lines.push(`负面提示词：${d.negativePrompt}`);
    if (d.dialogue) lines.push(`对白：${d.dialogue}`);
    if (d.sound) lines.push(`声音：${d.sound}`);
    const upstream = edges
      .filter((e) => e.toId === s.id)
      .map((e) => nodes.find((n) => n.id === e.fromId))
      .filter((n): n is CanvasNode => Boolean(n));
    const numbered = numberedNodeNames(nodes);
    const refs = buildGenerationReferences(s, upstream, nodes, assets).map((ref) => ({
      ...ref,
      canvasName: ref.sourceNodeId ? numbered.get(ref.sourceNodeId) : undefined,
    }));
    if (refs.length) {
      lines.push("参考素材编号（提示词中的 @编号是画布模块编号名，与此一一对应）：");
      lines.push(...referenceMappingLines(refs, "", (ref) =>
        ref.sourceNodeId && ref.sourceNodeId !== s.id && ref.canvasName
          ? `@${ref.canvasName}`
          : ref.sourceNodeId === s.id
            ? `本镜头${REFERENCE_KIND_LABELS[ref.kind]}`
            : `@${ref.label}`,
      ));
    }
    lines.push("");
  });
  const chars = nodes.filter((n) => n.type === "character");
  if (chars.length) {
    lines.push("## 角色一致性");
    chars.forEach((c) => lines.push(`- ${c.title}：${c.data.prompt || [c.data.appearance, c.data.outfit].filter(Boolean).join("，")}`));
  }
  return lines.join("\n");
}

// Some phone WebViews deny localStorage access outright; an unguarded
// getItem in the first render would take the whole space down to a black
// screen, so every access goes through these.
function readSavedProjectId(): string | null {
  try {
    return localStorage.getItem("canvas-space-project");
  } catch {
    return null;
  }
}
function saveProjectId(id: string) {
  try {
    localStorage.setItem("canvas-space-project", id);
  } catch {
    // restore-on-reopen is a convenience, never worth crashing over
  }
}
function clearSavedProjectId() {
  try {
    localStorage.removeItem("canvas-space-project");
  } catch {
    // ignore
  }
}

export function App() {
  const queryClient = useQueryClient();
  const [projectId, setProjectId] = useState<string | null>(readSavedProjectId);
  const [nodes, setNodes] = useState<CanvasNode[]>([]);
  const [edges, setEdges] = useState<CanvasEdge[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  // Editing is entered by double-clicking a node (or an explicit 编辑 button);
  // a single click/tap only selects, so brushing a node never opens the editor.
  const [editingId, setEditingId] = useState<string | null>(null);
  // AI 助手 / 快速生成 panel: collapsed to small bottom buttons by default
  // so it never covers the canvas; summoned by tapping a button.
  const [dockOpen, setDockOpen] = useState(false);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [toast, setToast] = useState<{ id: number; text: string; error?: boolean } | null>(null);
  const [localBusy, setLocalBusy] = useState<Record<string, string>>({});
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [aiWriteOpen, setAiWriteOpen] = useState(false);
  const [breakdownTarget, setBreakdownTarget] = useState<CanvasNode | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ title: string; body: string; confirmLabel: string; onConfirm: () => void } | null>(null);
  const [assistantMessages, setAssistantMessages] = useState<AssistantMessage[]>([]);
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [, setHistoryTick] = useState(0);

  const canvasRef = useRef<CanvasHandle>(null);
  const nodesRef = useRef(nodes); nodesRef.current = nodes;
  const edgesRef = useRef(edges); edgesRef.current = edges;
  const projectIdRef = useRef(projectId); projectIdRef.current = projectId;
  const lastCommittedRef = useRef<Snapshot>({ nodes: [], edges: [] });
  const undoRef = useRef<Snapshot[]>([]);
  const redoRef = useRef<Snapshot[]>([]);
  const clipboardRef = useRef<Snapshot | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedProjectRef = useRef<string | null>(null);
  const addCascadeRef = useRef(0);
  const uploadTargetRef = useRef<CanvasNode | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const prevJobsRef = useRef<Map<string, string>>(new Map());
  // Tail-frame extraction guards: one in-flight extraction per tail node,
  // and one automatic attempt per version of the source video (a failed
  // extraction waits for a manual retry or a regenerated source video).
  const tailFrameInFlightRef = useRef<Set<string>>(new Set());
  const tailFrameAttemptRef = useRef<Map<string, string>>(new Map());

  const showToast = useCallback((text: string, error = false) => setToast({ id: Date.now(), text, error }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.error ? 6000 : 3600);
    return () => clearTimeout(t);
  }, [toast]);

  const projectsQuery = useQuery({ queryKey: ["projects"], queryFn: () => api.listProjects({}) });
  const assetsQuery = useQuery({ queryKey: ["assets"], queryFn: () => api.listAssets({}) });
  const detailQuery = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.getProject({ id: projectId ?? "" }),
    enabled: Boolean(projectId),
  });
  const jobsQuery = useQuery({
    queryKey: ["jobs", projectId],
    queryFn: () => api.getJobs({ projectId: projectId ?? "" }),
    enabled: Boolean(projectId),
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.status === "running" || j.status === "queued") ? 4000 : false),
  });

  const project: Project | null = detailQuery.data?.project ?? null;
  const jobs: Job[] = jobsQuery.data?.jobs ?? detailQuery.data?.jobs ?? [];
  const assets: Asset[] = assetsQuery.data?.assets ?? [];
  const shots = useMemo(() => sortedShots(nodes), [nodes]);
  const selectedNode = selectedIds.size === 1 ? (nodes.find((n) => selectedIds.has(n.id)) ?? null) : null;
  const editingNode = editingId ? (nodes.find((n) => n.id === editingId) ?? null) : null;
  const inspectorNode = inspectorId ? (nodes.find((n) => n.id === inspectorId) ?? null) : null;
  const numberedNames = useMemo(() => numberedNodeNames(nodes), [nodes]);
  const nameOf = useCallback(
    (node: CanvasNode) => displayNodeName(node, numberedNames.get(node.id) ?? NODE_META[node.type].label),
    [numberedNames],
  );
  const runningJobs = jobs.filter((j) => j.status === "running" || j.status === "queued").length;

  useEffect(() => {
    const data = detailQuery.data;
    if (!data || !projectId || loadedProjectRef.current === projectId) return;
    loadedProjectRef.current = projectId;
    const loaded = data.nodes.map(toCanvasNode);
    setNodes(loaded); setEdges(data.edges);
    setSelectedIds(new Set()); setSelectedEdgeId(null); setInspectorId(null); setEditingId(null); setPanel(null);
    lastCommittedRef.current = { nodes: clone(loaded), edges: clone(data.edges) };
    undoRef.current = []; redoRef.current = [];
    setHistoryTick((t) => t + 1);
    setSaveState("saved");
    prevJobsRef.current = new Map(data.jobs.map((j) => [j.id, j.status]));
  }, [detailQuery.data, projectId]);

  useEffect(() => {
    if (projectId && detailQuery.isError) {
      setProjectId(null);
      clearSavedProjectId();
      loadedProjectRef.current = null;
    }
  }, [projectId, detailQuery.isError]);

  const syncMutation = useMutation({
    mutationFn: (payload: { projectId: string; nodes: CanvasNode[]; edges: CanvasEdge[] }) =>
      api.syncCanvas({
        projectId: payload.projectId,
        nodes: payload.nodes.map(({ imageUrl: _i, videoUrl: _v, audioUrl: _a, posterUrl: _p, ...rest }) => rest),
        edges: payload.edges,
      }),
    onSuccess: () => setSaveState("saved"),
    onError: (err) => {
      setSaveState("error");
      showToast(`保存失败：${err instanceof Error ? err.message : "网络错误"}，改动还在画布上`, true);
    },
  });

  const scheduleSync = useCallback(() => {
    const pid = projectIdRef.current;
    if (!pid) return;
    setSaveState("dirty");
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      setSaveState("saving");
      syncMutation.mutate({ projectId: pid, nodes: nodesRef.current, edges: edgesRef.current });
    }, 700);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commitSnapshot = useCallback((next: Snapshot) => {
    const prev = lastCommittedRef.current;
    if (JSON.stringify(prev) !== JSON.stringify(next)) {
      undoRef.current = [...undoRef.current.slice(-59), clone(prev)];
      redoRef.current = [];
      setHistoryTick((t) => t + 1);
    }
    lastCommittedRef.current = clone(next);
    scheduleSync();
  }, [scheduleSync]);

  const applyNodes = useCallback((next: CanvasNode[], commit: boolean) => {
    // @编号 mentions in a prompt auto-connect the mentioned module to this
    // node; deleting the mention removes that auto edge (manual edges are
    // kept). Centralised here so typing in the dock, the inspector, the
    // node itself, or an AI rewrite all sync the same way.
    const prevById = new Map(nodesRef.current.map((n) => [n.id, n]));
    const promptChangedIds = next
      .filter((n) => {
        const prev = prevById.get(n.id);
        return prev !== undefined && PROMPT_FIELDS.some(
          (f) => String(prev.data[f] ?? "") !== String(n.data[f] ?? ""),
        );
      })
      .map((n) => n.id);
    const nextEdges = promptChangedIds.length
      ? syncAutoReferenceEdges(next, edgesRef.current, promptChangedIds)
      : edgesRef.current;
    setNodes(next); nodesRef.current = next;
    if (nextEdges !== edgesRef.current) {
      setEdges(nextEdges); edgesRef.current = nextEdges;
    }
    if (commit) commitSnapshot({ nodes: next, edges: nextEdges });
  }, [commitSnapshot]);
  const applyEdges = useCallback((next: CanvasEdge[], commit: boolean) => {
    setEdges(next); edgesRef.current = next;
    if (commit) commitSnapshot({ nodes: nodesRef.current, edges: next });
  }, [commitSnapshot]);
  const applyBoth = useCallback((n: CanvasNode[], e: CanvasEdge[], commit: boolean) => {
    setNodes(n); nodesRef.current = n;
    setEdges(e); edgesRef.current = e;
    if (commit) commitSnapshot({ nodes: n, edges: e });
  }, [commitSnapshot]);
  const updateNode = useCallback((node: CanvasNode, commit: boolean) => {
    applyNodes(nodesRef.current.map((n) => (n.id === node.id ? node : n)), commit);
  }, [applyNodes]);

  const undo = useCallback(() => {
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push(clone(lastCommittedRef.current));
    lastCommittedRef.current = clone(prev);
    setNodes(prev.nodes); nodesRef.current = prev.nodes;
    setEdges(prev.edges); edgesRef.current = prev.edges;
    setSelectedIds(new Set()); setEditingId(null); setInspectorId(null); setHistoryTick((t) => t + 1);
    scheduleSync();
  }, [scheduleSync]);
  const redo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(clone(lastCommittedRef.current));
    lastCommittedRef.current = clone(next);
    setNodes(next.nodes); nodesRef.current = next.nodes;
    setEdges(next.edges); edgesRef.current = next.edges;
    setSelectedIds(new Set()); setEditingId(null); setInspectorId(null); setHistoryTick((t) => t + 1);
    scheduleSync();
  }, [scheduleSync]);

  const mergeMediaFromServer = useCallback(async () => {
    const pid = projectIdRef.current;
    if (!pid) return;
    try {
      const data = await api.getProject({ id: pid });
      const serverById = new Map(data.nodes.map((n) => [n.id, toCanvasNode(n)]));
      const merged = nodesRef.current.map((local) => {
        const server = serverById.get(local.id);
        if (!server) return local;
        return {
          ...local,
          imageUrl: server.imageUrl ?? local.imageUrl,
          videoUrl: server.videoUrl ?? local.videoUrl,
          audioUrl: server.audioUrl ?? local.audioUrl,
          posterUrl: server.posterUrl ?? local.posterUrl ?? null,
          data: {
            ...local.data,
            imageBlobKey: server.data.imageBlobKey ?? local.data.imageBlobKey,
            imageMime: server.data.imageMime ?? local.data.imageMime,
            videoBlobKey: server.data.videoBlobKey ?? local.data.videoBlobKey,
            videoMime: server.data.videoMime ?? local.data.videoMime,
            posterBlobKey: server.data.posterBlobKey ?? local.data.posterBlobKey,
            posterMime: server.data.posterMime ?? local.data.posterMime,
            audioBlobKey: server.data.audioBlobKey ?? local.data.audioBlobKey,
            audioMime: server.data.audioMime ?? local.data.audioMime,
            referenceMedia: server.data.referenceMedia ?? local.data.referenceMedia,
            status: server.data.status ?? local.data.status,
            genStatus: server.data.genStatus ?? local.data.genStatus,
          },
        };
      });
      setNodes(merged); nodesRef.current = merged;
      lastCommittedRef.current = { nodes: clone(merged), edges: clone(edgesRef.current) };
    } catch { /* next poll retries */ }
  }, []);

  useEffect(() => {
    if (!projectId) return;
    let needsMerge = false;
    for (const job of jobs) {
      const prev = prevJobsRef.current.get(job.id);
      if (prev && (prev === "running" || prev === "queued") && job.status === "done") {
        needsMerge = true;
        showToast(`${job.kind === "video" ? "视频" : job.kind === "voice" ? "配音" : "图片"}已生成，已放到节点上`);
      } else if (prev && (prev === "running" || prev === "queued") && job.status === "failed") {
        showToast(`生成失败：${job.error ?? "请在历史记录里重试"}`, true);
      }
      prevJobsRef.current.set(job.id, job.status);
    }
    if (needsMerge) void mergeMediaFromServer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, projectId]);

  const busyNodes = useMemo(() => {
    const map: Record<string, string> = { ...localBusy };
    for (const job of jobs) {
      if ((job.status === "running" || job.status === "queued") && job.nodeId) {
        map[job.nodeId] = job.kind === "video" ? "视频生成中…" : job.kind === "voice" ? "配音生成中…" : "图片生成中…";
      }
    }
    return map;
  }, [jobs, localBusy]);

  const setBusy = useCallback((nodeId: string, label: string | null) =>
    setLocalBusy((prev) => {
      const next = { ...prev };
      if (label) next[nodeId] = label; else delete next[nodeId];
      return next;
    }), []);

  // ------------------------------------------------------------ node helpers
  // Enter editing for a node: generation dock (and inline text) for most
  // types; note/group have no dock modes, so their detail panel opens.
  const openEditor = useCallback((node: CanvasNode) => {
    setSelectedIds(new Set([node.id]));
    setSelectedEdgeId(null);
    setEditingId(node.id);
    setInspectorId(node.type === "note" || node.type === "group" ? node.id : null);
  }, []);

  // Single click/tap selection from the canvas: never enters editing.
  // Selecting anything other than the node being edited exits editing.
  const handleSelect = useCallback((ids: Set<string>, edgeId: string | null) => {
    setSelectedIds(ids);
    setSelectedEdgeId(edgeId);
    setEditingId((cur) => (cur && ids.size === 1 && ids.has(cur) ? cur : null));
    setInspectorId((cur) => (cur && ids.size === 1 && ids.has(cur) ? cur : null));
  }, []);

  const addNodeAt = useCallback((type: NodeType, x: number, y: number, data: NodeData = {}, title?: string, connectFrom?: string) => {
    const meta = NODE_META[type];
    const maxOrder = nodesRef.current.filter((n) => n.type === "shot").reduce((m, n) => Math.max(m, n.data.order ?? 0), 0);
    const node: CanvasNode = {
      id: uid(), type, title: title ?? meta.defaultTitle, x, y,
      w: meta.defaultW, h: meta.defaultH,
      zIndex: type === "group" ? 0 : Math.max(1, ...nodesRef.current.map((n) => n.zIndex + 1)),
      data: type === "shot" ? { order: maxOrder + 1, durationSec: 5, status: "待生成", ...data } : data,
      imageUrl: null, videoUrl: null, audioUrl: null,
    };
    const nextEdges = connectFrom
      ? [...edgesRef.current, { id: uid(), fromId: connectFrom, toId: node.id, label: "" }]
      : edgesRef.current;
    applyBoth([...nodesRef.current, node], nextEdges, true);
    openEditor(node);
    return node;
  }, [applyBoth, openEditor]);

  const addNodeAtCenter = useCallback((type: NodeType) => {
    const center = canvasRef.current?.centerWorld() ?? { x: 200, y: 200 };
    const cascade = (addCascadeRef.current++ % 5) * 36;
    const meta = NODE_META[type];
    return addNodeAt(type, center.x - meta.defaultW / 2 + cascade, center.y - meta.defaultH / 2 + cascade);
  }, [addNodeAt]);

  const deleteNodes = useCallback((ids: Set<string>) => {
    if (ids.size === 0) return;
    applyBoth(
      nodesRef.current.filter((n) => !ids.has(n.id)),
      edgesRef.current.filter((e) => !ids.has(e.fromId) && !ids.has(e.toId)),
      true,
    );
    setSelectedIds(new Set());
    setInspectorId(null);
    setEditingId((cur) => (cur && ids.has(cur) ? null : cur));
    showToast(`已删除 ${ids.size} 个节点（可撤销）`);
  }, [applyBoth, showToast]);

  const duplicateNodes = useCallback((source: CanvasNode[]) => {
    if (source.length === 0) return;
    const idMap = new Map<string, string>();
    let orderCursor = nodesRef.current.filter((n) => n.type === "shot").reduce((m, n) => Math.max(m, n.data.order ?? 0), 0);
    const copies = source.map((n) => {
      const id = uid();
      idMap.set(n.id, id);
      return {
        ...clone(n), id, x: n.x + 44, y: n.y + 44,
        data: n.type === "shot" ? { ...clone(n.data), order: ++orderCursor } : clone(n.data),
      };
    });
    const sourceIds = new Set(source.map((n) => n.id));
    const copiedEdges = edgesRef.current
      .filter((e) => sourceIds.has(e.fromId) && sourceIds.has(e.toId))
      .map((e) => ({ id: uid(), fromId: idMap.get(e.fromId) ?? e.fromId, toId: idMap.get(e.toId) ?? e.toId, label: e.label }));
    applyBoth([...nodesRef.current, ...copies], [...edgesRef.current, ...copiedEdges], true);
    setSelectedIds(new Set(copies.map((c) => c.id)));
    setEditingId(null); setInspectorId(null);
    showToast(`已复制 ${copies.length} 个节点`);
  }, [applyBoth, showToast]);

  const upstreamOf = useCallback((node: CanvasNode) =>
    edgesRef.current.filter((e) => e.toId === node.id)
      .map((e) => nodesRef.current.find((n) => n.id === e.fromId))
      .filter((n): n is CanvasNode => Boolean(n)), []);

  // One canonical reference list per node. Internal labels （图片1、图片2、
  // 视频1、音频1… per kind) drive the generation payload; each reference
  // also carries its source module's canvas name, which is what the user
  // writes after @ and what the dock displays.
  const referencesFor = useCallback(
    (node: CanvasNode): GenerationReference[] => {
      const numbered = numberedNodeNames(nodesRef.current);
      return buildGenerationReferences(node, upstreamOf(node), nodesRef.current, assets)
        .map((ref) => ({
          ...ref,
          canvasName: ref.sourceNodeId ? numbered.get(ref.sourceNodeId) : undefined,
        }));
    },
    [upstreamOf, assets],
  );

  // Safety net before generating: make sure every @编号 in the node's
  // prompts is actually connected (e.g. the prompt arrived via duplicate,
  // import or a template rather than typing).
  const ensureMentionEdges = useCallback((node: CanvasNode) => {
    const synced = syncAutoReferenceEdges(nodesRef.current, edgesRef.current, [node.id]);
    if (synced !== edgesRef.current) {
      setEdges(synced); edgesRef.current = synced;
      commitSnapshot({ nodes: nodesRef.current, edges: synced });
    }
  }, [commitSnapshot]);

  // Translate the user's @画布编号 mentions to internal reference labels.
  // A composed prompt replayed from history already uses internal labels
  // (it carries the mapping block), so it is left as-is.
  const prepareGenerationPrompt = useCallback(
    (base: string, refs: GenerationReference[]) =>
      base.includes(REFERENCE_MAPPING_MARKER)
        ? prepareReferencePrompt(base, refs)
        : (() => {
            const translated = translateMentionsForGeneration(base, nodesRef.current, refs);
            const prepared = prepareReferencePrompt(translated.prompt, refs);
            return {
              prompt: prepared.prompt,
              unknownTokens: [...new Set([...translated.unknownTokens, ...prepared.unknownTokens])],
            };
          })(),
    [],
  );

  const composePrompt = useCallback((node: CanvasNode, base: string, refs?: GenerationReference[]) => {
    const references = refs ?? referencesFor(node);
    const prepared = prepareReferencePrompt(base, references);
    const parts = [prepared.prompt];
    if (references.length) {
      parts.push(
        [REFERENCE_MAPPING_MARKER, ...referenceMappingLines(references, prepared.prompt)].join("\n"),
      );
    }
    if (project?.stylePrompt && !prepared.prompt.includes(project.stylePrompt.slice(0, 24))) {
      parts.push(`风格：${project.stylePrompt}`);
    }
    const aspect = node.data.aspectRatio || project?.aspectRatio;
    if (aspect) parts.push(`画幅 ${aspect}`);
    return parts.filter(Boolean).join("\n");
  }, [project, referencesFor]);

  const imagePromptFor = (node: CanvasNode): string => {
    const d = node.data;
    switch (node.type) {
      case "shot": return d.visualPrompt?.trim() || d.description?.trim() || "";
      case "character": return d.prompt?.trim() || [d.appearance, d.outfit, "角色定妆照，半身，正面看镜头，干净背景"].filter(Boolean).join("，");
      case "scene": return d.prompt?.trim() || [d.location, d.timeOfDay, d.mood, "场景概念图，无人物"].filter(Boolean).join("，");
      case "prop": return d.prompt?.trim() || d.description?.trim() || "";
      default: return d.prompt?.trim() || d.content?.trim() || "";
    }
  };
  const videoPromptFor = (node: CanvasNode): string => {
    const d = node.data;
    if (node.type === "shot") {
      const base = d.videoPrompt?.trim() || d.visualPrompt?.trim() || d.description?.trim() || "";
      const extras = [
        d.shotType ? `景别：${d.shotType}` : "",
        d.camera ? `运镜：${d.camera}` : "",
        d.dialogue ? `对白：「${d.dialogue}」` : "",
        d.sound ? `声音：${d.sound}` : "",
      ].filter(Boolean);
      return [base, ...extras].filter(Boolean).join("\n");
    }
    return d.prompt?.trim() || d.caption?.trim() || d.description?.trim() || "";
  };

  // -------------------------------------------------------------- AI actions
  const generateImage = useCallback(async (node: CanvasNode, promptOverride?: string, opts?: { fromAssistant?: boolean }): Promise<boolean> => {
    if (!projectId) return false;
    const base = (promptOverride ?? imagePromptFor(node)).trim();
    if (!base) { showToast("先在底部输入提示词，再生成图片", true); if (!opts?.fromAssistant) openEditor(node); return false; }
    ensureMentionEdges(node);
    const refs = referencesFor(node);
    const prepared = prepareGenerationPrompt(base, refs);
    if (prepared.unknownTokens.length) {
      showToast(`提示词引用了画布上不存在的 ${prepared.unknownTokens.join("、")}，点 @ 可选素材`, true);
      if (!opts?.fromAssistant) openEditor(node);
      return false;
    }
    setBusy(node.id, "正在生成图片…");
    try {
      const result = await api.aiGenerateImage({
        projectId, nodeId: node.id,
        prompt: composePrompt(node, prepared.prompt, refs),
        orientation: orientationForAspect(node.data.aspectRatio || project?.aspectRatio || "16:9"),
        aspectRatio: node.data.aspectRatio || project?.aspectRatio || "16:9",
        resolution: resolutionOf(node.data),
      });
      if (result.ok && result.imageUrl) {
        const current = nodesRef.current.find((n) => n.id === node.id);
        if (current) updateNode({
          ...current, imageUrl: result.imageUrl,
          data: { ...current.data, imageBlobKey: result.imageBlobKey,
            status: current.type === "shot" && (!current.data.status || current.data.status === "待生成") ? "已出图" : current.data.status },
        }, true);
        showToast("图片已生成");
        return true;
      }
      showToast(`图片生成失败：${result.error ?? "请重试"}`, true);
      return false;
    } catch (err) {
      showToast(`图片生成失败：${err instanceof Error ? err.message : "请重试"}`, true);
      return false;
    } finally {
      setBusy(node.id, null);
      void queryClient.invalidateQueries({ queryKey: ["jobs", projectId] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, project, composePrompt, referencesFor, updateNode, showToast, setBusy, openEditor]);

  const generateVideo = useCallback(async (node: CanvasNode, promptOverride?: string, opts?: { fromAssistant?: boolean }): Promise<boolean> => {
    if (!projectId) return false;
    const base = (promptOverride ?? videoPromptFor(node)).trim();
    if (!base) { showToast("先在底部输入视频提示词，再生成视频", true); if (!opts?.fromAssistant) openEditor(node); return false; }
    ensureMentionEdges(node);
    const refs = referencesFor(node);
    if (refs.length > 24) {
      showToast(`参考素材有 ${refs.length} 个，超过 24 个上限，请减少连线或引用后再生成`, true);
      if (!opts?.fromAssistant) openEditor(node);
      return false;
    }
    const prepared = prepareGenerationPrompt(base, refs);
    if (prepared.unknownTokens.length) {
      showToast(`提示词引用了画布上不存在的 ${prepared.unknownTokens.join("、")}，点 @ 可选素材`, true);
      if (!opts?.fromAssistant) openEditor(node);
      return false;
    }
    try {
      const result = await api.aiGenerateVideo({
        projectId, nodeId: node.id,
        prompt: composePrompt(node, prepared.prompt, refs),
        durationSec: Math.min(15, Math.max(3, node.data.durationSec ?? 10)),
        aspectRatio: node.data.aspectRatio || project?.aspectRatio || "16:9",
        resolution: resolutionOf(node.data),
        references: refs.map((ref) => ({
          label: ref.label,
          kind: ref.kind,
          title: ref.title,
          sourceType: ref.sourceType,
          url: ref.url ?? "",
          prompt: ref.prompt.slice(0, 2000),
        })),
      });
      if (result.ok) {
        showToast(
          refs.length
            ? `视频已开始生成，参考：${refs.map((r) => (r.canvasName && r.sourceNodeId !== node.id ? r.canvasName : r.label)).join("、")}`
            : "视频已开始生成，完成后会自动出现在节点上",
        );
        return true;
      }
      showToast(`视频生成启动失败：${result.error ?? "请重试"}`, true);
      return false;
    } catch (err) {
      showToast(`视频生成启动失败：${err instanceof Error ? err.message : "请重试"}`, true);
      return false;
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["jobs", projectId] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, project, composePrompt, referencesFor, showToast, openEditor]);

  const generateVoice = useCallback(async (node: CanvasNode, textOverride?: string, opts?: { fromAssistant?: boolean }): Promise<boolean> => {
    if (!projectId) return false;
    const text = (textOverride ?? (node.type === "shot" ? node.data.dialogue : node.data.text) ?? "").trim();
    if (!text) { showToast(node.type === "shot" ? "先填写这个镜头的对白，再生成配音" : "先填写配音文本，再生成配音", true); if (!opts?.fromAssistant) openEditor(node); return false; }
    try {
      const result = await api.aiGenerateVoice({ projectId, nodeId: node.id, text, voiceDesc: node.data.voiceDesc ?? "" });
      if (result.ok) { showToast("配音已开始生成，完成后会自动出现在节点上"); return true; }
      showToast(`配音生成启动失败：${result.error ?? "请重试"}`, true);
      return false;
    } catch (err) {
      showToast(`配音生成启动失败：${err instanceof Error ? err.message : "请重试"}`, true);
      return false;
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["jobs", projectId] });
    }
  }, [projectId, showToast, openEditor]);

  const shotPrompts = useCallback(async (node: CanvasNode) => {
    if (!node.data.description?.trim() && !node.data.visualPrompt?.trim()) {
      showToast("先写画面描述，AI 才能生成提示词", true);
      openEditor(node); setInspectorId(node.id);
      return;
    }
    setBusy(node.id, "AI 正在写提示词…");
    try {
      const result = await api.aiShotPrompts({
        description: node.data.description?.trim() || node.data.visualPrompt?.trim() || node.title,
        shotType: node.data.shotType ?? "", camera: node.data.camera ?? "",
        durationSec: node.data.durationSec ?? 5, dialogue: node.data.dialogue ?? "",
        characterPrompts: (node.data.characterRefs ?? []).map((r) => `${r.name}：${r.prompt}`),
        scenePrompt: node.data.sceneRef?.prompt ?? "",
        stylePrompt: project?.stylePrompt ?? "", aspectRatio: project?.aspectRatio ?? "16:9",
      });
      const current = nodesRef.current.find((n) => n.id === node.id);
      if (current) updateNode({ ...current, data: { ...current.data, visualPrompt: result.visualPrompt, videoPrompt: result.videoPrompt, negativePrompt: result.negativePrompt } }, true);
      showToast("提示词已生成");
      openEditor(node);
    } catch (err) {
      showToast(`提示词生成失败：${err instanceof Error ? err.message : "请重试"}`, true);
    } finally { setBusy(node.id, null); }
  }, [project, updateNode, showToast, setBusy, openEditor]);

  const optimizePrompt = useCallback(async (node: CanvasNode, field: keyof NodeData, target: string) => {
    const text = String(node.data[field] ?? "").trim();
    if (!text) { showToast("先填写提示词，再用 AI 优化", true); return; }
    setBusy(node.id, "AI 优化提示词中…");
    try {
      const result = await api.aiOptimizePrompt({
        text,
        target: (["image", "video", "character", "scene", "general"].includes(target) ? target : "general") as "image" | "video" | "character" | "scene" | "general",
        stylePrompt: project?.stylePrompt ?? "",
      });
      const current = nodesRef.current.find((n) => n.id === node.id);
      if (current) updateNode({ ...current, data: { ...current.data, [field]: result.optimized, negativePrompt: current.data.negativePrompt || result.negativePrompt } }, true);
      showToast(`提示词已优化。${result.tips}`);
    } catch (err) {
      showToast(`优化失败：${err instanceof Error ? err.message : "请重试"}`, true);
    } finally { setBusy(node.id, null); }
  }, [project, updateNode, showToast, setBusy]);

  const extractAssets = useCallback(async (node: CanvasNode) => {
    if (!projectId) return;
    const text = (node.data.content ?? "").trim();
    if (text.length < 10) { showToast("剧本内容太短，先写点内容再提取", true); return; }
    setBusy(node.id, "AI 提取角色/场景中…");
    try {
      const result = await api.aiExtractAssets({ projectId, scriptText: text, x: node.x + node.w + 90, y: node.y });
      const fresh = result.nodes.map(toCanvasNode).filter((n) => !nodesRef.current.some((m) => m.id === n.id));
      if (fresh.length) applyNodes([...nodesRef.current, ...fresh], true);
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      showToast(`已提取 ${fresh.length} 个资产节点${result.assetsCreated ? `，${result.assetsCreated} 个已存入资产库` : ""}`);
    } catch (err) {
      showToast(`提取失败：${err instanceof Error ? err.message : "请重试"}`, true);
    } finally { setBusy(node.id, null); }
  }, [projectId, applyNodes, showToast, setBusy]);

  const saveNodeAsAsset = useCallback(async (node: CanvasNode) => {
    if (!["character", "scene", "prop"].includes(node.type)) { showToast("只有角色、场景、道具节点可以存入资产库", true); return; }
    const d = node.data;
    const description = node.type === "character"
      ? [d.appearance, d.outfit, d.personality].filter(Boolean).join("；")
      : node.type === "scene" ? [d.location, d.timeOfDay, d.mood].filter(Boolean).join("；")
      : (d.description ?? "");
    try {
      const { id } = await api.saveAsset({
        id: d.assetId, kind: node.type as "character" | "scene" | "prop", name: node.title,
        description, prompt: d.prompt ?? "", imageBlobKey: d.imageBlobKey ?? null,
        data: {
          appearance: d.appearance ?? "", outfit: d.outfit ?? "", personality: d.personality ?? "",
          location: d.location ?? "", timeOfDay: d.timeOfDay ?? "", mood: d.mood ?? "", voiceDesc: d.voiceDesc ?? "",
        },
      });
      if (!d.assetId) {
        const current = nodesRef.current.find((n) => n.id === node.id);
        if (current) updateNode({ ...current, data: { ...current.data, assetId: id } }, true);
      }
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      showToast(`「${node.title}」已存入资产库，可在其他项目复用`);
    } catch (err) {
      showToast(`存入资产库失败：${err instanceof Error ? err.message : "请重试"}`, true);
    }
  }, [updateNode, showToast]);

  // -------------------------------------------------------------- 视频尾帧
  // Extract the source video's last frame into an existing tail-frame image
  // node. No-op (returns false) while the source has no finished video —
  // the node stays "pending" and the watcher below fills it the moment a
  // video lands on the source, including after a reload.
  const fillTailFrame = useCallback(async (
    tailId: string,
    opts?: { force?: boolean },
  ): Promise<boolean> => {
    const pid = projectIdRef.current;
    if (!pid) return false;
    const tail = nodesRef.current.find((n) => n.id === tailId);
    const sourceId = tail?.data.tailFrameSourceId;
    if (!tail || !sourceId) return false;
    const source = nodesRef.current.find((n) => n.id === sourceId);
    if (!source) {
      if (tail.data.tailFrameState !== "failed") {
        updateNode({
          ...tail,
          data: { ...tail.data, tailFrameState: "failed", tailFrameError: "源视频节点已被删除" },
        }, true);
      }
      return false;
    }
    if (!source.videoUrl) return false;
    const sourceKey = source.data.videoBlobKey ?? source.videoUrl;
    if (tailFrameInFlightRef.current.has(tailId)) return false;
    if (!opts?.force && tailFrameAttemptRef.current.get(tailId) === sourceKey) return false;
    tailFrameAttemptRef.current.set(tailId, sourceKey);
    tailFrameInFlightRef.current.add(tailId);
    setBusy(tailId, "正在提取视频尾帧…");
    const numbered = numberedNodeNames(nodesRef.current);
    const tailName = numbered.get(tailId) ?? "图片";
    const sourceName = numbered.get(source.id) ?? tail.data.tailFrameSourceName ?? "视频";
    try {
      const blob = await extractVideoLastFrame(source.videoUrl);
      const file = new File([blob], `${sourceName}尾帧.jpg`, { type: "image/jpeg" });
      const { dataBase64, mimeType } = await fileToBase64(file);
      const currentTail = nodesRef.current.find((n) => n.id === tailId);
      if (!currentTail) return false;
      const { imageUrl: _i, videoUrl: _v, audioUrl: _a, posterUrl: _p, ...nodeInput } = currentTail;
      const result = await api.uploadMedia({
        projectId: pid, node: nodeInput, fileBase64: dataBase64,
        mimeType: mimeType || "image/jpeg", fileName: file.name,
      });
      if (!result.ok || !result.url || !result.blobKey) {
        throw new Error(result.error ?? "尾帧保存失败");
      }
      const latest = nodesRef.current.find((n) => n.id === tailId);
      if (!latest) return false;
      updateNode({
        ...latest,
        // Keep a user-renamed title; refresh the auto「视频N尾帧」title if
        // the source's numbered name moved since creation.
        title: latest.title === `${latest.data.tailFrameSourceName ?? ""}尾帧`
          ? `${sourceName}尾帧`
          : latest.title,
        imageUrl: result.url,
        data: {
          ...latest.data,
          imageBlobKey: result.blobKey,
          imageMime: "image/jpeg",
          referenceMedia: [
            ...(latest.data.referenceMedia ?? []).filter((m) => m.kind !== "image"),
            { kind: "image" as const, blobKey: result.blobKey, fileName: file.name },
          ],
          tailFrameState: "done",
          tailFrameError: "",
          tailFrameSourceName: sourceName,
          tailFrameSourceVideoBlobKey: source.data.videoBlobKey ?? null,
          tailFrameImageBlobKey: result.blobKey,
          caption: latest.data.caption || `${sourceName}的最后一帧，可 @引用作下一段视频首帧`,
        },
      }, true);
      showToast(`${sourceName}尾帧已提取到 ${tailName}，可 @${tailName} 引用作下一段首帧`);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "提取尾帧失败";
      const latest = nodesRef.current.find((n) => n.id === tailId);
      if (latest) {
        updateNode({
          ...latest,
          data: { ...latest.data, tailFrameState: "failed", tailFrameError: message },
        }, true);
      }
      showToast(`提取${sourceName}尾帧失败：${message}。可在 ${tailName} 节点上点「重新提取尾帧」`, true);
      return false;
    } finally {
      tailFrameInFlightRef.current.delete(tailId);
      setBusy(tailId, null);
    }
  }, [setBusy, showToast, updateNode]);

  // Spawn the downstream tail-frame image node, wired to its source with a
  // 「尾帧」edge. With a finished video it extracts immediately; without one
  // it is created as a pending node that auto-fills on generation.
  const createTailFrameNode = useCallback((sourceInput: CanvasNode, at?: { x: number; y: number }) => {
    const source = nodesRef.current.find((n) => n.id === sourceInput.id) ?? sourceInput;
    const meta = NODE_META.image;
    const sourceName = numberedNodeNames(nodesRef.current).get(source.id) ?? NODE_META[source.type].label;
    const existingCount = nodesRef.current.filter((n) => n.data.tailFrameSourceId === source.id).length;
    const node: CanvasNode = {
      id: uid(), type: "image", title: `${sourceName}尾帧`,
      x: at?.x ?? source.x + source.w + 90,
      y: at?.y ?? source.y + existingCount * (meta.defaultH + 28),
      w: meta.defaultW, h: meta.defaultH,
      zIndex: Math.max(1, ...nodesRef.current.map((n) => n.zIndex + 1)),
      data: {
        caption: `${sourceName}的最后一帧，可 @引用作下一段视频首帧`,
        aspectRatio: source.data.aspectRatio,
        tailFrameSourceId: source.id,
        tailFrameSourceName: sourceName,
        tailFrameState: "pending",
        tailFrameError: "",
        tailFrameSourceVideoBlobKey: null,
        tailFrameImageBlobKey: null,
      },
      imageUrl: null, videoUrl: null, audioUrl: null,
    };
    const tailName = numberedNodeNames([...nodesRef.current, node]).get(node.id) ?? "图片";
    applyBoth(
      [...nodesRef.current, node],
      [...edgesRef.current, { id: uid(), fromId: source.id, toId: node.id, label: "尾帧" }],
      true,
    );
    setSelectedIds(new Set([node.id]));
    setSelectedEdgeId(null);
    setEditingId(null);
    setInspectorId(null);
    if (source.videoUrl) {
      showToast(`正在提取${sourceName}尾帧到 ${tailName}…`);
      void fillTailFrame(node.id);
    } else {
      showToast(`已创建待提取尾帧节点 ${tailName}（${sourceName}尾帧）：${sourceName}生成完成后会自动提取最后一帧`);
    }
    return node;
  }, [applyBoth, fillTailFrame, showToast]);

  // Auto-fill pending tail frames when their source video appears (initial
  // generation, upload, or reload with a finished video), and refresh a
  // done tail frame when the source video is regenerated — unless the user
  // replaced the image themselves.
  useEffect(() => {
    if (!projectId) return;
    for (const node of nodes) {
      const sourceId = node.data.tailFrameSourceId;
      if (!sourceId) continue;
      const source = nodes.find((n) => n.id === sourceId);
      if (!source) {
        if (node.data.tailFrameState === "pending") void fillTailFrame(node.id);
        continue;
      }
      if (!source.videoUrl) continue;
      const sourceKey = source.data.videoBlobKey ?? null;
      const stale = Boolean(
        sourceKey
        && node.data.tailFrameSourceVideoBlobKey
        && node.data.tailFrameSourceVideoBlobKey !== sourceKey,
      );
      const state = node.data.tailFrameState;
      const needs = state === "pending"
        ? (!node.imageUrl || stale || !node.data.tailFrameSourceVideoBlobKey)
        : state === "done"
          ? (stale && node.data.imageBlobKey === node.data.tailFrameImageBlobKey)
          : state === "failed"
            ? stale
            : false;
      if (needs) void fillTailFrame(node.id);
    }
  }, [nodes, projectId, fillTailFrame]);

  const handleNodeAction = useCallback((action: NodeAction, node: CanvasNode) => {
    switch (action) {
      case "edit": openEditor(node); break;
      case "generateImage": void generateImage(node); break;
      case "generateVideo": void generateVideo(node); break;
      case "generateVoice": void generateVoice(node); break;
      case "extractTailFrame": {
        if (node.type === "image" && node.data.tailFrameSourceId) {
          const source = nodesRef.current.find((n) => n.id === node.data.tailFrameSourceId);
          if (!source) {
            showToast("源视频节点已被删除，无法提取尾帧", true);
          } else if (!source.videoUrl) {
            const sourceName = numberedNodeNames(nodesRef.current).get(source.id) ?? "源视频";
            showToast(`${sourceName}还没有成片，生成完成后会自动提取尾帧到这个节点`);
          } else {
            showToast("正在重新提取尾帧…");
            void fillTailFrame(node.id, { force: true });
          }
        } else {
          createTailFrameNode(node);
        }
        break;
      }
      case "breakdown":
        if (!node.data.content?.trim()) { showToast("剧本还是空的，先写内容或让 AI 写", true); openEditor(node); }
        else setBreakdownTarget(node);
        break;
      case "extractAssets": void extractAssets(node); break;
      case "shotPrompts": void shotPrompts(node); break;
      case "upload": uploadTargetRef.current = node; uploadInputRef.current?.click(); break;
      case "saveAsset": void saveNodeAsAsset(node); break;
      case "download": {
        const url = node.videoUrl ?? node.imageUrl ?? node.audioUrl;
        if (url) { const a = document.createElement("a"); a.href = url; a.download = node.title; a.target = "_blank"; a.click(); }
        break;
      }
      case "duplicate":
        duplicateNodes(selectedIds.has(node.id) && selectedIds.size > 1 ? nodesRef.current.filter((n) => selectedIds.has(n.id)) : [node]);
        break;
      case "delete":
        deleteNodes(selectedIds.has(node.id) && selectedIds.size > 1 ? new Set(selectedIds) : new Set([node.id]));
        break;
    }
  }, [generateImage, generateVideo, generateVoice, createTailFrameNode, fillTailFrame, extractAssets, shotPrompts, saveNodeAsAsset, duplicateNodes, deleteNodes, selectedIds, showToast, openEditor]);

  const handleUploadFile = async (file: File) => {
    const node = uploadTargetRef.current;
    if (!node || !projectId) return;
    if (file.size > 40 * 1024 * 1024) { showToast("文件超过 40MB，请压缩后再上传", true); return; }
    setBusy(node.id, "正在上传素材…");
    try {
      const { dataBase64, mimeType } = await fileToBase64(file);
      const { imageUrl: _i, videoUrl: _v, audioUrl: _a, posterUrl: _p, ...nodeInput } = node;
      const result = await api.uploadMedia({ projectId, node: nodeInput, fileBase64: dataBase64, mimeType: mimeType || file.type, fileName: file.name });
      if (!result.ok || !result.url || !result.blobKey) { showToast(result.error ?? "上传失败", true); return; }
      const current = nodesRef.current.find((n) => n.id === node.id);
      if (current) {
        const patch: Partial<CanvasNode> = result.kind === "image" ? { imageUrl: result.url } : result.kind === "video" ? { videoUrl: result.url, posterUrl: null } : { audioUrl: result.url };
        const kind = result.kind as "image" | "video" | "audio";
        const dataPatch: Partial<NodeData> = {
          ...(kind === "image"
            ? { imageBlobKey: result.blobKey, imageMime: mimeType }
            : kind === "video" ? { videoBlobKey: result.blobKey, videoMime: mimeType, posterBlobKey: null, posterMime: null }
            : { audioBlobKey: result.blobKey, audioMime: mimeType }),
          referenceMedia: [
            ...(current.data.referenceMedia ?? []).filter((m) => m.kind !== kind),
            { kind, blobKey: result.blobKey, fileName: file.name },
          ],
        };
        updateNode({ ...current, ...patch, data: { ...current.data, ...dataPatch } }, true);
      }
      showToast("素材已上传到节点");
    } catch (err) {
      showToast(`上传失败：${err instanceof Error ? err.message : "请重试"}`, true);
    } finally { setBusy(node.id, null); }
  };

  // A video that loaded without a poster (older generations, uploads):
  // the player captured a frame — store it as the node's poster so the
  // next open shows a picture immediately instead of a black box while
  // the video itself streams in. Silent on failure; never blocks playback.
  const posterInFlightRef = useRef(new Set<string>());
  const handleVideoPoster = useCallback((node: CanvasNode, blob: Blob) => {
    const pid = projectIdRef.current;
    const videoBlobKey = node.data.videoBlobKey;
    if (!pid || !videoBlobKey || node.data.posterBlobKey) return;
    const flightKey = `${node.id}:${videoBlobKey}`;
    if (posterInFlightRef.current.has(flightKey)) return;
    posterInFlightRef.current.add(flightKey);
    void (async () => {
      try {
        const { dataBase64, mimeType } = await fileToBase64(
          new File([blob], "poster.jpg", { type: blob.type || "image/jpeg" }),
        );
        const result = await api.attachPoster({
          projectId: pid, nodeId: node.id, videoBlobKey,
          fileBase64: dataBase64, mimeType: mimeType || "image/jpeg",
        });
        if (!result.ok) console.warn("attachPoster rejected", result);
        if (result.ok && result.url && result.blobKey) {
          const current = nodesRef.current.find((n) => n.id === node.id);
          if (current && current.data.videoBlobKey === videoBlobKey && !current.data.posterBlobKey) {
            const next = nodesRef.current.map((n) => n.id === node.id
              ? { ...n, posterUrl: result.url, data: { ...n.data, posterBlobKey: result.blobKey, posterMime: mimeType || "image/jpeg" } }
              : n);
            setNodes(next); nodesRef.current = next;
            scheduleSync();
          }
        }
      } catch (err) {
        console.warn("poster backfill failed", err);
      }
    })();
  }, [scheduleSync]);

  // -------------------------------------------------------------- project ops
  const openProject = (id: string) => {
    loadedProjectRef.current = null;
    setProjectId(id);
    saveProjectId(id);
  };
  const goHome = () => {
    setSelectedIds(new Set()); setSelectedEdgeId(null);
    setEditingId(null); setInspectorId(null); setPanel(null);
    setProjectId(null);
    clearSavedProjectId();
    loadedProjectRef.current = null;
    void queryClient.invalidateQueries({ queryKey: ["projects"] });
  };

  const createWithNodes = async (name: string, aspectRatio: string, stylePrompt: string, seedNodes: CanvasNode[], seedEdges: CanvasEdge[]) => {
    const { project: created } = await api.createProject({ name, description: "", aspectRatio, stylePrompt });
    if (seedNodes.length || seedEdges.length) {
      await api.syncCanvas({
        projectId: created.id,
        nodes: seedNodes.map(({ imageUrl: _i, videoUrl: _v, audioUrl: _a, posterUrl: _p, ...rest }) => rest),
        edges: seedEdges,
      });
    }
    void queryClient.invalidateQueries({ queryKey: ["projects"] });
    openProject(created.id);
    return created;
  };

  const createFromTemplate = async (template: Template) => {
    try {
      const { nodes: seedNodes, edges: seedEdges } = template.build();
      await createWithNodes(template.name === "空白画布" ? "未命名项目" : template.name, template.aspectRatio, template.stylePrompt, seedNodes, seedEdges);
    } catch (err) {
      showToast(`新建失败：${err instanceof Error ? err.message : "请重试"}`, true);
    }
  };

  const createFromIdea = async (idea: string, aspectRatio: string) => {
    const name = idea.trim().slice(0, 24) || "未命名项目";
    const script: CanvasNode = {
      id: uid(), type: "script", title: name, x: 80, y: 80, w: 400, h: 480, zIndex: 1,
      data: { content: idea.trim() }, imageUrl: null, videoUrl: null, audioUrl: null,
    };
    try {
      await createWithNodes(name, aspectRatio, "", [script], []);
      showToast("项目已创建，双击剧本节点可让 AI 扩写或拆分镜");
    } catch (err) {
      showToast(`新建失败：${err instanceof Error ? err.message : "请重试"}`, true);
    }
  };

  const importProjectFile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as {
        project?: { name?: string; aspectRatio?: string; stylePrompt?: string; description?: string };
        nodes?: CanvasNode[]; edges?: CanvasEdge[];
      };
      const importedNodes = (parsed.nodes ?? []).map((n) => toCanvasNode({ ...n, imageUrl: null, videoUrl: null, audioUrl: null }));
      const ids = new Set(importedNodes.map((n) => n.id));
      const importedEdges = (parsed.edges ?? []).filter((e) => ids.has(e.fromId) && ids.has(e.toId));
      await createWithNodes(parsed.project?.name ?? file.name.replace(/\.json$/i, ""), parsed.project?.aspectRatio ?? "16:9", parsed.project?.stylePrompt ?? "", importedNodes, importedEdges);
      showToast("项目已导入");
    } catch {
      showToast("导入失败：文件不是有效的画布项目 JSON", true);
    }
  };

  const exportProjectJson = () => {
    if (!project) return;
    downloadText(`${project.name}-画布项目.json`, JSON.stringify({
      project: { name: project.name, description: project.description, aspectRatio: project.aspectRatio, stylePrompt: project.stylePrompt },
      nodes: nodes.map(({ imageUrl: _i, videoUrl: _v, audioUrl: _a, posterUrl: _p, ...rest }) => rest),
      edges,
    }, null, 2), "application/json;charset=utf-8");
  };

  const insertAsset = (asset: Asset) => {
    const type = (["character", "scene", "prop"].includes(asset.kind) ? asset.kind : "character") as NodeType;
    const center = canvasRef.current?.centerWorld() ?? { x: 200, y: 200 };
    const meta = NODE_META[type];
    const node = addNodeAt(type, center.x - meta.defaultW / 2, center.y - meta.defaultH / 2, {
      assetId: asset.id, prompt: asset.prompt,
      appearance: String(asset.data.appearance ?? ""), outfit: String(asset.data.outfit ?? ""),
      personality: String(asset.data.personality ?? ""), location: String(asset.data.location ?? ""),
      timeOfDay: String(asset.data.timeOfDay ?? ""), mood: String(asset.data.mood ?? ""),
      description: asset.description, imageBlobKey: asset.imageBlobKey,
    }, asset.name);
    if (asset.imageUrl) updateNode({ ...node, imageUrl: asset.imageUrl }, true);
    setPanel(null);
    showToast(`已把「${asset.name}」放到画布上`);
  };

  const moveShot = (shotId: string, dir: -1 | 1) => {
    const list = sortedShots(nodesRef.current);
    const idx = list.findIndex((s) => s.id === shotId);
    const swap = list[idx + dir];
    const current = list[idx];
    if (!swap || !current) return;
    const orderA = current.data.order ?? idx + 1;
    const orderB = swap.data.order ?? idx + dir + 1;
    applyNodes(nodesRef.current.map((n) =>
      n.id === current.id ? { ...n, data: { ...n.data, order: orderB } }
      : n.id === swap.id ? { ...n, data: { ...n.data, order: orderA } } : n), true);
  };

  const jumpToNode = (node: CanvasNode) => {
    // Locating a node only selects and centers it; editing needs a double-click.
    setSelectedIds(new Set([node.id]));
    setSelectedEdgeId(null);
    setEditingId(null);
    setInspectorId(null);
    canvasRef.current?.focusNode(node.id);
  };

  const retryJob = (job: Job) => {
    const node = job.nodeId ? nodesRef.current.find((n) => n.id === job.nodeId) : null;
    if (!node) { showToast("对应节点已不在画布上，无法重试", true); return; }
    if (job.kind === "video") void generateVideo(node, job.prompt);
    else if (job.kind === "voice") void generateVoice(node, job.prompt);
    else void generateImage(node, job.prompt);
  };

  // ------------------------------------------------- bottom AI assistant
  // One instruction -> server plan -> executed here step by step, with the
  // log rendered in the bottom dock. Structural edits (create/update/
  // connect) apply through the same applyBoth path as manual edits, so
  // @自动连线、编号命名、撤销与保存全部一致；generation reuses the same
  // generate* functions as the node dock.
  const runAssistantCommand = useCallback(async (instructionRaw: string) => {
    const instruction = instructionRaw.trim();
    if (!instruction || !projectId || assistantBusy) return;
    const assistantId = uid();
    let steps: AssistantStep[] = [];
    const updateAssistant = (patch: Partial<AssistantMessage>) =>
      setAssistantMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, ...patch, steps: [...steps] } : m)));
    const addStep = (label: string) => {
      const step: AssistantStep = { id: uid(), label, status: "running" };
      steps = [...steps, step];
      updateAssistant({});
      return step.id;
    };
    const finishStep = (id: string, status: "done" | "error", label?: string, nodeId?: string) => {
      steps = steps.map((s) => (s.id === id ? { ...s, status, label: label ?? s.label, nodeId: nodeId ?? s.nodeId } : s));
      updateAssistant({});
    };

    setAssistantMessages((prev) => [
      ...prev,
      { id: uid(), role: "user", text: instruction },
      { id: assistantId, role: "assistant", text: "正在理解指令…" },
    ]);
    setAssistantBusy(true);
    try {
      // Deterministic guard: an @编号 that names no canvas module is a
      // question back to the user, never a guess.
      const numberedAtStart = numberedNodeNames(nodesRef.current);
      const knownNames = new Set(numberedAtStart.values());
      const unknownMentions = mentionLabelsIn(instruction).filter((l) => !knownNames.has(l));
      if (unknownMentions.length) {
        const available = [...knownNames].slice(0, 14).join("、");
        updateAssistant({
          text: `画布上没有 ${unknownMentions.map((l) => `@${l}`).join("、")}。${available ? `现在可引用的是：${available}。` : "画布还是空的。"}你指的是哪个？点 @ 可以直接选。`,
        });
        return;
      }

      const snippet = (n: CanvasNode) => {
        const d = n.data;
        const text = d.content || d.prompt || d.visualPrompt || d.videoPrompt || d.description || d.text || "";
        return text.replace(/\s+/g, " ").slice(0, 160);
      };
      const nodeLines = nodesRef.current.slice(0, 100).map((n) => {
        const media = [n.imageUrl ? "有图片" : "", n.videoUrl ? "有视频" : "", n.audioUrl ? "有音频" : ""].filter(Boolean).join("/");
        const s = snippet(n);
        return `@${numberedAtStart.get(n.id) ?? n.title} [${NODE_META[n.type].label}] 「${n.title}」${media ? ` ${media}` : ""}${s ? `：${s}` : ""}`;
      });
      const edgeLines = edgesRef.current.slice(0, 80).map((e) =>
        `${numberedAtStart.get(e.fromId) ?? "?"} -> ${numberedAtStart.get(e.toId) ?? "?"}${e.label ? `（${e.label}）` : ""}`);
      const contextSummary = [
        nodeLines.length ? nodeLines.join("\n") : "（空画布）",
        edgeLines.length ? `连线：\n${edgeLines.join("\n")}` : "",
        assets.length ? `资产库：${assets.slice(0, 30).map((a) => `${a.kind === "character" ? "角色" : a.kind === "scene" ? "场景" : "道具"}「${a.name}」`).join("、")}` : "",
      ].filter(Boolean).join("\n").slice(0, 19000);

      const plan = await api.aiDirectorPlan({
        projectId,
        instruction,
        contextSummary,
        history: assistantMessages.slice(-8).map((m) => ({ role: m.role, text: m.text.slice(0, 2000) })),
      });

      if (plan.status === "clarify") {
        updateAssistant({ text: plan.question.trim() || plan.reply.trim() || "能再具体一点吗？你想做成什么题材、什么画面？" });
        return;
      }
      updateAssistant({ text: plan.reply.trim() || "好的，开始执行。" });
      if (!plan.actions.length) return;

      // Ref resolution: numbered names and titles from the canvas as it
      // was when the instruction arrived (numbering shifts as nodes are
      // added), plus tempIds for nodes this plan creates.
      const refToId = new Map<string, string>();
      for (const n of nodesRef.current) {
        const name = numberedAtStart.get(n.id);
        if (name) refToId.set(name, n.id);
        if (n.title.trim() && !refToId.has(n.title.trim())) refToId.set(n.title.trim(), n.id);
      }
      const resolveRef = (ref: string): CanvasNode | null => {
        const key = ref.trim().replace(/^@/, "");
        if (!key) return null;
        const id = refToId.get(key);
        if (id) return nodesRef.current.find((n) => n.id === id) ?? null;
        return nodesRef.current.find((n) => n.title.trim() === key) ?? null;
      };
      const nameNow = (node: CanvasNode) => {
        const numbered = numberedNodeNames(nodesRef.current).get(node.id) ?? NODE_META[node.type].label;
        const display = displayNodeName(node, numbered);
        return display === numbered ? numbered : `${numbered}「${display}」`;
      };

      // Placement: a tidy grid around the current view centre, nudged
      // until it stops overlapping what's already there.
      const createCount = plan.actions.filter((a) => a.kind === "create_node" || a.kind === "write_script").length;
      const cols = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(Math.max(1, createCount)))));
      const center = canvasRef.current?.centerWorld() ?? { x: 400, y: 300 };
      let placeIndex = 0;
      const placeNode = (w: number, h: number) => {
        const col = placeIndex % cols;
        const row = Math.floor(placeIndex / cols);
        placeIndex++;
        let x = center.x - (cols * 420) / 2 + col * 420;
        let y = center.y - 240 + row * 480;
        const overlaps = (px: number, py: number) => nodesRef.current.some((n) =>
          n.type !== "group" && px < n.x + n.w + 24 && px + w + 24 > n.x && py < n.y + n.h + 24 && py + h + 24 > n.y);
        for (let tries = 0; tries < 24 && overlaps(x, y); tries++) {
          y += 480;
          if (tries === 11) { x += 440; y = center.y - 240 + row * 480; }
        }
        return { x, y };
      };

      const dataPatchFrom = (a: DirectorAction): Partial<NodeData> => {
        const patch: Partial<NodeData> = {};
        const strFields = [
          "content", "description", "prompt", "visualPrompt", "videoPrompt",
          "dialogue", "sound", "shotType", "camera", "appearance", "outfit",
          "personality", "location", "timeOfDay", "mood", "text", "voiceDesc",
        ] as const;
        for (const f of strFields) if (a[f].trim()) patch[f] = a[f];
        if (a.durationSec > 0) patch.durationSec = Math.min(30, Math.max(1, Math.round(a.durationSec)));
        if (a.aspectRatio.trim()) patch.aspectRatio = a.aspectRatio.trim();
        if (a.resolution) patch.resolution = a.resolution;
        return patch;
      };

      let touchedIds = new Set<string>();
      let structuralDirty = false;
      const flushStructural = () => {
        if (!structuralDirty) return;
        structuralDirty = false;
        const syncedEdges = syncAutoReferenceEdges(nodesRef.current, edgesRef.current, touchedIds);
        touchedIds = new Set();
        applyBoth(nodesRef.current, syncedEdges, true);
      };

      const createdIds: string[] = [];
      let generateCount = 0;
      let failed = 0;

      for (const action of plan.actions) {
        try {
          if (action.kind === "create_node") {
            const type = (NODE_TYPES as string[]).includes(action.type) ? (action.type as NodeType) : null;
            if (!type) throw new Error(`不认识的节点类型「${action.type || "空"}」`);
            const meta = NODE_META[type];
            const stepId = addStep(`新建${meta.label}节点${action.title ? `「${action.title}」` : ""}…`);
            const pos = placeNode(meta.defaultW, meta.defaultH);
            const maxOrder = nodesRef.current.filter((n) => n.type === "shot")
              .reduce((m, n) => Math.max(m, n.data.order ?? 0), 0);
            const node: CanvasNode = {
              id: uid(), type,
              title: action.title.trim() || meta.defaultTitle,
              x: pos.x, y: pos.y, w: meta.defaultW, h: meta.defaultH,
              zIndex: type === "group" ? 0 : Math.max(1, ...nodesRef.current.map((n) => n.zIndex + 1)),
              data: {
                ...(type === "shot" ? { order: maxOrder + 1, durationSec: 5, status: "待生成" } : {}),
                ...(type === "video" ? { durationSec: 10 } : {}),
                ...dataPatchFrom(action),
              },
              imageUrl: null, videoUrl: null, audioUrl: null,
            };
            applyBoth([...nodesRef.current, node], edgesRef.current, false);
            structuralDirty = true;
            touchedIds.add(node.id);
            if (action.tempId) refToId.set(action.tempId, node.id);
            createdIds.push(node.id);
            finishStep(stepId, "done", `已新建 ${nameNow(node)}`, node.id);
          } else if (action.kind === "update_node") {
            const target = resolveRef(action.targetRef);
            if (!target) throw new Error(`找不到要修改的节点「${action.targetRef}」`);
            const stepId = addStep(`修改 ${nameNow(target)}…`);
            const updated: CanvasNode = {
              ...target,
              title: action.title.trim() || target.title,
              data: { ...target.data, ...dataPatchFrom(action) },
            };
            applyBoth(nodesRef.current.map((n) => (n.id === target.id ? updated : n)), edgesRef.current, false);
            structuralDirty = true;
            touchedIds.add(target.id);
            finishStep(stepId, "done", `已修改 ${nameNow(updated)}${action.title.trim() ? `，改名为「${updated.title}」` : ""}`, target.id);
          } else if (action.kind === "connect") {
            const from = resolveRef(action.fromRef);
            const to = resolveRef(action.toRef);
            if (!from || !to) throw new Error(`连线找不到节点：${action.fromRef} -> ${action.toRef}`);
            if (from.id === to.id) throw new Error("不能把节点连到自己");
            const stepId = addStep(`连线 ${nameNow(from)} → ${nameNow(to)}…`);
            if (edgesRef.current.some((e) => e.fromId === from.id && e.toId === to.id)) {
              finishStep(stepId, "done", `${nameNow(from)} → ${nameNow(to)} 原本就连着`, to.id);
            } else {
              applyBoth(nodesRef.current, [...edgesRef.current,
                { id: uid(), fromId: from.id, toId: to.id, label: action.label.trim() }], false);
              structuralDirty = true;
              finishStep(stepId, "done", `已连线 ${nameNow(from)} → ${nameNow(to)}${action.label.trim() ? `（${action.label.trim()}）` : ""}`, to.id);
            }
          } else if (action.kind === "write_script") {
            flushStructural();
            const stepId = addStep("AI 正在写剧本…");
            const pos = placeNode(380, 460);
            const result = await api.aiWriteScript({
              projectId,
              idea: action.content.trim() || instruction,
              genre: "", tone: "", durationLabel: "1-3 分钟短片",
              x: pos.x, y: pos.y,
            });
            const node = toCanvasNode(result.node);
            if (!nodesRef.current.some((n) => n.id === node.id)) {
              applyBoth([...nodesRef.current, node], edgesRef.current, true);
            }
            if (action.tempId) refToId.set(action.tempId, node.id);
            createdIds.push(node.id);
            finishStep(stepId, "done", `剧本已写好：${nameNow(node)}`, node.id);
          } else if (action.kind === "breakdown_script") {
            flushStructural();
            const target = resolveRef(action.targetRef);
            if (!target) throw new Error(`找不到要拆的剧本「${action.targetRef}」`);
            if (!(target.data.content ?? "").trim()) throw new Error(`${nameNow(target)} 还是空的，没法拆分镜`);
            const stepId = addStep(`AI 拆分镜：${nameNow(target)}…`);
            setBusy(target.id, "AI 拆分镜中…");
            try {
              const result = await api.aiBreakdown({
                projectId, scriptNodeId: target.id,
                scriptText: target.data.content ?? "",
                shotCount: action.shotCount > 0 ? action.shotCount : 8,
                saveAssets: true,
                x: target.x + target.w + 120, y: target.y,
              });
              const fresh = result.nodes.map(toCanvasNode).filter((n) => !nodesRef.current.some((m) => m.id === n.id));
              const freshEdges = result.edges.filter((e) => !edgesRef.current.some((m) => m.id === e.id));
              applyBoth([...nodesRef.current, ...fresh], [...edgesRef.current, ...freshEdges], true);
              createdIds.push(...fresh.map((n) => n.id));
              void queryClient.invalidateQueries({ queryKey: ["assets"] });
              finishStep(stepId, "done", result.summary || `已拆出 ${fresh.length} 个节点`, fresh[0]?.id);
            } finally { setBusy(target.id, null); }
          } else if (action.kind === "extract_assets") {
            flushStructural();
            const target = resolveRef(action.targetRef);
            if (!target) throw new Error(`找不到剧本「${action.targetRef}」`);
            if ((target.data.content ?? "").trim().length < 10) throw new Error(`${nameNow(target)} 内容太短，提取不了资产`);
            const stepId = addStep(`提取角色/场景/道具：${nameNow(target)}…`);
            const result = await api.aiExtractAssets({
              projectId, scriptText: target.data.content ?? "",
              x: target.x + target.w + 90, y: target.y,
            });
            const fresh = result.nodes.map(toCanvasNode).filter((n) => !nodesRef.current.some((m) => m.id === n.id));
            if (fresh.length) applyBoth([...nodesRef.current, ...fresh], edgesRef.current, true);
            createdIds.push(...fresh.map((n) => n.id));
            void queryClient.invalidateQueries({ queryKey: ["assets"] });
            finishStep(stepId, "done", `已提取 ${fresh.length} 个资产节点${result.assetsCreated ? `，${result.assetsCreated} 个存入资产库` : ""}`, fresh[0]?.id);
          } else if (action.kind === "generate") {
            flushStructural();
            const kind = action.generateKind;
            if (!kind) throw new Error("生成动作没说清是图片、视频还是配音");
            if (generateCount >= 6) throw new Error("一次指令最多触发 6 次生成，其余请再发一条指令");
            let target = resolveRef(action.targetRef);
            if (!target) throw new Error(`找不到要生成的节点「${action.targetRef}」`);
            generateCount++;
            const kindLabel = kind === "image" ? "图片" : kind === "video" ? "视频" : "配音";
            const stepId = addStep(`生成${kindLabel}：${nameNow(target)}…`);
            if (action.prompt.trim()) {
              const field: keyof NodeData = kind === "voice"
                ? (target.type === "shot" ? "dialogue" : "text")
                : target.type === "shot"
                  ? (kind === "video" ? "videoPrompt" : "visualPrompt")
                  : "prompt";
              target = { ...target, data: { ...target.data, [field]: action.prompt.trim() } };
              updateNode(target, true);
            }
            const ok = kind === "image"
              ? await generateImage(target, action.prompt.trim() || undefined, { fromAssistant: true })
              : kind === "video"
                ? await generateVideo(target, action.prompt.trim() || undefined, { fromAssistant: true })
                : await generateVoice(target, action.prompt.trim() || undefined, { fromAssistant: true });
            if (!ok) throw new Error(`${kindLabel}生成没成功，原因见上方提示；双击 ${nameNow(target)} 可检查提示词后重试`);
            finishStep(stepId, "done",
              kind === "image" ? `${nameNow(target)} 图片已生成` : `${nameNow(target)} ${kindLabel}已开始生成，完成后自动出现在节点上`,
              target.id);
          }
        } catch (err) {
          failed++;
          const message = err instanceof Error ? err.message : "执行失败";
          const running = [...steps].reverse().find((s) => s.status === "running");
          if (running) finishStep(running.id, "error", `${running.label.replace(/…$/, "")}失败：${message}`);
          else {
            const stepId = addStep(message);
            finishStep(stepId, "error", message);
          }
        }
      }
      flushStructural();

      const doneCount = steps.filter((s) => s.status === "done").length;
      updateAssistant({
        text: `${plan.reply.trim() || "执行完毕。"}${steps.length ? `\n完成 ${doneCount}/${steps.length} 步${failed ? `，${failed} 步失败（见下方）` : ""}。` : ""}`,
        error: failed > 0 && doneCount === 0,
      });
      if (createdIds.length === 1 && createdIds[0]) {
        const id = createdIds[0];
        setTimeout(() => canvasRef.current?.focusNode(id), 60);
      } else if (createdIds.length > 1) {
        setTimeout(() => canvasRef.current?.fitAll(), 60);
      }
    } catch (err) {
      updateAssistant({
        text: `助手没能执行：${err instanceof Error ? err.message : "网络错误"}。指令还在，可以再发一次。`,
        error: true,
      });
    } finally {
      setAssistantBusy(false);
    }
  }, [projectId, assistantBusy, assistantMessages, assets, applyBoth, updateNode, generateImage, generateVideo, generateVoice, setBusy]);

  // keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearchOpen(true); return; }
      if (typing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        duplicateNodes(nodesRef.current.filter((n) => selectedIds.has(n.id)));
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
        const sel = nodesRef.current.filter((n) => selectedIds.has(n.id));
        if (sel.length) clipboardRef.current = { nodes: clone(sel), edges: clone(edgesRef.current.filter((ed) => selectedIds.has(ed.fromId) && selectedIds.has(ed.toId))) };
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") {
        if (clipboardRef.current) duplicateNodes(clipboardRef.current.nodes);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelectedIds(new Set(nodesRef.current.map((n) => n.id)));
        setEditingId(null); setInspectorId(null);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedEdgeId) { applyEdges(edgesRef.current.filter((ed) => ed.id !== selectedEdgeId), true); setSelectedEdgeId(null); }
        else if (selectedIds.size) deleteNodes(new Set(selectedIds));
      } else if ((e.key === "Enter" || e.key === "F2") && selectedIds.size === 1) {
        const node = nodesRef.current.find((n) => selectedIds.has(n.id));
        if (node) { e.preventDefault(); openEditor(node); }
      } else if (e.key === "Escape") {
        setSelectedIds(new Set()); setSelectedEdgeId(null); setPanel(null); setInspectorId(null); setEditingId(null); setAddMenuOpen(false); setDockOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, duplicateNodes, deleteNodes, applyEdges, selectedIds, selectedEdgeId, openEditor]);

  // Everything the @ picker can reference: every canvas module except the
  // one being edited (and grouping frames), media first.
  const mentionables: Mentionable[] = useMemo(() => {
    const typeOrder: NodeType[] = ["image", "video", "audio", "character", "scene", "prop", "shot", "script", "prompt", "note", "group"];
    return nodes
      .filter((n) => n.type !== "group" && n.id !== editingId)
      .map((n) => ({
        nodeId: n.id,
        numberedName: numberedNames.get(n.id) ?? NODE_META[n.type].label,
        title: nameOf(n),
        type: n.type,
        imageUrl: n.imageUrl,
        videoUrl: n.videoUrl,
        audioUrl: n.audioUrl,
        connected: editingId
          ? edges.some((e) => e.fromId === n.id && e.toId === editingId)
          : false,
      }))
      .sort((a, b) => typeOrder.indexOf(a.type) - typeOrder.indexOf(b.type));
  }, [nodes, edges, editingId, numberedNames, nameOf]);

  const characterOptions: RefSnapshot[] = useMemo(() => [
    ...assets.filter((a) => a.kind === "character").map((a) => ({ id: a.id, name: a.name, prompt: a.prompt })),
    ...nodes.filter((n) => n.type === "character" && !n.data.assetId).map((n) => ({ id: n.id, name: n.title, prompt: n.data.prompt ?? "" })),
  ], [assets, nodes]);
  const sceneOptions: RefSnapshot[] = useMemo(() => [
    ...assets.filter((a) => a.kind === "scene").map((a) => ({ id: a.id, name: a.name, prompt: a.prompt })),
    ...nodes.filter((n) => n.type === "scene" && !n.data.assetId).map((n) => ({ id: n.id, name: n.title, prompt: n.data.prompt ?? "" })),
  ], [assets, nodes]);

  // ------------------------------------------------------------------- render
  if (!projectId) {
    return (
      <>
        <Home
          projects={projectsQuery.data?.projects ?? []}
          loading={projectsQuery.isLoading}
          onOpen={openProject}
          onTemplate={(t) => void createFromTemplate(t)}
          onIdea={(idea, aspect) => void createFromIdea(idea, aspect)}
          onImport={() => importInputRef.current?.click()}
          onDuplicate={async (id) => {
            try {
              await api.duplicateProject({ id });
              void queryClient.invalidateQueries({ queryKey: ["projects"] });
              showToast("项目已复制");
            } catch (err) { showToast(`复制失败：${err instanceof Error ? err.message : "请重试"}`, true); }
          }}
          onDelete={(p) => setConfirm({
            title: `删除「${p.name}」？`,
            body: "项目里的全部节点、连线和生成记录都会被删除，无法恢复。",
            confirmLabel: "删除项目",
            onConfirm: async () => {
              try {
                await api.deleteProject({ id: p.id });
                void queryClient.invalidateQueries({ queryKey: ["projects"] });
                showToast("项目已删除");
              } catch (err) { showToast(`删除失败：${err instanceof Error ? err.message : "请重试"}`, true); }
            },
          })}
        />
        <input ref={importInputRef} type="file" accept="application/json,.json" className="hidden" aria-label="导入项目文件"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void importProjectFile(f); e.target.value = ""; }} />
        {confirm ? <ConfirmDialog {...confirm} onClose={() => setConfirm(null)} /> : null}
        {toast ? <Toast toast={toast} /> : null}
      </>
    );
  }

  return (
    <div className="fixed inset-0 overflow-hidden bg-[var(--bg)]">
      <Canvas
        ref={canvasRef}
        nodes={nodes}
        edges={edges}
        selectedIds={selectedIds}
        selectedEdgeId={selectedEdgeId}
        editingId={editingId}
        busy={busyNodes}
        onSelect={handleSelect}
        onNodesChange={applyNodes}
        onEdgesChange={applyEdges}
        onNodeAction={handleNodeAction}
        onAddNodeAt={(type, x, y, connectFrom) => addNodeAt(type, x, y, {}, undefined, connectFrom)}
        onAddTailFrame={(sourceId, x, y) => {
          const source = nodesRef.current.find((n) => n.id === sourceId);
          if (source) createTailFrameNode(source, { x, y });
        }}
        onEditNode={openEditor}
        onVideoPoster={handleVideoPoster}
        onBackgroundTap={() => setDockOpen(false)}
        dockExpanded={Boolean(editingNode || selectedNode || selectedIds.size > 1 || dockOpen)}
      />

      {/* top bar */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start gap-2 p-3 pt-safe">
        <div className="glass pointer-events-auto flex min-w-0 items-center gap-1 rounded-full py-1 pl-1 pr-3 shadow-[var(--shadow-pop)]">
          <button type="button" aria-label="返回项目首页" onClick={goHome}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-[var(--surface-3)]">
            <ArrowLeft className="h-4.5 w-4.5" aria-hidden />
          </button>
          <input {...FIELDS.updateProject.name} aria-label="项目名称" value={project?.name ?? ""}
            className="w-20 min-w-0 bg-transparent text-sm font-medium outline-none sm:w-44"
            onChange={(e) => {
              if (project) queryClient.setQueryData(["project", projectId], (old: typeof detailQuery.data) =>
                old ? { ...old, project: { ...old.project, name: e.target.value } } : old);
            }}
            onBlur={async (e) => {
              const name = e.target.value.trim();
              if (!name || !project || name === project.name) return;
              try { await api.updateProject({ id: project.id, name }); void queryClient.invalidateQueries({ queryKey: ["projects"] }); }
              catch { showToast("项目改名失败", true); }
            }} />
          <span className="hidden shrink-0 text-xs text-[var(--faint)] sm:inline">
            {saveState === "saved" ? "已保存" : saveState === "saving" ? "保存中…" : saveState === "error" ? "保存失败" : "未保存"}
          </span>
          {project ? <span className="chip !hidden shrink-0 sm:!inline-flex">{project.aspectRatio}</span> : null}
        </div>

        <div className="flex-1" />

        <div className="glass pointer-events-auto flex items-center gap-0.5 rounded-full p-1 shadow-[var(--shadow-pop)]">
          <TopButton label="撤销" disabled={undoRef.current.length === 0} onClick={undo}><Undo2 className="h-4 w-4" aria-hidden /></TopButton>
          <TopButton label="重做" disabled={redoRef.current.length === 0} onClick={redo}><Redo2 className="h-4 w-4" aria-hidden /></TopButton>
          <span className="hidden sm:contents"><TopButton label="搜索节点" onClick={() => setSearchOpen(true)}><Search className="h-4 w-4" aria-hidden /></TopButton></span>
          <button type="button" onClick={() => setAiWriteOpen(true)}
            className="flex h-9 items-center gap-1.5 rounded-full bg-white px-3.5 text-sm font-medium text-black hover:bg-white/85">
            <Sparkles className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">AI 写剧本</span>
          </button>
          <div className="relative">
            <TopButton label="导出" onClick={() => setExportOpen((v) => !v)}><Download className="h-4 w-4" aria-hidden /></TopButton>
            {exportOpen ? (
              <div className="glass rise absolute right-0 top-11 w-52 rounded-2xl p-1.5 shadow-[var(--shadow-pop)]">
                <MenuItem label="导出项目 JSON" onClick={() => { exportProjectJson(); setExportOpen(false); }} />
                <MenuItem label="导出提示词包" onClick={() => { if (project) downloadText(`${project.name}-提示词包.md`, buildPromptPack(project, nodes, edges, assets)); setExportOpen(false); }} />
                <MenuItem label="导出镜头表 CSV" onClick={() => {
                  const rows = [["镜头", "标题", "景别", "运镜", "时长秒", "画面描述", "对白", "状态"],
                    ...shots.map((s, i) => [String(i + 1), s.title, s.data.shotType ?? "", s.data.camera ?? "", String(s.data.durationSec ?? ""), s.data.description ?? "", s.data.dialogue ?? "", s.data.status ?? ""])];
                  downloadText(`${project?.name ?? "项目"}-镜头表.csv`, rows.map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(",")).join("\n"), "text/csv;charset=utf-8");
                  setExportOpen(false);
                }} />
                <MenuItem label="导入项目 JSON" onClick={() => { importInputRef.current?.click(); setExportOpen(false); }} />
              </div>
            ) : null}
          </div>
          <TopButton label="项目设置" onClick={() => setSettingsOpen(true)}><Settings className="h-4 w-4" aria-hidden /></TopButton>
        </div>
      </header>

      {/* left tool rail */}
      <nav aria-label="画布工具" className="absolute left-3 top-1/2 z-30 -translate-y-1/2">
        <div className="glass relative flex flex-col items-center gap-0.5 rounded-full p-1.5 shadow-[var(--shadow-pop)]">
          <button type="button" aria-label="添加节点" aria-expanded={addMenuOpen}
            onClick={() => setAddMenuOpen((v) => !v)}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-black hover:bg-white/85">
            <Plus className="h-5 w-5" aria-hidden />
          </button>
          <RailButton label="资产库" active={panel === "assets"} onClick={() => setPanel(panel === "assets" ? null : "assets")}>
            <Library className="h-4.5 w-4.5" aria-hidden />
          </RailButton>
          <RailButton label={`镜头表${shots.length ? `（${shots.length}）` : ""}`} active={panel === "shots"} onClick={() => setPanel(panel === "shots" ? null : "shots")}>
            <Clapperboard className="h-4.5 w-4.5" aria-hidden />
          </RailButton>
          <RailButton label="提示词包" active={panel === "prompts"} onClick={() => setPanel(panel === "prompts" ? null : "prompts")}>
            <FileText className="h-4.5 w-4.5" aria-hidden />
          </RailButton>
          <div className="relative">
            <RailButton label="生成历史" active={panel === "jobs"} onClick={() => setPanel(panel === "jobs" ? null : "jobs")}>
              <History className="h-4.5 w-4.5" aria-hidden />
            </RailButton>
            {runningJobs > 0 ? (
              <span className="gen-pulse absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[10px] text-white">{runningJobs}</span>
            ) : null}
          </div>
          <RailButton label="创作助手" active={panel === "assistant"} onClick={() => setPanel(panel === "assistant" ? null : "assistant")}>
            <Bot className="h-4.5 w-4.5" aria-hidden />
          </RailButton>

          {addMenuOpen ? (
            <div className="glass rise absolute left-14 top-0 w-60 rounded-2xl p-1.5 shadow-[var(--shadow-pop)]">
              <p className="px-2.5 pb-1 pt-2 text-xs text-[var(--faint)]">添加节点</p>
              <div className="max-h-[70vh] overflow-y-auto">
                {NODE_TYPES.map((type) => (
                  <button key={type} type="button"
                    onClick={() => { addNodeAtCenter(type); setAddMenuOpen(false); }}
                    className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--surface-3)]">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: `${NODE_META[type].color}22`, color: NODE_META[type].color }}>
                      {NODE_ICONS[type]}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm">{NODE_META[type].label}节点</span>
                      <span className="block truncate text-xs text-[var(--faint)]">{NODE_META[type].hint}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </nav>

      {/* slide-over panel */}
      {panel ? (
        <aside className="glass rise absolute bottom-40 left-16 top-20 z-30 flex w-[min(360px,calc(100vw-88px))] flex-col overflow-hidden rounded-3xl shadow-[var(--shadow-pop)] md:bottom-24">
          <SidePanel
            panel={panel}
            assets={assets}
            shots={shots}
            jobs={jobs}
            project={project}
            nodes={nodes}
            edges={edges}
            onClose={() => setPanel(null)}
            onInsertAsset={insertAsset}
            onDeleteAsset={async (asset) => {
              try {
                await api.deleteAsset({ id: asset.id });
                void queryClient.invalidateQueries({ queryKey: ["assets"] });
                showToast(`资产「${asset.name}」已删除`);
              } catch (err) { showToast(`删除失败：${err instanceof Error ? err.message : "请重试"}`, true); }
            }}
            onCreateAsset={async (kind, name, prompt) => {
              try {
                await api.saveAsset({ kind, name, description: "", prompt, data: {} });
                void queryClient.invalidateQueries({ queryKey: ["assets"] });
                showToast(`资产「${name}」已创建`);
              } catch (err) { showToast(`创建失败：${err instanceof Error ? err.message : "请重试"}`, true); }
            }}
            onJump={jumpToNode}
            onMoveShot={moveShot}
            onRetryJob={retryJob}
            onToast={showToast}
          />
        </aside>
      ) : null}

      {/* inspector */}
      {inspectorNode ? (
        <aside className="glass rise absolute bottom-40 right-3 top-20 z-30 flex w-[min(340px,calc(100vw-24px))] flex-col overflow-hidden rounded-3xl shadow-[var(--shadow-pop)] md:bottom-24">
          <Inspector
            node={inspectorNode}
            numberedName={numberedNames.get(inspectorNode.id) ?? NODE_META[inspectorNode.type].label}
            characterOptions={characterOptions}
            sceneOptions={sceneOptions}
            onClose={() => setInspectorId(null)}
            onChange={updateNode}
            onAction={(a) => handleNodeAction(a, inspectorNode)}
            onOptimize={(field, target) => void optimizePrompt(inspectorNode, field, target)}
          />
        </aside>
      ) : null}

      {/* bottom generation dock */}
      <GenerationDock
        node={editingNode}
        nodeName={editingNode ? nameOf(editingNode) : ""}
        nodeNumberedName={editingNode ? (numberedNames.get(editingNode.id) ?? "") : ""}
        selectedNode={editingNode ? null : selectedNode}
        selectedName={selectedNode ? nameOf(selectedNode) : ""}
        selectedNumberedName={selectedNode ? (numberedNames.get(selectedNode.id) ?? "") : ""}
        onEditSelected={(n) => openEditor(n)}
        onCloseEdit={() => { setEditingId(null); setInspectorId(null); }}
        multiCount={selectedIds.size}
        project={project}
        references={editingNode ? referencesFor(editingNode) : []}
        mentionables={mentionables}
        busyLabel={editingNode ? busyNodes[editingNode.id] : undefined}
        onUpdateNode={updateNode}
        onGenerateImage={(n, p) => void generateImage(n, p)}
        onGenerateVideo={(n, p) => void generateVideo(n, p)}
        onGenerateVoice={(n, t) => void generateVoice(n, t)}
        onBreakdown={(n) => handleNodeAction("breakdown", n)}
        onExtract={(n) => void extractAssets(n)}
        onOptimize={(n, field, target) => void optimizePrompt(n, field, target)}
        onUpload={(n) => handleNodeAction("upload", n)}
        onOpenInspector={(n) => setInspectorId(n.id)}
        onJumpReference={(sourceNodeId) => {
          const target = sourceNodeId ? nodesRef.current.find((n) => n.id === sourceNodeId) : null;
          if (target) jumpToNode(target);
        }}
        onQuickCreate={(type, prompt, mode, params) => {
          const node = addNodeAtCenter(type);
          const withPrompt = {
            ...node,
            data: {
              ...node.data, prompt,
              aspectRatio: params.aspect === "auto" ? undefined : params.aspect,
              resolution: params.resolution,
              ...(mode === "video" ? { durationSec: params.durationSec } : {}),
              ...(type === "shot" ? { description: prompt } : {}),
            },
          };
          updateNode(withPrompt, true);
          if (mode === "image") void generateImage(withPrompt, prompt);
          else void generateVideo(withPrompt, prompt);
        }}
        dockOpen={dockOpen}
        onDockOpenChange={setDockOpen}
        assistantMessages={assistantMessages}
        assistantBusy={assistantBusy}
        onAssistantCommand={(text) => void runAssistantCommand(text)}
        onFocusNode={(nodeId) => canvasRef.current?.focusNode(nodeId)}
        onClearSelection={() => handleSelect(new Set(), null)}
        onAspectChange={async (aspect) => {
          if (!project) return;
          try {
            await api.updateProject({ id: project.id, aspectRatio: aspect });
            void queryClient.invalidateQueries({ queryKey: ["project", projectId] });
          } catch { showToast("画幅修改失败", true); }
        }}
      />

      <input ref={uploadInputRef} type="file" accept="image/*,video/*,audio/*" className="hidden" aria-label="上传素材文件"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleUploadFile(f); e.target.value = ""; }} />
      <input ref={importInputRef} type="file" accept="application/json,.json" className="hidden" aria-label="导入项目文件"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void importProjectFile(f); e.target.value = ""; }} />

      {searchOpen ? (
        <SearchDialog nodes={nodes} onClose={() => setSearchOpen(false)}
          onPick={(node) => { jumpToNode(node); setSearchOpen(false); }} />
      ) : null}
      {aiWriteOpen ? (
        <AiWriteDialog
          onClose={() => setAiWriteOpen(false)}
          onSubmit={async (idea, genre, tone, durationLabel) => {
            if (!projectId) return;
            const center = canvasRef.current?.centerWorld() ?? { x: 200, y: 200 };
            const result = await api.aiWriteScript({ projectId, idea, genre, tone, durationLabel, x: center.x - 200, y: center.y - 240 });
            const node = toCanvasNode(result.node);
            if (!nodesRef.current.some((n) => n.id === node.id)) applyNodes([...nodesRef.current, node], true);
            openEditor(node);
            canvasRef.current?.focusNode(node.id);
            showToast("剧本已写好，在底部点「AI 拆分镜」继续");
          }}
        />
      ) : null}
      {breakdownTarget ? (
        <BreakdownDialog
          node={breakdownTarget}
          onClose={() => setBreakdownTarget(null)}
          onSubmit={async (shotCount, saveAssets) => {
            if (!projectId) return;
            setBusy(breakdownTarget.id, "AI 拆分镜中…");
            try {
              const result = await api.aiBreakdown({
                projectId, scriptNodeId: breakdownTarget.id,
                scriptText: breakdownTarget.data.content ?? "",
                shotCount, saveAssets,
                x: breakdownTarget.x + breakdownTarget.w + 120, y: breakdownTarget.y,
              });
              const fresh = result.nodes.map(toCanvasNode).filter((n) => !nodesRef.current.some((m) => m.id === n.id));
              const freshEdges = result.edges.filter((e) => !edgesRef.current.some((m) => m.id === e.id));
              applyBoth([...nodesRef.current, ...fresh], [...edgesRef.current, ...freshEdges], true);
              void queryClient.invalidateQueries({ queryKey: ["assets"] });
              showToast(result.summary || `已拆出 ${fresh.length} 个节点`);
              setTimeout(() => canvasRef.current?.fitAll(), 60);
            } finally { setBusy(breakdownTarget.id, null); }
          }}
        />
      ) : null}
      {settingsOpen && project ? (
        <SettingsDialog
          project={project}
          onClose={() => setSettingsOpen(false)}
          onSave={async (patch) => {
            await api.updateProject({ id: project.id, ...patch });
            void queryClient.invalidateQueries({ queryKey: ["project", projectId] });
            void queryClient.invalidateQueries({ queryKey: ["projects"] });
            showToast("项目设置已保存");
          }}
          onDelete={() => setConfirm({
            title: `删除「${project.name}」？`,
            body: "项目里的全部节点、连线和生成记录都会被删除，无法恢复。",
            confirmLabel: "删除项目",
            onConfirm: async () => {
              await api.deleteProject({ id: project.id });
              setSettingsOpen(false);
              goHome();
            },
          })}
        />
      ) : null}
      {confirm ? <ConfirmDialog {...confirm} onClose={() => setConfirm(null)} /> : null}
      {toast ? <Toast toast={toast} /> : null}
      {detailQuery.isLoading ? <ProjectLoadingOverlay onBackHome={goHome} /> : null}
    </div>
  );
}

// Project load overlay: labelled (a lone spinner on near-black reads as a
// black screen on the phone) and, if the load drags, offers a way back
// home instead of trapping the user on it.
function ProjectLoadingOverlay(props: { onBackHome: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-[var(--bg)] px-6 text-center" role="status">
      <Loader2 className="spin-slow h-7 w-7 text-[var(--dim)]" aria-hidden />
      <p className="text-sm text-[var(--dim)]">正在加载项目…</p>
      {slow ? (
        <>
          <p className="max-w-[300px] text-[13px] leading-relaxed text-[var(--faint)]">
            加载得有点慢，可能是网络不稳。项目都还在，可以先回到首页再打开。
          </p>
          <button type="button" onClick={props.onBackHome}
            className="rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black">
            回到项目首页
          </button>
        </>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------- generation dock
type DockMode = "image" | "video" | "voice" | "script";

function dockModes(node: CanvasNode): { mode: DockMode; label: string }[] {
  switch (node.type) {
    case "script": return [{ mode: "script", label: "剧本" }];
    case "shot": return [{ mode: "image", label: "分镜图" }, { mode: "video", label: "视频" }, { mode: "voice", label: "配音" }];
    case "video": return [{ mode: "video", label: "视频" }];
    case "audio": return [{ mode: "voice", label: "配音" }];
    case "image": return [{ mode: "image", label: "图片" }, { mode: "video", label: "图生视频" }];
    case "character": case "scene": case "prop": case "prompt":
      return [{ mode: "image", label: "生成图片" }];
    default: return [];
  }
}

function dockField(node: CanvasNode, mode: DockMode): keyof NodeData {
  if (mode === "script") return "content";
  if (mode === "voice") return node.type === "shot" ? "dialogue" : "text";
  if (node.type === "shot") return mode === "video" ? "videoPrompt" : "visualPrompt";
  return "prompt";
}

// 比例 / 清晰度 / 视频时长统一收进一个参数按钮（LibTV 式）：
// 按钮显示当前组合，点开面板统一设置，不再散落在生成台各处。
interface GenParams {
  /** "auto" = 跟随项目画幅（仅节点模式）。 */
  aspect: string;
  resolution: Resolution;
  durationSec: number;
}

function aspectIconSize(aspect: string): { width: number; height: number } {
  const [w = 16, h = 9] = aspect.split(":").map(Number);
  const ratio = w > 0 && h > 0 ? w / h : 16 / 9;
  const max = 26;
  return ratio >= 1
    ? { width: max, height: Math.max(9, Math.round(max / ratio)) }
    : { width: Math.max(9, Math.round(max * ratio)), height: max };
}

function GenParamsButton(props: {
  params: GenParams;
  showDuration: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const { params } = props;
  const aspectLabel = params.aspect === "auto" ? "Auto" : params.aspect;
  const summary = props.showDuration
    ? `${aspectLabel} · ${params.resolution} · ${params.durationSec}s`
    : `${aspectLabel} · ${params.resolution}`;
  return (
    <button type="button" aria-expanded={props.open}
      aria-label={`${props.showDuration ? "视频参数" : "生成参数"}：比例 ${aspectLabel}，清晰度 ${params.resolution}${props.showDuration ? `，时长 ${params.durationSec} 秒` : ""}，点开统一设置`}
      title="比例 / 清晰度 / 时长"
      onClick={props.onToggle}
      className={`chip min-w-0 !px-2 !py-1.5 ${props.open ? "!bg-white !text-black" : ""}`}>
      <span className="truncate text-[11px] font-medium tabular-nums">{summary}</span>
      {props.open
        ? <ChevronUp className="h-3.5 w-3.5" aria-hidden />
        : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
    </button>
  );
}

function GenParamsPanel(props: {
  params: GenParams;
  showDuration: boolean;
  allowAuto: boolean;
  autoAspect: string;
  onChange: (patch: Partial<GenParams>, commit: boolean) => void;
  onClose: () => void;
}) {
  const { params } = props;
  const aspectOptions = props.allowAuto ? ["auto", ...ASPECT_RATIOS] : [...ASPECT_RATIOS];
  const duration = Math.min(15, Math.max(3, Math.round(params.durationSec) || 10));
  const cardClass = (selected: boolean) =>
    `flex flex-col items-center justify-center gap-1.5 rounded-2xl bg-[var(--surface-2)] px-1 py-2 text-sm transition-colors ${
      selected
        ? "border-2 border-white font-medium text-white"
        : "border border-[var(--border)] text-[var(--dim)] hover:text-white"
    }`;
  return (
    <div className="rise mx-1 mb-2 rounded-3xl border border-[var(--border)] bg-[var(--surface)]/60 p-3.5"
      role="group" aria-label={props.showDuration ? "视频参数设置" : "生成参数设置"}>
      <div className="flex items-center gap-2 pb-2">
        <span className="text-sm font-medium">{props.showDuration ? "视频参数" : "生成参数"}</span>
        <span className="text-xs text-[var(--faint)]">比例 · 清晰度{props.showDuration ? " · 时长" : ""}</span>
        <div className="flex-1" />
        <button type="button" aria-label="关闭参数面板" className="chip !px-2" onClick={props.onClose}>
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>

      <p className="pb-1.5 text-[15px] font-medium">比例</p>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
        {aspectOptions.map((a) => {
          const selected = params.aspect === a;
          const size = a === "auto" ? null : aspectIconSize(a);
          return (
            <button key={a} type="button" aria-pressed={selected}
              aria-label={a === "auto" ? `比例 Auto，跟随项目画幅 ${props.autoAspect}` : `比例 ${a}`}
              onClick={() => props.onChange({ aspect: a }, true)}
              className={`${cardClass(selected)} h-16`}>
              {size ? (
                <span aria-hidden className="rounded-[3px] border-2 border-current opacity-80"
                  style={{ width: size.width, height: size.height }} />
              ) : (
                <span aria-hidden className="flex h-[26px] items-center text-base">Auto</span>
              )}
              <span className="tabular-nums">{a === "auto" ? `跟随 ${props.autoAspect}` : a}</span>
            </button>
          );
        })}
      </div>

      <p className="pb-1.5 pt-3.5 text-[15px] font-medium">清晰度</p>
      <div className="grid grid-cols-4 gap-2">
        {RESOLUTIONS.map((r) => (
          <button key={r} type="button" aria-pressed={params.resolution === r}
            aria-label={`清晰度 ${r}`}
            onClick={() => props.onChange({ resolution: r }, true)}
            className={`${cardClass(params.resolution === r)} h-12 text-base tabular-nums`}>
            {r}
          </button>
        ))}
      </div>
      <p className="pt-1.5 text-[11px] leading-relaxed text-[var(--faint)]">
        目标清晰度：会保存到节点并随生成参数传给 Muse 生成任务；生成通道不能精确指定分辨率，实际以成品为准。
      </p>

      {props.showDuration ? (
        <>
          <p className="pb-1 pt-3.5 text-[15px] font-medium">视频时长</p>
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <input {...FIELDS.aiGenerateVideo.durationSec} type="range" step={1}
                aria-label="视频时长（秒）" value={duration}
                onChange={(e) => props.onChange({ durationSec: Number(e.target.value) }, false)}
                onPointerUp={(e) => props.onChange({ durationSec: Number(e.currentTarget.value) }, true)}
                onKeyUp={(e) => props.onChange({ durationSec: Number(e.currentTarget.value) }, true)}
                onBlur={(e) => props.onChange({ durationSec: Number(e.currentTarget.value) }, true)}
                className="w-full accent-white" />
              <div aria-hidden className="flex justify-between px-1 pt-0.5">
                {[3, 6, 9, 12, 15].map((s) => (
                  <span key={s} className="h-1 w-1 rounded-full bg-[var(--faint)]" />
                ))}
              </div>
            </div>
            <span className="w-14 shrink-0 text-right text-lg tabular-nums" aria-hidden>{duration} S</span>
          </div>
        </>
      ) : null}
    </div>
  );
}

// The @ button in the dock toolbar: opens the mention picker. Mentioning
// a module (@图片1、@音频1…) auto-connects it to the generation target.
function MentionButton(props: { open: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label="引用素材（@）" aria-expanded={props.open}
      title="引用素材 @：点选插入 @编号，并自动连线"
      onClick={props.onClick}
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-[17px] font-semibold leading-none ${
        props.open
          ? "border-white bg-white text-black"
          : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:border-[var(--border-strong)]"
      }`}>
      @
    </button>
  );
}

function MentionPicker(props: {
  items: Mentionable[];
  /** @编号 labels already present in the current prompt. */
  mentioned: Set<string>;
  onPick: (item: Mentionable) => void;
  onClose: () => void;
  hint?: string;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const filtered = q
    ? props.items.filter((item) =>
        item.numberedName.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        NODE_META[item.type].label.includes(q))
    : props.items;
  return (
    <div className="rise mx-1 mb-2 rounded-3xl border border-[var(--border)] bg-[var(--surface)]/60 p-3"
      role="group" aria-label="引用素材">
      <div className="flex items-center gap-2 pb-1">
        <span className="text-sm font-medium">引用素材</span>
        <span className="min-w-0 flex-1 truncate text-xs text-[var(--faint)]">
          {props.hint ?? "点选插入 @编号，并自动连线到当前节点；删掉 @编号 自动断开"}
        </span>
        <button type="button" aria-label="关闭引用素材列表" className="chip !px-2 shrink-0" onClick={props.onClose}>
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
      {props.items.length > 6 ? (
        <input aria-label="搜索可引用素材" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索编号或名称，如 图片1"
          className="field mb-2 !rounded-full !py-1.5" />
      ) : null}
      {props.items.length === 0 ? (
        <p className="px-1 py-3 text-sm leading-relaxed text-[var(--dim)]">
          画布上还没有可引用的素材。先添加图片、视频或音频节点（双击空白处），再回来点 @ 引用。
        </p>
      ) : filtered.length === 0 ? (
        <p className="px-1 py-3 text-sm text-[var(--dim)]">没有匹配「{query.trim()}」的素材</p>
      ) : (
        <div className="max-h-64 overflow-y-auto">
          {filtered.map((item) => {
            const mentioned = props.mentioned.has(item.numberedName);
            const noMedia = (item.type === "image" && !item.imageUrl)
              || (item.type === "video" && !item.videoUrl && !item.imageUrl)
              || (item.type === "audio" && !item.audioUrl);
            return (
              <button key={item.nodeId} type="button"
                aria-label={`引用 @${item.numberedName}（${item.title}）`}
                onClick={() => props.onPick(item)}
                className="flex w-full items-center gap-3 rounded-2xl px-2 py-2 text-left hover:bg-[var(--surface-3)]">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[var(--surface-3)]"
                  style={{ color: NODE_META[item.type].color }}>
                  {item.imageUrl ? (
                    <img src={item.imageUrl} alt="" className="h-full w-full object-cover" />
                  ) : item.videoUrl ? (
                    <video src={item.videoUrl} muted playsInline preload="metadata" aria-hidden className="h-full w-full object-cover" />
                  ) : (
                    NODE_ICONS[item.type]
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="shrink-0 text-[15px] font-semibold">@{item.numberedName}</span>
                    {item.title !== item.numberedName ? (
                      <span className="truncate text-sm text-[var(--dim)]">{item.title}</span>
                    ) : null}
                  </span>
                  <span className="block truncate text-xs text-[var(--faint)]">
                    {NODE_META[item.type].label}节点{noMedia ? " · 暂无媒体，按文字参考" : ""}
                  </span>
                </span>
                {mentioned ? (
                  <span className="flex shrink-0 items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-black">
                    <Check className="h-3 w-3" aria-hidden />已引用
                  </span>
                ) : item.connected ? (
                  <span className="shrink-0 rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-[11px] text-[var(--dim)]">已连接</span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Insert a token at the textarea cursor, keeping surrounding spacing tidy. */
function insertTokenAtCursor(
  current: string,
  textarea: HTMLTextAreaElement | null,
  token: string,
): { next: string; cursor: number } {
  const start = textarea?.selectionStart ?? current.length;
  const end = textarea?.selectionEnd ?? current.length;
  const before = current.slice(0, start);
  const after = current.slice(end);
  const prefix = before && !/[\s，。；：、,.!?！？;:（(【\[]$/.test(before) ? " " : "";
  const suffix = after && !/^[\s，。；：、,.!?！？;:)）】\]]/.test(after) ? " " : "";
  return {
    next: `${before}${prefix}${token}${suffix}${after}`,
    cursor: before.length + prefix.length + token.length,
  };
}

function GenerationDock(props: {
  /** Node being edited (double-clicked); null when nothing is being edited. */
  node: CanvasNode | null;
  nodeName: string;
  nodeNumberedName: string;
  /** Single-clicked node: shown as a hint bar, not opened for editing. */
  selectedNode: CanvasNode | null;
  selectedName: string;
  selectedNumberedName: string;
  onEditSelected: (node: CanvasNode) => void;
  onCloseEdit: () => void;
  multiCount: number;
  project: Project | null;
  references: GenerationReference[];
  mentionables: Mentionable[];
  busyLabel?: string;
  onUpdateNode: (node: CanvasNode, commit: boolean) => void;
  onGenerateImage: (node: CanvasNode, prompt: string) => void;
  onGenerateVideo: (node: CanvasNode, prompt: string) => void;
  onGenerateVoice: (node: CanvasNode, text: string) => void;
  onBreakdown: (node: CanvasNode) => void;
  onExtract: (node: CanvasNode) => void;
  onOptimize: (node: CanvasNode, field: keyof NodeData, target: string) => void;
  onUpload: (node: CanvasNode) => void;
  onOpenInspector: (node: CanvasNode) => void;
  onJumpReference: (sourceNodeId: string | null) => void;
  onQuickCreate: (type: NodeType, prompt: string, mode: "image" | "video", params: GenParams) => void;
  onAspectChange: (aspect: string) => void;
  /** AI 助手 / 快速生成 panel open? Collapsed to small buttons when false. */
  dockOpen: boolean;
  onDockOpenChange: (open: boolean) => void;
  /** Bottom AI assistant (shown when nothing is selected / being edited). */
  assistantMessages: AssistantMessage[];
  assistantBusy: boolean;
  onAssistantCommand: (text: string) => void;
  onFocusNode: (nodeId: string) => void;
  onClearSelection: () => void;
}) {
  const { node } = props;
  const [mode, setMode] = useState<DockMode>("image");
  const [quickPrompt, setQuickPrompt] = useState("");
  const [quickMode, setQuickMode] = useState<"image" | "video">("video");
  const [quickResolution, setQuickResolution] = useState<Resolution>(DEFAULT_RESOLUTION);
  const [quickDuration, setQuickDuration] = useState(10);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const quickPromptRef = useRef<HTMLTextAreaElement>(null);
  const [dockTab, setDockTab] = useState<"assistant" | "quick">("assistant");
  const [assistantInput, setAssistantInput] = useState("");
  const [assistantCollapsed, setAssistantCollapsed] = useState(false);
  const assistantInputRef = useRef<HTMLTextAreaElement>(null);
  const assistantScrollRef = useRef<HTMLDivElement>(null);

  // Keep the newest assistant message / execution step in view.
  useEffect(() => {
    const el = assistantScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [props.assistantMessages, props.assistantBusy, assistantCollapsed]);

  const toggleMention = () => {
    setMentionOpen((v) => !v);
    setParamsOpen(false);
  };

  // Summon the AI 助手 / 快速生成 panel from its small bottom button.
  // Collapsing only hides the panel: assistantInput / quickPrompt state
  // and the assistant log (held by the parent) survive collapse + reopen.
  const openDock = (tab: "assistant" | "quick") => {
    setDockTab(tab);
    setParamsOpen(false);
    setMentionOpen(false);
    props.onDockOpenChange(true);
    requestAnimationFrame(() => {
      (tab === "assistant" ? assistantInputRef.current : quickPromptRef.current)?.focus();
    });
  };
  const closeDock = () => {
    setParamsOpen(false);
    setMentionOpen(false);
    props.onDockOpenChange(false);
  };

  useEffect(() => {
    if (node) {
      const modes = dockModes(node);
      if (modes.length && !modes.some((m) => m.mode === mode)) setMode(modes[0]!.mode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id, node?.type]);

  // Switching the edited node closes the params panel; it reopens from the
  // unified 比例 · 清晰度 · 时长 button.
  useEffect(() => { setParamsOpen(false); }, [node?.id]);

  const shell = "absolute inset-x-0 bottom-0 z-30 flex justify-center px-3 pb-safe pointer-events-none";
  const card = "glass rise pointer-events-auto mb-3 w-full max-w-3xl rounded-3xl p-3 shadow-[var(--shadow-pop)]";

  if (!node) {
    const sel = props.selectedNode;
    if (sel && props.multiCount === 1) {
      return (
        <div className={shell}>
          <div className={`${card} flex items-center gap-2.5`}>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: `${NODE_META[sel.type].color}22`, color: NODE_META[sel.type].color }}>
              {NODE_ICONS[sel.type]}
            </span>
            <p className="min-w-0 flex-1 truncate text-sm">
              <span className="font-medium">{props.selectedName}</span>
              {props.selectedName !== props.selectedNumberedName ? (
                <span className="ml-2 text-xs" style={{ color: NODE_META[sel.type].color }}>{props.selectedNumberedName}</span>
              ) : null}
              <span className="ml-2 text-xs text-[var(--faint)]">已选中 · 双击节点进入编辑</span>
            </p>
            {dockModes(sel).some((m) => m.mode === "image" || m.mode === "video") ? (
              <MentionButton open={false} onClick={() => {
                const modes = dockModes(sel);
                setMode(modes.some((m) => m.mode === "video") ? "video" : (modes[0]?.mode ?? "image"));
                props.onEditSelected(sel);
                setMentionOpen(true);
                setParamsOpen(false);
              }} />
            ) : null}
            <button type="button" className="chip shrink-0" onClick={() => props.onEditSelected(sel)}>
              <Pencil className="h-3.5 w-3.5" aria-hidden />编辑
            </button>
          </div>
        </div>
      );
    }
    const quickParams: GenParams = {
      aspect: props.project?.aspectRatio ?? "16:9",
      resolution: quickResolution,
      durationSec: quickDuration,
    };
    const applyQuickParams = (patch: Partial<GenParams>) => {
      if (patch.aspect && patch.aspect !== quickParams.aspect) props.onAspectChange(patch.aspect);
      if (patch.resolution) setQuickResolution(patch.resolution);
      if (patch.durationSec !== undefined) setQuickDuration(patch.durationSec);
    };
    const submitQuick = () => {
      if (!quickPrompt.trim()) return;
      // @编号 mentions in the quick prompt auto-connect to the new node
      // when it is created with this prompt (see applyNodes sync).
      props.onQuickCreate(quickMode === "video" ? "video" : "image", quickPrompt.trim(), quickMode, quickParams);
      setQuickPrompt("");
      setParamsOpen(false);
      setMentionOpen(false);
    };
    const insertQuickMention = (item: Mentionable) => {
      const { next, cursor } = insertTokenAtCursor(quickPrompt, quickPromptRef.current, `@${item.numberedName}`);
      setQuickPrompt(next);
      setMentionOpen(false);
      requestAnimationFrame(() => {
        const el = quickPromptRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(cursor, cursor);
      });
    };

    // Nothing selected: the bottom dock is the AI assistant command
    // console. It plans and really executes node creation / wiring /
    // generation on the canvas, logging each step here. The old
    // image/video quick-create stays one tap away.
    const submitAssistant = () => {
      const text = assistantInput.trim();
      if (!text || props.assistantBusy) return;
      setAssistantInput("");
      setAssistantCollapsed(false);
      setMentionOpen(false);
      props.onAssistantCommand(text);
    };
    const insertAssistantMention = (item: Mentionable) => {
      const { next, cursor } = insertTokenAtCursor(assistantInput, assistantInputRef.current, `@${item.numberedName}`);
      setAssistantInput(next);
      setMentionOpen(false);
      requestAnimationFrame(() => {
        const el = assistantInputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(cursor, cursor);
      });
    };
    const assistantSuggestions = [
      "帮我写一个剧本并拆成分镜",
      "新建一个角色和一个场景，连到分镜上",
      "用 @图片1 做参考，生成一段视频",
      "给所有分镜补上视频提示词",
    ];
    const lastAssistant = [...props.assistantMessages].reverse().find((m) => m.role === "assistant");

    // Collapsed: two small capsule buttons at the bottom, canvas unobstructed.
    if (!props.dockOpen && props.multiCount <= 1) {
      const btn = "glass pointer-events-auto flex h-11 items-center gap-2 rounded-full px-4 text-sm font-medium shadow-[var(--shadow-pop)] transition-transform active:scale-95";
      return (
        <div className={shell}>
          <div className="mb-3 flex items-center gap-2">
            <button type="button" aria-label="打开 AI 助手" aria-expanded={false}
              onClick={() => openDock("assistant")} className={btn}>
              {props.assistantBusy
                ? <Loader2 className="spin-slow h-4 w-4 text-[var(--accent)]" aria-hidden />
                : <Bot className="h-4 w-4 text-[var(--accent)]" aria-hidden />}
              AI 助手
              {assistantInput.trim() && !props.assistantBusy
                ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden /> : null}
            </button>
            <button type="button" aria-label="打开快速生成" aria-expanded={false}
              onClick={() => openDock("quick")} className={btn}>
              <Sparkles className="h-4 w-4 text-[var(--teal)]" aria-hidden />
              快速生成
              {quickPrompt.trim()
                ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--teal)]" aria-hidden /> : null}
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className={shell}>
        <div className={card}>
          {props.multiCount > 1 ? (
            <div className="flex items-center gap-2 px-2 py-1">
              <p className="min-w-0 flex-1 text-sm text-[var(--dim)]">已选中 {props.multiCount} 个节点 · 拖动一起移动，⌘D 复制，Delete 删除</p>
              <button type="button" className="chip shrink-0" onClick={() => { openDock("assistant"); props.onClearSelection(); }}>
                <Bot className="h-3.5 w-3.5" aria-hidden />取消选择，用 AI 助手
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 px-1 pb-1.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                  <Bot className="h-4 w-4" aria-hidden />
                </span>
                <div className="flex rounded-full bg-[var(--surface-2)] p-0.5" role="tablist" aria-label="底部面板">
                  <button type="button" role="tab" aria-selected={dockTab === "assistant"}
                    onClick={() => { setDockTab("assistant"); setParamsOpen(false); }}
                    className={`whitespace-nowrap rounded-full px-3 py-1 text-xs ${dockTab === "assistant" ? "bg-white font-medium text-black" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
                    AI 助手
                  </button>
                  <button type="button" role="tab" aria-selected={dockTab === "quick"}
                    onClick={() => { setDockTab("quick"); setMentionOpen(false); }}
                    className={`whitespace-nowrap rounded-full px-3 py-1 text-xs ${dockTab === "quick" ? "bg-white font-medium text-black" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
                    快速生成
                  </button>
                </div>
                <span className="hidden min-w-0 flex-1 truncate text-xs text-[var(--faint)] sm:block">
                  {dockTab === "assistant" ? "指挥它建节点、连线、拆分镜、生成图片/视频/配音" : "直接生成一张图片或一段视频"}
                </span>
                <div className="flex-1 sm:hidden" />
                {dockTab === "assistant" && props.assistantMessages.length ? (
                  <button type="button" className="chip shrink-0 !px-2"
                    aria-expanded={!assistantCollapsed}
                    aria-label={assistantCollapsed ? "展开助手记录" : "收起助手记录"}
                    onClick={() => setAssistantCollapsed((v) => !v)}>
                    {assistantCollapsed
                      ? <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                      : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
                    记录
                  </button>
                ) : null}
                <button type="button" className="chip shrink-0 !px-2"
                  aria-label="收起面板" aria-expanded={true} onClick={closeDock}>
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden />收起
                </button>
              </div>

              {dockTab === "assistant" ? (
                <>
                  {props.assistantMessages.length && !assistantCollapsed ? (
                    <div ref={assistantScrollRef} aria-label="AI 助手记录"
                      className="mx-1 mb-2 max-h-[34vh] space-y-2.5 overflow-y-auto rounded-2xl bg-[var(--surface)]/50 p-2.5">
                      {props.assistantMessages.map((m) => (
                        <div key={m.id} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
                          <div className={`max-w-[92%] rounded-2xl px-3 py-2 text-sm leading-relaxed ${
                            m.role === "user"
                              ? "bg-white text-black"
                              : m.error
                                ? "border border-[var(--danger)]/40 bg-[var(--surface-2)]"
                                : "bg-[var(--surface-2)]"
                          }`}>
                            <p className="whitespace-pre-wrap">{m.text}</p>
                            {m.steps?.length ? (
                              <ul className="mt-1.5 space-y-1 border-t border-[var(--border)] pt-1.5">
                                {m.steps.map((step) => (
                                  <li key={step.id} className="flex items-start gap-1.5 text-xs leading-relaxed">
                                    {step.status === "running" ? (
                                      <Loader2 className="spin-slow mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--dim)]" aria-hidden />
                                    ) : step.status === "done" ? (
                                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--teal)]" aria-hidden />
                                    ) : (
                                      <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--danger)]" aria-hidden />
                                    )}
                                    <span className={step.status === "error" ? "text-[var(--danger)]" : "text-[var(--dim)]"}>{step.label}</span>
                                    {step.nodeId ? (
                                      <button type="button"
                                        aria-label={`定位：${step.label}`}
                                        onClick={() => { if (step.nodeId) props.onFocusNode(step.nodeId); }}
                                        className="ml-auto flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] text-[var(--dim)] hover:bg-[var(--surface-3)] hover:text-white">
                                        <Crosshair className="h-3 w-3" aria-hidden />定位
                                      </button>
                                    ) : null}
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                          </div>
                        </div>
                      ))}
                      {props.assistantBusy ? (
                        <p className="flex items-center gap-1.5 px-1 text-xs text-[var(--faint)]">
                          <Loader2 className="spin-slow h-3.5 w-3.5" aria-hidden />助手执行中…
                        </p>
                      ) : null}
                    </div>
                  ) : props.assistantMessages.length && assistantCollapsed && lastAssistant ? (
                    <p className="mx-1 mb-2 truncate rounded-2xl bg-[var(--surface)]/50 px-3 py-2 text-xs text-[var(--dim)]">
                      {lastAssistant.text.split("\n")[0]}
                    </p>
                  ) : (
                    <div className="flex gap-1.5 overflow-x-auto px-1 pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                      {assistantSuggestions.map((s) => (
                        <button key={s} type="button" className="chip shrink-0"
                          onClick={() => { setAssistantInput(s); assistantInputRef.current?.focus(); }}>
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                  {mentionOpen ? (
                    <MentionPicker items={props.mentionables}
                      mentioned={new Set(mentionLabelsIn(assistantInput))}
                      hint="点选插入 @编号，助手会引用这个素材创作并自动连线"
                      onPick={insertAssistantMention}
                      onClose={() => setMentionOpen(false)} />
                  ) : null}
                  <textarea {...FIELDS.aiDirectorPlan.instruction} ref={assistantInputRef}
                    aria-label="给 AI 助手的指令" value={assistantInput}
                    onChange={(e) => setAssistantInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        submitAssistant();
                      }
                    }}
                    placeholder="指挥助手创作：写剧本拆分镜、建角色场景、@图片1 生成视频…"
                    rows={2}
                    className="w-full resize-none bg-transparent px-2 py-1 text-[15px] leading-relaxed outline-none placeholder:text-[var(--faint)]" />
                  <div className="flex items-center gap-1.5 px-1 pt-1">
                    <MentionButton open={mentionOpen} onClick={toggleMention} />
                    <span className="hidden shrink-0 text-xs text-[var(--faint)] lg:inline">回车发送 · Shift+回车换行</span>
                    <div className="flex-1" />
                    <button type="button" aria-label="发送指令"
                      disabled={!assistantInput.trim() || props.assistantBusy}
                      onClick={submitAssistant}
                      className="flex h-10 items-center gap-1.5 rounded-full bg-white px-4 text-sm font-medium text-black hover:bg-white/85 disabled:opacity-30">
                      {props.assistantBusy
                        ? <Loader2 className="spin-slow h-4 w-4" aria-hidden />
                        : <ArrowUp className="h-4 w-4" aria-hidden />}
                      {props.assistantBusy ? "执行中" : "发送"}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {paramsOpen ? (
                    <GenParamsPanel params={quickParams} showDuration={quickMode === "video"}
                      allowAuto={false} autoAspect={quickParams.aspect}
                      onChange={applyQuickParams} onClose={() => setParamsOpen(false)} />
                  ) : null}
                  {mentionOpen ? (
                    <MentionPicker items={props.mentionables}
                      mentioned={new Set(mentionLabelsIn(quickPrompt))}
                      onPick={insertQuickMention}
                      onClose={() => setMentionOpen(false)} />
                  ) : null}
                  <textarea ref={quickPromptRef} aria-label="描述你想创作的画面" value={quickPrompt}
                    onChange={(e) => setQuickPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submitQuick();
                    }}
                    placeholder="描述你想创作的画面，生成图片或视频…点 @ 引用画布素材（如 @图片1），会自动连线"
                    rows={2}
                    className="w-full resize-none bg-transparent px-2 py-1 text-[15px] leading-relaxed outline-none placeholder:text-[var(--faint)]" />
                  <div className="flex items-center gap-1 px-1 pt-1">
                    <button type="button" aria-label="图片模式" aria-pressed={quickMode === "image"} onClick={() => setQuickMode("image")}
                      className={`chip shrink-0 !px-2 ${quickMode === "image" ? "!bg-white !text-black" : ""}`}>
                      <ImageIcon className="h-3.5 w-3.5" aria-hidden /><span className="hidden min-[430px]:inline">图片</span>
                    </button>
                    <button type="button" aria-label="视频模式" aria-pressed={quickMode === "video"} onClick={() => setQuickMode("video")}
                      className={`chip shrink-0 !px-2 ${quickMode === "video" ? "!bg-white !text-black" : ""}`}>
                      <Video className="h-3.5 w-3.5" aria-hidden /><span className="hidden min-[430px]:inline">视频</span>
                    </button>
                    <GenParamsButton params={quickParams} showDuration={quickMode === "video"}
                      open={paramsOpen} onToggle={() => { setParamsOpen((v) => !v); setMentionOpen(false); }} />
                    <MentionButton open={mentionOpen} onClick={toggleMention} />
                    <span className="hidden shrink-0 text-xs text-[var(--faint)] lg:inline">Muse 生成 · ⌘↵ 发送</span>
                    <div className="flex-1" />
                    <button type="button" aria-label="生成" disabled={!quickPrompt.trim()}
                      onClick={submitQuick}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-black hover:bg-white/85 disabled:opacity-30">
                      <ArrowUp className="h-4.5 w-4.5" aria-hidden />
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  const modes = dockModes(node);
  if (modes.length === 0) {
    return (
      <div className={shell}>
        <div className={`${card} flex items-center gap-3`}>
          <span className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: `${NODE_META[node.type].color}22`, color: NODE_META[node.type].color }}>
            {NODE_ICONS[node.type]}
          </span>
          <p className="min-w-0 flex-1 truncate text-sm">
            <span className="font-medium">{props.nodeName}</span>
            {props.nodeName !== props.nodeNumberedName ? (
              <span className="ml-2 text-xs" style={{ color: NODE_META[node.type].color }}>{props.nodeNumberedName}</span>
            ) : null}
            <span className="ml-2 text-xs text-[var(--faint)]">{NODE_META[node.type].hint}</span>
          </p>
          <button type="button" className="chip" onClick={() => props.onOpenInspector(node)}>
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />详情
          </button>
          <button type="button" aria-label="退出编辑" className="chip" onClick={props.onCloseEdit}>
            <X className="h-3.5 w-3.5" aria-hidden />退出
          </button>
        </div>
      </div>
    );
  }

  const field = dockField(node, mode);
  const value = String(node.data[field] ?? "");
  const fallback = mode === "image" && node.type === "shot" ? (node.data.description ?? "")
    : mode === "video" && node.type === "shot" ? (node.data.visualPrompt ?? node.data.description ?? "") : "";
  const shown = value || fallback;
  const placeholder = mode === "script" ? "在这里写剧本，或点上方「AI 写剧本」从一句话开始…"
    : mode === "voice" ? (node.type === "shot" ? "这一镜的对白…" : "旁白 / 对白文案…")
    : mode === "video" ? "描述动作、运镜与时序；点 @ 引用素材（如 @图片1、@音频1），会自动连线到这个节点…"
    : "描述画面：主体、动作、环境、光线、风格；点 @ 引用素材（如 @图片1），会自动连线…";
  const refs = props.references;
  const nodeParams: GenParams = {
    aspect: node.data.aspectRatio || "auto",
    resolution: resolutionOf(node.data),
    durationSec: Math.min(15, Math.max(3, Math.round(node.data.durationSec ?? 10) || 10)),
  };
  const applyNodeParams = (patch: Partial<GenParams>, commit: boolean) => {
    props.onUpdateNode({
      ...node,
      data: {
        ...node.data,
        ...(patch.aspect !== undefined
          ? { aspectRatio: patch.aspect === "auto" ? undefined : patch.aspect }
          : {}),
        ...(patch.resolution !== undefined ? { resolution: patch.resolution } : {}),
        ...(patch.durationSec !== undefined ? { durationSec: patch.durationSec } : {}),
      },
    }, commit);
  };

  // Inserting @编号 updates the prompt, which auto-connects the mentioned
  // module to this node (sync in applyNodes). Commit immediately so the
  // prompt and its new edge are saved together.
  const insertMentionToken = (token: string) => {
    const { next, cursor } = insertTokenAtCursor(shown, promptRef.current, token);
    props.onUpdateNode({ ...node, data: { ...node.data, [field]: next } }, true);
    setMentionOpen(false);
    requestAnimationFrame(() => {
      const el = promptRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(cursor, cursor);
    });
  };
  const insertMention = (item: Mentionable) => insertMentionToken(`@${item.numberedName}`);

  const submit = () => {
    const text = shown.trim();
    if (mode === "image") props.onGenerateImage(node, text);
    else if (mode === "video") props.onGenerateVideo(node, text);
    else if (mode === "voice") props.onGenerateVoice(node, text);
    else props.onBreakdown(node);
  };

  return (
    <div className={shell}>
      <div className={card} key={node.id}>
        <div className="flex items-center gap-2 px-1 pb-1">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: `${NODE_META[node.type].color}22`, color: NODE_META[node.type].color }}>
            {NODE_ICONS[node.type]}
          </span>
          <span className="max-w-24 truncate text-sm font-medium sm:max-w-40">{props.nodeName}</span>
          {props.nodeName !== props.nodeNumberedName ? (
            <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium"
              style={{ background: `${NODE_META[node.type].color}22`, color: NODE_META[node.type].color }}>{props.nodeNumberedName}</span>
          ) : null}
          <div className="flex rounded-full bg-[var(--surface-2)] p-0.5" role="tablist" aria-label="生成类型">
            {modes.map((m) => (
              <button key={m.mode} type="button" role="tab" aria-selected={mode === m.mode}
                onClick={() => { setMode(m.mode); if (m.mode === "voice" || m.mode === "script") { setParamsOpen(false); setMentionOpen(false); } }}
                className={`whitespace-nowrap rounded-full px-3 py-1 text-xs ${mode === m.mode ? "bg-white font-medium text-black" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
                {m.label}
              </button>
            ))}
          </div>
          <div className="flex-1" />
          {props.busyLabel ? (
            <span className="flex items-center gap-1.5 text-xs text-[var(--dim)]">
              <Loader2 className="spin-slow h-3.5 w-3.5" aria-hidden />{props.busyLabel}
            </span>
          ) : null}
          <button type="button" className="chip" onClick={() => props.onOpenInspector(node)}>
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />详情
          </button>
          <button type="button" aria-label="退出编辑" title="退出编辑" className="chip !px-2" onClick={() => { setMentionOpen(false); props.onCloseEdit(); }}>
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>

        {paramsOpen && (mode === "image" || mode === "video") ? (
          <GenParamsPanel params={nodeParams} showDuration={mode === "video"}
            allowAuto autoAspect={props.project?.aspectRatio ?? "16:9"}
            onChange={applyNodeParams} onClose={() => setParamsOpen(false)} />
        ) : null}

        {mentionOpen && (mode === "image" || mode === "video") ? (
          <MentionPicker items={props.mentionables}
            mentioned={new Set(mentionLabelsIn(shown))}
            onPick={insertMention}
            onClose={() => setMentionOpen(false)} />
        ) : null}

        {(mode === "image" || mode === "video") && refs.length ? (
          <div className="flex flex-wrap items-center gap-1.5 px-1 pb-1.5">
            <span className="text-xs text-[var(--faint)]">已连接参考</span>
            {refs.map((ref) => {
              const mentionName = ref.canvasName && ref.sourceNodeId !== node.id ? ref.canvasName : null;
              const chipLabel = mentionName
                ? `@${mentionName}`
                : ref.sourceNodeId === node.id
                  ? `本节点${REFERENCE_KIND_LABELS[ref.kind]}`
                  : `${REFERENCE_KIND_LABELS[ref.kind]}参考`;
              const chipInner = (
                <>
                  {ref.kind === "image" && ref.url ? (
                    <img src={ref.url} alt="" className="h-4 w-4 shrink-0 rounded object-cover" />
                  ) : ref.kind === "video" ? (
                    <Video className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  ) : ref.kind === "audio" ? (
                    <Music className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  ) : ref.kind === "image" ? (
                    <ImageIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  ) : (
                    <span className="flex shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
                      {NODE_ICONS[ref.sourceType as NodeType] ?? <FileText aria-hidden />}
                    </span>
                  )}
                  <span className="shrink-0 font-medium text-[var(--text)]">{chipLabel}</span>
                  {ref.title !== mentionName ? (
                    <span className="max-w-28 truncate sm:max-w-40">{ref.title}</span>
                  ) : null}
                </>
              );
              return (
                <span key={ref.id}
                  className="inline-flex max-w-full items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--surface-2)] py-0.5 pl-1 pr-0.5 text-xs text-[var(--dim)]">
                  {mentionName ? (
                    <button type="button"
                      aria-label={`插入 @${mentionName}（${ref.title}）到提示词`}
                      title={`插入 @${mentionName}（${ref.title}）`}
                      onClick={() => insertMentionToken(`@${mentionName}`)}
                      className="inline-flex min-w-0 items-center gap-1.5 rounded-full px-1.5 py-1 hover:text-white">
                      {chipInner}
                    </button>
                  ) : (
                    <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full px-1.5 py-1">
                      {chipInner}
                    </span>
                  )}
                  {ref.sourceNodeId && ref.sourceNodeId !== node.id ? (
                    <button type="button"
                      aria-label={`定位 ${chipLabel}（${ref.title}）`}
                      title={`定位 ${chipLabel}（${ref.title}）`}
                      onClick={() => props.onJumpReference(ref.sourceNodeId)}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:bg-[var(--surface-3)] hover:text-white">
                      <Crosshair className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  ) : null}
                </span>
              );
            })}
            <span className="text-[11px] text-[var(--faint)]">点 @ 引用更多素材，自动连线</span>
          </div>
        ) : mode === "image" || mode === "video" ? (
          <p className="px-1 pb-1.5 text-[11px] text-[var(--faint)]">
            点下方 @ 引用画布上的图片、视频、音频（如 @图片1、@音频1），会自动连线到这个节点
          </p>
        ) : null}

        <textarea ref={promptRef} aria-label={`${props.nodeName} 提示词`} value={shown} placeholder={placeholder} rows={mode === "script" ? 3 : 2}
          onChange={(e) => props.onUpdateNode({ ...node, data: { ...node.data, [field]: e.target.value } }, false)}
          onBlur={(e) => props.onUpdateNode({ ...node, data: { ...node.data, [field]: e.target.value } }, true)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(); }}
          className="w-full resize-none bg-transparent px-2 py-1 text-[15px] leading-relaxed outline-none placeholder:text-[var(--faint)]" />

        <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1">
          {mode !== "script" && mode !== "voice" ? (
            <>
              <GenParamsButton params={nodeParams} showDuration={mode === "video"}
                open={paramsOpen} onToggle={() => { setParamsOpen((v) => !v); setMentionOpen(false); }} />
              <MentionButton open={mentionOpen} onClick={toggleMention} />
              {node.type === "shot" ? (
                <>
                  <select aria-label="景别" value={node.data.shotType ?? ""}
                    onChange={(e) => props.onUpdateNode({ ...node, data: { ...node.data, shotType: e.target.value } }, true)}
                    className="chip appearance-none bg-[var(--surface-2)]">
                    <option value="">景别</option>
                    {SHOT_TYPES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                  <select aria-label="运镜" value={node.data.camera ?? ""}
                    onChange={(e) => props.onUpdateNode({ ...node, data: { ...node.data, camera: e.target.value } }, true)}
                    className="chip appearance-none bg-[var(--surface-2)]">
                    <option value="">运镜</option>
                    {CAMERA_MOVES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </>
              ) : null}
              <button type="button" className="chip" onClick={() => props.onOptimize(node, field, mode === "video" ? "video" : node.type === "character" ? "character" : node.type === "scene" ? "scene" : "image")}>
                <Wand2 className="h-3.5 w-3.5" aria-hidden />AI 优化
              </button>
              <button type="button" className="chip" onClick={() => props.onUpload(node)}>
                <Upload className="h-3.5 w-3.5" aria-hidden />上传参考
              </button>
            </>
          ) : null}
          {mode === "voice" ? (
            <input {...FIELDS.aiGenerateVoice.voiceDesc} aria-label="音色描述" value={node.data.voiceDesc ?? ""} placeholder="音色：如低沉沉稳的男声旁白"
              onChange={(e) => props.onUpdateNode({ ...node, data: { ...node.data, voiceDesc: e.target.value } }, false)}
              onBlur={(e) => props.onUpdateNode({ ...node, data: { ...node.data, voiceDesc: e.target.value } }, true)}
              className="chip min-w-44 flex-1 !py-1.5 outline-none placeholder:text-[var(--faint)]" />
          ) : null}
          {mode === "script" ? (
            <button type="button" className="chip" onClick={() => props.onExtract(node)}>
              <Library className="h-3.5 w-3.5" aria-hidden />提取角色/场景
            </button>
          ) : null}
          <span className="hidden text-xs text-[var(--faint)] lg:inline">Muse 生成</span>
          <div className="flex-1" />
          <button type="button" onClick={submit} disabled={Boolean(props.busyLabel) || (mode !== "script" && !shown.trim())}
            className="flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-sm font-medium text-black hover:bg-white/85 disabled:opacity-30">
            <Sparkles className="h-4 w-4" aria-hidden />
            {mode === "script" ? "AI 拆分镜" : mode === "voice" ? "生成配音" : mode === "video" ? "生成视频" : "生成图片"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------- home
interface ProjectSummary extends Project { nodeCount: number; shotCount: number }

const COVER_HUES = [262, 200, 160, 24, 330, 96];
function coverStyle(name: string) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = COVER_HUES[hash % COVER_HUES.length] ?? 262;
  return {
    background: `radial-gradient(120% 140% at 15% 0%, hsl(${hue} 70% 42% / .85), transparent 55%), radial-gradient(120% 160% at 90% 100%, hsl(${(hue + 60) % 360} 75% 34% / .8), transparent 55%), linear-gradient(160deg,#1c1c24,#121218)`,
  };
}

function Home(props: {
  projects: ProjectSummary[];
  loading: boolean;
  onOpen: (id: string) => void;
  onTemplate: (t: Template) => void;
  onIdea: (idea: string, aspect: string) => void;
  onImport: () => void;
  onDuplicate: (id: string) => void;
  onDelete: (p: ProjectSummary) => void;
}) {
  const [idea, setIdea] = useState("");
  const [aspect, setAspect] = useState("16:9");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const filtered = props.projects.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));
  const ideas = [
    "雪山之巅，旅人独行，云海之上无人机一镜到底",
    "都市短剧：咖啡馆重逢，前任推门而入",
    "产品广告：耳机在光影中旋转，质感特写",
    "云海日出，航拍穿云，金光洒满山脊",
  ];

  return (
    <div className="min-h-dvh bg-[var(--bg)]">
      <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[rgba(10,10,12,.85)] backdrop-blur pt-safe">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white text-black">
            <Clapperboard className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold leading-tight">无限画布</p>
            <p className="text-xs leading-tight text-[var(--faint)]">AI 视频创作</p>
          </div>
          <div className="flex-1" />
          <label className="relative hidden sm:block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--faint)]" aria-hidden />
            <input aria-label="搜索项目" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索项目"
              className="field !rounded-full !py-2 pl-9 sm:w-52" />
          </label>
          <button type="button" onClick={props.onImport} className="chip !py-2">
            <Upload className="h-3.5 w-3.5" aria-hidden />导入
          </button>
          <button type="button" disabled={creating}
            onClick={() => { const blank = TEMPLATES[0]; if (blank) props.onTemplate(blank); }}
            className="flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-sm font-medium text-black hover:bg-white/85">
            <Plus className="h-4 w-4" aria-hidden />新建项目
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-24">
        <section className="mx-auto max-w-3xl pb-4 pt-12 text-center sm:pt-16">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">今天想创作什么？</h1>
          <p className="mt-3 text-sm text-[var(--dim)]">一句话开始，剧本、分镜、角色、图片、视频都在一张无限画布上连起来</p>
          <div className="glass mt-7 rounded-3xl p-3 text-left shadow-[var(--shadow-pop)]">
            <textarea aria-label="描述你的创作想法" value={idea} onChange={(e) => setIdea(e.target.value)} rows={3}
              placeholder="描述你的故事或画面，例如：雪山之巅，旅人独行，云海流动，无人机一镜到底…"
              className="w-full resize-none bg-transparent px-2 py-1 text-[15px] leading-relaxed outline-none placeholder:text-[var(--faint)]" />
            <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1">
              {ASPECT_RATIOS.slice(0, 4).map((a) => (
                <button key={a} type="button" aria-pressed={aspect === a} onClick={() => setAspect(a)}
                  className={`chip ${aspect === a ? "!bg-white !text-black" : ""}`}>{a}</button>
              ))}
              <div className="flex-1" />
              <button type="button" disabled={!idea.trim() || creating}
                onClick={() => { setCreating(true); props.onIdea(idea.trim(), aspect); }}
                className="flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-sm font-medium text-black hover:bg-white/85 disabled:opacity-30">
                <Sparkles className="h-4 w-4" aria-hidden />开始创作
              </button>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap justify-center gap-1.5">
            {ideas.map((text) => (
              <button key={text} type="button" className="chip" onClick={() => setIdea(text)}>{text}</button>
            ))}
          </div>
        </section>

        <section aria-label="创作模板" className="mt-10">
          <h2 className="text-base font-semibold">从模板开始</h2>
          <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
            {TEMPLATES.map((t) => (
              <button key={t.id} type="button" onClick={() => props.onTemplate(t)}
                className="group overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-left transition-colors hover:border-[var(--border-strong)]">
                <span className="block h-20" style={coverStyle(t.name)} />
                <span className="block p-3">
                  <span className="block text-sm font-medium">{t.name}</span>
                  <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed text-[var(--dim)]">{t.description}</span>
                  <span className="mt-2 inline-block rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-[11px] text-[var(--dim)]">{t.aspectRatio}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section aria-label="我的项目" className="mt-12">
          <div className="flex items-center gap-3">
            <h2 className="text-base font-semibold">我的项目</h2>
            <span className="text-xs text-[var(--faint)]">{props.projects.length} 个</span>
            <div className="flex-1" />
            <label className="relative sm:hidden">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--faint)]" aria-hidden />
              <input aria-label="搜索项目" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索"
                className="field !w-36 !rounded-full !py-1.5 pl-9" />
            </label>
          </div>
          {props.loading ? (
            <div className="flex justify-center py-16"><Loader2 className="spin-slow h-6 w-6 text-[var(--dim)]" aria-label="加载项目中" /></div>
          ) : filtered.length === 0 ? (
            <div className="mt-3 rounded-3xl border border-dashed border-[var(--border-strong)] px-6 py-14 text-center">
              <p className="text-sm text-[var(--dim)]">{props.projects.length ? "没有匹配的项目" : "还没有项目，从上方写一句话或选一个模板开始"}</p>
            </div>
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((p) => (
                <article key={p.id} className="group overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] transition-colors hover:border-[var(--border-strong)]">
                  <button type="button" onClick={() => props.onOpen(p.id)} className="block w-full text-left" aria-label={`打开项目 ${p.name}`}>
                    <span className="relative block h-36" style={coverStyle(p.name)}>
                      <span className="absolute bottom-3 left-3 flex items-center gap-1.5">
                        <span className="rounded-full bg-black/55 px-2 py-0.5 text-[11px] text-white backdrop-blur">{p.aspectRatio}</span>
                        <span className="rounded-full bg-black/55 px-2 py-0.5 text-[11px] text-white backdrop-blur">{p.shotCount} 镜头 · {p.nodeCount} 节点</span>
                      </span>
                      <span className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
                        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white text-black shadow-[var(--shadow-pop)]">
                          <Play className="ml-0.5 h-5 w-5" aria-hidden />
                        </span>
                      </span>
                    </span>
                    <span className="block p-3.5 pb-1">
                      <span className="block truncate text-[15px] font-medium">{p.name}</span>
                      <span className="mt-0.5 block text-xs text-[var(--faint)]">
                        更新于 {new Date(p.updatedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </span>
                  </button>
                  <div className="flex items-center gap-1 px-3.5 pb-3">
                    <button type="button" className="chip" onClick={() => props.onDuplicate(p.id)}>
                      <Copy className="h-3.5 w-3.5" aria-hidden />复制
                    </button>
                    <button type="button" className="chip !text-[var(--danger)]" onClick={() => props.onDelete(p)}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />删除
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

// ------------------------------------------------------------------ side panel
function SidePanel(props: {
  panel: Exclude<Panel, null>;
  assets: Asset[];
  shots: CanvasNode[];
  jobs: Job[];
  project: Project | null;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  onClose: () => void;
  onInsertAsset: (a: Asset) => void;
  onDeleteAsset: (a: Asset) => void;
  onCreateAsset: (kind: "character" | "scene" | "prop" | "style", name: string, prompt: string) => void;
  onJump: (n: CanvasNode) => void;
  onMoveShot: (id: string, dir: -1 | 1) => void;
  onRetryJob: (j: Job) => void;
  onToast: (text: string, error?: boolean) => void;
}) {
  const titles = { assets: "资产库", shots: "镜头表", jobs: "生成历史", assistant: "创作助手", prompts: "提示词包" } as const;
  const [assetKind, setAssetKind] = useState<"all" | "character" | "scene" | "prop" | "style">("all");
  const [newAsset, setNewAsset] = useState<{ kind: "character" | "scene" | "prop" | "style"; name: string; prompt: string } | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const totalSec = props.shots.reduce((sum, s) => sum + (s.data.durationSec ?? 0), 0);
  const preview = props.shots.find((s) => s.id === previewId) ?? props.shots.find((s) => s.videoUrl) ?? props.shots[0] ?? null;
  const pack = props.project ? buildPromptPack(props.project, props.nodes, props.edges, props.assets) : "";

  return (
    <>
      <div className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-3">
        <h2 className="text-sm font-semibold">{titles[props.panel]}</h2>
        {props.panel === "shots" && props.shots.length ? (
          <span className="text-xs text-[var(--faint)]">{props.shots.length} 镜头 · 共 {formatDuration(totalSec)}</span>
        ) : null}
        <div className="flex-1" />
        <button type="button" aria-label="关闭面板" onClick={props.onClose}
          className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--surface-3)]">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {props.panel === "assets" ? (
          <div>
            <div className="mb-3 flex flex-wrap gap-1.5">
              {([["all", "全部"], ["character", "角色"], ["scene", "场景"], ["prop", "道具"], ["style", "风格"]] as const).map(([k, label]) => (
                <button key={k} type="button" aria-pressed={assetKind === k} onClick={() => setAssetKind(k)}
                  className={`chip ${assetKind === k ? "!bg-white !text-black" : ""}`}>{label}</button>
              ))}
              <div className="flex-1" />
              <button type="button" className="chip" onClick={() => setNewAsset({ kind: "character", name: "", prompt: "" })}>
                <Plus className="h-3.5 w-3.5" aria-hidden />新建资产
              </button>
            </div>
            {newAsset ? (
              <form className="mb-3 space-y-2 rounded-2xl bg-[var(--surface-2)] p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newAsset.name.trim()) { props.onToast("先给资产起个名字", true); return; }
                  props.onCreateAsset(newAsset.kind, newAsset.name.trim(), newAsset.prompt.trim());
                  setNewAsset(null);
                }}>
                <div className="flex gap-2">
                  <select aria-label="资产类型" value={newAsset.kind} className="field !w-24"
                    onChange={(e) => setNewAsset({ ...newAsset, kind: e.target.value as typeof newAsset.kind })}>
                    <option value="character">角色</option><option value="scene">场景</option>
                    <option value="prop">道具</option><option value="style">风格</option>
                  </select>
                  <input aria-label="资产名称" value={newAsset.name} placeholder="名称" className="field"
                    onChange={(e) => setNewAsset({ ...newAsset, name: e.target.value })} />
                </div>
                <textarea aria-label="资产提示词" value={newAsset.prompt} rows={3} placeholder="一致性提示词：把外貌/服装/场景特征写全，之后每个镜头引用同一段"
                  className="field resize-none" onChange={(e) => setNewAsset({ ...newAsset, prompt: e.target.value })} />
                <div className="flex justify-end gap-2">
                  <button type="button" className="chip" onClick={() => setNewAsset(null)}>取消</button>
                  <button type="submit" className="rounded-full bg-white px-4 py-1.5 text-sm font-medium text-black">保存资产</button>
                </div>
              </form>
            ) : null}
            {props.assets.filter((a) => assetKind === "all" || a.kind === assetKind).length === 0 ? (
              <p className="px-2 py-10 text-center text-sm leading-relaxed text-[var(--dim)]">
                还没有资产。把画布上的角色/场景/道具节点「存入资产库」，或从剧本一键提取，之后跨项目复用保持一致。
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {props.assets.filter((a) => assetKind === "all" || a.kind === assetKind).map((asset) => (
                  <div key={asset.id} className="overflow-hidden rounded-2xl bg-[var(--surface-2)]">
                    {asset.imageUrl ? (
                      <img src={asset.imageUrl} alt={asset.name} className="h-24 w-full object-cover" />
                    ) : (
                      <div className="flex h-24 items-center justify-center text-[var(--faint)]" style={coverStyle(asset.name)}>
                        {NODE_ICONS[(["character", "scene", "prop"].includes(asset.kind) ? asset.kind : "character") as NodeType]}
                      </div>
                    )}
                    <div className="p-2.5">
                      <p className="truncate text-sm font-medium">{asset.name}</p>
                      <p className="line-clamp-2 min-h-8 text-xs leading-relaxed text-[var(--dim)]">{asset.description || asset.prompt || "—"}</p>
                      <div className="mt-2 flex gap-1.5">
                        <button type="button" className="chip flex-1 justify-center" onClick={() => props.onInsertAsset(asset)}>放到画布</button>
                        <button type="button" aria-label={`删除资产 ${asset.name}`} className="chip !text-[var(--danger)]" onClick={() => props.onDeleteAsset(asset)}>
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {props.panel === "shots" ? (
          props.shots.length === 0 ? (
            <p className="px-2 py-10 text-center text-sm leading-relaxed text-[var(--dim)]">还没有分镜。写好剧本后双击它，点底部「AI 拆分镜」。</p>
          ) : (
            <div>
              {preview ? (
                <div className="mb-3 overflow-hidden rounded-2xl bg-black">
                  {preview.videoUrl ? (
                    <VideoPlayer key={preview.id} src={preview.videoUrl} poster={preview.posterUrl} title={preview.title}
                      className="aspect-video w-full" videoClassName="h-full w-full object-contain" />
                  ) : preview.imageUrl ? (
                    <ExpandableImage src={preview.imageUrl} title={preview.title}
                      className="aspect-video w-full" imgClassName="h-full w-full object-cover" />
                  ) : (
                    <div className="flex aspect-video items-center justify-center text-sm text-[var(--faint)]">这一镜还没有图或视频</div>
                  )}
                  <p className="px-3 py-2 text-xs text-[var(--dim)]">预览：{preview.title}</p>
                </div>
              ) : null}
              <ol className="space-y-2">
                {props.shots.map((shot, i) => (
                  <li key={shot.id} className="flex gap-2.5 rounded-2xl bg-[var(--surface-2)] p-2.5">
                    <button type="button" onClick={() => { setPreviewId(shot.id); props.onJump(shot); }}
                      className="relative h-16 w-24 shrink-0 overflow-hidden rounded-xl bg-[var(--surface-3)]" aria-label={`定位镜头 ${shot.title}`}>
                      {shot.imageUrl ? <img src={shot.imageUrl} alt="" className="h-full w-full object-cover" />
                        : <span className="flex h-full items-center justify-center text-[var(--faint)]"><Clapperboard className="h-5 w-5" aria-hidden /></span>}
                      {shot.videoUrl ? <span className="absolute bottom-1 right-1 rounded-full bg-black/60 p-1 text-white"><Play className="h-3 w-3" aria-hidden /></span> : null}
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{i + 1}. {shot.title}</p>
                      <p className="truncate text-xs text-[var(--dim)]">
                        {[shot.data.shotType, shot.data.camera, shot.data.durationSec ? `${shot.data.durationSec}秒` : "", shot.data.status].filter(Boolean).join(" · ")}
                      </p>
                      <p className="line-clamp-2 text-xs leading-relaxed text-[var(--faint)]">{shot.data.description}</p>
                    </div>
                    <div className="flex shrink-0 flex-col gap-1">
                      <button type="button" aria-label={`上移镜头 ${shot.title}`} disabled={i === 0} onClick={() => props.onMoveShot(shot.id, -1)}
                        className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-[var(--surface-3)] disabled:opacity-30">
                        <ChevronUp className="h-4 w-4" aria-hidden />
                      </button>
                      <button type="button" aria-label={`下移镜头 ${shot.title}`} disabled={i === props.shots.length - 1} onClick={() => props.onMoveShot(shot.id, 1)}
                        className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-[var(--surface-3)] disabled:opacity-30">
                        <ChevronDown className="h-4 w-4" aria-hidden />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )
        ) : null}

        {props.panel === "jobs" ? (
          props.jobs.length === 0 ? (
            <p className="px-2 py-10 text-center text-sm text-[var(--dim)]">还没有生成记录。双击节点进入编辑，在底部生成图片、视频或配音。</p>
          ) : (
            <ul className="space-y-2">
              {props.jobs.map((job) => {
                const node = job.nodeId ? props.nodes.find((n) => n.id === job.nodeId) : null;
                const statusLabel = job.status === "done" ? "已完成" : job.status === "failed" ? "失败" : "生成中";
                return (
                  <li key={job.id} className="rounded-2xl bg-[var(--surface-2)] p-3">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{job.kind === "video" ? "视频" : job.kind === "voice" ? "配音" : "图片"}</span>
                      {node ? (
                        <button type="button" className="max-w-32 truncate text-xs text-[var(--dim)] underline-offset-2 hover:underline" onClick={() => props.onJump(node)}>
                          {node.title}
                        </button>
                      ) : null}
                      <div className="flex-1" />
                      <span className={`rounded-full px-2 py-0.5 text-[11px] ${job.status === "done" ? "bg-[var(--teal-soft)] text-[var(--teal)]" : job.status === "failed" ? "bg-red-500/15 text-[var(--danger)]" : "bg-[var(--accent-soft)] text-[var(--accent)]"}`}>
                        {statusLabel}
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--dim)]">{job.prompt}</p>
                    {job.error ? <p className="mt-1 text-xs text-[var(--danger)]">{job.error}</p> : null}
                    <div className="mt-2 flex items-center gap-2">
                      <span className="text-[11px] text-[var(--faint)]">{new Date(job.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                      <div className="flex-1" />
                      {job.status === "failed" ? (
                        <button type="button" className="chip" onClick={() => props.onRetryJob(job)}>重试</button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )
        ) : null}

        {props.panel === "prompts" ? (
          <div>
            <div className="mb-3 flex gap-2">
              <button type="button" className="chip" onClick={async () => {
                try { await navigator.clipboard.writeText(pack); props.onToast("提示词包已复制"); }
                catch { props.onToast("复制失败，请手动选中文本复制", true); }
              }}>复制全部</button>
              <button type="button" className="chip" onClick={() => props.project && downloadText(`${props.project.name}-提示词包.md`, pack)}>
                <Download className="h-3.5 w-3.5" aria-hidden />下载 .md
              </button>
            </div>
            {props.shots.length === 0 ? (
              <p className="px-2 py-10 text-center text-sm text-[var(--dim)]">还没有分镜提示词。先拆分镜，或给镜头节点写提示词。</p>
            ) : (
              <pre className="whitespace-pre-wrap rounded-2xl bg-[var(--surface-2)] p-3 font-sans text-[13px] leading-relaxed text-[var(--dim)]">{pack}</pre>
            )}
          </div>
        ) : null}

        {props.panel === "assistant" ? <AssistantBody project={props.project} nodes={props.nodes} /> : null}
      </div>
    </>
  );
}

function AssistantBody(props: { project: Project | null; nodes: CanvasNode[] }) {
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; text: string }[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const send = async () => {
    const text = input.trim();
    if (!text || sending) return;
    setInput("");
    setMessages((m) => [...m, { role: "user", text }]);
    setSending(true);
    const context = [
      props.project ? `项目《${props.project.name}》，画幅 ${props.project.aspectRatio}，风格：${props.project.stylePrompt || "未定"}` : "",
      ...sortedShots(props.nodes).map((s, i) => `镜头${i + 1} ${s.title}：${s.data.shotType ?? ""} ${s.data.camera ?? ""} ${s.data.durationSec ?? ""}秒，${s.data.description ?? ""} 对白：${s.data.dialogue ?? ""}`),
      ...props.nodes.filter((n) => n.type === "script").map((n) => `剧本《${n.title}》：${(n.data.content ?? "").slice(0, 1500)}`),
      ...props.nodes.filter((n) => n.type === "character").map((n) => `角色 ${n.title}：${n.data.prompt || [n.data.appearance, n.data.outfit].filter(Boolean).join("，")}`),
    ].filter(Boolean).join("\n").slice(0, 11000);
    try {
      const result = await api.aiAssistant({ message: text, contextSummary: context });
      setMessages((m) => [...m, { role: "assistant", text: result.reply }]);
    } catch (err) {
      setMessages((m) => [...m, { role: "assistant", text: `出错了：${err instanceof Error ? err.message : "请重试"}` }]);
    } finally { setSending(false); }
  };
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.length === 0 ? (
          <div className="px-2 py-6 text-sm leading-relaxed text-[var(--dim)]">
            <p>我能结合当前项目的剧本和镜头帮你：</p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {["帮我看看镜头节奏有没有问题", "第 1 个镜头的提示词怎么改更好", "给这支片子想 3 个开场钩子", "角色一致性还缺什么"].map((q) => (
                <button key={q} type="button" className="chip" onClick={() => setInput(q)}>{q}</button>
              ))}
            </div>
          </div>
        ) : messages.map((m, i) => (
          <div key={i} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
            <p className={`max-w-[88%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${m.role === "user" ? "bg-white text-black" : "bg-[var(--surface-2)]"}`}>{m.text}</p>
          </div>
        ))}
        {sending ? <p className="flex items-center gap-2 text-xs text-[var(--dim)]"><Loader2 className="spin-slow h-3.5 w-3.5" aria-hidden />思考中…</p> : null}
      </div>
      <form className="mt-3 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea {...FIELDS.aiAssistant.message} aria-label="向创作助手提问" value={input} onChange={(e) => setInput(e.target.value)} rows={2}
          placeholder="问点什么…" className="field min-h-11 flex-1 resize-none !rounded-2xl" />
        <button type="submit" aria-label="发送" disabled={!input.trim() || sending}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-black hover:bg-white/85 disabled:opacity-30">
          <ArrowUp className="h-4.5 w-4.5" aria-hidden />
        </button>
      </form>
    </div>
  );
}

// ------------------------------------------------------------------- inspector
function Inspector(props: {
  node: CanvasNode;
  numberedName: string;
  characterOptions: RefSnapshot[];
  sceneOptions: RefSnapshot[];
  onClose: () => void;
  onChange: (node: CanvasNode, commit: boolean) => void;
  onAction: (a: NodeAction) => void;
  onOptimize: (field: keyof NodeData, target: string) => void;
}) {
  const { node } = props;
  const d = node.data;
  const set = (patch: Partial<NodeData>, commit = true) => props.onChange({ ...node, data: { ...d, ...patch } }, commit);
  const text = (label: string, field: keyof NodeData, opts?: { rows?: number; placeholder?: string; optimize?: string }) => (
    <label className="block" key={String(field)}>
      <span className="mb-1 flex items-center gap-2 text-xs text-[var(--dim)]">
        {label}
        {opts?.optimize ? (
          <button type="button" className="ml-auto flex items-center gap-1 text-[var(--accent)] hover:underline"
            onClick={() => props.onOptimize(field, opts.optimize!)}>
            <Wand2 className="h-3 w-3" aria-hidden />AI 优化
          </button>
        ) : null}
      </span>
      <textarea aria-label={label} value={String(d[field] ?? "")} rows={opts?.rows ?? 3} placeholder={opts?.placeholder}
        className="field resize-none leading-relaxed"
        onChange={(e) => set({ [field]: e.target.value }, false)}
        onBlur={(e) => set({ [field]: e.target.value }, true)} />
    </label>
  );
  const select = (label: string, field: keyof NodeData, options: string[]) => (
    <label className="block" key={String(field)}>
      <span className="mb-1 block text-xs text-[var(--dim)]">{label}</span>
      <select aria-label={label} value={String(d[field] ?? "")} className="field"
        onChange={(e) => set({ [field]: e.target.value })}>
        <option value="">未设置</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  );

  return (
    <>
      <div className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-3">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ background: `${NODE_META[node.type].color}22`, color: NODE_META[node.type].color }}>
          {NODE_ICONS[node.type]}
        </span>
        <input {...FIELDS.syncCanvas.nodes.title} aria-label="节点名称" value={node.title}
          placeholder={props.numberedName}
          className="min-w-0 flex-1 bg-transparent text-sm font-semibold outline-none placeholder:text-[var(--faint)]"
          onChange={(e) => props.onChange({ ...node, title: e.target.value }, false)}
          onBlur={(e) => props.onChange({ ...node, title: e.target.value }, true)} />
        <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium"
          style={{ background: `${NODE_META[node.type].color}22`, color: NODE_META[node.type].color }}>{props.numberedName}</span>
        <button type="button" aria-label="关闭详情" onClick={props.onClose}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-[var(--surface-3)]">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4">
        {(node.videoUrl || node.imageUrl) ? (
          <div className="overflow-hidden rounded-2xl bg-black">
            {node.videoUrl
              ? <VideoPlayer src={node.videoUrl} poster={node.posterUrl} title={props.numberedName} className="w-full" videoClassName="max-h-80 w-full object-contain" />
              : <ExpandableImage src={node.imageUrl ?? ""} title={props.numberedName} className="w-full" imgClassName="max-h-80 w-full object-contain" />}
          </div>
        ) : null}
        {node.audioUrl ? <audio src={node.audioUrl} controls className="w-full" aria-label={`${node.title} 音频`} /> : null}

        {node.type === "script" ? (<>
          {text("一句话梗概", "logline", { rows: 2 })}
          {text("类型", "genre", { rows: 1, placeholder: "如：都市短剧 / 自然纪录片" })}
          {text("剧本正文", "content", { rows: 12, placeholder: "场次、人物、动作、对白…" })}
          <div className="flex gap-2">
            <button type="button" className="flex-1 rounded-full bg-white py-2 text-sm font-medium text-black" onClick={() => props.onAction("breakdown")}>AI 拆分镜</button>
            <button type="button" className="chip flex-1 justify-center !py-2" onClick={() => props.onAction("extractAssets")}>提取角色/场景</button>
          </div>
        </>) : null}

        {node.type === "shot" ? (<>
          <div className="grid grid-cols-2 gap-2.5">
            {select("景别", "shotType", SHOT_TYPES)}
            {select("运镜", "camera", CAMERA_MOVES)}
            <label className="block">
              <span className="mb-1 block text-xs text-[var(--dim)]">时长（秒）</span>
              <input {...FIELDS.aiShotPrompts.durationSec} aria-label="时长秒" value={d.durationSec ?? 5} className="field"
                onChange={(e) => set({ durationSec: Math.min(30, Math.max(1, Number(e.target.value) || 5)) }, false)}
                onBlur={() => set({}, true)} />
            </label>
            {select("状态", "status", SHOT_STATUSES)}
            {select("目标清晰度", "resolution", [...RESOLUTIONS])}
          </div>
          {text("画面描述", "description", { rows: 3, placeholder: "这一镜发生了什么" })}
          {text("对白", "dialogue", { rows: 2 })}
          {text("声音 / 音乐", "sound", { rows: 2 })}
          <div>
            <span className="mb-1.5 block text-xs text-[var(--dim)]">出场角色（保持一致性）</span>
            <div className="flex flex-wrap gap-1.5">
              {props.characterOptions.length === 0 ? <span className="text-xs text-[var(--faint)]">先建角色节点或从剧本提取</span> : null}
              {props.characterOptions.map((c) => {
                const active = (d.characterRefs ?? []).some((r) => r.id === c.id);
                return (
                  <button key={c.id} type="button" aria-pressed={active}
                    className={`chip ${active ? "!bg-white !text-black" : ""}`}
                    onClick={() => set({ characterRefs: active ? (d.characterRefs ?? []).filter((r) => r.id !== c.id) : [...(d.characterRefs ?? []), c] })}>
                    {active ? <Check className="h-3 w-3" aria-hidden /> : null}{c.name}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <span className="mb-1.5 block text-xs text-[var(--dim)]">所在场景</span>
            <div className="flex flex-wrap gap-1.5">
              {props.sceneOptions.length === 0 ? <span className="text-xs text-[var(--faint)]">先建场景节点或从剧本提取</span> : null}
              {props.sceneOptions.map((s) => {
                const active = d.sceneRef?.id === s.id;
                return (
                  <button key={s.id} type="button" aria-pressed={active}
                    className={`chip ${active ? "!bg-white !text-black" : ""}`}
                    onClick={() => set({ sceneRef: active ? null : s })}>
                    {active ? <Check className="h-3 w-3" aria-hidden /> : null}{s.name}
                  </button>
                );
              })}
            </div>
          </div>
          {text("分镜图提示词", "visualPrompt", { rows: 4, optimize: "image" })}
          {text("视频提示词", "videoPrompt", { rows: 4, optimize: "video" })}
          {text("负面提示词", "negativePrompt", { rows: 2 })}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="chip !py-2" onClick={() => props.onAction("shotPrompts")}><Wand2 className="h-3.5 w-3.5" aria-hidden />AI 写提示词</button>
            <button type="button" className="chip !py-2" onClick={() => props.onAction("generateImage")}><ImageIcon className="h-3.5 w-3.5" aria-hidden />生成分镜图</button>
            <button type="button" className="chip !py-2" onClick={() => props.onAction("generateVideo")}><Play className="h-3.5 w-3.5" aria-hidden />生成视频</button>
            <button type="button" className="chip !py-2" onClick={() => props.onAction("extractTailFrame")}><Film className="h-3.5 w-3.5" aria-hidden />视频尾帧</button>
            <button type="button" className="chip !py-2" onClick={() => props.onAction("generateVoice")}>生成配音</button>
          </div>
        </>) : null}

        {node.type === "character" ? (<>
          {text("外貌", "appearance", { rows: 3, placeholder: "年龄、脸型、发型、标志性特征" })}
          {text("服装", "outfit", { rows: 2, placeholder: "常穿服装，写具体颜色款式" })}
          {text("性格", "personality", { rows: 2 })}
          {text("音色", "voiceDesc", { rows: 1, placeholder: "如：清亮的年轻女声" })}
          {text("一致性提示词", "prompt", { rows: 4, optimize: "character", placeholder: "把外貌服装写全，每个镜头引用同一段" })}
        </>) : null}
        {node.type === "scene" ? (<>
          {text("地点", "location", { rows: 2 })}
          {text("时间", "timeOfDay", { rows: 1, placeholder: "如：黄昏 / 极夜" })}
          {text("氛围", "mood", { rows: 2 })}
          {text("场景提示词", "prompt", { rows: 4, optimize: "scene" })}
        </>) : null}
        {node.type === "prop" ? (<>
          {text("描述", "description", { rows: 3, placeholder: "外观、颜色、材质、标志性细节" })}
          {text("提示词", "prompt", { rows: 3, optimize: "image" })}
        </>) : null}
        {node.type === "image" || node.type === "video" ? (<>
          {text(node.type === "video" ? "视频提示词" : "图片提示词", "prompt", { rows: 4, optimize: node.type === "video" ? "video" : "image" })}
          {text("说明", "caption", { rows: 2 })}
          <div className="grid grid-cols-2 gap-2.5">
            {node.type === "video" ? (
              <label className="block">
                <span className="mb-1 block text-xs text-[var(--dim)]">时长（秒）</span>
                <input {...FIELDS.aiGenerateVideo.durationSec} aria-label="时长秒" value={d.durationSec ?? 10} className="field"
                  onChange={(e) => set({ durationSec: Math.min(15, Math.max(3, Number(e.target.value) || 10)) }, false)}
                  onBlur={() => set({}, true)} />
              </label>
            ) : null}
            {select("目标清晰度", "resolution", [...RESOLUTIONS])}
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--faint)]">
            清晰度为目标值，随生成参数传给 Muse 生成任务；通道不能精确指定分辨率，实际以成品为准。比例、清晰度、时长也可在底部生成台的参数按钮里统一设置。
          </p>
          {node.type === "video" ? (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="chip !py-2" onClick={() => props.onAction("extractTailFrame")}>
                <Film className="h-3.5 w-3.5" aria-hidden />视频尾帧
              </button>
              <span className="text-[11px] text-[var(--faint)]">
                {node.videoUrl ? "提取最后一帧生成下游图片节点，可 @引用作下一段首帧" : "还没成片时先建待提取节点，生成后自动提取"}
              </span>
            </div>
          ) : null}
          {node.type === "image" && d.tailFrameSourceId ? (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="chip !py-2" onClick={() => props.onAction("extractTailFrame")}>
                <Film className="h-3.5 w-3.5" aria-hidden />重新提取尾帧
              </button>
              <span className="text-[11px] text-[var(--faint)]">
                {d.tailFrameState === "done"
                  ? `已提取${d.tailFrameSourceName ?? "源视频"}最后一帧，可 @${props.numberedName} 引用作下一段首帧`
                  : d.tailFrameState === "failed"
                    ? `提取失败${d.tailFrameError ? `：${d.tailFrameError}` : ""}`
                    : `等待${d.tailFrameSourceName ?? "源视频"}生成完成，成片后自动提取`}
              </span>
            </div>
          ) : null}
        </>) : null}
        {node.type === "audio" ? (<>
          {text("配音文本", "text", { rows: 4 })}
          {text("音色描述", "voiceDesc", { rows: 2, placeholder: "如：低沉沉稳的男声旁白，纪录片腔调" })}
        </>) : null}
        {node.type === "prompt" ? text("提示词", "prompt", { rows: 6, optimize: "general" }) : null}
        {node.type === "note" ? text("备注", "content", { rows: 6 }) : null}
        {node.type === "group" ? <p className="text-sm leading-relaxed text-[var(--dim)]">分组框：把节点拖进框内，拖动分组标题区域可整组移动。双击标题可改名。</p> : null}

        <div className="flex flex-wrap gap-2 border-t border-[var(--border)] pt-3.5">
          {["image", "video", "audio", "shot", "character", "scene", "prop"].includes(node.type) ? (
            <button type="button" className="chip" onClick={() => props.onAction("upload")}><Upload className="h-3.5 w-3.5" aria-hidden />上传素材</button>
          ) : null}
          {["character", "scene", "prop"].includes(node.type) ? (
            <button type="button" className="chip" onClick={() => props.onAction("saveAsset")}><Library className="h-3.5 w-3.5" aria-hidden />存入资产库</button>
          ) : null}
          <button type="button" className="chip" onClick={() => props.onAction("duplicate")}><Copy className="h-3.5 w-3.5" aria-hidden />复制节点</button>
          <button type="button" className="chip !text-[var(--danger)]" onClick={() => { props.onAction("delete"); props.onClose(); }}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden />删除节点
          </button>
        </div>
      </div>
    </>
  );
}

// --------------------------------------------------------------------- dialogs
function TopButton(props: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={props.label} title={props.label} disabled={props.disabled} onClick={props.onClick}
      className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-[var(--surface-3)] disabled:opacity-30">
      {props.children}
    </button>
  );
}
function RailButton(props: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={props.label} title={props.label} aria-pressed={props.active} onClick={props.onClick}
      className={`flex h-10 w-10 items-center justify-center rounded-full ${props.active ? "bg-[var(--surface-3)] text-white" : "text-[var(--dim)] hover:bg-[var(--surface-3)] hover:text-white"}`}>
      {props.children}
    </button>
  );
}
function MenuItem(props: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={props.onClick}
      className="block w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface-3)]">
      {props.label}
    </button>
  );
}
function Toast(props: { toast: { id: number; text: string; error?: boolean } }) {
  return (
    <div key={props.toast.id} role="status"
      className={`rise fixed bottom-44 left-1/2 z-50 max-w-[92vw] -translate-x-1/2 rounded-full px-4 py-2.5 text-center text-sm shadow-[var(--shadow-pop)] md:bottom-40 ${props.toast.error ? "bg-[#3a1d22] text-[#ffb4b4]" : "bg-white text-black"}`}>
      {props.toast.text}
    </div>
  );
}
function DialogShell(props: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center" role="dialog" aria-modal="true" aria-label={props.title}
      onClick={props.onClose}>
      <div className="glass rise max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-3xl p-5 shadow-[var(--shadow-pop)]"
        onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center gap-2">
          <h2 className="text-base font-semibold">{props.title}</h2>
          <div className="flex-1" />
          <button type="button" aria-label="关闭" onClick={props.onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--surface-3)]">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        {props.children}
      </div>
    </div>
  );
}
function ConfirmDialog(props: { title: string; body: string; confirmLabel: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <DialogShell title={props.title} onClose={props.onClose}>
      <p className="text-sm leading-relaxed text-[var(--dim)]">{props.body}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="chip !px-4 !py-2" onClick={props.onClose}>取消</button>
        <button type="button" className="rounded-full bg-[var(--danger)] px-4 py-2 text-sm font-medium text-white"
          onClick={() => { props.onConfirm(); props.onClose(); }}>
          {props.confirmLabel}
        </button>
      </div>
    </DialogShell>
  );
}
function SearchDialog(props: { nodes: CanvasNode[]; onClose: () => void; onPick: (n: CanvasNode) => void }) {
  const [query, setQuery] = useState("");
  const numbered = numberedNodeNames(props.nodes);
  const results = props.nodes.filter((n) =>
    `${n.title} ${numbered.get(n.id) ?? ""} ${NODE_META[n.type].label} ${n.data.description ?? ""} ${n.data.content ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <DialogShell title="搜索节点" onClose={props.onClose}>
      <input autoFocus aria-label="搜索节点" value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder="输入标题、类型或内容…" className="field !rounded-full !py-2.5" />
      <div className="mt-3 max-h-80 space-y-1 overflow-y-auto">
        {results.length === 0 ? <p className="py-8 text-center text-sm text-[var(--dim)]">没有匹配的节点</p> : null}
        {results.map((n) => (
          <button key={n.id} type="button" onClick={() => props.onPick(n)}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-[var(--surface-3)]">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: `${NODE_META[n.type].color}22`, color: NODE_META[n.type].color }}>
              {NODE_ICONS[n.type]}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm">{displayNodeName(n, numbered.get(n.id) ?? NODE_META[n.type].label)}</span>
              <span className="block truncate text-xs text-[var(--faint)]">{numbered.get(n.id) ?? NODE_META[n.type].label} · {n.data.description || n.data.content || ""}</span>
            </span>
          </button>
        ))}
      </div>
    </DialogShell>
  );
}
function AiWriteDialog(props: {
  onClose: () => void;
  onSubmit: (idea: string, genre: string, tone: string, durationLabel: string) => Promise<void>;
}) {
  const [idea, setIdea] = useState("");
  const [genre, setGenre] = useState("");
  const [tone, setTone] = useState("");
  const [durationLabel, setDurationLabel] = useState("1-3 分钟短片");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <DialogShell title="AI 写剧本" onClose={props.onClose}>
      <form className="space-y-3.5" onSubmit={async (e) => {
        e.preventDefault();
        if (idea.trim().length < 2) { setError("先写下你的想法，至少一句话"); return; }
        setBusy(true); setError("");
        try { await props.onSubmit(idea.trim(), genre.trim(), tone.trim(), durationLabel); props.onClose(); }
        catch (err) { setError(err instanceof Error ? err.message : "生成失败，请重试"); }
        finally { setBusy(false); }
      }}>
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--dim)]">你的想法 *</span>
          <textarea autoFocus aria-label="你的想法" value={idea} onChange={(e) => setIdea(e.target.value)} rows={3}
            placeholder="例如：雪山之巅，旅人独行寻找失落的气象站，云海之上无人机一镜到底…"
            className="field resize-none leading-relaxed" />
        </label>
        <div className="grid grid-cols-2 gap-2.5">
          <label className="block">
            <span className="mb-1 block text-xs text-[var(--dim)]">类型</span>
            <input aria-label="类型" value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="如：自然纪录片" className="field" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-[var(--dim)]">基调</span>
            <input aria-label="基调" value={tone} onChange={(e) => setTone(e.target.value)} placeholder="如：孤寂、壮阔" className="field" />
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--dim)]">时长</span>
          <select aria-label="时长" value={durationLabel} onChange={(e) => setDurationLabel(e.target.value)} className="field">
            {["15-30 秒广告", "1-3 分钟短片", "3-5 分钟短剧一集", "5-10 分钟"].map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        {error ? <p className="text-sm text-[var(--danger)]">{error}</p> : null}
        <button type="submit" disabled={busy}
          className="flex w-full items-center justify-center gap-2 rounded-full bg-white py-2.5 text-sm font-medium text-black hover:bg-white/85 disabled:opacity-40">
          {busy ? <Loader2 className="spin-slow h-4 w-4" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
          {busy ? "正在写剧本…" : "生成剧本节点"}
        </button>
      </form>
    </DialogShell>
  );
}
function BreakdownDialog(props: {
  node: CanvasNode;
  onClose: () => void;
  onSubmit: (shotCount: number, saveAssets: boolean) => Promise<void>;
}) {
  const [shotCount, setShotCount] = useState(8);
  const [saveAssets, setSaveAssets] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <DialogShell title={`拆分镜：${props.node.title}`} onClose={props.onClose}>
      <form className="space-y-3.5" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true); setError("");
        try { await props.onSubmit(shotCount, saveAssets); props.onClose(); }
        catch (err) { setError(err instanceof Error ? err.message : "拆分失败，请重试"); }
        finally { setBusy(false); }
      }}>
        <p className="line-clamp-4 rounded-2xl bg-[var(--surface-2)] p-3 text-sm leading-relaxed text-[var(--dim)]">
          {props.node.data.content}
        </p>
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--dim)]">镜头数量（约）</span>
          <input aria-label="镜头数量" type="number" min={1} max={24} value={shotCount} className="field"
            onChange={(e) => setShotCount(Math.min(24, Math.max(1, Number(e.target.value) || 8)))} />
        </label>
        <label className="flex items-center gap-2.5 text-sm">
          <input type="checkbox" checked={saveAssets} onChange={(e) => setSaveAssets(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]" aria-label="同时存入资产库" />
          角色/场景/道具同时存入资产库
        </label>
        {error ? <p className="text-sm text-[var(--danger)]">{error}</p> : null}
        <button type="submit" disabled={busy}
          className="flex w-full items-center justify-center gap-2 rounded-full bg-white py-2.5 text-sm font-medium text-black hover:bg-white/85 disabled:opacity-40">
          {busy ? <Loader2 className="spin-slow h-4 w-4" aria-hidden /> : <Clapperboard className="h-4 w-4" aria-hidden />}
          {busy ? "AI 拆分镜中，通常需要一会儿…" : "开始拆分镜"}
        </button>
      </form>
    </DialogShell>
  );
}
function SettingsDialog(props: {
  project: Project;
  onClose: () => void;
  onSave: (patch: { name: string; description: string; aspectRatio: string; stylePrompt: string }) => Promise<void>;
  onDelete: () => void;
}) {
  const [name, setName] = useState(props.project.name);
  const [description, setDescription] = useState(props.project.description);
  const [aspectRatio, setAspectRatio] = useState(props.project.aspectRatio);
  const [stylePrompt, setStylePrompt] = useState(props.project.stylePrompt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <DialogShell title="项目设置" onClose={props.onClose}>
      <form className="space-y-3.5" onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim()) { setError("项目名不能为空"); return; }
        setBusy(true); setError("");
        try { await props.onSave({ name: name.trim(), description, aspectRatio, stylePrompt }); props.onClose(); }
        catch (err) { setError(err instanceof Error ? err.message : "保存失败"); }
        finally { setBusy(false); }
      }}>
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--dim)]">项目名称</span>
          <input {...FIELDS.updateProject.name} aria-label="项目名称" value={name} onChange={(e) => setName(e.target.value)} className="field" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--dim)]">简介</span>
          <textarea {...FIELDS.updateProject.description} aria-label="简介" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} className="field resize-none" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--dim)]">画幅</span>
          <div className="flex flex-wrap gap-1.5">
            {ASPECT_RATIOS.map((a) => (
              <button key={a} type="button" aria-pressed={aspectRatio === a} onClick={() => setAspectRatio(a)}
                className={`chip !px-3.5 !py-1.5 ${aspectRatio === a ? "!bg-white !text-black" : ""}`}>{a}</button>
            ))}
          </div>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--dim)]">全局风格提示词（生成时自动带上）</span>
          <textarea {...FIELDS.updateProject.stylePrompt} aria-label="全局风格提示词" value={stylePrompt} onChange={(e) => setStylePrompt(e.target.value)} rows={3}
            placeholder="如：电影级写实，极夜蓝调，胶片颗粒" className="field resize-none leading-relaxed" />
        </label>
        {error ? <p className="text-sm text-[var(--danger)]">{error}</p> : null}
        <button type="submit" disabled={busy}
          className="w-full rounded-full bg-white py-2.5 text-sm font-medium text-black hover:bg-white/85 disabled:opacity-40">
          {busy ? "保存中…" : "保存设置"}
        </button>
        <button type="button" onClick={props.onDelete}
          className="w-full rounded-full border border-red-500/30 py-2.5 text-sm text-[var(--danger)] hover:bg-red-500/10">
          删除这个项目
        </button>
      </form>
    </DialogShell>
  );
}
