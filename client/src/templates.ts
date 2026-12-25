// Starter layouts the user can pick when creating a project. Templates only
// contain structure + placeholder guidance the user replaces — never
// presented as the user's own work.

import { NODE_META, uid, type CanvasEdge, type CanvasNode, type NodeType } from "./types";

export interface Template {
id: string;
name: string;
description: string;
aspectRatio: string;
stylePrompt: string;
build: () => { nodes: CanvasNode[]; edges: CanvasEdge[]};
}

function node(
type: NodeType,
title: string,
x: number,
y: number,
data: CanvasNode["data"] = {},
size?: { w: number; h: number},
): CanvasNode {
const meta = NODE_META[type];
return {
id: uid(),
type,
title,
x,
y,
w: size?.w?? meta.defaultW,
h: size?.h?? meta.defaultH,
zIndex: type === "group"? 0: 1,
data,
imageUrl: null,
videoUrl: null,
audioUrl: null,
};
}

function edge(from: CanvasNode, to: CanvasNode, label = ""): CanvasEdge {
return { id: uid(), fromId: from.id, toId: to.id, label};
}

const guideNote = (text: string, x: number, y: number) =>
node("note", "使用指南", x, y, { content: text}, { w: 300, h: 260});

export const TEMPLATES: Template[] = [
{
id: "blank",
name: "空白画布",
description: "从零开始，自由添加节点",
aspectRatio: "16:9",
stylePrompt: "",
build: () => ({
nodes: [
guideNote(
"双击画布任意位置添加节点\n· 单击节点只选中，双击节点进入编辑\n· 剧本节点双击后，底部点「AI 拆分镜」\n· 从节点右侧圆点拖到空白处，生成下游节点\n· 双击节点后在底部输入提示词直接生成\n· 滚轮缩放，拖动空白平移",
80,
80,
),
],
edges: [],
}),
},
{
id: "short-drama",
name: "AI 短剧",
description: "竖屏短剧：剧本 → 角色/场景 → 分镜",
aspectRatio: "9:16",
stylePrompt: "真人短剧质感，电影级布光，肤质真实，竖屏构图",
build: () => {
const script = node("script", "剧本", 60, 60, {
content:
"\n\n第1场 内景 · 咖啡馆 · 白天\n（写清人物外貌、服装、动作与对白，方便拆分镜后保持一致）",
genre: "都市短剧",
});
const hero = node("character", "女主角", 540, 60, {
appearance: "（年龄、脸型、发型、标志性特征）",
outfit: "（常穿服装，写具体颜色款式）",
personality: "（性格关键词）",
prompt: "",
});
const scene = node("scene", "主场景", 540, 480, {
location: "（地点）",
timeOfDay: "白天",
mood: "（氛围）",
prompt: "",
});
const shot = node("shot", "开场镜头", 960, 60, {
order: 1,
shotType: "中景",
camera: "缓慢推近",
durationSec: 5,
description: "（这一镜发生了什么）",
dialogue: "",
status: "待生成",
});
return {
nodes: [script, hero, scene, shot],
edges: [edge(script, shot, "拆分镜"), edge(hero, shot, "出演"), edge(scene, shot, "场景")],
};
},
},
{
id: "documentary",
name: "自然纪录片",
description: "横屏长镜头：旁白 + 航拍分镜",
aspectRatio: "16:9",
stylePrompt: "超写实自然纪录片质感，无人机航拍，电影级调色，细节丰富",
build: () => {
const script = node("script", "纪录片脚本", 60, 60, {
content:
"\n\n例：雪山之巅，旅人独行，云海流动，无人机一镜到底……（替换成你自己的）",
genre: "自然纪录片",
});
const shot = node("shot", "航拍开场", 560, 60, {
order: 1,
shotType: "航拍",
camera: "无人机航拍推进",
durationSec: 10,
description: "高空超广角远景，朝主体平稳飞行",
sound: "风声、远处冰裂声，低沉弦乐渐入",
status: "待生成",
});
const voice = node("audio", "旁白", 560, 560, {
text: "（旁白文案）",
voiceDesc: "低沉沉稳的男声旁白，纪录片腔调",
});
return {
nodes: [script, shot, voice],
edges: [edge(script, shot, "拆分镜"), edge(voice, shot, "旁白")],
};
},
},
{
id: "ad",
name: "产品广告",
description: "15-30 秒产品短片：卖点 → 镜头 → 口播",
aspectRatio: "16:9",
stylePrompt: "高端产品广告质感，棚拍布光，质感特写，干净背景",
build: () => {
const script = node("script", "广告脚本", 60, 60, {
content: "\n\n0-3秒 钩子：\n3-10秒 展示：\n10-15秒 收尾与品牌露出：",
genre: "产品广告",
});
const prop = node("prop", "产品", 540, 60, {
description: "（产品外观、颜色、材质、标志性细节）",
prompt: "",
});
const shot = node("shot", "产品特写", 960, 60, {
order: 1,
shotType: "特写",
camera: "环绕",
durationSec: 4,
description: "产品在光影中缓慢旋转，质感细节拉满",
status: "待生成",
});
return {
nodes: [script, prop, shot],
edges: [edge(script, shot), edge(prop, shot, "主体")],
};
},
},
{
id: "mv",
name: "MV / 音乐短片",
description: "按歌词段落排镜头，氛围优先",
aspectRatio: "16:9",
stylePrompt: "MV 质感，强氛围光，胶片颗粒，色彩浓郁",
build: () => {
const script = node("script", "MV 构想", 60, 60, {
content: "\n\n主歌：\n副歌：\n桥段：",
genre: "MV",
});
const hero = node("character", "主角", 540, 60, {
appearance: "（外貌与造型）",
outfit: "（服装）",
prompt: "",
});
const shot = node("shot", "副歌高潮镜头", 960, 60, {
order: 1,
shotType: "全景",
camera: "环绕",
durationSec: 6,
description: "（情绪最强的一镜）",
sound: "副歌进入",
status: "待生成",
});
return {
nodes: [script, hero, shot],
edges: [edge(script, shot), edge(hero, shot, "出演")],
};
},
},
];
