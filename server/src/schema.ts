// Drizzle schema for the infinite-canvas creation space.
//
// projects  — one creative project (a short drama, a documentary, an ad…)
// nodes     — canvas nodes; type-specific fields live in `data` JSON so the
//             canvas can evolve without a migration per node type. Media is
//             referenced by blob key inside data (imageBlobKey etc.), never
//             by remote URL.
// edges     — connections between nodes
// assets    — reusable character/scene/prop/style library, shared across
//             projects for consistency
// jobs      — AI generation jobs (image/video/voice/script/storyboard)

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  aspectRatio: text("aspect_ratio").notNull().default("16:9"),
  stylePrompt: text("style_prompt").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const nodes = sqliteTable("nodes", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  type: text("type").notNull(),
  title: text("title").notNull().default(""),
  x: real("x").notNull().default(0),
  y: real("y").notNull().default(0),
  w: real("w").notNull().default(300),
  h: real("h").notNull().default(320),
  zIndex: integer("z_index").notNull().default(0),
  data: text("data").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const edges = sqliteTable("edges", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  fromId: text("from_id").notNull(),
  toId: text("to_id").notNull(),
  label: text("label").notNull().default(""),
});

export const assets = sqliteTable("assets", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // character | scene | prop | style
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  prompt: text("prompt").notNull().default(""),
  imageBlobKey: text("image_blob_key"),
  data: text("data").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  nodeId: text("node_id"),
  kind: text("kind").notNull(), // image | video | voice | script | storyboard
  status: text("status").notNull().default("queued"), // queued|running|done|failed
  prompt: text("prompt").notNull().default(""),
  taskId: text("task_id"),
  resultBlobKey: text("result_blob_key"),
  error: text("error"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
