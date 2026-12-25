// LibTV-style infinite canvas: dotted dark board, floating node cards with
// input/output ports, drag-from-port to spawn a downstream node, double-click
// to add, marquee multi-select, minimap and zoom controls.
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent as RPointerEvent,
  type ReactNode,
} from "react";
import {
  AudioLines,
  Clapperboard,
  Copy,
  Download,
  Film,
  Frame,
  Image as ImageIcon,
  Library,
  Loader2,
  Maximize,
  Minus,
  Mountain,
  Package,
  Pencil,
  Play,
  Plus,
  ScrollText,
  Sparkles,
  StickyNote,
  Trash2,
  Type,
  Upload,
  User,
  Video,
  Wand2,
} from "lucide-react";
import { ExpandableImage, VideoPlayer } from "./MediaViewer";
import {
  displayNodeName,
  isAutoReferenceEdge,
  NODE_META,
  NODE_TYPES,
  numberedNodeNames,
  uid,
  type CanvasEdge,
  type CanvasNode,
  type NodeType,
} from "./types";

export type NodeAction =
  | "edit"
  | "generateImage"
  | "generateVideo"
  | "extractTailFrame"
  | "generateVoice"
  | "breakdown"
  | "shotPrompts"
  | "extractAssets"
  | "upload"
  | "saveAsset"
  | "duplicate"
  | "delete"
  | "download";

export interface CanvasHandle {
  centerWorld: () => { x: number; y: number };
  focusNode: (id: string) => void;
  fitAll: () => void;
}

export const NODE_ICONS: Record<NodeType, ReactNode> = {
  script: <ScrollText className="h-4 w-4" aria-hidden />,
  shot: <Clapperboard className="h-4 w-4" aria-hidden />,
  character: <User className="h-4 w-4" aria-hidden />,
  scene: <Mountain className="h-4 w-4" aria-hidden />,
  prop: <Package className="h-4 w-4" aria-hidden />,
  image: <ImageIcon className="h-4 w-4" aria-hidden />,
  video: <Video className="h-4 w-4" aria-hidden />,
  audio: <AudioLines className="h-4 w-4" aria-hidden />,
  prompt: <Type className="h-4 w-4" aria-hidden />,
  note: <StickyNote className="h-4 w-4" aria-hidden />,
  group: <Frame className="h-4 w-4" aria-hidden />,
};

interface View { x: number; y: number; k: number }
interface MenuState { sx: number; sy: number; wx: number; wy: number; connectFrom?: string }

interface CanvasProps {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  selectedIds: Set<string>;
  selectedEdgeId: string | null;
  /** Node currently being edited (double-clicked); single click only selects. */
  editingId: string | null;
  busy: Record<string, string>;
  onSelect: (ids: Set<string>, edgeId: string | null) => void;
  onNodesChange: (nodes: CanvasNode[], commit: boolean) => void;
  onEdgesChange: (edges: CanvasEdge[], commit: boolean) => void;
  onNodeAction: (action: NodeAction, node: CanvasNode) => void;
  onAddNodeAt: (type: NodeType, x: number, y: number, connectFrom?: string) => void;
  /** Downstream「视频尾帧」: spawn a tail-frame image node from a video/shot node. */
  onAddTailFrame: (sourceId: string, x: number, y: number) => void;
  onEditNode: (node: CanvasNode) => void;
  /** Player captured a frame from a poster-less video; store it as poster. */
  onVideoPoster?: (node: CanvasNode, blob: Blob) => void;
  /** Single tap on empty canvas (not a pan drag): collapse the bottom panel. */
  onBackgroundTap?: () => void;
  /** Bottom dock panel expanded: keep zoom/minimap above it on phones. */
  dockExpanded?: boolean;
}

const clampK = (k: number) => Math.min(2.5, Math.max(0.12, k));

