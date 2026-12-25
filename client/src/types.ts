// Shared client types + node-type metadata for the canvas.

export type NodeType =
  | "script"
  | "shot"
  | "character"
  | "scene"
  | "prop"
  | "image"
  | "video"
  | "audio"
  | "prompt"
  | "note"
  | "group";

export interface RefSnapshot {
  id: string;
  name: string;
  prompt: string;
}

export interface ReferenceMediaMeta {
  kind: "image" | "video" | "audio";
  blobKey: string;
  fileName?: string;
}

export interface NodeData {
  content?: string;
  logline?: string;
  genre?: string;
  description?: string;
  dialogue?: string;
  sound?: string;
  shotType?: string;
  camera?: string;
  durationSec?: number;
  order?: number;
  status?: string;
  visualPrompt?: string;
  videoPrompt?: string;
  negativePrompt?: string;
  prompt?: string;
  appearance?: string;
  outfit?: string;
  personality?: string;
  voiceDesc?: string;
  location?: string;
  timeOfDay?: string;
  mood?: string;
  text?: string;
  target?: string;
  color?: string;
  caption?: string;
  aspectRatio?: string;
  /** 目标清晰度：480P / 720P / 1080P / 4K，随生成参数传递。 */
  resolution?: Resolution;
  assetId?: string;
  characterRefs?: RefSnapshot[];
  sceneRef?: RefSnapshot | null;
  imageBlobKey?: string | null;
  imageMime?: string | null;
  videoBlobKey?: string | null;
  videoMime?: string | null;
  /** 视频封面帧：先显示封面图，视频加载慢时不黑屏。 */
  posterBlobKey?: string | null;
  posterMime?: string | null;
  audioBlobKey?: string | null;
  audioMime?: string | null;
  referenceMedia?: ReferenceMediaMeta[];
  genStatus?: string;
  /** 视频尾帧图片节点：源视频节点 id，成片出现后自动提取最后一帧回填。 */
  tailFrameSourceId?: string;
  /** 尾帧来源的编号名（如 视频1），创建/提取时记录，用于标题与说明。 */
  tailFrameSourceName?: string;
  /** pending=待提取（源视频未成片或提取中） done=已提取 failed=提取失败可重试。 */
  tailFrameState?: "pending" | "done" | "failed";
  tailFrameError?: string;
  /** 已提取的那一版源视频 blobKey；源视频重新生成后据此自动刷新尾帧。 */
  tailFrameSourceVideoBlobKey?: string | null;
  /** 本节点上由提取写入的图片 blobKey；用户换过图则不再自动覆盖。 */
  tailFrameImageBlobKey?: string | null;
  [key: string]: unknown;
}

export interface CanvasNode {
  id: string;
  type: NodeType;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  zIndex: number;
  data: NodeData;
  imageUrl: string | null;
  videoUrl: string | null;
  audioUrl: string | null;
  posterUrl?: string | null;
}

export interface CanvasEdge {
  id: string;
  fromId: string;
  toId: string;
  label: string;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  aspectRatio: string;
  stylePrompt: string;
  createdAt: string;
  updatedAt: string;
}

export interface Asset {
  id: string;
  kind: string;
  name: string;
  description: string;
  prompt: string;
  imageBlobKey: string | null;
  imageUrl: string | null;
  data: Record<string, unknown>;
  updatedAt: string;
}

