// Actions for the infinite-canvas creation space.
//
// Canvas state (projects/nodes/edges) is user-owned and saved through
// syncCanvas; the server preserves media blob keys written by generation
// callbacks so a debounced client save can never wipe a just-finished
// video/image. AI text work goes through ctx.inference, image generation
// through ctx.tool.generate_media, and video/voice generation through a
// background agent task that calls attachGeneratedMedia back with the file.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

const uid = () => crypto.randomUUID();
const now = () => new Date();

const refSchema = z.object({
  id: z.string(),
  name: z.string(),
  prompt: z.string().default(""),
});

const nodeDataSchema = z.looseObject({
  content: z.string().optional(),
  logline: z.string().optional(),
  genre: z.string().optional(),
  description: z.string().optional(),
  dialogue: z.string().optional(),
  sound: z.string().optional(),
  shotType: z.string().optional(),
  camera: z.string().optional(),
  durationSec: z.number().optional(),
  order: z.number().optional(),
  status: z.string().optional(),
  visualPrompt: z.string().optional(),
  videoPrompt: z.string().optional(),
  negativePrompt: z.string().optional(),
  prompt: z.string().optional(),
  appearance: z.string().optional(),
  outfit: z.string().optional(),
  personality: z.string().optional(),
  voiceDesc: z.string().optional(),
  location: z.string().optional(),
  timeOfDay: z.string().optional(),
  mood: z.string().optional(),
  text: z.string().optional(),
  target: z.string().optional(),
  color: z.string().optional(),
  caption: z.string().optional(),
  aspectRatio: z.string().optional(),
  resolution: z.enum(["480P", "720P", "1080P", "4K"]).optional(),
  assetId: z.string().optional(),
  characterRefs: z.array(refSchema).optional(),
  sceneRef: refSchema.nullable().optional(),
  imageBlobKey: z.string().nullable().optional(),
  imageMime: z.string().nullable().optional(),
  videoBlobKey: z.string().nullable().optional(),
  videoMime: z.string().nullable().optional(),
  // 视频封面帧：节点先显示封面图，视频本体在手机网络上慢慢加载也不黑屏。
  posterBlobKey: z.string().nullable().optional(),
  posterMime: z.string().nullable().optional(),
  audioBlobKey: z.string().nullable().optional(),
  audioMime: z.string().nullable().optional(),
  referenceMedia: z
    .array(
      z.object({
        kind: z.enum(["image", "video", "audio"]),
        blobKey: z.string(),
        fileName: z.string().max(300).optional(),
      }),
    )
    .optional(),
  genStatus: z.string().optional(),
  // 视频尾帧图片节点：来源与提取状态，须随 syncCanvas 持久化，
  // 否则源视频生成完成后客户端无从知道要自动提取回填。
  tailFrameSourceId: z.string().optional(),
  tailFrameSourceName: z.string().max(120).optional(),
  tailFrameState: z.enum(["pending", "done", "failed"]).optional(),
  tailFrameError: z.string().max(500).optional(),
  tailFrameSourceVideoBlobKey: z.string().nullable().optional(),
  tailFrameImageBlobKey: z.string().nullable().optional(),
});
type NodeData = z.infer<typeof nodeDataSchema>;

const nodeInputSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1).max(32),
  title: z.string().max(300).default(""),
  x: z.number(),
  y: z.number(),
  w: z.number().min(80).max(4000),
  h: z.number().min(60).max(4000),
  zIndex: z.number().int().default(0),
  data: nodeDataSchema.default({}),
});
type NodeInput = z.infer<typeof nodeInputSchema>;

const edgeInputSchema = z.object({
  id: z.string().min(1),
  fromId: z.string().min(1),
  toId: z.string().min(1),
  label: z.string().max(120).default(""),
});

const nodeOutSchema = nodeInputSchema.extend({
  imageUrl: z.string().nullable(),
  videoUrl: z.string().nullable(),
  audioUrl: z.string().nullable(),
  posterUrl: z.string().nullable(),
});

const projectOutSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  aspectRatio: z.string(),
  stylePrompt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const jobOutSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  nodeId: z.string().nullable(),
  kind: z.string(),
  status: z.string(),
  prompt: z.string(),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

function parseData(raw: string): NodeData {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed as NodeData;
  } catch {
    /* fall through */
  }
  return {};
}

async function nodeOut(ctx: Ctx, row: typeof schema.nodes.$inferSelect) {
  const data = parseData(row.data);
  const [imageUrl, videoUrl, audioUrl, posterUrl] = await Promise.all([
    data.imageBlobKey ? ctx.blobs.getUrl(data.imageBlobKey) : Promise.resolve(null),
    data.videoBlobKey ? ctx.blobs.getUrl(data.videoBlobKey) : Promise.resolve(null),
    data.audioBlobKey ? ctx.blobs.getUrl(data.audioBlobKey) : Promise.resolve(null),
    data.posterBlobKey ? ctx.blobs.getUrl(data.posterBlobKey) : Promise.resolve(null),
  ]);
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    x: row.x,
    y: row.y,
    w: row.w,
    h: row.h,
    zIndex: row.zIndex,
    data,
    imageUrl,
    videoUrl,
    audioUrl,
    posterUrl,
  };
}

function projectOut(row: typeof schema.projects.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    aspectRatio: row.aspectRatio,
    stylePrompt: row.stylePrompt,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function jobOut(row: typeof schema.jobs.$inferSelect) {
  return {
    id: row.id,
    projectId: row.projectId,
    nodeId: row.nodeId,
    kind: row.kind,
    status: row.status,
    prompt: row.prompt,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function requireProject(ctx: Ctx, id: string) {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.projects).where(eq(schema.projects.id, id));
  if (!row) throw new Error("项目不存在，可能已被删除。");
  return row;
}

async function insertNodeRows(
  ctx: Ctx,
  projectId: string,
  inputs: NodeInput[],
  existing?: Map<string, NodeData>,
) {
  const db = ctx.db<typeof schema>();
  const statements: BatchItem<"sqlite">[] = [];
  for (const n of inputs) {
    const data: NodeData = { ...n.data };
    const prev = existing?.get(n.id);
    if (prev) {
      // A generation callback may have attached media after the client's
      // snapshot was taken; never let a stale save erase it.
      if (!data.imageBlobKey && prev.imageBlobKey) {
        data.imageBlobKey = prev.imageBlobKey;
        data.imageMime = prev.imageMime ?? null;
      }
      if (!data.videoBlobKey && prev.videoBlobKey) {
        data.videoBlobKey = prev.videoBlobKey;
        data.videoMime = prev.videoMime ?? null;
      }
      if (!data.audioBlobKey && prev.audioBlobKey) {
        data.audioBlobKey = prev.audioBlobKey;
        data.audioMime = prev.audioMime ?? null;
      }
      // Same for the poster frame (attachGeneratedMedia / attachPoster may
      // have written it after the client's snapshot) — but only while the
      // video it belongs to is still the node's video, so replacing the
      // video really does drop the old poster.
      if (!data.posterBlobKey && prev.posterBlobKey
        && (data.videoBlobKey ?? prev.videoBlobKey) === prev.videoBlobKey) {
        data.posterBlobKey = prev.posterBlobKey;
        data.posterMime = prev.posterMime ?? null;
      }
    }
    statements.push(
      db.insert(schema.nodes).values({
        id: n.id,
        projectId,
        type: n.type,
        title: n.title,
        x: n.x,
        y: n.y,
        w: n.w,
        h: n.h,
        zIndex: n.zIndex,
        data: JSON.stringify(data),
        createdAt: now(),
        updatedAt: now(),
      }),
    );
  }
  return statements;
}

async function runBatch(ctx: Ctx, statements: BatchItem<"sqlite">[]) {
  if (statements.length === 0) return;
  const db = ctx.db<typeof schema>();
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
}

const resolutionSchema = z.enum(["480P", "720P", "1080P", "4K"]);

// ------------------------------------------------------- AI 助手指挥台计划
// The bottom assistant turns one natural-language instruction into a list
// of canvas operations the client executes step by step (create / update /
// connect nodes, write & break down scripts, trigger generation). The
// model only plans; every effect happens through the same client paths a
// manual edit uses, so @自动连线、编号命名与保存逻辑保持一致。
const directorNodeTypeSchema = z.enum([
  "script", "shot", "character", "scene", "prop",
  "image", "video", "audio", "prompt", "note", "",
]);

const directorActionSchema = z.object({
  kind: z.enum([
    "create_node", "update_node", "connect",
    "write_script", "breakdown_script", "extract_assets", "generate",
  ]),
  /** Temporary id for a node this plan creates (n1、n2…), referenced later. */
  tempId: z.string().max(40).default(""),
  type: directorNodeTypeSchema.default(""),
  title: z.string().max(120).default(""),
  /** Existing node by canvas numbered name （图片1）/title, or a tempId. */
  targetRef: z.string().max(120).default(""),
  fromRef: z.string().max(120).default(""),
  toRef: z.string().max(120).default(""),
  label: z.string().max(60).default(""),
  generateKind: z.enum(["", "image", "video", "voice"]).default(""),
  shotCount: z.number().int().min(0).max(24).default(0),
  // Node fields (only the ones relevant to the node type are filled).
  content: z.string().max(12000).default(""),
  description: z.string().max(4000).default(""),
  prompt: z.string().max(6000).default(""),
  visualPrompt: z.string().max(6000).default(""),
  videoPrompt: z.string().max(6000).default(""),
  dialogue: z.string().max(2000).default(""),
  sound: z.string().max(1000).default(""),
  shotType: z.string().max(60).default(""),
  camera: z.string().max(200).default(""),
  appearance: z.string().max(2000).default(""),
  outfit: z.string().max(2000).default(""),
  personality: z.string().max(1000).default(""),
  location: z.string().max(1000).default(""),
  timeOfDay: z.string().max(200).default(""),
  mood: z.string().max(1000).default(""),
  text: z.string().max(4000).default(""),
  voiceDesc: z.string().max(500).default(""),
  durationSec: z.number().min(0).max(30).default(0),
  aspectRatio: z.string().max(16).default(""),
  resolution: z.enum(["", "480P", "720P", "1080P", "4K"]).default(""),
});

const directorPlanSchema = z.object({
  status: z.enum(["execute", "clarify"]),
  /** One or two sentences telling the user what will happen / the answer. */
  reply: z.string().max(2000),
  /** When status=clarify, the single question to ask before acting. */
  question: z.string().max(500).default(""),
  actions: z.array(directorActionSchema).max(30).default([]),
});

/** Persist the generation params actually used onto the node, so the
 * 比例/清晰度/时长 chosen in the dock survive even if a debounced canvas
 * sync has not landed yet. */
async function saveGenParamsToNode(
  ctx: Ctx,
  nodeId: string,
  patch: Partial<Pick<NodeData, "aspectRatio" | "resolution" | "durationSec">>,
) {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, nodeId));
  if (!row) return;
  const data = { ...parseData(row.data), ...patch };
  await db
    .update(schema.nodes)
    .set({ data: JSON.stringify(data), updatedAt: now() })
    .where(eq(schema.nodes.id, nodeId));
}