export const Canvas = forwardRef<CanvasHandle, CanvasProps>(function Canvas(props, ref) {
  const { nodes, edges, selectedIds, selectedEdgeId, editingId, busy } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 60, y: 60, k: 0.85 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [linking, setLinking] = useState<{ fromId: string; x: number; y: number } | null>(null);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const dragRef = useRef<{
    kind: "pan" | "node" | "resize" | "marquee" | "link";
    startX: number; startY: number;
    view?: View;
    nodeIds?: string[];
    origins?: Map<string, { x: number; y: number; w: number; h: number }>;
    moved?: boolean;
    fromId?: string;
    nodeId?: string;
    modified?: boolean;
  } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; view: View; cx: number; cy: number } | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  // Double-tap detection: touch has no reliable dblclick, and a single tap
  // must only select — editing starts on the second tap on the same node.
  const lastTapRef = useRef<{ key: string; time: number; x: number; y: number } | null>(null);
  const suppressDblClickUntilRef = useRef(0);

  const toWorld = useCallback((sx: number, sy: number) => {
    const rect = rootRef.current?.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (sx - (rect?.left ?? 0) - v.x) / v.k, y: (sy - (rect?.top ?? 0) - v.y) / v.k };
  }, []);

  const fitAll = useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    const ns = propsRef.current.nodes;
    if (!rect || ns.length === 0) { setView({ x: 60, y: 60, k: 0.85 }); return; }
    const minX = Math.min(...ns.map((n) => n.x));
    const minY = Math.min(...ns.map((n) => n.y));
    const maxX = Math.max(...ns.map((n) => n.x + n.w));
    const maxY = Math.max(...ns.map((n) => n.y + n.h));
    const fitK = Math.min((rect.width - 90) / Math.max(1, maxX - minX), (rect.height - 220) / Math.max(1, maxY - minY), 1);
    // On phones keep nodes readable instead of shrinking the whole board.
    const k = clampK(rect.width < 640 ? Math.max(fitK, 0.42) : fitK);
    setView({ k, x: (rect.width - (maxX - minX) * k) / 2 - minX * k, y: (rect.height - 80 - (maxY - minY) * k) / 2 - minY * k });
  }, []);

  useImperativeHandle(ref, () => ({
    centerWorld: () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return { x: 200, y: 200 };
      return toWorld(rect.left + rect.width / 2, rect.top + rect.height / 2 - 40);
    },
    focusNode: (id: string) => {
      const rect = rootRef.current?.getBoundingClientRect();
      const node = propsRef.current.nodes.find((n) => n.id === id);
      if (!rect || !node) return;
      const k = Math.max(viewRef.current.k, 0.7);
      setView({ k, x: rect.width / 2 - (node.x + node.w / 2) * k, y: (rect.height - 120) / 2 - (node.y + node.h / 2) * k });
    },
    fitAll,
  }), [fitAll, toWorld]);

  // Fit once when a project first loads with nodes.
  const fittedRef = useRef(false);
  useEffect(() => {
    if (!fittedRef.current && nodes.length > 0) { fittedRef.current = true; fitAll(); }
    if (nodes.length === 0) fittedRef.current = false;
  }, [nodes.length, fitAll]);

  const zoomAt = useCallback((sx: number, sy: number, factor: number) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    setView((v) => {
      const k = clampK(v.k * factor);
      const px = sx - rect.left, py = sy - rect.top;
      return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k };
    });
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01));
      else if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.shiftKey === false && e.deltaMode === 0 && Math.abs(e.deltaY) < 50 && e.altKey === false && (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY !== undefined && Math.abs(e.deltaY) % 1 !== 0) {
        // trackpad two-finger scroll pans
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      } else zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0016));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  const nodeById = useCallback((id: string) => propsRef.current.nodes.find((n) => n.id === id), []);

  const onPointerDown = (e: RPointerEvent) => {
    if (e.button === 1 || e.button === 2) {
      if (e.button === 2) return;
    }
    const target = e.target as HTMLElement;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      const a = pts[0]!, b = pts[1]!;
      pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), view: viewRef.current, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      dragRef.current = null;
      return;
    }
    setMenu(null);
    const port = target.closest<HTMLElement>("[data-port]");
    if (port?.dataset.port) {
      const fromId = port.dataset.port;
      const w = toWorld(e.clientX, e.clientY);
      dragRef.current = { kind: "link", startX: e.clientX, startY: e.clientY, fromId };
      setLinking({ fromId, x: w.x, y: w.y });
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    const resize = target.closest<HTMLElement>("[data-resize]");
    const nodeEl = target.closest<HTMLElement>("[data-node-id]");
    if (resize?.dataset.resize) {
      const node = nodeById(resize.dataset.resize);
      if (!node) return;
      dragRef.current = { kind: "resize", startX: e.clientX, startY: e.clientY, nodeIds: [node.id], origins: new Map([[node.id, { x: node.x, y: node.y, w: node.w, h: node.h }]]) };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    if (nodeEl?.dataset.nodeId) {
      if (target.closest("[data-interactive]")) {
        // still select, but let the control work
        const id = nodeEl.dataset.nodeId;
        if (!propsRef.current.selectedIds.has(id)) props.onSelect(new Set([id]), null);
        return;
      }
      const id = nodeEl.dataset.nodeId;
      let sel = propsRef.current.selectedIds;
      if (e.shiftKey || e.metaKey) {
        sel = new Set(sel);
        if (sel.has(id)) sel.delete(id); else sel.add(id);
        props.onSelect(sel, null);
        if (!sel.has(id)) return;
      } else if (!sel.has(id)) {
        sel = new Set([id]);
        props.onSelect(sel, null);
      }
      const dragIds = new Set(sel);
      const node = nodeById(id);
      if (node?.type === "group") {
        for (const n of propsRef.current.nodes) {
          if (n.id !== id && n.x >= node.x && n.y >= node.y && n.x + n.w <= node.x + node.w && n.y + n.h <= node.y + node.h) dragIds.add(n.id);
        }
      }
      const origins = new Map<string, { x: number; y: number; w: number; h: number }>();
      for (const nid of dragIds) { const n = nodeById(nid); if (n) origins.set(nid, { x: n.x, y: n.y, w: n.w, h: n.h }); }
      dragRef.current = { kind: "node", startX: e.clientX, startY: e.clientY, nodeIds: [...dragIds], origins, nodeId: id, modified: e.shiftKey || e.metaKey };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    // empty canvas
    if (e.shiftKey) {
      const w = toWorld(e.clientX, e.clientY);
      dragRef.current = { kind: "marquee", startX: e.clientX, startY: e.clientY };
      setMarquee({ x0: w.x, y0: w.y, x1: w.x, y1: w.y });
    } else {
      dragRef.current = { kind: "pan", startX: e.clientX, startY: e.clientY, view: viewRef.current };
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: RPointerEvent) => {
    if (pointersRef.current.has(e.pointerId)) pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinchRef.current && pointersRef.current.size >= 2) {
      const pts = [...pointersRef.current.values()];
      const a = pts[0]!, b = pts[1]!;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const rect = rootRef.current?.getBoundingClientRect();
      const base = pinchRef.current;
      const k = clampK(base.view.k * (dist / Math.max(1, base.dist)));
      const cx = (a.x + b.x) / 2 - (rect?.left ?? 0), cy = (a.y + b.y) / 2 - (rect?.top ?? 0);
      const bcx = base.cx - (rect?.left ?? 0), bcy = base.cy - (rect?.top ?? 0);
      setView({ k, x: cx - ((bcx - base.view.x) / base.view.k) * k, y: cy - ((bcy - base.view.y) / base.view.k) * k });
      return;
    }
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    const k = viewRef.current.k;
    if (drag.kind === "pan" && drag.view) setView({ ...drag.view, x: drag.view.x + dx, y: drag.view.y + dy });
    else if (drag.kind === "node" && drag.origins) {
      const ids = new Set(drag.nodeIds ?? []);
      props.onNodesChange(propsRef.current.nodes.map((n) => {
        if (!ids.has(n.id)) return n;
        const o = drag.origins!.get(n.id)!;
        return { ...n, x: o.x + dx / k, y: o.y + dy / k };
      }), false);
    } else if (drag.kind === "resize" && drag.origins && drag.nodeIds?.[0]) {
      const id = drag.nodeIds[0];
      const o = drag.origins.get(id)!;
      props.onNodesChange(propsRef.current.nodes.map((n) => n.id === id
        ? { ...n, w: Math.max(200, o.w + dx / k), h: Math.max(140, o.h + dy / k) } : n), false);
    } else if (drag.kind === "marquee") {
      const w = toWorld(e.clientX, e.clientY);
      setMarquee((m) => (m ? { ...m, x1: w.x, y1: w.y } : m));
    } else if (drag.kind === "link" && drag.fromId) {
      const w = toWorld(e.clientX, e.clientY);
      setLinking({ fromId: drag.fromId, x: w.x, y: w.y });
    }
  };

  const onPointerUp = (e: RPointerEvent) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.kind === "node" || drag.kind === "resize") {
      if (drag.moved) props.onNodesChange(propsRef.current.nodes, true);
      else if (drag.kind === "node" && drag.nodeId && !drag.modified) {
        // A tap only selects (done on pointer-down); a second tap on the
        // same node within 400ms enters editing.
        const now = Date.now();
        const last = lastTapRef.current;
        if (last && last.key === drag.nodeId && now - last.time < 400
          && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 48) {
          lastTapRef.current = null;
          suppressDblClickUntilRef.current = now + 600;
          const node = nodeById(drag.nodeId);
          if (node) props.onEditNode(node);
        } else {
          lastTapRef.current = { key: drag.nodeId, time: now, x: e.clientX, y: e.clientY };
        }
      }
    } else if (drag.kind === "pan") {
      if (!drag.moved) {
        const now = Date.now();
        const last = lastTapRef.current;
        if (last && last.key === "" && now - last.time < 400
          && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 48) {
          lastTapRef.current = null;
          suppressDblClickUntilRef.current = now + 600;
          const w = toWorld(e.clientX, e.clientY);
          const rect = rootRef.current?.getBoundingClientRect();
          setMenu({ sx: e.clientX - (rect?.left ?? 0), sy: e.clientY - (rect?.top ?? 0), wx: w.x, wy: w.y });
        } else {
          lastTapRef.current = { key: "", time: now, x: e.clientX, y: e.clientY };
          props.onSelect(new Set(), null);
          props.onBackgroundTap?.();
        }
      }
    } else if (drag.kind === "marquee") {
      setMarquee((m) => {
        if (m) {
          const x0 = Math.min(m.x0, m.x1), x1 = Math.max(m.x0, m.x1);
          const y0 = Math.min(m.y0, m.y1), y1 = Math.max(m.y0, m.y1);
          const hit = propsRef.current.nodes.filter((n) => n.x < x1 && n.x + n.w > x0 && n.y < y1 && n.y + n.h > y0).map((n) => n.id);
          props.onSelect(new Set(hit), null);
        }
        return null;
      });
    } else if (drag.kind === "link" && drag.fromId) {
      setLinking(null);
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-node-id]");
      const targetId = el?.dataset.nodeId;
      if (targetId && targetId !== drag.fromId) {
        const exists = propsRef.current.edges.some((ed) => ed.fromId === drag.fromId && ed.toId === targetId);
        if (!exists) props.onEdgesChange([...propsRef.current.edges, { id: uid(), fromId: drag.fromId, toId: targetId, label: "" }], true);
      } else if (drag.moved) {
        const w = toWorld(e.clientX, e.clientY);
        const rect = rootRef.current?.getBoundingClientRect();
        setMenu({ sx: e.clientX - (rect?.left ?? 0), sy: e.clientY - (rect?.top ?? 0), wx: w.x, wy: w.y, connectFrom: drag.fromId });
      }
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (Date.now() < suppressDblClickUntilRef.current) return;
    const target = e.target as HTMLElement;
    const nodeEl = target.closest<HTMLElement>("[data-node-id]");
    if (nodeEl?.dataset.nodeId) {
      const node = nodeById(nodeEl.dataset.nodeId);
      if (node && !target.closest("[data-no-edit]")) props.onEditNode(node);
      return;
    }
    const w = toWorld(e.clientX, e.clientY);
    const rect = rootRef.current?.getBoundingClientRect();
    setMenu({ sx: e.clientX - (rect?.left ?? 0), sy: e.clientY - (rect?.top ?? 0), wx: w.x, wy: w.y });
  };

  const edgePath = (from: CanvasNode, to: CanvasNode) => {
    const x0 = from.x + from.w, y0 = from.y + from.h / 2;
    const x1 = to.x, y1 = to.y + to.h / 2;
    const c = Math.max(48, Math.abs(x1 - x0) / 2);
    return { d: `M ${x0} ${y0} C ${x0 + c} ${y0}, ${x1 - c} ${y1}, ${x1} ${y1}`, mx: (x0 + x1) / 2, my: (y0 + y1) / 2 };
  };

  const sorted = [...nodes].sort((a, b) => a.zIndex - b.zIndex);
  const numberedNames = numberedNodeNames(nodes);
  const dotSize = Math.max(18, 26 * view.k);

  return (
    <div
      ref={rootRef}
      className="absolute inset-0 touch-none overflow-hidden select-none"
      style={{
        background: "var(--canvas-bg)",
        backgroundImage: "radial-gradient(circle, var(--canvas-dot) 1.2px, transparent 1.2px)",
        backgroundSize: `${dotSize}px ${dotSize}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
        cursor: linking ? "crosshair" : "grab",
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onContextMenu={(e) => {
        e.preventDefault();
        const target = e.target as HTMLElement;
        const rect = rootRef.current?.getBoundingClientRect();
        const sx = e.clientX - (rect?.left ?? 0), sy = e.clientY - (rect?.top ?? 0);
        const nodeEl = target.closest<HTMLElement>("[data-node-id]");
        const node = nodeEl?.dataset.nodeId ? nodeById(nodeEl.dataset.nodeId) : undefined;
        if (node && node.type !== "group") {
          // Right-clicking a node opens its downstream menu (incl. 视频尾帧
          // for video/shot nodes); the new node lands downstream of it.
          props.onSelect(new Set([node.id]), null);
          setMenu({ sx, sy, wx: node.x + node.w + 90, wy: node.y, connectFrom: node.id });
          return;
        }
        const w = toWorld(e.clientX, e.clientY);
        setMenu({ sx, sy, wx: w.x, wy: w.y });
      }}
      role="application"
      aria-label="无限画布：拖动平移，滚轮缩放，单击选中节点，双击节点编辑，双击空白添加节点"
    >
      <div className="absolute left-0 top-0" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.k})`, transformOrigin: "0 0" }}>
        <svg className="absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden>
          {edges.map((edge) => {
            const from = nodes.find((n) => n.id === edge.fromId);
            const to = nodes.find((n) => n.id === edge.toId);
            if (!from || !to) return null;
            const p = edgePath(from, to);
            const active = edge.id === selectedEdgeId || selectedIds.has(edge.fromId) || selectedIds.has(edge.toId);
            // Auto edges from @编号 mentions: accent dashed line with the
            // mention as its label, distinct from hand-dragged edges.
            const auto = isAutoReferenceEdge(edge);
            return (
              <g key={edge.id}>
                <path d={p.d} fill="none" stroke="transparent" strokeWidth={18 / view.k} style={{ pointerEvents: "stroke", cursor: "pointer" }}
                  onPointerDown={(e) => { e.stopPropagation(); props.onSelect(new Set(), edge.id); }} />
                <path d={p.d} fill="none"
                  stroke={active ? "var(--accent)" : auto ? "rgba(139,108,255,.6)" : "rgba(255,255,255,.28)"}
                  strokeWidth={(active ? 2.2 : 1.6) / view.k}
                  strokeDasharray={auto && !active ? `${6 / view.k} ${5 / view.k}` : undefined} />
                <circle cx={from.x + from.w} cy={from.y + from.h / 2} r={3.5 / view.k} fill={active || auto ? "var(--accent)" : "rgba(255,255,255,.4)"} />
                {edge.label ? (
                  <text x={p.mx} y={p.my - 6 / view.k} textAnchor="middle" fontSize={12 / view.k}
                    fill={auto ? "#b7a6ff" : "var(--dim)"}>{edge.label}</text>
                ) : null}
              </g>
            );
          })}
          {linking ? (() => {
            const from = nodes.find((n) => n.id === linking.fromId);
            if (!from) return null;
            const x0 = from.x + from.w, y0 = from.y + from.h / 2;
            const c = Math.max(48, Math.abs(linking.x - x0) / 2);
            return <path d={`M ${x0} ${y0} C ${x0 + c} ${y0}, ${linking.x - c} ${linking.y}, ${linking.x} ${linking.y}`} fill="none" stroke="var(--accent)" strokeWidth={2 / view.k} strokeDasharray={`${6 / view.k} ${5 / view.k}`} />;
          })() : null}
        </svg>

        {sorted.map((node) => (
          <NodeCard key={node.id} node={node} selected={selectedIds.has(node.id)} editing={editingId === node.id}
            numberedName={numberedNames.get(node.id) ?? NODE_META[node.type].label} busyLabel={busy[node.id]}
            zoom={view.k}
            onAction={(a) => props.onNodeAction(a, node)}
            onTitleChange={(title, commit) => props.onNodesChange(nodes.map((n) => n.id === node.id ? { ...n, title } : n), commit)}
            onTextChange={(field, value, commit) => props.onNodesChange(nodes.map((n) => n.id === node.id ? { ...n, data: { ...n.data, [field]: value } } : n), commit)}
            onVideoPoster={props.onVideoPoster ? (blob) => props.onVideoPoster?.(node, blob) : undefined}
          />
        ))}

        {marquee ? (
          <div className="absolute rounded-md border border-[var(--accent)] bg-[var(--accent-soft)]" style={{
            left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1),
            width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0),
          }} />
        ) : null}
      </div>

      {nodes.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6">
          <div className="text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--dim)]">
              <Sparkles className="h-6 w-6" aria-hidden />
            </div>
            <p className="text-base font-medium">双击画布，添加第一个节点</p>
            <p className="mt-1 text-sm text-[var(--dim)]">剧本 → 分镜 → 图片 → 视频，连线即工作流；单击选中，双击节点进入编辑</p>
          </div>
        </div>
      ) : null}

      {/* zoom + minimap */}
      <div className={`absolute right-3 z-20 flex flex-col items-end gap-2 md:bottom-5 ${props.dockExpanded ? "bottom-40" : "bottom-[4.75rem]"}`} data-interactive>
        <Minimap nodes={nodes} view={view} rootRef={rootRef} onJump={(wx, wy) => {
          const rect = rootRef.current?.getBoundingClientRect();
          if (!rect) return;
          setView((v) => ({ ...v, x: rect.width / 2 - wx * v.k, y: rect.height / 2 - wy * v.k }));
        }} />
        <div className="glass flex items-center gap-0.5 rounded-full p-1 shadow-[var(--shadow-pop)]">
          <button type="button" aria-label="缩小" className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--surface-3)]"
            onClick={() => { const r = rootRef.current?.getBoundingClientRect(); if (r) zoomAt(r.left + r.width / 2, r.top + r.height / 2, 0.8); }}>
            <Minus className="h-4 w-4" aria-hidden />
          </button>
          <button type="button" aria-label="重置缩放为 100%" className="min-w-12 rounded-full px-1 text-xs text-[var(--dim)] hover:text-[var(--text)]"
            onClick={() => setView((v) => ({ ...v, k: 1 }))}>{Math.round(view.k * 100)}%</button>
          <button type="button" aria-label="放大" className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--surface-3)]"
            onClick={() => { const r = rootRef.current?.getBoundingClientRect(); if (r) zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.25); }}>
            <Plus className="h-4 w-4" aria-hidden />
          </button>
          <button type="button" aria-label="适应全部节点" className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--surface-3)]" onClick={fitAll}>
            <Maximize className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>

      {menu ? (
        <AddMenu menu={menu} rootRef={rootRef}
          sourceNode={menu.connectFrom ? (nodes.find((n) => n.id === menu.connectFrom) ?? null) : null}
          sourceName={menu.connectFrom ? (numberedNames.get(menu.connectFrom) ?? "") : ""}
          onClose={() => setMenu(null)}
          onPick={(type) => { props.onAddNodeAt(type, menu.wx, menu.wy, menu.connectFrom); setMenu(null); }}
          onPickTailFrame={() => { if (menu.connectFrom) props.onAddTailFrame(menu.connectFrom, menu.wx, menu.wy); setMenu(null); }} />
      ) : null}
    </div>
  );
});