export interface Job {
  id: string;
  projectId: string;
  nodeId: string | null;
  kind: string;
  status: string;
  prompt: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NodeMeta {
  label: string;
  color: string;
  defaultW: number;
  defaultH: number;
  defaultTitle: string;
  hint: string;
}

export const NODE_META: Record<NodeType, NodeMeta> = {
  script: {
    label: "剧本",
    color: "#8b6cff",
    defaultW: 380,
    defaultH: 460,
    defaultTitle: "新剧本",
    hint: "写故事或让 AI 写，再一键拆分镜",
  },
  shot: {
    label: "分镜",
    color: "#2dd4bf",
    defaultW: 340,
    defaultH: 420,
    defaultTitle: "新镜头",
    hint: "单个分镜：景别、运镜、提示词、出图出视频",
  },
  character: {
    label: "角色",
    color: "#f472b6",
    defaultW: 300,
    defaultH: 360,
    defaultTitle: "新角色",
    hint: "外貌服装一致性，跨镜头复用",
  },
  scene: {
    label: "场景",
    color: "#4ade80",
    defaultW: 300,
    defaultH: 320,
    defaultTitle: "新场景",
    hint: "地点、时间、氛围",
  },
  prop: {
    label: "道具",
    color: "#fb923c",
    defaultW: 300,
    defaultH: 280,
    defaultTitle: "新道具",
    hint: "关键物件的一致性描述",
  },
  image: {
    label: "图片",
    color: "#60a5fa",
    defaultW: 340,
    defaultH: 340,
    defaultTitle: "图片",
    hint: "上传或 AI 生成一张图",
  },
  video: {
    label: "视频",
    color: "#22d3ee",
    defaultW: 380,
    defaultH: 340,
    defaultTitle: "视频",
    hint: "上传或 AI 生成一段视频",
  },
  audio: {
    label: "音频",
    color: "#facc15",
    defaultW: 320,
    defaultH: 240,
    defaultTitle: "配音",
    hint: "旁白、对白配音或音效",
  },
  prompt: {
    label: "文本",
    color: "#a78bfa",
    defaultW: 320,
    defaultH: 260,
    defaultTitle: "文本",
    hint: "写提示词或文案，连到图片/视频节点作为输入",
  },
  note: {
    label: "备注",
    color: "#f5b544",
    defaultW: 260,
    defaultH: 200,
    defaultTitle: "备注",
    hint: "随手记想法",
  },
  group: {
    label: "分组框",
    color: "#9c9ca8",
    defaultW: 720,
    defaultH: 520,
    defaultTitle: "分组",
    hint: "框住一组节点，拖动整组移动",
  },
};

export const NODE_TYPES = Object.keys(NODE_META) as NodeType[];

// ------------------------------------------------------- canvas numbering
// Every module on the canvas carries a full numbered name — 图片1、图片2、
// 视频1、音频1、文本1… — counted per type in canvas order (shots follow
// their shot order), so two image nodes are never both just “图片”.
export const NODE_NUMBER_LABELS: Record<NodeType, string> = {
  script: "剧本",
  shot: "分镜",
  character: "角色",
  scene: "场景",
  prop: "道具",
  image: "图片",
  video: "视频",
  audio: "音频",
  prompt: "文本",
  note: "备注",
  group: "分组",
};

export function numberedNodeNames(nodes: CanvasNode[]): Map<string, string> {
  const names = new Map<string, string>();
  const counters: Partial<Record<NodeType, number>> = {};
  const shotRank = new Map(sortedShots(nodes).map((n, i) => [n.id, i + 1]));
  for (const node of nodes) {
    const next =
      node.type === "shot"
        ? (shotRank.get(node.id) ?? (counters.shot ?? 0) + 1)
        : (counters[node.type] ?? 0) + 1;
    counters[node.type] = Math.max(counters[node.type] ?? 0, next);
    names.set(node.id, `${NODE_NUMBER_LABELS[node.type]}${next}`);
  }
  return names;
}

const GENERIC_NODE_TITLE =
  /^(图片|视频|音频|配音|文本|剧本|分镜|角色|场景|道具|备注|分组|新剧本|新镜头|新角色|新场景|新道具)\d*$/;

/**
 * What a node is called on the canvas: a node the user renamed keeps its
 * name (the numbered name still shows as a badge); a node still carrying a
 * generic default title (“图片”, “配音”…) is called by its numbered name.
 */
export function displayNodeName(node: CanvasNode, numberedName: string): string {
  const title = node.title.trim();
  if (!title || GENERIC_NODE_TITLE.test(title)) return numberedName;
  return title;
}

// ---------------------------------------------------------- generation refs
// References are named by kind + ordinal within that kind （图片1、图片2、
// 视频1、音频1…) so a prompt can point at one unambiguously with @图片1.
// The same list drives the dock chips, the composed prompt, the prompt pack
// and the payload sent to the video-generation task — one numbering, no drift.
export type GenerationReferenceKind =
  | "image"
  | "video"
  | "audio"
  | "text"
  | "character"
  | "scene"
  | "prop"
  | "shot"
  | "script";

export interface GenerationReference {
  id: string;
  kind: GenerationReferenceKind;
  /** Internal generation name, e.g. 图片1 / 视频1 / 音频1 (per-kind order). */
  label: string;
  /** Canvas numbered name of the source module （图片1/音频1…), when it has one.
   *  This is the name the user writes after @ in a prompt. */
  canvasName?: string;
  title: string;
  sourceType: string;
  sourceNodeId: string | null;
  url: string | null;
  prompt: string;
}

export const REFERENCE_KIND_LABELS: Record<GenerationReferenceKind, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
  text: "文本",
  character: "角色",
  scene: "场景",
  prop: "道具",
  shot: "分镜",
  script: "剧本",
};