const MEDIA_FIELDS = [
  ["imageBlobKey", "imageMime"],
  ["videoBlobKey", "videoMime"],
  ["audioBlobKey", "audioMime"],
] as const;

async function attachMediaToNode(
  ctx: Ctx,
  nodeId: string,
  kind: "image" | "video" | "audio",
  blobKey: string,
  mimeType: string,
  opts?: { referenceFileName?: string; posterBlobKey?: string; posterMime?: string },
) {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, nodeId));
  if (!row) return false;
  const data = parseData(row.data);
  const [keyField, mimeField] =
    kind === "image" ? MEDIA_FIELDS[0] : kind === "video" ? MEDIA_FIELDS[1] : MEDIA_FIELDS[2];
  data[keyField] = blobKey;
  data[mimeField] = mimeType;
  if (kind === "video") {
    // A new video invalidates the old poster; use the delivered one when
    // present, otherwise the client captures a frame after first load.
    data.posterBlobKey = opts?.posterBlobKey ?? null;
    data.posterMime = opts?.posterBlobKey ? (opts.posterMime ?? "image/jpeg") : null;
  }
  // Uploaded media is an explicit generation reference （图片1/视频1/音频1);
  // generated media replaces it, so the old reference slot is cleared and a
  // fresh output is never mistaken for the reference it was made from.
  data.referenceMedia = [
    ...(data.referenceMedia ?? []).filter((m) => m.kind !== kind),
    ...(opts?.referenceFileName !== undefined
      ? [{ kind, blobKey, fileName: opts.referenceFileName }]
      : []),
  ];
  data.genStatus = "done";
  if (kind === "video" && row.type === "shot") data.status = "已出视频";
  if (kind === "image" && row.type === "shot" && (!data.status || data.status === "待生成")) {
    data.status = "已出图";
  }
  await db
    .update(schema.nodes)
    .set({ data: JSON.stringify(data), updatedAt: now() })
    .where(eq(schema.nodes.id, nodeId));
  return true;
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes(",") ? (b64.split(",").pop() ?? "") : b64;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const extForMime = (mime: string) =>
  ({
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mp4": "m4a",
    "audio/ogg": "ogg",
    "audio/webm": "webm",
    "audio/x-m4a": "m4a",
  })[mime] ?? "bin";