function Minimap(props: {
  nodes: CanvasNode[]; view: View;
  rootRef: React.RefObject<HTMLDivElement | null>;
  onJump: (wx: number, wy: number) => void;
}) {
  const { nodes, view } = props;
  if (nodes.length === 0) return null;
  const minX = Math.min(...nodes.map((n) => n.x)) - 120;
  const minY = Math.min(...nodes.map((n) => n.y)) - 120;
  const maxX = Math.max(...nodes.map((n) => n.x + n.w)) + 120;
  const maxY = Math.max(...nodes.map((n) => n.y + n.h)) + 120;
  const W = 168, H = 108;
  const s = Math.min(W / (maxX - minX), H / (maxY - minY));
  const rect = props.rootRef.current?.getBoundingClientRect();
  const vx = rect ? -view.x / view.k : minX;
  const vy = rect ? -view.y / view.k : minY;
  const vw = rect ? rect.width / view.k : 0;
  const vh = rect ? rect.height / view.k : 0;
  return (
    <button type="button" aria-label="小地图，点击跳转" data-interactive
      className="glass relative hidden overflow-hidden rounded-xl shadow-[var(--shadow-pop)] md:block"
      style={{ width: W, height: H }}
      onClick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        props.onJump(minX + (e.clientX - r.left) / s, minY + (e.clientY - r.top) / s);
      }}>
      {nodes.map((n) => (
        <span key={n.id} className="absolute rounded-[2px]" style={{
          left: (n.x - minX) * s, top: (n.y - minY) * s,
          width: Math.max(3, n.w * s), height: Math.max(3, n.h * s),
          background: NODE_META[n.type].color, opacity: 0.55,
        }} />
      ))}
      <span className="absolute rounded-[3px] border border-white/50" style={{
        left: (vx - minX) * s, top: (vy - minY) * s, width: vw * s, height: vh * s,
      }} />
    </button>
  );
}