export const REFERENCE_MAPPING_MARKER =
  "参考素材编号（提示词中的 @编号必须严格对应，不要互换）：";

const cleanRefText = (value: string | undefined | null): string =>
  (value ?? "").trim();

const joinRefText = (parts: (string | undefined | null)[]): string =>
  [...new Set(parts.map(cleanRefText).filter(Boolean))].join("\n");

export function nodeReferenceText(
  node: CanvasNode,
  kind: GenerationReferenceKind,
): string {
  const d = node.data;
  switch (kind) {
    case "image":
      return joinRefText([
        d.visualPrompt,
        d.prompt,
        [d.appearance, d.outfit].filter(Boolean).join("，"),
        [d.location, d.timeOfDay, d.mood].filter(Boolean).join("，"),
        d.description,
        d.caption,
      ]);
    case "video":
      return joinRefText([
        d.videoPrompt,
        d.prompt,
        [d.shotType, d.camera].filter(Boolean).join("，"),
        d.description,
        d.caption,
      ]);
    case "audio":
      return joinRefText([d.dialogue, d.sound, d.text, d.voiceDesc, d.caption]);
    case "character":
      return joinRefText([
        d.prompt,
        [d.appearance, d.outfit].filter(Boolean).join("，"),
        d.personality,
        d.description,
      ]);
    case "scene":
      return joinRefText([
        d.prompt,
        [d.location, d.timeOfDay, d.mood].filter(Boolean).join("，"),
        d.description,
      ]);
    case "prop":
      return joinRefText([d.prompt, d.description]);
    case "shot":
      return joinRefText([
        d.description,
        d.visualPrompt,
        d.videoPrompt,
        d.dialogue,
        d.sound,
      ]);
    case "script":
      return joinRefText([d.logline, d.content]);
    case "text":
      return joinRefText([d.prompt, d.content, d.text, d.description, d.caption]);
  }
}

/**
 * Build the ordered reference list for generating from `target`.
 * Order: the target's own media first (its storyboard image is 图片1, an
 * uploaded reference video/audio keeps its slot), then upstream nodes in
 * connection order, then the shot's character/scene snapshots. Numbering is
 * per kind, so images, videos and audios never share a counter.
 */