export const Actions = {
  // ------------------------------------------------------------- projects
  listProjects: defineAction({
    description: "列出全部创作项目及节点/镜头数量。",
    request: z.object({}),
    response: z.object({
      projects: z.array(
        projectOutSchema.extend({ nodeCount: z.number(), shotCount: z.number() }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.projects)
        .orderBy(desc(schema.projects.updatedAt));
      const allNodes = await db
        .select({ projectId: schema.nodes.projectId, type: schema.nodes.type })
        .from(schema.nodes);
      return {
        projects: rows.map((row) => ({
          ...projectOut(row),
          nodeCount: allNodes.filter((n) => n.projectId === row.id).length,
          shotCount: allNodes.filter((n) => n.projectId === row.id && n.type === "shot").length,
        })),
      };
    },
  }),

  createProject: defineAction({
    description: "新建一个创作项目。",
    request: z.object({
      name: z.string().trim().min(1, "项目名不能为空").max(120),
      description: z.string().max(2000).default(""),
      aspectRatio: z.string().max(16).default("16:9"),
      stylePrompt: z.string().max(2000).default(""),
    }),
    response: z.object({ project: projectOutSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const id = uid();
      await db.insert(schema.projects).values({ id, ...args, createdAt: now(), updatedAt: now() });
      ctx.invalidateQueries();
      return { project: projectOut(await requireProject(ctx, id)) };
    },
  }),

  updateProject: defineAction({
    description: "更新项目名称、简介、画幅或全局风格提示词。",
    request: z.object({
      id: z.string(),
      name: z.string().trim().min(1).max(120).optional(),
      description: z.string().max(2000).optional(),
      aspectRatio: z.string().max(16).optional(),
      stylePrompt: z.string().max(2000).optional(),
    }),
    response: z.object({ project: projectOutSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { id, ...patch } = args;
      await requireProject(ctx, id);
      await db
        .update(schema.projects)
        .set({ ...patch, updatedAt: now() })
        .where(eq(schema.projects.id, id));
      ctx.invalidateQueries();
      return { project: projectOut(await requireProject(ctx, id)) };
    },
  }),

  deleteProject: defineAction({
    description: "删除项目及其全部节点、连线和生成记录。",
    request: z.object({ id: z.string() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const nodeRows = await db
        .select()
        .from(schema.nodes)
        .where(eq(schema.nodes.projectId, args.id));
      const blobKeys = new Set<string>();
      for (const row of nodeRows) {
        const data = parseData(row.data);
        for (const [keyField] of MEDIA_FIELDS) {
          const key = data[keyField];
          if (key) blobKeys.add(key);
        }
      }
      await runBatch(ctx, [
        db.delete(schema.edges).where(eq(schema.edges.projectId, args.id)),
        db.delete(schema.nodes).where(eq(schema.nodes.projectId, args.id)),
        db.delete(schema.jobs).where(eq(schema.jobs.projectId, args.id)),
        db.delete(schema.projects).where(eq(schema.projects.id, args.id)),
      ]);
      // Clean up media blobs no other node/asset still references.
      if (blobKeys.size > 0) {
        const [otherNodes, assetRows] = await Promise.all([
          db.select({ data: schema.nodes.data }).from(schema.nodes),
          db.select({ imageBlobKey: schema.assets.imageBlobKey }).from(schema.assets),
        ]);
        const stillUsed = new Set<string>();
        for (const n of otherNodes) {
          const data = parseData(n.data);
          for (const [keyField] of MEDIA_FIELDS) {
            const key = data[keyField];
            if (key) stillUsed.add(key);
          }
        }
        for (const a of assetRows) if (a.imageBlobKey) stillUsed.add(a.imageBlobKey);
        await Promise.all(
          [...blobKeys]
            .filter((key) => !stillUsed.has(key))
            .map((key) => ctx.blobs.delete(key).catch(() => undefined)),
        );
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  duplicateProject: defineAction({
    description: "复制一个项目（节点、连线一并复制，媒体共用同一份文件）。",
    request: z.object({ id: z.string() }),
    response: z.object({ project: projectOutSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const src = await requireProject(ctx, args.id);
      const [nodeRows, edgeRows] = await Promise.all([
        db.select().from(schema.nodes).where(eq(schema.nodes.projectId, args.id)),
        db.select().from(schema.edges).where(eq(schema.edges.projectId, args.id)),
      ]);
      const newId = uid();
      const idMap = new Map<string, string>();
      for (const n of nodeRows) idMap.set(n.id, uid());
      const statements: BatchItem<"sqlite">[] = [
        db.insert(schema.projects).values({
          id: newId,
          name: `${src.name} 副本`,
          description: src.description,
          aspectRatio: src.aspectRatio,
          stylePrompt: src.stylePrompt,
          createdAt: now(),
          updatedAt: now(),
        }),
      ];
      for (const n of nodeRows) {
        statements.push(
          db.insert(schema.nodes).values({
            id: idMap.get(n.id) ?? uid(),
            projectId: newId,
            type: n.type,
            title: n.title,
            x: n.x,
            y: n.y,
            w: n.w,
            h: n.h,
            zIndex: n.zIndex,
            data: n.data,
            createdAt: now(),
            updatedAt: now(),
          }),
        );
      }
      for (const e of edgeRows) {
        const fromId = idMap.get(e.fromId);
        const toId = idMap.get(e.toId);
        if (!fromId || !toId) continue;
        statements.push(
          db.insert(schema.edges).values({ id: uid(), projectId: newId, fromId, toId, label: e.label }),
        );
      }
      await runBatch(ctx, statements);
      ctx.invalidateQueries();
      return { project: projectOut(await requireProject(ctx, newId)) };
    },
  }),

  getProject: defineAction({
    description: "读取一个项目的全部节点、连线与最近生成记录（媒体已解析为可播放地址）。",
    request: z.object({ id: z.string() }),
    response: z.object({
      project: projectOutSchema,
      nodes: z.array(nodeOutSchema),
      edges: z.array(edgeInputSchema),
      jobs: z.array(jobOutSchema),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const project = await requireProject(ctx, args.id);
      const [nodeRows, edgeRows, jobRows] = await Promise.all([
        db.select().from(schema.nodes).where(eq(schema.nodes.projectId, args.id)),
        db.select().from(schema.edges).where(eq(schema.edges.projectId, args.id)),
        db
          .select()
          .from(schema.jobs)
          .where(and(eq(schema.jobs.projectId, args.id), ne(schema.jobs.kind, "transcribe")))
          .orderBy(desc(schema.jobs.createdAt))
          .limit(60),
      ]);
      return {
        project: projectOut(project),
        nodes: await Promise.all(nodeRows.map((row) => nodeOut(ctx, row))),
        edges: edgeRows.map((e) => ({ id: e.id, fromId: e.fromId, toId: e.toId, label: e.label })),
        jobs: jobRows.map(jobOut),
      };
    },
  }),

  syncCanvas: defineAction({
    description: "保存画布的全部节点与连线（服务端会保留生成回调刚写入的媒体）。",
    request: z.object({
      projectId: z.string(),
      nodes: z.array(nodeInputSchema).max(2000),
      edges: z.array(edgeInputSchema).max(4000),
    }),
    response: z.object({ ok: z.boolean(), savedAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await requireProject(ctx, args.projectId);
      const existingRows = await db
        .select()
        .from(schema.nodes)
        .where(eq(schema.nodes.projectId, args.projectId));
      const existing = new Map(existingRows.map((r) => [r.id, parseData(r.data)]));
      const nodeIds = new Set(args.nodes.map((n) => n.id));
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.edges).where(eq(schema.edges.projectId, args.projectId)),
        db.delete(schema.nodes).where(eq(schema.nodes.projectId, args.projectId)),
        ...(await insertNodeRows(ctx, args.projectId, args.nodes, existing)),
      ];
      for (const e of args.edges) {
        if (!nodeIds.has(e.fromId) || !nodeIds.has(e.toId)) continue;
        statements.push(
          db.insert(schema.edges).values({
            id: e.id,
            projectId: args.projectId,
            fromId: e.fromId,
            toId: e.toId,
            label: e.label,
          }),
        );
      }
      statements.push(
        db
          .update(schema.projects)
          .set({ updatedAt: now() })
          .where(eq(schema.projects.id, args.projectId)),
      );
      await runBatch(ctx, statements);
      return { ok: true, savedAt: now().toISOString() };
    },
  }),

  // --------------------------------------------------------------- assets
  listAssets: defineAction({
    description: "列出资产库（角色/场景/道具/风格），可跨项目复用。",
    request: z.object({}),
    response: z.object({
      assets: z.array(
        z.object({
          id: z.string(),
          kind: z.string(),
          name: z.string(),
          description: z.string(),
          prompt: z.string(),
          imageBlobKey: z.string().nullable(),
          imageUrl: z.string().nullable(),
          data: z.record(z.string(), z.unknown()),
          updatedAt: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.assets).orderBy(asc(schema.assets.createdAt));
      return {
        assets: await Promise.all(
          rows.map(async (row) => ({
            id: row.id,
            kind: row.kind,
            name: row.name,
            description: row.description,
            prompt: row.prompt,
            imageBlobKey: row.imageBlobKey,
            imageUrl: row.imageBlobKey ? await ctx.blobs.getUrl(row.imageBlobKey) : null,
            data: parseData(row.data) as Record<string, unknown>,
            updatedAt: row.updatedAt.toISOString(),
          })),
        ),
      };
    },
  }),

  saveAsset: defineAction({
    description: "新建或更新一个资产（角色/场景/道具/风格）。",
    request: z.object({
      id: z.string().optional(),
      kind: z.enum(["character", "scene", "prop", "style"]),
      name: z.string().trim().min(1, "资产名不能为空").max(120),
      description: z.string().max(4000).default(""),
      prompt: z.string().max(4000).default(""),
      imageBlobKey: z.string().nullable().optional(),
      data: z.record(z.string(), z.unknown()).default({}),
    }),
    response: z.object({ id: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const id = args.id ?? uid();
      const values = {
        id,
        kind: args.kind,
        name: args.name,
        description: args.description,
        prompt: args.prompt,
        imageBlobKey: args.imageBlobKey ?? null,
        data: JSON.stringify(args.data),
        updatedAt: now(),
      };
      const [existing] = await db.select().from(schema.assets).where(eq(schema.assets.id, id));
      if (existing) {
        await db.update(schema.assets).set(values).where(eq(schema.assets.id, id));
      } else {
        await db.insert(schema.assets).values({ ...values, createdAt: now() });
      }
      ctx.invalidateQueries();
      return { id };
    },
  }),

  deleteAsset: defineAction({
    description: "从资产库删除一个资产（已放入画布的节点不受影响）。",
    request: z.object({ id: z.string() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.assets).where(eq(schema.assets.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------------------------------------------------------------- media
  uploadMedia: defineAction({
    description: "把用户上传的图片/视频/音频存入空间并挂到指定节点上。",
    request: z.object({
      projectId: z.string(),
      node: nodeInputSchema,
      fileBase64: z.string().min(1),
      mimeType: z.string().min(1).max(100),
      fileName: z.string().max(300).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      blobKey: z.string().nullable(),
      url: z.string().nullable(),
      kind: z.string(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const kind = args.mimeType.startsWith("image/")
        ? "image"
        : args.mimeType.startsWith("video/")
          ? "video"
          : args.mimeType.startsWith("audio/")
            ? "audio"
            : null;
      if (!kind) {
        return { ok: false, blobKey: null, url: null, kind: "", error: "只支持图片、视频或音频文件。" };
      }
      const bytes = base64ToBytes(args.fileBase64);
      if (bytes.length > 40 * 1024 * 1024) {
        return { ok: false, blobKey: null, url: null, kind, error: "文件超过 40MB，请压缩后再上传。" };
      }
      const db = ctx.db<typeof schema>();
      await requireProject(ctx, args.projectId);
      // Make sure the node exists server-side before attaching media.
      const [existing] = await db
        .select()
        .from(schema.nodes)
        .where(eq(schema.nodes.id, args.node.id));
      if (!existing) {
        await runBatch(ctx, await insertNodeRows(ctx, args.projectId, [args.node]));
      }
      const blobKey = `media/${args.projectId}/${uid()}.${extForMime(args.mimeType)}`;
      await ctx.blobs.put(blobKey, bytes, { contentType: args.mimeType });
      await attachMediaToNode(ctx, args.node.id, kind, blobKey, args.mimeType, {
        referenceFileName: args.fileName || "上传素材",
      });
      ctx.invalidateQueries();
      return { ok: true, blobKey, url: await ctx.blobs.getUrl(blobKey), kind, error: null };
    },
  }),

  attachGeneratedMedia: defineAction({
    description:
      "后台生成任务把生成好的视频/音频/图片文件回填到节点（fileBase64 可用 $file 传文件路径）；视频可同时传 posterFileBase64 封面帧，节点先显示封面再加载视频。",
    request: z.object({
      jobId: z.string(),
      nodeId: z.string(),
      fileBase64: z.string().min(1),
      mimeType: z.string().min(1).max(100),
      posterFileBase64: z.string().default(""),
      posterMimeType: z.string().max(100).default("image/jpeg"),
    }),
    response: z.object({ ok: z.boolean(), error: z.string().nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, args.jobId));
      if (!job) return { ok: false, error: "生成记录不存在。" };
      const kind = args.mimeType.startsWith("video/")
        ? "video"
        : args.mimeType.startsWith("audio/")
          ? "audio"
          : "image";
      const bytes = base64ToBytes(args.fileBase64);
      const blobKey = `generated/${job.projectId}/${uid()}.${extForMime(args.mimeType)}`;
      await ctx.blobs.put(blobKey, bytes, { contentType: args.mimeType });
      let posterBlobKey: string | undefined;
      if (kind === "video" && args.posterFileBase64) {
        const posterBytes = base64ToBytes(args.posterFileBase64);
        if (posterBytes.length > 0 && posterBytes.length <= 4 * 1024 * 1024) {
          posterBlobKey = `generated/${job.projectId}/poster-${uid()}.${extForMime(args.posterMimeType)}`;
          await ctx.blobs.put(posterBlobKey, posterBytes, { contentType: args.posterMimeType });
        }
      }
      const attached = await attachMediaToNode(ctx, args.nodeId, kind, blobKey, args.mimeType, {
        posterBlobKey,
        posterMime: args.posterMimeType,
      });
      await db
        .update(schema.jobs)
        .set({
          status: attached ? "done" : "failed",
          resultBlobKey: blobKey,
          error: attached ? null : "目标节点已被删除，生成文件未能挂上。",
          updatedAt: now(),
        })
        .where(eq(schema.jobs.id, args.jobId));
      ctx.invalidateQueries();
      return { ok: attached, error: attached ? null : "目标节点已被删除。" };
    },
  }),

  attachPoster: defineAction({
    description:
      "客户端从已加载的视频截取一帧作为节点封面存入空间，之后打开画布先显示封面图、不黑屏等待视频加载。",
    request: z.object({
      projectId: z.string(),
      nodeId: z.string(),
      // The video this frame came from; ignored if the node has moved on to
      // a different video since the capture started.
      videoBlobKey: z.string().min(1),
      fileBase64: z.string().min(1),
      mimeType: z.string().min(1).max(100),
    }),
    response: z.object({
      ok: z.boolean(),
      blobKey: z.string().nullable(),
      url: z.string().nullable(),
    }),
    async handler(ctx, args) {
      if (!args.mimeType.startsWith("image/")) return { ok: false, blobKey: null, url: null };
      const bytes = base64ToBytes(args.fileBase64);
      if (bytes.length === 0 || bytes.length > 2 * 1024 * 1024) {
        return { ok: false, blobKey: null, url: null };
      }
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, args.nodeId));
      if (!row || row.projectId !== args.projectId) return { ok: false, blobKey: null, url: null };
      const data = parseData(row.data);
      if (data.videoBlobKey !== args.videoBlobKey) return { ok: false, blobKey: null, url: null };
      if (data.posterBlobKey) {
        return { ok: true, blobKey: data.posterBlobKey, url: await ctx.blobs.getUrl(data.posterBlobKey) };
      }
      const blobKey = `generated/${args.projectId}/poster-${uid()}.${extForMime(args.mimeType)}`;
      await ctx.blobs.put(blobKey, bytes, { contentType: args.mimeType });
      data.posterBlobKey = blobKey;
      data.posterMime = args.mimeType;
      await db
        .update(schema.nodes)
        .set({ data: JSON.stringify(data), updatedAt: now() })
        .where(eq(schema.nodes.id, args.nodeId));
      ctx.invalidateQueries();
      return { ok: true, blobKey, url: await ctx.blobs.getUrl(blobKey) };
    },
  }),

  reportGenerationFailure: defineAction({
    description: "后台生成任务报告失败原因，记录到生成记录里供用户重试。",
    request: z.object({ jobId: z.string(), error: z.string().max(2000) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, args.jobId));
      await db
        .update(schema.jobs)
        .set({
          status: "failed",
          error: args.error,
          ...(job?.kind === "transcribe" ? { resultBlobKey: null } : {}),
          updatedAt: now(),
        })
        .where(eq(schema.jobs.id, args.jobId));
      if (job?.kind === "transcribe" && job.resultBlobKey) {
        await ctx.blobs.delete(job.resultBlobKey).catch(() => undefined);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getJobs: defineAction({
    description: "查询项目最近的生成记录状态（视频/配音后台任务在此更新）。",
    request: z.object({ projectId: z.string() }),
    response: z.object({ jobs: z.array(jobOutSchema) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // kind="transcribe" rows are leftovers from the removed voice-input
      // feature; keep them out of the generation history (same in getProject).
      const rows = await db
        .select()
        .from(schema.jobs)
        .where(and(eq(schema.jobs.projectId, args.projectId), ne(schema.jobs.kind, "transcribe")))
        .orderBy(desc(schema.jobs.createdAt))
        .limit(60);
      // Reconcile running background tasks that ended without a callback.
      for (const row of rows) {
        if ((row.status === "running" || row.status === "queued") && row.taskId) {
          const status = await ctx.agent.status(row.taskId).catch(() => null);
          if (status && (status.status === "failed" || status.status === "not_found")) {
            await db
              .update(schema.jobs)
              .set({
                status: "failed",
                error: status.finalResponse ?? status.statusMessage ?? "生成任务未能完成，请重试。",
                updatedAt: now(),
              })
              .where(eq(schema.jobs.id, row.id));
            row.status = "failed";
            row.error = status.finalResponse ?? status.statusMessage ?? "生成任务未能完成，请重试。";
          } else if (status && status.status === "completed") {
            // Completed but no media callback arrived within this read; give
            // the callback a grace window before calling it failed.
            const ageMs = Date.now() - row.updatedAt.getTime();
            if (ageMs > 90_000) {
              await db
                .update(schema.jobs)
                .set({ status: "failed", error: "生成任务已结束但没有回传文件，请重试。", updatedAt: now() })
                .where(eq(schema.jobs.id, row.id));
              row.status = "failed";
              row.error = "生成任务已结束但没有回传文件，请重试。";
            }
          }
        }
      }
      return { jobs: rows.map(jobOut) };
    },
  }),

  // ------------------------------------------------------------------- AI
  aiWriteScript: defineAction({
    description: "根据一句话想法用 AI 写出完整剧本，并作为剧本节点放上画布。",
    request: z.object({
      projectId: z.string(),
      idea: z.string().trim().min(2, "先写下你的想法").max(4000),
      genre: z.string().max(60).default(""),
      tone: z.string().max(60).default(""),
      durationLabel: z.string().max(60).default("1-3 分钟短片"),
      x: z.number().default(0),
      y: z.number().default(0),
    }),
    response: z.object({ node: nodeOutSchema }),
    async handler(ctx, args) {
      const project = await requireProject(ctx, args.projectId);
      const result = await ctx.inference.complete(
        [
          `想法：${args.idea}`,
          args.genre ? `类型：${args.genre}` : "",
          args.tone ? `基调：${args.tone}` : "",
          `成片时长：${args.durationLabel}，画幅 ${project.aspectRatio}`,
          project.stylePrompt ? `全局风格：${project.stylePrompt}` : "",
          "请写出一部可以直接拆分镜拍摄的完整剧本：包含场次标题（内/外景、地点、时间）、画面动作描写和对白。动作描写要具体到可视化细节（人物外貌服装、环境、光线、关键道具），方便后续 AI 生成画面时保持一致。控制篇幅与时长匹配，不要写成小说。",
        ]
          .filter(Boolean)
          .join("\n"),
        {
          system:
            "你是资深影视编剧，擅长为 AI 视频生成写剧本。输出中文。剧本要有清晰的视觉画面和节奏，人物外貌与服装描写具体且前后一致。",
          schema: z.object({
            title: z.string(),
            logline: z.string(),
            genre: z.string(),
            script: z.string(),
          }),
          timeout_secs: 240,
        },
      );
      const node: NodeInput = {
        id: uid(),
        type: "script",
        title: result.title || "AI 剧本",
        x: args.x,
        y: args.y,
        w: 380,
        h: 460,
        zIndex: 1,
        data: { content: result.script, logline: result.logline, genre: result.genre },
      };
      await runBatch(ctx, await insertNodeRows(ctx, args.projectId, [node]));
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, node.id));
      ctx.invalidateQueries();
      if (!row) throw new Error("剧本节点创建失败。");
      return { node: await nodeOut(ctx, row) };
    },
  }),

  aiBreakdown: defineAction({
    description:
      "把剧本拆成角色、场景、道具与分镜镜头节点并自动连线布局到画布上，可同时存入资产库。",
    request: z.object({
      projectId: z.string(),
      scriptNodeId: z.string(),
      scriptText: z.string().trim().min(10, "剧本内容太短，先写点内容").max(30000),
      shotCount: z.number().int().min(1).max(24).default(8),
      saveAssets: z.boolean().default(true),
      x: z.number().default(0),
      y: z.number().default(0),
    }),
    response: z.object({
      nodes: z.array(nodeOutSchema),
      edges: z.array(edgeInputSchema),
      assetsCreated: z.number(),
      summary: z.string(),
    }),
    async handler(ctx, args) {
      const project = await requireProject(ctx, args.projectId);
      const db = ctx.db<typeof schema>();
      const result = await ctx.inference.complete(
        [
          `剧本：\n${args.scriptText}`,
          `画幅：${project.aspectRatio}`,
          project.stylePrompt ? `全局风格：${project.stylePrompt}` : "",
          `请拆成约 ${args.shotCount} 个镜头（可按剧情增减 2 个以内）。每个镜头给出：标题、景别、运镜、时长秒数（单镜头 3-10 秒）、画面描述、对白（没有则空字符串）、音效/音乐提示、出场角色名列表、所在场景名。`,
          "同时提取全部角色（外貌、服装、性格，以及一段可复用的一致性提示词：把外貌服装特征写全，之后每个镜头引用同一段描述保持长相一致）、场景（地点、时间、氛围与场景提示词）、关键道具。",
          "每个镜头的 visualPrompt 是给 AI 生图的分镜图提示词，videoPrompt 是给 AI 生视频的提示词：都要写全主体、动作、环境、光线、镜头运动与风格，并把出场角色的外貌服装关键特征原样写进去以保持一致。提示词用中文，细节丰富但不堆砌空话。",
        ]
          .filter(Boolean)
          .join("\n\n"),
        {
          system:
            "你是影视分镜师兼 AI 视频提示词专家。输出中文。拆镜要符合剪辑节奏与轴线，景别有变化，运镜明确；角色一致性描述在所有镜头中保持同一套特征词。",
          schema: z.object({
            characters: z
              .array(
                z.object({
                  name: z.string(),
                  appearance: z.string(),
                  outfit: z.string(),
                  personality: z.string(),
                  consistencyPrompt: z.string(),
                }),
              )
              .max(8),
            scenes: z
              .array(
                z.object({
                  name: z.string(),
                  location: z.string(),
                  timeOfDay: z.string(),
                  mood: z.string(),
                  prompt: z.string(),
                }),
              )
              .max(8),
            props: z
              .array(
                z.object({ name: z.string(), description: z.string(), prompt: z.string() }),
              )
              .max(6),
            shots: z
              .array(
                z.object({
                  title: z.string(),
                  shotType: z.string(),
                  camera: z.string(),
                  durationSec: z.number().min(1).max(30),
                  description: z.string(),
                  dialogue: z.string(),
                  sound: z.string(),
                  visualPrompt: z.string(),
                  videoPrompt: z.string(),
                  characters: z.array(z.string()).max(6),
                  scene: z.string(),
                }),
              )
              .min(1)
              .max(24),
          }),
          timeout_secs: 300,
        },
      );

      const existingShots = await db
        .select()
        .from(schema.nodes)
        .where(eq(schema.nodes.projectId, args.projectId));
      const maxOrder = existingShots
        .filter((n) => n.type === "shot")
        .reduce((max, n) => Math.max(max, parseData(n.data).order ?? 0), 0);

      const nodes: NodeInput[] = [];
      const edges: z.infer<typeof edgeInputSchema>[] = [];
      const assetStatements: BatchItem<"sqlite">[] = [];
      let assetsCreated = 0;

      const charX = args.x + 480;
      const shotX = args.x + 840;
      let sideY = args.y;
      const characterNodes = new Map<string, NodeInput>();
      for (const c of result.characters) {
        const assetId = args.saveAssets ? uid() : undefined;
        if (assetId) {
          assetsCreated++;
          assetStatements.push(
            db.insert(schema.assets).values({
              id: assetId,
              kind: "character",
              name: c.name,
              description: `${c.appearance}；${c.outfit}；${c.personality}`,
              prompt: c.consistencyPrompt,
              imageBlobKey: null,
              data: JSON.stringify({
                appearance: c.appearance,
                outfit: c.outfit,
                personality: c.personality,
              }),
              createdAt: now(),
              updatedAt: now(),
            }),
          );
        }
        const node: NodeInput = {
          id: uid(),
          type: "character",
          title: c.name,
          x: charX,
          y: sideY,
          w: 300,
          h: 360,
          zIndex: 1,
          data: {
            appearance: c.appearance,
            outfit: c.outfit,
            personality: c.personality,
            prompt: c.consistencyPrompt,
            assetId,
          },
        };
        sideY += 400;
        characterNodes.set(c.name, node);
        nodes.push(node);
      }
      const sceneNodes = new Map<string, NodeInput>();
      for (const s of result.scenes) {
        const assetId = args.saveAssets ? uid() : undefined;
        if (assetId) {
          assetsCreated++;
          assetStatements.push(
            db.insert(schema.assets).values({
              id: assetId,
              kind: "scene",
              name: s.name,
              description: `${s.location}；${s.timeOfDay}；${s.mood}`,
              prompt: s.prompt,
              imageBlobKey: null,
              data: JSON.stringify({ location: s.location, timeOfDay: s.timeOfDay, mood: s.mood }),
              createdAt: now(),
              updatedAt: now(),
            }),
          );
        }
        const node: NodeInput = {
          id: uid(),
          type: "scene",
          title: s.name,
          x: charX,
          y: sideY,
          w: 300,
          h: 320,
          zIndex: 1,
          data: { location: s.location, timeOfDay: s.timeOfDay, mood: s.mood, prompt: s.prompt, assetId },
        };
        sideY += 360;
        sceneNodes.set(s.name, node);
        nodes.push(node);
      }
      for (const p of result.props) {
        const assetId = args.saveAssets ? uid() : undefined;
        if (assetId) {
          assetsCreated++;
          assetStatements.push(
            db.insert(schema.assets).values({
              id: assetId,
              kind: "prop",
              name: p.name,
              description: p.description,
              prompt: p.prompt,
              imageBlobKey: null,
              data: "{}",
              createdAt: now(),
              updatedAt: now(),
            }),
          );
        }
        nodes.push({
          id: uid(),
          type: "prop",
          title: p.name,
          x: charX,
          y: sideY,
          w: 300,
          h: 280,
          zIndex: 1,
          data: { description: p.description, prompt: p.prompt, assetId },
        });
        sideY += 320;
      }

      const shotNodes: NodeInput[] = result.shots.map((shot, i) => {
        const col = i % 3;
        const rowIdx = Math.floor(i / 3);
        const characterRefs = shot.characters
          .map((name) => characterNodes.get(name))
          .filter((n): n is NodeInput => Boolean(n))
          .map((n) => ({
            id: n.data.assetId ?? n.id,
            name: n.title,
            prompt: n.data.prompt ?? "",
          }));
        const sceneNode = sceneNodes.get(shot.scene);
        return {
          id: uid(),
          type: "shot",
          title: shot.title,
          x: shotX + col * 380,
          y: args.y + rowIdx * 460,
          w: 340,
          h: 420,
          zIndex: 1,
          data: {
            order: maxOrder + i + 1,
            shotType: shot.shotType,
            camera: shot.camera,
            durationSec: shot.durationSec,
            description: shot.description,
            dialogue: shot.dialogue,
            sound: shot.sound,
            visualPrompt: shot.visualPrompt,
            videoPrompt: shot.videoPrompt,
            status: "待生成",
            characterRefs,
            sceneRef: sceneNode
              ? {
                  id: sceneNode.data.assetId ?? sceneNode.id,
                  name: sceneNode.title,
                  prompt: sceneNode.data.prompt ?? "",
                }
              : null,
          },
        };
      });
      nodes.push(...shotNodes);

      const firstShot = shotNodes[0];
      if (firstShot) {
        edges.push({ id: uid(), fromId: args.scriptNodeId, toId: firstShot.id, label: "拆分镜" });
      }
      for (let i = 0; i + 1 < shotNodes.length; i++) {
        const a = shotNodes[i];
        const b = shotNodes[i + 1];
        if (a && b) edges.push({ id: uid(), fromId: a.id, toId: b.id, label: "" });
      }
      result.shots.forEach((shot, i) => {
        const shotNode = shotNodes[i];
        if (!shotNode) return;
        for (const name of shot.characters) {
          const c = characterNodes.get(name);
          if (c) edges.push({ id: uid(), fromId: c.id, toId: shotNode.id, label: "出演" });
        }
        const s = sceneNodes.get(shot.scene);
        if (s) edges.push({ id: uid(), fromId: s.id, toId: shotNode.id, label: "场景" });
      });

      const statements: BatchItem<"sqlite">[] = [
        ...assetStatements,
        ...(await insertNodeRows(ctx, args.projectId, nodes)),
      ];
      for (const e of edges) {
        statements.push(
          db.insert(schema.edges).values({
            id: e.id,
            projectId: args.projectId,
            fromId: e.fromId,
            toId: e.toId,
            label: e.label,
          }),
        );
      }
      await runBatch(ctx, statements);
      const rows = await db
        .select()
        .from(schema.nodes)
        .where(inArray(schema.nodes.id, nodes.map((n) => n.id)));
      ctx.invalidateQueries();
      return {
        nodes: await Promise.all(rows.map((row) => nodeOut(ctx, row))),
        edges,
        assetsCreated,
        summary: `拆出 ${result.shots.length} 个镜头、${result.characters.length} 个角色、${result.scenes.length} 个场景、${result.props.length} 个道具`,
      };
    },
  }),

  aiExtractAssets: defineAction({
    description: "从剧本文本中提取角色/场景/道具，生成资产节点并存入资产库。",
    request: z.object({
      projectId: z.string(),
      scriptText: z.string().trim().min(10).max(30000),
      x: z.number().default(0),
      y: z.number().default(0),
    }),
    response: z.object({ nodes: z.array(nodeOutSchema), assetsCreated: z.number() }),
    async handler(ctx, args) {
      await requireProject(ctx, args.projectId);
      const db = ctx.db<typeof schema>();
      const result = await ctx.inference.complete(
        `剧本：\n${args.scriptText}\n\n提取全部角色（外貌、服装、性格、一致性提示词）、场景（地点、时间、氛围、场景提示词）与关键道具（描述与提示词）。提示词用中文，特征具体可复用。`,
        {
          system: "你是影视美术与选角统筹，擅长把剧本拆成可复用的视觉资产。输出中文。",
          schema: z.object({
            characters: z
              .array(
                z.object({
                  name: z.string(),
                  appearance: z.string(),
                  outfit: z.string(),
                  personality: z.string(),
                  consistencyPrompt: z.string(),
                }),
              )
              .max(10),
            scenes: z
              .array(
                z.object({
                  name: z.string(),
                  location: z.string(),
                  timeOfDay: z.string(),
                  mood: z.string(),
                  prompt: z.string(),
                }),
              )
              .max(10),
            props: z
              .array(z.object({ name: z.string(), description: z.string(), prompt: z.string() }))
              .max(8),
          }),
          timeout_secs: 240,
        },
      );
      const nodes: NodeInput[] = [];
      const statements: BatchItem<"sqlite">[] = [];
      let y = args.y;
      let assetsCreated = 0;
      const pushAsset = (
        kind: string,
        name: string,
        description: string,
        prompt: string,
        data: Record<string, string>,
      ) => {
        const assetId = uid();
        assetsCreated++;
        statements.push(
          db.insert(schema.assets).values({
            id: assetId,
            kind,
            name,
            description,
            prompt,
            imageBlobKey: null,
            data: JSON.stringify(data),
            createdAt: now(),
            updatedAt: now(),
          }),
        );
        return assetId;
      };
      for (const c of result.characters) {
        const assetId = pushAsset(
          "character",
          c.name,
          `${c.appearance}；${c.outfit}；${c.personality}`,
          c.consistencyPrompt,
          { appearance: c.appearance, outfit: c.outfit, personality: c.personality },
        );
        nodes.push({
          id: uid(), type: "character", title: c.name, x: args.x, y, w: 300, h: 360, zIndex: 1,
          data: { appearance: c.appearance, outfit: c.outfit, personality: c.personality, prompt: c.consistencyPrompt, assetId },
        });
        y += 400;
      }
      for (const s of result.scenes) {
        const assetId = pushAsset("scene", s.name, `${s.location}；${s.timeOfDay}；${s.mood}`, s.prompt, {
          location: s.location, timeOfDay: s.timeOfDay, mood: s.mood,
        });
        nodes.push({
          id: uid(), type: "scene", title: s.name, x: args.x, y, w: 300, h: 320, zIndex: 1,
          data: { location: s.location, timeOfDay: s.timeOfDay, mood: s.mood, prompt: s.prompt, assetId },
        });
        y += 360;
      }
      for (const p of result.props) {
        const assetId = pushAsset("prop", p.name, p.description, p.prompt, {});
        nodes.push({
          id: uid(), type: "prop", title: p.name, x: args.x, y, w: 300, h: 280, zIndex: 1,
          data: { description: p.description, prompt: p.prompt, assetId },
        });
        y += 320;
      }
      statements.push(...(await insertNodeRows(ctx, args.projectId, nodes)));
      await runBatch(ctx, statements);
      const rows = nodes.length
        ? await db.select().from(schema.nodes).where(inArray(schema.nodes.id, nodes.map((n) => n.id)))
        : [];
      ctx.invalidateQueries();
      return { nodes: await Promise.all(rows.map((row) => nodeOut(ctx, row))), assetsCreated };
    },
  }),

  aiOptimizePrompt: defineAction({
    description: "把一条提示词优化成更适合 AI 生图/生视频的版本，并给出负面提示词。",
    request: z.object({
      text: z.string().trim().min(2, "先写一条提示词").max(6000),
      target: z.enum(["image", "video", "character", "scene", "general"]).default("general"),
      stylePrompt: z.string().max(2000).default(""),
    }),
    response: z.object({
      optimized: z.string(),
      negativePrompt: z.string(),
      tips: z.string(),
    }),
    async handler(ctx, args) {
      const targetLabel = {
        image: "AI 生图",
        video: "AI 生视频（含镜头运动与时序动作）",
        character: "角色一致性定妆",
        scene: "场景概念图",
        general: "AI 生成",
      }[args.target];
      return await ctx.inference.complete(
        [
          `原始提示词：${args.text}`,
          `用途：${targetLabel}`,
          args.stylePrompt ? `项目全局风格：${args.stylePrompt}` : "",
          "请优化：补全主体细节、环境、光线、构图/镜头、质感与风格词；视频类要写清动作时序与运镜；角色类要锁定外貌服装特征。保持原意，不要改变主体身份。提示词中 @图片1、@视频1、@音频1 等引用编号必须原样保留，不要改编号、不要删除。另给出负面提示词（要避免的元素）和一句使用提示。",
        ]
          .filter(Boolean)
          .join("\n"),
        {
          system: "你是 AI 图像与视频生成提示词专家。输出中文，提示词具体、可执行、不堆砌空话。",
          schema: z.object({
            optimized: z.string(),
            negativePrompt: z.string(),
            tips: z.string(),
          }),
          timeout_secs: 180,
        },
      );
    },
  }),

  aiShotPrompts: defineAction({
    description: "根据镜头描述与引用的角色/场景，为单个镜头生成分镜图与视频提示词。",
    request: z.object({
      description: z.string().trim().min(2, "先写镜头画面描述").max(4000),
      shotType: z.string().max(60).default(""),
      camera: z.string().max(120).default(""),
      durationSec: z.number().min(1).max(30).default(5),
      dialogue: z.string().max(1000).default(""),
      characterPrompts: z.array(z.string().max(2000)).max(6).default([]),
      scenePrompt: z.string().max(2000).default(""),
      stylePrompt: z.string().max(2000).default(""),
      aspectRatio: z.string().max(16).default("16:9"),
    }),
    response: z.object({
      visualPrompt: z.string(),
      videoPrompt: z.string(),
      negativePrompt: z.string(),
    }),
    async handler(ctx, args) {
      return await ctx.inference.complete(
        [
          `镜头描述：${args.description}`,
          args.shotType ? `景别：${args.shotType}` : "",
          args.camera ? `运镜：${args.camera}` : "",
          `时长：${args.durationSec} 秒，画幅 ${args.aspectRatio}`,
          args.dialogue ? `对白：${args.dialogue}` : "",
          args.characterPrompts.length
            ? `出场角色一致性描述（必须原样融入提示词）：\n${args.characterPrompts.join("\n")}`
            : "",
          args.scenePrompt ? `场景描述（融入提示词）：${args.scenePrompt}` : "",
          args.stylePrompt ? `全局风格：${args.stylePrompt}` : "",
          "生成：visualPrompt 分镜图提示词（单帧画面，构图光线明确）；videoPrompt 视频提示词（写清起止状态、动作时序、运镜轨迹）；negativePrompt 负面提示词。",
        ]
          .filter(Boolean)
          .join("\n"),
        {
          system: "你是影视分镜师兼 AI 视频提示词专家。输出中文，细节具体，角色特征词保持一致。",
          schema: z.object({
            visualPrompt: z.string(),
            videoPrompt: z.string(),
            negativePrompt: z.string(),
          }),
          timeout_secs: 180,
        },
      );
    },
  }),

  aiAssistant: defineAction({
    description: "创作助手：结合当前项目上下文回答创作问题、给修改建议。",
    request: z.object({
      message: z.string().trim().min(1).max(4000),
      contextSummary: z.string().max(12000).default(""),
    }),
    response: z.object({ reply: z.string() }),
    async handler(ctx, args) {
      const reply = await ctx.inference.complete(
        [
          args.contextSummary ? `当前项目上下文：\n${args.contextSummary}` : "",
          `用户的问题：${args.message}`,
          "请结合项目上下文直接给出可落地的建议；涉及具体镜头时指出镜头编号；需要改提示词时给出改好的版本。简洁、有条理。",
        ]
          .filter(Boolean)
          .join("\n\n"),
        {
          system:
            "你是 AI 视频创作顾问，熟悉短剧、纪录片、广告与 MV 的剧本、分镜与生成提示词。输出中文。",
          schema: z.string(),
          timeout_secs: 180,
        },
      );
      return { reply };
    },
  }),

  aiDirectorPlan: defineAction({
    description:
      "底部 AI 助手指挥台：把一句自然语言指令结合画布现状，规划成可执行的节点操作（新建/修改/连线/写剧本/拆分镜/提取资产/触发图片视频配音生成）；指令不明确时先反问一句。",
    request: z.object({
      projectId: z.string(),
      instruction: z.string().trim().min(1, "先输入指令").max(4000),
      contextSummary: z.string().max(20000).default(""),
      history: z
        .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(2000) }))
        .max(8)
        .default([]),
    }),
    response: directorPlanSchema,
    async handler(ctx, args) {
      const project = await requireProject(ctx, args.projectId);
      const historyText = args.history
        .map((m) => `${m.role === "user" ? "用户" : "助手"}：${m.text}`)
        .join("\n");
      return await ctx.inference.complete(
        [
          `项目《${project.name}》，画幅 ${project.aspectRatio}${project.stylePrompt ? `，全局风格：${project.stylePrompt}` : ""}`,
          args.contextSummary ? `画布现状（节点以编号名标识，如 @图片1、@分镜2）：\n${args.contextSummary}` : "画布现状：空画布，还没有任何节点。",
          historyText ? `最近对话：\n${historyText}` : "",
          `用户最新指令：${args.instruction}`,
          [
            "你是这个无限画布的导演助手。把指令变成一串真正在画布上执行的操作（actions），按顺序执行：",
            "- create_node：新建节点。type 取 script/shot/character/scene/prop/image/video/audio/prompt/note；给 tempId（n1、n2…）供后续 connect/generate 引用；title 简短具体；把内容字段写满：剧本写 content，角色写 appearance/outfit/personality 并在 prompt 写一致性提示词，场景写 location/timeOfDay/mood/prompt，道具写 description/prompt，分镜写 description/shotType/camera/durationSec/visualPrompt/videoPrompt/dialogue/sound，图片/视频写 prompt，音频写 text（配音文案）与 voiceDesc，文本写 prompt，备注写 content。提示词要具体可生成：主体、动作、环境、光线、构图/运镜、风格。",
            "- write_script：让编剧 AI 从想法写完整剧本节点（content 填想法/要求，title 可空，tempId 必填）。用户要“写剧本”时用它，不要自己在 create_node 里凑剧本；用户已给出完整剧本文案时才用 create_node。",
            "- breakdown_script：把剧本节点拆成分镜+角色+场景+道具并自动连线（targetRef 指向剧本，shotCount 填镜头数，默认 8）。",
            "- extract_assets：从剧本提取角色/场景/道具资产节点（targetRef 指向剧本）。",
            "- update_node：修改已有节点（targetRef 用编号名如 图片1，或标题，或 tempId），只填要改的字段；改提示词时给出改好的完整版本。",
            "- connect：连线 fromRef -> toRef（编号名/标题/tempId），label 可填 出演/场景/参考 等。新建节点与已有素材的关系要连上：角色/场景 -> 分镜，图片/音频 -> 视频，剧本 -> 分镜。",
            "- generate：触发真实生成。generateKind=image/video/voice，targetRef 指向目标节点；prompt 可填本次生成用的提示词（会先写回节点）。",
            "引用规则：用户指令里的 @图片1、@音频1 等编号名指画布现状里同名节点，必须原样使用；新建节点的提示词里引用已有素材时也写 @编号名（会自动连线）。不要编造不存在的编号；指令引用了不存在的编号、或关键信息缺失到无法动手（如只说“帮我做个视频”却没有任何题材/画面信息、指代不明说“把它改一下”却不知道指哪个节点）时，status=clarify，question 只问一句最关键的问题，actions 为空。题材明确只是细节未定（风格、时长、景别等）时不要反问，自己做合理的创作决定并执行。",
            "生成时机：用户说生成/出图/出视频/配音/做成视频等明确要成品时才加 generate；只说新建/设计/写/规划节点时只建节点写提示词，不擅自生成。一次指令最多触发 6 次生成，actions 总数不超过 30。",
            "纯提问/咨询（不要求改画布）时 status=execute、actions 为空、reply 直接回答。reply 用一两句告诉用户你将做什么或结论，不要复述全部细节。输出中文。",
          ].join("\n"),
        ]
          .filter(Boolean)
          .join("\n\n"),
        {
          system:
            "你是 AI 视频无限画布的导演助手，熟悉短剧、纪录片、广告与 MV 的剧本、分镜、资产一致性与生成提示词。你指挥画布真实执行，而不是只给建议。",
          schema: directorPlanSchema,
          timeout_secs: 240,
        },
      );
    },
  }),

  aiGenerateImage: defineAction({
    description: "为节点生成一张图片（分镜图/角色定妆/场景图），存入空间并挂到节点。",
    request: z.object({
      projectId: z.string(),
      nodeId: z.string(),
      prompt: z.string().trim().min(2, "先填写生图提示词").max(12000),
      orientation: z.enum(["square", "landscape", "portrait"]).default("landscape"),
      aspectRatio: z.string().max(16).default("16:9"),
      // 目标清晰度：图片生成通道只能指定方向，分辨率无法精确控制，
      // 作为目标写入提示词并保存到节点，实际以生成结果为准。
      resolution: resolutionSchema.default("720P"),
    }),
    response: z.object({
      ok: z.boolean(),
      jobId: z.string(),
      imageUrl: z.string().nullable(),
      imageBlobKey: z.string().nullable(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await requireProject(ctx, args.projectId);
      // 只落清晰度：比例可能是 Auto（跟随项目），不能把解析后的画幅写死到节点。
      await saveGenParamsToNode(ctx, args.nodeId, { resolution: args.resolution });
      const prompt = `${args.prompt}\n画幅 ${args.aspectRatio}，目标清晰度：${args.resolution}（尽量按此分辨率出图；生成通道不能精确指定分辨率时以实际输出为准）`;
      const jobId = uid();
      await db.insert(schema.jobs).values({
        id: jobId,
        projectId: args.projectId,
        nodeId: args.nodeId,
        kind: "image",
        status: "running",
        prompt,
        createdAt: now(),
        updatedAt: now(),
      });
      try {
        const img = await ctx.tool.generate_media(prompt, { orientation: args.orientation });
        const attached = await attachMediaToNode(ctx, args.nodeId, "image", img.blobKey, img.contentType);
        await db
          .update(schema.jobs)
          .set({
            status: attached ? "done" : "failed",
            resultBlobKey: img.blobKey,
            error: attached ? null : "目标节点已被删除。",
            updatedAt: now(),
          })
          .where(eq(schema.jobs.id, jobId));
        ctx.invalidateQueries();
        return {
          ok: attached,
          jobId,
          imageUrl: img.url,
          imageBlobKey: img.blobKey,
          error: attached ? null : "目标节点已被删除。",
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : "图片生成失败，请重试。";
        await db
          .update(schema.jobs)
          .set({ status: "failed", error: message, updatedAt: now() })
          .where(eq(schema.jobs.id, jobId));
        ctx.invalidateQueries();
        return { ok: false, jobId, imageUrl: null, imageBlobKey: null, error: message };
      }
    },
  }),

  aiGenerateVideo: defineAction({
    description:
      "为镜头/视频节点发起后台视频生成，比例/目标清晰度/时长随参数传入并保存到节点，参考素材按图片1/视频1/音频1编号传入，完成后自动回填到节点。",
    request: z.object({
      projectId: z.string(),
      nodeId: z.string(),
      prompt: z.string().trim().min(2, "先填写视频提示词").max(16000),
      durationSec: z.number().min(3).max(15).default(10),
      aspectRatio: z.string().max(16).default("16:9"),
      // 目标清晰度：随生成参数传给后台生成任务并保存到节点；
      // 生成通道不能精确指定分辨率时，任务须如实说明实际分辨率。
      resolution: resolutionSchema.default("720P"),
      // Legacy single-image reference; new clients send `references`.
      referenceImageUrl: z.string().max(2000).default(""),
      references: z
        .array(
          z.object({
            label: z.string().trim().min(2).max(24),
            kind: z.enum([
              "image",
              "video",
              "audio",
              "text",
              "character",
              "scene",
              "prop",
              "shot",
              "script",
            ]),
            title: z.string().max(300).default(""),
            sourceType: z.string().max(32).default(""),
            url: z.string().max(2000).default(""),
            prompt: z.string().max(2000).default(""),
          }),
        )
        .max(24)
        .default([]),
    }),
    response: z.object({
      ok: z.boolean(),
      jobId: z.string(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await requireProject(ctx, args.projectId);

      // Canonicalize reference names server-side: 图片1、图片2、视频1、音频1…
      // (per-kind counters, in the order received). Prompt tokens are
      // rewritten to the canonical labels, and a token that matches no
      // reference stops the generation instead of pointing at the wrong asset.
      const kindLabels = {
        image: "图片",
        video: "视频",
        audio: "音频",
        text: "文本",
        character: "角色",
        scene: "场景",
        prop: "道具",
        shot: "分镜",
        script: "剧本",
      } as const;
      const rawReferences =
        args.references.length || !args.referenceImageUrl
          ? args.references
          : [
              {
                label: "图片1",
                kind: "image" as const,
                title: "参考分镜图",
                sourceType: "shot",
                url: args.referenceImageUrl,
                prompt: "保持画面构图与主体一致",
              },
            ];
      const seenLabels = new Set<string>();
      for (const ref of rawReferences) {
        if (seenLabels.has(ref.label)) {
          return {
            ok: false,
            jobId: "",
            error: `参考编号 @${ref.label} 重复，请检查参考素材后重试。`,
          };
        }
        seenLabels.add(ref.label);
      }
      const counters: Partial<Record<keyof typeof kindLabels, number>> = {};
      const references = rawReferences.map((ref) => {
        const next = (counters[ref.kind] ?? 0) + 1;
        counters[ref.kind] = next;
        return {
          ...ref,
          title: ref.title.replace(/\s+/g, " ").trim() || kindLabels[ref.kind],
          canonicalLabel: `${kindLabels[ref.kind]}${next}`,
        };
      });
      let prompt = args.prompt;
      references.forEach((ref, index) => {
        // (?!\d): @图片1 must not match inside a real @图片11 and leave a
        // stray digit behind (that once produced a phantom @图片11 error
        // for a prompt that only referenced @图片1).
        const escaped = `@${ref.label}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        prompt = prompt.replace(
          new RegExp(`${escaped}(?!\\d)`, "g"),
          () => `\u0000REF${index}\u0000`,
        );
      });
      const unknownTokens = [
        ...new Set(
          [...prompt.matchAll(/@(图片|视频|音频|文本|角色|场景|道具|分镜|剧本)(\d+)/g)].map(
            (m) => `@${m[1]}${m[2]}`,
          ),
        ),
      ];
      if (unknownTokens.length) {
        return {
          ok: false,
          jobId: "",
          error: `提示词引用了不存在的 ${unknownTokens.join("、")}，请检查参考编号。`,
        };
      }
      references.forEach((ref, index) => {
        prompt = prompt.split(`\u0000REF${index}\u0000`).join(`@${ref.canonicalLabel}`);
      });

      // 只落清晰度与时长：比例可能是 Auto（跟随项目），不写死解析后的画幅。
      await saveGenParamsToNode(ctx, args.nodeId, {
        resolution: args.resolution,
        durationSec: args.durationSec,
      });
      const jobId = uid();
      await db.insert(schema.jobs).values({
        id: jobId,
        projectId: args.projectId,
        nodeId: args.nodeId,
        kind: "video",
        status: "queued",
        prompt,
        createdAt: now(),
        updatedAt: now(),
      });
      const referenceLines = references.map((ref) => {
        const sourceLabel =
          kindLabels[ref.sourceType as keyof typeof kindLabels] ?? kindLabels[ref.kind];
        const address = ref.url
          ? `，${kindLabels[ref.kind]}地址：${ref.url}`
          : "（无媒体文件，按文字说明参考）";
        const description = ref.prompt.trim()
          ? `\n  参考说明：${ref.prompt.trim().slice(0, 1200)}`
          : "";
        return `- @${ref.canonicalLabel}：${sourceLabel}「${ref.title}」${address}${description}`;
      });
      const message = [
        "请为用户的无限画布创作空间生成一段视频，并把成品文件回填到画布节点。",
        `视频提示词：${prompt}`,
        `时长约 ${args.durationSec} 秒，画幅 ${args.aspectRatio}，目标清晰度 ${args.resolution}，带声音（如提示词未提声音则配环境声）。清晰度是目标值：请尽量按 ${args.resolution} 生成/导出；若生成通道无法精确指定分辨率，按最接近的档位生成，并在回填时如实说明实际分辨率，不要谎报达到 ${args.resolution}。`,
        references.length
          ? [
              "参考素材编号（必须严格对应：提示词里的 @图片1、@视频1、@音频1 等只能指下面同编号的素材，不得互换、合并或猜测）：",
              ...referenceLines,
              "图片参考用于主体/构图/风格一致性，视频参考用于动作/运镜/时序，音频参考用于声音/节奏/音色；提示词没有点名的编号也要作为对应类型的参考，不要把图片、视频、音频的用途混淆。",
            ].join("\n")
          : "",
        // Delivery spec: a raw generated file can be ~6Mbps (8MB+ for 12s),
        // which on a phone connection leaves the node black/spinning so long
        // it looks like it never loads. Cap the bitrate, front-load the moov
        // atom, and ship a poster frame so the node shows a picture at once.
        `交付规格（重要，用户在手机上看）：回填前必须用 ffmpeg 转码为网页友好的 MP4——H.264 yuv420p + AAC，码率上限 ${args.resolution === "4K" ? "8000k" : args.resolution === "1080P" ? "4500k" : args.resolution === "480P" ? "1200k" : "2500k"}，moov 前置（faststart），保持原分辨率/时长/画幅不变。示例：ffmpeg -i in.mp4 -c:v libx264 -pix_fmt yuv420p -crf 24 -maxrate ${args.resolution === "4K" ? "8000k" : args.resolution === "1080P" ? "4500k" : args.resolution === "480P" ? "1200k" : "2500k"} -bufsize ${args.resolution === "4K" ? "16000k" : args.resolution === "1080P" ? "9000k" : args.resolution === "480P" ? "2400k" : "5000k"} -c:a aac -b:a 128k -movflags +faststart out.mp4。再截一帧封面图（约 0.5 秒处、宽不超过 960 的 JPG）：ffmpeg -ss 0.5 -i out.mp4 -frames:v 1 -vf scale='min(960,iw)':-2 poster.jpg。若 ffmpeg 不可用，则原文件回填并在失败说明渠道外如实告知未转码，不要因此放弃回填。`,
        `生成完成后，调用本空间的 attachGeneratedMedia 动作回填：jobId="${jobId}"，nodeId="${args.nodeId}"，mimeType="video/mp4"，fileBase64 用 {"$file": "<转码后视频文件的本地路径>"} 传入，posterFileBase64 用 {"$file": "<封面图 JPG 的本地路径>"} 传入，posterMimeType="image/jpeg"。`,
        `如果生成失败，调用 reportGenerationFailure 动作：jobId="${jobId}"，error 写明失败原因。`,
        "不要把视频只发在对话里，必须通过上述动作回填到画布。",
      ]
        .filter(Boolean)
        .join("\n");
      const spawned = await ctx.agent.spawnTask(message, {
        expectsAction: "attachGeneratedMedia",
        dedupeKey: `video-${jobId}`,
      });
      if (!spawned.ok) {
        await db
          .update(schema.jobs)
          .set({ status: "failed", error: spawned.error, updatedAt: now() })
          .where(eq(schema.jobs.id, jobId));
        ctx.invalidateQueries();
        return { ok: false, jobId, error: spawned.error };
      }
      await db
        .update(schema.jobs)
        .set({ status: "running", taskId: spawned.taskId, updatedAt: now() })
        .where(eq(schema.jobs.id, jobId));
      ctx.invalidateQueries();
      return { ok: true, jobId, error: null };
    },
  }),

  aiGenerateVoice: defineAction({
    description: "为音频/镜头节点发起后台配音生成，完成后自动回填到节点。",
    request: z.object({
      projectId: z.string(),
      nodeId: z.string(),
      text: z.string().trim().min(1, "先填写配音文本").max(3000),
      voiceDesc: z.string().max(500).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      jobId: z.string(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await requireProject(ctx, args.projectId);
      const jobId = uid();
      await db.insert(schema.jobs).values({
        id: jobId,
        projectId: args.projectId,
        nodeId: args.nodeId,
        kind: "voice",
        status: "queued",
        prompt: args.text,
        createdAt: now(),
        updatedAt: now(),
      });
      const message = [
        "请为用户的无限画布创作空间生成一段配音音频，并把成品文件回填到画布节点。",
        `配音文本：${args.text}`,
        args.voiceDesc ? `音色要求：${args.voiceDesc}` : "音色：自然、清晰的中文旁白。",
        `生成完成后，调用本空间的 attachGeneratedMedia 动作回填：jobId="${jobId}"，nodeId="${args.nodeId}"，mimeType 按实际文件填写（如 "audio/mpeg"），fileBase64 用 {"$file": "<生成音频文件的本地路径>"} 传入。`,
        `如果生成失败，调用 reportGenerationFailure 动作：jobId="${jobId}"，error 写明失败原因。`,
        "不要把音频只发在对话里，必须通过上述动作回填到画布。",
      ].join("\n");
      const spawned = await ctx.agent.spawnTask(message, {
        expectsAction: "attachGeneratedMedia",
        dedupeKey: `voice-${jobId}`,
      });
      if (!spawned.ok) {
        await db
          .update(schema.jobs)
          .set({ status: "failed", error: spawned.error, updatedAt: now() })
          .where(eq(schema.jobs.id, jobId));
        ctx.invalidateQueries();
        return { ok: false, jobId, error: spawned.error };
      }
      await db
        .update(schema.jobs)
        .set({ status: "running", taskId: spawned.taskId, updatedAt: now() })
        .where(eq(schema.jobs.id, jobId));
      ctx.invalidateQueries();
      return { ok: true, jobId, error: null };
    },
  }),
} satisfies ActionsModule;