function AddMenu(props: {
  menu: MenuState;
  rootRef: React.RefObject<HTMLDivElement | null>;
  /** Node the menu was dragged/right-clicked from, when generating downstream. */
  sourceNode: CanvasNode | null;
  sourceName: string;
  onClose: () => void;
  onPick: (type: NodeType) => void;
  onPickTailFrame: () => void;
}) {
  // The menu opens on the second tap's pointer-up (or on link-drag release /
  // long-press), and the browser then dispatches a compatibility click for
  // that same touch. Because the menu is clamped inside the canvas, that
  // ghost click can land on the first item （剧本） and pick it before the user
  // sees any choice. A real pick always starts with a pointer-down on the
  // item itself; the ghost click has none, so require one. Keyboard
  // activation (click detail 0) has no pointer-down either and stays allowed.
  const armedRef = useRef<NodeType | "tailFrame" | null>(null);
  const rect = props.rootRef.current?.getBoundingClientRect();
  const left = Math.min(props.menu.sx, (rect?.width ?? 400) - 248);
  const top = Math.min(props.menu.sy, (rect?.height ?? 600) - 430);
  // 视频尾帧 only makes sense downstream of a node that carries (or will
  // carry) a video: video nodes and shots.
  const showTailFrame = props.sourceNode !== null
    && (props.sourceNode.type === "video" || props.sourceNode.type === "shot");
  const sourceHasVideo = Boolean(props.sourceNode?.videoUrl);
  return (
    <div className="glass rise absolute z-30 w-60 rounded-2xl p-1.5 shadow-[var(--shadow-pop)]"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }} data-interactive
      onPointerDown={(e) => e.stopPropagation()}>
      <p className="px-2.5 pb-1 pt-2 text-xs text-[var(--faint)]">
        {props.menu.connectFrom ? "生成下游节点" : "添加节点"}
      </p>
      <div className="max-h-96 overflow-y-auto">
        {showTailFrame ? (
          <button type="button"
            aria-label={`视频尾帧：提取${props.sourceName}最后一帧生成下游图片节点`}
            onPointerDown={() => { armedRef.current = "tailFrame"; }}
            onPointerCancel={() => { armedRef.current = null; }}
            onClick={(e) => {
              if (e.detail !== 0 && armedRef.current !== "tailFrame") return;
              armedRef.current = null;
              props.onPickTailFrame();
            }}
            className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--surface-3)]">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: "#22d3ee22", color: "#22d3ee" }}>
              <Film className="h-4 w-4" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block text-sm">视频尾帧</span>
              <span className="block truncate text-xs text-[var(--faint)]">
                {sourceHasVideo
                  ? `提取${props.sourceName}最后一帧为图片，可 @引用作下一段首帧`
                  : `${props.sourceName}还没成片，先建待提取节点，生成后自动提取`}
              </span>
            </span>
          </button>
        ) : null}
        {NODE_TYPES.map((type) => (
          <button key={type} type="button"
            onPointerDown={() => { armedRef.current = type; }}
            onPointerCancel={() => { armedRef.current = null; }}
            onClick={(e) => {
              if (e.detail !== 0 && armedRef.current !== type) return;
              armedRef.current = null;
              props.onPick(type);
            }}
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
  );
}

function toolbarActions(node: CanvasNode): { action: NodeAction; label: string; icon: ReactNode }[] {
  const items: { action: NodeAction; label: string; icon: ReactNode }[] = [
    { action: "edit", label: "编辑", icon: <Pencil className="h-3.5 w-3.5" aria-hidden /> },
  ];
  if (node.type === "script") {
    items.push({ action: "breakdown", label: "AI 拆分镜", icon: <Clapperboard className="h-3.5 w-3.5" aria-hidden /> });
    items.push({ action: "extractAssets", label: "提取角色/场景", icon: <Library className="h-3.5 w-3.5" aria-hidden /> });
  }
  if (["shot", "character", "scene", "prop", "image", "prompt"].includes(node.type)) {
    items.push({ action: "generateImage", label: node.imageUrl ? "重新生图" : "生成图片", icon: <ImageIcon className="h-3.5 w-3.5" aria-hidden /> });
  }
  if (["shot", "video", "image"].includes(node.type)) {
    items.push({ action: "generateVideo", label: node.videoUrl ? "重新生视频" : "生成视频", icon: <Play className="h-3.5 w-3.5" aria-hidden /> });
  }
  if (node.type === "video" || node.type === "shot") {
    items.push({ action: "extractTailFrame", label: "视频尾帧", icon: <Film className="h-3.5 w-3.5" aria-hidden /> });
  }
  if (node.type === "image" && node.data.tailFrameSourceId) {
    items.push({ action: "extractTailFrame", label: "重新提取尾帧", icon: <Film className="h-3.5 w-3.5" aria-hidden /> });
  }
  if (node.type === "shot") items.push({ action: "shotPrompts", label: "AI 写提示词", icon: <Wand2 className="h-3.5 w-3.5" aria-hidden /> });
  if (node.type === "audio" || node.type === "shot") {
    items.push({ action: "generateVoice", label: "生成配音", icon: <AudioLines className="h-3.5 w-3.5" aria-hidden /> });
  }
  if (["image", "video", "audio", "shot", "character", "scene", "prop"].includes(node.type)) {
    items.push({ action: "upload", label: "上传素材", icon: <Upload className="h-3.5 w-3.5" aria-hidden /> });
  }
  if (["character", "scene", "prop"].includes(node.type)) {
    items.push({ action: "saveAsset", label: "存入资产库", icon: <Library className="h-3.5 w-3.5" aria-hidden /> });
  }
  if (node.videoUrl || node.imageUrl || node.audioUrl) {
    items.push({ action: "download", label: "下载", icon: <Download className="h-3.5 w-3.5" aria-hidden /> });
  }
  items.push({ action: "duplicate", label: "复制", icon: <Copy className="h-3.5 w-3.5" aria-hidden /> });
  items.push({ action: "delete", label: "删除", icon: <Trash2 className="h-3.5 w-3.5" aria-hidden /> });
  return items;
}

function NodeCard(props: {
  node: CanvasNode;
  selected: boolean;
  editing: boolean;
  /** Full numbered name on the canvas, e.g. 图片1 / 视频1 / 音频1. */
  numberedName: string;
  busyLabel?: string;
  zoom: number;
  onAction: (a: NodeAction) => void;
  onTitleChange: (title: string, commit: boolean) => void;
  onTextChange: (field: string, value: string, commit: boolean) => void;
  onVideoPoster?: (blob: Blob) => void;
}) {
  const { node, selected, editing, numberedName, busyLabel } = props;
  const name = displayNodeName(node, numberedName);
  const meta = NODE_META[node.type];
  const d = node.data;
  const [editingTitle, setEditingTitle] = useState(false);
  const isGroup = node.type === "group";
  const textField = node.type === "script" || node.type === "note" ? "content"
    : node.type === "prompt" ? "prompt"
    : node.type === "audio" ? "text" : null;
  const textValue = textField ? String(d[textField] ?? "") : "";
  const hasMedia = Boolean(node.videoUrl || node.imageUrl);
  const showMedia = ["shot", "character", "scene", "prop", "image", "video"].includes(node.type);
  const footer = node.type === "shot"
    ? [d.shotType, d.camera, d.durationSec ? `${d.durationSec}秒` : "", d.description].filter(Boolean).join(" · ")
    : node.type === "character"
      ? [d.appearance, d.outfit].filter(Boolean).join("；")
      : node.type === "scene"
        ? [d.location, d.timeOfDay, d.mood].filter(Boolean).join(" · ")
        : node.type === "prop" ? (d.description ?? "")
        : node.type === "image" && d.tailFrameSourceId ? (d.caption ?? "")
        : "";

  return (
    <div data-node-id={node.id}
      className="group absolute"
      style={{ left: node.x, top: node.y, width: node.w, height: node.h, zIndex: node.zIndex }}>
      {/* floating toolbar */}
      {!isGroup ? (
        <div data-interactive data-no-edit
          className={`absolute left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[rgba(24,24,30,.96)] p-1 shadow-[var(--shadow-pop)] transition-opacity ${selected ? "opacity-100" : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"}`}
          style={{ top: -46 / Math.max(props.zoom, 0.5), transform: `translateX(-50%) scale(${1 / Math.max(props.zoom, 0.55)})`, transformOrigin: "bottom center" }}>
          {toolbarActions(node).map((item) => (
            <button key={item.action} type="button" aria-label={`${item.label}：${name}`}
              className={`flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs hover:bg-[var(--surface-3)] ${item.action === "delete" ? "text-[var(--danger)]" : ""}`}
              onClick={() => props.onAction(item.action)}>
              {item.icon}<span className="hidden xl:inline">{item.label}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className={`flex h-full flex-col overflow-hidden rounded-2xl transition-shadow ${isGroup ? "border border-dashed bg-white/[.02]" : "border bg-[var(--surface)] shadow-[var(--shadow-node)]"}`}
        style={{
          borderColor: selected || editing ? "var(--accent)" : isGroup ? "rgba(255,255,255,.22)" : "var(--border)",
          boxShadow: editing ? "0 0 0 2px var(--accent), var(--shadow-node)" : selected ? "0 0 0 1.5px var(--accent), var(--shadow-node)" : undefined,
        }}>
        {/* header */}
        <div className="flex shrink-0 items-center gap-2 px-3 pb-1.5 pt-2.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md" style={{ background: `${meta.color}22`, color: meta.color }}>
            {NODE_ICONS[node.type]}
          </span>
          {editingTitle ? (
            <input data-interactive data-no-edit autoFocus aria-label="节点名称" value={node.title}
              className="min-w-0 flex-1 rounded bg-[var(--surface-3)] px-1.5 py-0.5 text-sm outline-none"
              onChange={(e) => props.onTitleChange(e.target.value, false)}
              onBlur={() => { setEditingTitle(false); props.onTitleChange(node.title, true); }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); e.stopPropagation(); }} />
          ) : (
            <span className="min-w-0 flex-1 truncate text-sm font-medium"
              title={editing ? "双击标题改名" : `${name} · 双击进入编辑`}
              onDoubleClick={editing ? (e) => { e.stopPropagation(); setEditingTitle(true); } : undefined}>
              {name}
            </span>
          )}
          {name !== numberedName ? (
            <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium"
              style={{ background: `${meta.color}22`, color: meta.color }}>{numberedName}</span>
          ) : null}
          {node.type === "shot" && d.status ? (
            <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px]" style={{
              background: d.status === "已完成" || d.status === "已出视频" ? "var(--teal-soft)" : "var(--surface-3)",
              color: d.status === "已完成" || d.status === "已出视频" ? "var(--teal)" : "var(--dim)",
            }}>{d.status}</span>
          ) : null}
        </div>

        {/* body */}
        <div className="relative min-h-0 flex-1 px-3 pb-3">
          {isGroup ? null : showMedia ? (
            <div className="flex h-full flex-col gap-2">
              <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl bg-[var(--surface-2)]">
                {node.videoUrl ? (
                  // Custom controls + in-app fullscreen overlay: the native
                  // controls' fullscreen button froze the page in the
                  // mobile WebView with no way out.
                  <VideoPlayer src={node.videoUrl} poster={node.posterUrl} title={name} className="h-full w-full"
                    onPosterCapture={node.posterUrl ? undefined : props.onVideoPoster} />
                ) : node.imageUrl ? (
                  <ExpandableImage src={node.imageUrl} title={name} className="h-full w-full" />
                ) : d.tailFrameSourceId ? (
                  // Tail-frame node without its frame yet: say exactly what
                  // it is waiting for (never a blank fake image), and offer
                  // a retry when extraction failed.
                  <div className={`flex h-full flex-col items-center justify-center gap-2 px-4 text-center ${busyLabel ? "gen-shimmer" : ""}`}>
                    <span style={{ color: "#22d3ee" }}><Film className="h-5 w-5" aria-hidden /></span>
                    <p className="text-sm font-medium">{numberedName} · {d.tailFrameSourceName ?? "视频"}尾帧</p>
                    {d.tailFrameState === "failed" ? (<>
                      <p className="text-xs leading-relaxed text-[var(--danger)]">
                        尾帧提取失败{d.tailFrameError ? `：${d.tailFrameError}` : ""}
                      </p>
                      <div className="flex gap-2" data-interactive data-no-edit>
                        <button type="button" className="chip" onClick={() => props.onAction("extractTailFrame")}>
                          <Film className="h-3.5 w-3.5" aria-hidden />重新提取尾帧
                        </button>
                        <button type="button" className="chip" onClick={() => props.onAction("upload")}>
                          <Upload className="h-3.5 w-3.5" aria-hidden />上传
                        </button>
                      </div>
                    </>) : (
                      <p className="text-xs leading-relaxed text-[var(--faint)]">
                        {busyLabel ? "正在提取最后一帧…" : `等待${d.tailFrameSourceName ?? "源视频"}生成完成，成片后自动提取最后一帧到这里`}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className={`flex h-full flex-col items-center justify-center gap-2 px-4 text-center ${busyLabel ? "gen-shimmer" : ""}`}>
                    <span style={{ color: meta.color }}>{NODE_ICONS[node.type]}</span>
                    <p className="text-sm font-medium">{numberedName}</p>
                    <p className="text-xs leading-relaxed text-[var(--faint)]">{meta.hint}</p>
                    <div className="flex gap-2" data-interactive data-no-edit>
                      <button type="button" className="chip" onClick={() => props.onAction("upload")}>
                        <Upload className="h-3.5 w-3.5" aria-hidden />上传
                      </button>
                      <button type="button" className="chip" onClick={() => props.onAction(node.type === "video" ? "generateVideo" : "generateImage")}>
                        <Sparkles className="h-3.5 w-3.5" aria-hidden />AI 生成
                      </button>
                    </div>
                  </div>
                )}
                {busyLabel && hasMedia ? <div className="gen-shimmer pointer-events-none absolute inset-0 opacity-60" /> : null}
                {hasMedia ? (
                  <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur">
                    {numberedName}
                  </span>
                ) : null}
              </div>
              {footer ? <p className="line-clamp-2 shrink-0 text-xs leading-relaxed text-[var(--dim)]">{footer}</p> : null}
              {node.type === "shot" && d.dialogue ? (
                <p className="line-clamp-1 shrink-0 text-xs text-[var(--faint)]">对白：{d.dialogue}</p>
              ) : null}
            </div>
          ) : node.type === "audio" ? (
            <div className="flex h-full flex-col gap-2">
              <textarea {...(editing ? { "data-interactive": true } : {})} readOnly={!editing} tabIndex={editing ? undefined : -1}
                aria-label={`${name} 配音文本`} value={textValue}
                placeholder="双击进入编辑，输入旁白或对白文案，在底部生成配音…"
                className={`min-h-0 flex-1 resize-none rounded-xl bg-[var(--surface-2)] p-3 text-sm leading-relaxed outline-none placeholder:text-[var(--faint)] ${editing ? "" : "pointer-events-none"}`}
                onChange={(e) => props.onTextChange("text", e.target.value, false)}
                onBlur={(e) => props.onTextChange("text", e.target.value, true)} />
              {node.audioUrl ? (
                <audio data-interactive data-no-edit src={node.audioUrl} controls className="w-full shrink-0" aria-label={`${name} 音频`} />
              ) : d.voiceDesc ? <p className="shrink-0 truncate text-xs text-[var(--faint)]">音色：{d.voiceDesc}</p> : null}
            </div>
          ) : textField ? (
            <textarea {...(editing ? { "data-interactive": true } : {})} readOnly={!editing} tabIndex={editing ? undefined : -1}
              aria-label={`${name} 内容`} value={textValue}
              placeholder={node.type === "script" ? "双击进入编辑写剧本，或在底部让 AI 写…" : node.type === "prompt" ? "双击进入编辑写提示词，连到图片/视频节点作为输入…" : "双击进入编辑，随手记…"}
              className={`h-full w-full resize-none rounded-xl bg-[var(--surface-2)] p-3 text-sm leading-relaxed outline-none placeholder:text-[var(--faint)] ${editing ? "" : "pointer-events-none"}`}
              onChange={(e) => props.onTextChange(textField, e.target.value, false)}
              onBlur={(e) => props.onTextChange(textField, e.target.value, true)} />
          ) : null}

          {busyLabel ? (
            <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-xs text-white backdrop-blur">
              <Loader2 className="spin-slow h-3.5 w-3.5" aria-hidden />
              <span className="gen-pulse">{busyLabel}</span>
            </div>
          ) : null}
        </div>
      </div>

      {/* ports */}
      {!isGroup ? (
        <>
          <span aria-hidden className="absolute left-0 top-1/2 z-10 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--surface)] bg-[var(--faint)] opacity-0 transition-opacity group-hover:opacity-100" />
          <button type="button" data-port={node.id} data-interactive data-no-edit
            aria-label={`从 ${name} 拖出连线`}
            title="拖到其他节点连线，拖到空白处生成下游节点"
            className="absolute right-0 top-1/2 z-10 flex h-6 w-6 translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--dim)] opacity-0 shadow transition-all hover:scale-125 hover:bg-[var(--accent)] hover:text-white group-hover:opacity-100"
            style={selected ? { opacity: 1 } : undefined}>
            <Plus className="h-3.5 w-3.5" aria-hidden />
          </button>
          <span data-resize={node.id} data-interactive data-no-edit aria-hidden
            className="absolute bottom-0 right-0 z-10 h-5 w-5 cursor-nwse-resize opacity-0 group-hover:opacity-100"
            style={{ background: "linear-gradient(135deg, transparent 55%, var(--faint) 55%, var(--faint) 65%, transparent 65%, transparent 75%, var(--faint) 75%, var(--faint) 85%, transparent 85%)" }} />
        </>
      ) : null}
    </div>
  );
}