export function buildGenerationReferences(
  target: CanvasNode,
  upstream: CanvasNode[],
  contextNodes: CanvasNode[] = [],
  assets: Asset[] = [],
): GenerationReference[] {
  const refs: GenerationReference[] = [];
  const byId = new Map<string, GenerationReference>();
  const counters: Partial<Record<GenerationReferenceKind, number>> = {};

  const add = (input: Omit<GenerationReference, "label">): GenerationReference => {
    const existing = byId.get(input.id);
    if (existing) {
      if (!existing.url && input.url) existing.url = input.url;
      if (!existing.prompt && input.prompt) existing.prompt = input.prompt;
      if (!existing.sourceNodeId && input.sourceNodeId) {
        existing.sourceNodeId = input.sourceNodeId;
      }
      return existing;
    }
    const next = (counters[input.kind] ?? 0) + 1;
    counters[input.kind] = next;
    const ref: GenerationReference = {
      ...input,
      title: input.title.replace(/\s+/g, " ").trim() || REFERENCE_KIND_LABELS[input.kind],
      label: `${REFERENCE_KIND_LABELS[input.kind]}${next}`,
    };
    refs.push(ref);
    byId.set(ref.id, ref);
    return ref;
  };

  const uploadedMeta = (node: CanvasNode, kind: ReferenceMediaMeta["kind"]) =>
    node.data.referenceMedia?.find((m) => m.kind === kind);

  const addNode = (node: CanvasNode, own: boolean) => {
    let added = 0;
    const titleFor = (kind: ReferenceMediaMeta["kind"]) =>
      (own ? uploadedMeta(node, kind)?.fileName : undefined) || node.title;

    // A video node's image is just its poster once a video exists; the
    // target's own image is its first-frame/storyboard reference.
    if (node.imageUrl && !(node.type === "video" && node.videoUrl && !own)) {
      add({
        id: `node:${node.id}:image`,
        kind: "image",
        title: titleFor("image"),
        sourceType: node.type,
        sourceNodeId: node.id,
        url: node.imageUrl,
        prompt: nodeReferenceText(node, "image"),
      });
      added += 1;
    }
    // The target's own video is normally its previous output, not a
    // reference — unless the user uploaded it as one (metadata survives
    // until a generated video replaces it).
    const ownVideoMeta = uploadedMeta(node, "video");
    const ownUploadedVideo =
      own &&
      Boolean(node.videoUrl) &&
      Boolean(ownVideoMeta?.blobKey) &&
      ownVideoMeta?.blobKey === node.data.videoBlobKey;
    if (node.videoUrl && (!own || ownUploadedVideo)) {
      add({
        id: `node:${node.id}:video`,
        kind: "video",
        title: titleFor("video"),
        sourceType: node.type,
        sourceNodeId: node.id,
        url: node.videoUrl,
        prompt: nodeReferenceText(node, "video"),
      });
      added += 1;
    }
    // Audio sitting on the target (uploaded reference or generated voice)
    // is the soundtrack/voice reference for the next video.
    if (
      node.audioUrl &&
      (!own || ["shot", "image", "video"].includes(target.type))
    ) {
      add({
        id: `node:${node.id}:audio`,
        kind: "audio",
        title: titleFor("audio"),
        sourceType: node.type,
        sourceNodeId: node.id,
        url: node.audioUrl,
        prompt: nodeReferenceText(node, "audio"),
      });
      added += 1;
    }

    if (added === 0 && !own) {
      const kind: GenerationReferenceKind =
        node.type === "character"
          ? "character"
          : node.type === "scene"
            ? "scene"
            : node.type === "prop"
              ? "prop"
              : node.type === "image"
                ? "image"
                : node.type === "video"
                  ? "video"
                  : node.type === "audio"
                    ? "audio"
                    : node.type === "shot"
                      ? "shot"
                      : node.type === "script"
                        ? "script"
                        : "text";
      // Always register the upstream node, even an empty text/note node:
      // the user may have @-mentioned it by its canvas name, and the
      // mention must resolve to this reference instead of erroring.
      add({
        id: `node:${node.id}:${kind}`,
        kind,
        title: node.title,
        sourceType: node.type,
        sourceNodeId: node.id,
        url: null,
        prompt: nodeReferenceText(node, kind),
      });
    }
  };

  addNode(target, true);
  for (const node of upstream) {
    if (node.id !== target.id) addNode(node, false);
  }

  const addSnapshot = (snapshot: RefSnapshot, kind: "character" | "scene") => {
    const asset = assets.find((a) => a.id === snapshot.id);
    const resolved = contextNodes.find(
      (n) => n.id === snapshot.id || n.data.assetId === snapshot.id,
    );
    const imageUrl = resolved?.imageUrl ?? asset?.imageUrl ?? null;
    const prompt =
      cleanRefText(snapshot.prompt) ||
      cleanRefText(asset?.prompt) ||
      (resolved ? nodeReferenceText(resolved, "image") : "");
    if (imageUrl) {
      add({
        id: resolved ? `node:${resolved.id}:image` : `asset:${snapshot.id}:image`,
        kind: "image",
        title: snapshot.name,
        sourceType: kind,
        sourceNodeId: resolved?.id ?? null,
        url: imageUrl,
        prompt,
      });
    } else {
      add({
        id: resolved ? `node:${resolved.id}:${kind}` : `asset:${snapshot.id}:${kind}`,
        kind,
        title: snapshot.name,
        sourceType: kind,
        sourceNodeId: resolved?.id ?? null,
        url: null,
        prompt,
      });
    }
  };
  for (const snapshot of target.data.characterRefs ?? []) {
    addSnapshot(snapshot, "character");
  }
  if (target.data.sceneRef) addSnapshot(target.data.sceneRef, "scene");

  return refs;
}

/**
 * Replace every `@token` mention in a prompt, but never when a digit
 * immediately follows the token: `@图片` (a node's default title) must not
 * match inside `@图片1` — rewriting that prefix to `@图片1` used to leave
 * the original digit behind and produce a phantom `@图片11`. The same
 * guard keeps `@图片1` from matching inside a real `@图片11`.
 */
export function replaceMentionToken(
  text: string,
  token: string,
  replacement: string,
): string {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`${escaped}(?!\\d)`, "g"), () => replacement);
}

export function stripReferenceMappingBlock(text: string): string {
  const index = text.indexOf(REFERENCE_MAPPING_MARKER);
  return (index >= 0 ? text.slice(0, index) : text).trim();
}

/**
 * Normalize a user prompt against the reference list: drop any previously
 * appended mapping block, rewrite legacy @标题 mentions to the canonical
 * @图片1 form, and report @编号 tokens that match no current reference.
 */
export function prepareReferencePrompt(
  base: string,
  refs: GenerationReference[],
): { prompt: string; unknownTokens: string[] } {
  let prompt = stripReferenceMappingBlock(base);
  const titleCounts = new Map<string, number>();
  for (const ref of refs) {
    titleCounts.set(ref.title, (titleCounts.get(ref.title) ?? 0) + 1);
  }
  const labelPattern = /^(图片|视频|音频|文本|角色|场景|道具|分镜|剧本)\d+$/;
  for (const ref of [...refs].sort((a, b) => b.title.length - a.title.length)) {
    if (
      ref.title.length >= 2 &&
      titleCounts.get(ref.title) === 1 &&
      !labelPattern.test(ref.title)
    ) {
      prompt = replaceMentionToken(prompt, `@${ref.title}`, `@${ref.label}`);
    }
  }
  const labels = new Set(refs.map((r) => r.label));
  const unknownTokens = [
    ...new Set(
      [...prompt.matchAll(/@(图片|视频|音频|文本|角色|场景|道具|分镜|剧本|备注|分组)(\d+)/g)].map(
        (m) => `${m[1]}${m[2]}`,
      ),
    ),
  ]
    .filter((label) => !labels.has(label))
    .map((label) => `@${label}`);
  return { prompt, unknownTokens };
}

export function referenceSourceLabel(ref: GenerationReference): string {
  const meta = NODE_META[ref.sourceType as NodeType];
  return meta ? meta.label : REFERENCE_KIND_LABELS[ref.kind];
}

/** Mapping lines shared by the composed prompt and the prompt pack.
 *  `labelFor` overrides the `@编号` prefix (the prompt pack shows the
 *  canvas name the user wrote; generation prompts use the internal label). */
export function referenceMappingLines(
  refs: GenerationReference[],
  base = "",
  labelFor?: (ref: GenerationReference) => string,
): string[] {
  const descriptionLimit = refs.length > 12 ? 160 : refs.length > 6 ? 320 : 600;
  return refs.map((ref) => {
    const description = ref.prompt.trim();
    const showDescription =
      description && !base.includes(description.slice(0, 24));
    return `- ${labelFor ? labelFor(ref) : `@${ref.label}`}：${referenceSourceLabel(ref)}「${ref.title}」${
      showDescription ? `；${description.slice(0, descriptionLimit)}` : ""
    }`;
  });
}

// ------------------------------------------------------------- @ mentions
// In a prompt, @图片1 / @音频1 / @视频1 names the canvas module with that
// numbered name. Mentioning a module auto-connects it to the node whose
// prompt mentions it; removing the mention removes that auto edge. Auto
// edges carry the mention itself as their label ("@图片1", shown on the
// canvas), which is how they are told apart from edges the user dragged
// by hand — manual edges are never removed by mention sync.
export const PROMPT_FIELDS = ["prompt", "visualPrompt", "videoPrompt"] as const;

export function nodePromptText(node: CanvasNode): string {
  return PROMPT_FIELDS.map((f) => String(node.data[f] ?? "")).join("\n");
}

const MENTION_PATTERN =
  /@(图片|视频|音频|文本|角色|场景|道具|分镜|剧本|备注|分组)(\d+)/g;
const AUTO_EDGE_LABEL_PATTERN =
  /^@(图片|视频|音频|文本|角色|场景|道具|分镜|剧本|备注|分组)\d+$/;

/** Ordered, de-duplicated @编号 labels mentioned in a text. */
export function mentionLabelsIn(text: string): string[] {
  return [
    ...new Set(
      [...text.matchAll(MENTION_PATTERN)].map((m) => `${m[1]}${m[2]}`),
    ),
  ];
}

export function isAutoReferenceEdge(edge: CanvasEdge): boolean {
  return AUTO_EDGE_LABEL_PATTERN.test(edge.label.trim());
}

/**
 * Reconcile auto-reference edges for the given target nodes against the
 * @编号 mentions in their prompts. Adds an edge from each mentioned module
 * to the target (unless already connected, manually or automatically —
 * never a duplicate), drops auto edges whose mention was deleted, and
 * leaves manual edges untouched. Returns the original array when nothing
 * changed.
 */
export function syncAutoReferenceEdges(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  targetIds: Iterable<string>,
): CanvasEdge[] {
  const targets = new Set(targetIds);
  if (targets.size === 0) return edges;
  const numbered = numberedNodeNames(nodes);
  const nodeByName = new Map<string, CanvasNode>();
  for (const node of nodes) {
    const name = numbered.get(node.id);
    if (name) nodeByName.set(name, node);
  }

  let changed = false;
  let next = edges;
  for (const targetId of targets) {
    const target = nodes.find((n) => n.id === targetId);
    if (!target || target.type === "group") continue;
    const desired: CanvasNode[] = [];
    for (const label of mentionLabelsIn(nodePromptText(target))) {
      const source = nodeByName.get(label);
      if (source && source.id !== targetId && source.type !== "group") {
        desired.push(source);
      }
    }
    const desiredIds = new Set(desired.map((n) => n.id));
    const manualFromIds = new Set(
      next
        .filter((e) => e.toId === targetId && !isAutoReferenceEdge(e))
        .map((e) => e.fromId),
    );

    const kept: CanvasEdge[] = [];
    for (const edge of next) {
      if (edge.toId !== targetId || !isAutoReferenceEdge(edge)) {
        kept.push(edge);
        continue;
      }
      if (!desiredIds.has(edge.fromId) || manualFromIds.has(edge.fromId)) {
        changed = true; // mention deleted, or a manual edge covers it
        continue;
      }
      const label = `@${numbered.get(edge.fromId) ?? ""}`;
      if (edge.label !== label) {
        changed = true;
        kept.push({ ...edge, label });
      } else {
        kept.push(edge);
      }
    }
    const connectedIds = new Set(
      kept.filter((e) => e.toId === targetId).map((e) => e.fromId),
    );
    for (const source of desired) {
      if (connectedIds.has(source.id)) continue;
      changed = true;
      kept.push({
        id: uid(),
        fromId: source.id,
        toId: targetId,
        label: `@${numbered.get(source.id) ?? ""}`,
      });
      connectedIds.add(source.id);
    }
    next = kept;
  }
  return changed ? next : edges;
}

const PREFERRED_REF_KINDS: Record<NodeType, GenerationReferenceKind[]> = {
  image: ["image"],
  video: ["video", "image"],
  audio: ["audio"],
  character: ["image", "character", "audio"],
  scene: ["image", "scene"],
  prop: ["image", "prop"],
  prompt: ["text", "image"],
  shot: ["image", "video", "audio", "shot"],
  script: ["script", "text"],
  note: ["text"],
  group: [],
};

/**
 * Translate @画布编号 mentions in a user prompt to the internal generation
 * reference labels (@图片1 in the prompt may be the second image reference
 * once the target's own storyboard image is counted). Mentions that name
 * no canvas module are reported so generation can stop instead of
 * pointing at the wrong asset.
 */
export function translateMentionsForGeneration(
  base: string,
  nodes: CanvasNode[],
  refs: GenerationReference[],
): { prompt: string; unknownTokens: string[] } {
  let prompt = stripReferenceMappingBlock(base);
  const numbered = numberedNodeNames(nodes);
  const nodeByName = new Map<string, CanvasNode>();
  for (const node of nodes) {
    const name = numbered.get(node.id);
    if (name) nodeByName.set(name, node);
  }

  const unknownTokens: string[] = [];
  const replacements: { placeholder: string; label: string }[] = [];
  for (const label of mentionLabelsIn(prompt)) {
    const source = nodeByName.get(label);
    const candidates = source
      ? refs.filter((r) => r.sourceNodeId === source.id)
      : [];
    const preferred = source
      ? PREFERRED_REF_KINDS[source.type]
          .map((kind) => candidates.find((r) => r.kind === kind))
          .find(Boolean)
      : undefined;
    const ref = preferred ?? candidates[0];
    if (!source || source.type === "group" || !ref) {
      unknownTokens.push(`@${label}`);
      continue;
    }
    const placeholder = `\u0000MENTION${replacements.length}\u0000`;
    replacements.push({ placeholder, label: ref.label });
    prompt = replaceMentionToken(prompt, `@${label}`, placeholder);
  }
  for (const { placeholder, label } of replacements) {
    prompt = prompt.split(placeholder).join(`@${label}`);
  }
  return { prompt, unknownTokens };
}

export const SHOT_TYPES = [
  "大远景",
  "远景",
  "全景",
  "中景",
  "近景",
  "特写",
  "大特写",
  "航拍",
  "主观镜头",
  "过肩镜头",
  "双人镜头",
  "空镜头",
];

export const CAMERA_MOVES = [
  "固定机位",
  "缓慢推近",
  "缓慢拉远",
  "左摇",
  "右摇",
  "上摇",
  "下摇",
  "跟拍",
  "环绕",
  "升降",
  "手持微晃",
  "一镜到底",
  "快速变焦",
  "无人机航拍推进",
];

export const SHOT_STATUSES = ["待生成", "已出图", "已出视频", "已完成"];

export const ASPECT_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];

/** 清晰度档位。生成通道不能精确指定分辨率，这是传给生成任务的目标值。 */
export const RESOLUTIONS = ["480P", "720P", "1080P", "4K"] as const;
export type Resolution = (typeof RESOLUTIONS)[number];
export const DEFAULT_RESOLUTION: Resolution = "720P";

export function resolutionOf(data: NodeData): Resolution {
  return (RESOLUTIONS as readonly string[]).includes(data.resolution ?? "")
    ? (data.resolution as Resolution)
    : DEFAULT_RESOLUTION;
}

export const uid = () => crypto.randomUUID();

export function orientationForAspect(aspect: string): "square" | "landscape" | "portrait" {
  if (aspect === "1:1") return "square";
  if (aspect === "9:16" || aspect === "3:4") return "portrait";
  return "landscape";
}

export function formatDuration(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = Math.round(totalSec % 60);
  return m > 0 ? `${m}分${s.toString().padStart(2, "0")}秒` : `${s}秒`;
}

export function sortedShots(nodes: CanvasNode[]): CanvasNode[] {
  return nodes
    .filter((n) => n.type === "shot")
    .sort((a, b) => (a.data.order ?? 9999) - (b.data.order ?? 9999) || a.y - b.y || a.x - b.x);
}
