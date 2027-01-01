import { app } from "../../../scripts/app.js";

/**
 * Preset Switch Plus
 *
 * Phase 1: bypass 套装记录/应用 + index 自动切换
 * Phase 2: 记录并还原节点 widget 参数值
 * Phase 3: 子模式（0 / 0.1 / 0.2）、缺失节点红点提示、界面清爽模式
 */

const EXTENSION_NAME = "comfyui.preset_switch_ultra";
const TARGET_NODE_NAME = "PresetSwitch";
const STORE_KEY = "comfyui_workflow_state_presets_plus";
/*
 * 4 = 控件值改成"池化"存储（见 poolPresetWidgets）。
 * 读的时候两种形态都认（明文 / __w 指纹），所以老工作流不用迁移也不会丢数据。
 */
const STORE_VERSION = 4;

/**
 * 插件版本号。改版本时请与 pyproject.toml / __init__.py 的 version 保持一致，
 * 面板和设置界面会显示它，方便一眼确认浏览器里跑的是哪一版（前端是 no-store，
 * 刷新即最新；但确认一下总没错）。
 */
const PLUGIN_VERSION = "0.20.9";
const RELEASE_DATE = "2027-1-2"; // 发布时期：可见标题与关于框展示
const MODE_BYPASS = 4;
const MODE_ENABLE = Number.isFinite(globalThis?.LiteGraph?.ALWAYS)
  ? globalThis.LiteGraph.ALWAYS
  : 0;

const PANEL_PADDING = 8;
const ROW_HEIGHT = 26;
const HEADER_HEIGHT = 26;
const DIVIDER_HEIGHT = 9;
const TOOLBAR_HEIGHT = 34; // 底部那条：圆形清爽开关
/*
 * 缺失节点那个红点（里面写着 ! 或缺失数量）。
 *
 * 用户 m06099：「现在这个小感叹号，点不上」。原来的值偏保守
 * （半径 6、点击区 20），字号也只有 9px —— 画布一缩小，或者手一抖，
 * 就落不到那 20px 里。这里放大到半径 8、点击区 40、字号 11px。
 *
 * 注意 DOT_HIT 是**点击区**（正方形边长），不是画出来的直径
 * （画出来只有 DOT_RADIUS * 2 = 16px）。点击区比圆大一大圈是故意的。
 *
 * 为什么不能"只把 hitTestLenient 放宽"了事：hitTestLocal 里的
 * rowRects 横跨整行，一定先命中 "row"，宽松那条路实际上走不到
 * （v7 里"框外也能点中"那条断言一开始就是被这个坑打红的）。
 * 要真放宽，就得放宽 missingRects 这个框本身。
 */
const DOT_RADIUS = 8;
const DOT_HIT = 40;
const NODE_WIDTH = 480;

/*
 * 布局自愈的两个保险丝（见 layoutNeedsHeal / healNodeLayout）。
 *
 * 判据本身曾经差了一个标题栏高度，于是每 250ms 误报一次、无条件重排一次，
 * 把用户点控件的鼠标事件全吃掉了（"界面延迟点没有反应"）。
 * 判据已经修正，但这里再加两道硬约束，保证以后无论判据再怎么错，
 * 都不会退化成"每帧重排"：
 *   - LAYOUT_HEAL_SLACK：底边允许超出这么多像素，吸收浮点误差和圆整；
 *   - HEAL_MIN_INTERVAL_MS：同一个节点 1 秒内最多自愈一次。
 */
const LAYOUT_HEAL_SLACK = 4;
const HEAL_MIN_INTERVAL_MS = 1000;

/**
 * 节点能被拖到的最窄宽度。
 *
 * 存在的唯一理由是"挡手抖"：再窄连一行状态文字都放不下，那不是用户想要的窄，
 * 是拖过头了。**不要**把它调成 `computeSize()[0]`（按钮标签不截断所需的宽度）——
 * 那样等于让控件决定节点宽度，用户就再也拖不窄了，而这正是 v0.12.14 修掉的毛病
 * （用户 m05646 第 1 条：「它不可能拖宽拖窄」）。
 */
const NODE_MIN_WIDTH = 300;

/**
 * 估算一个双语按钮名需要多宽。
 *
 * ComfyUI 会把名字里的 "中文 / English" 拆成上下两行画，所以宽度只取决于
 * 较长的那一半；再给左右内边距留出余量。
 */
function labelMinWidth(name) {
  const text = String(name || "");
  const parts = text.split("/").map((s) => s.trim()).filter(Boolean);
  const longest = parts.length ? Math.max(...parts.map((p) => p.length)) : text.length;
  // 中文按 13px/字、英文按 7.5px/字符粗估，再加 60px 内边距
  const hasCjk = /[\u4e00-\u9fa5]/.test(text);
  return Math.round(longest * (hasCjk ? 13 : 7.5) + 60);
}
const OVERLAY_Z = 12000;

/* ------------------------------------------------------------------ *
 *  浮层控件（红点 / 清爽模式开关 / 工具栏）
 *
 *  addCustomWidget 收到的鼠标坐标是 DOM 元素的 offsetX/offsetY，
 *  与画布坐标不同源，靠 canvas 做精确区域命中不可靠。
 *  因此交互控件一律用真正的 HTML 元素浮在画布上，
 *  并按画布缩放同步缩放，保证视觉大小和点击区域始终一致。
 * ------------------------------------------------------------------ */

/** 设置窗口的样式（大字号、紧凑间距），注入一次即可 */
function installSettingsStyle() {
  if (document.getElementById("wps-settings-style")) return;
  const style = document.createElement("style");
  style.id = "wps-settings-style";
  style.textContent = `/* 字号比 ComfyUI 原生弹窗明显大一档：用户反馈"设置面板字太小"。
   基准 15px（原来是 13px），层级 h1 22 / h2 18 / 正文 15 / 说明 14 / 页脚 12。
   正文用 em 而不是固定 px，这样以后只改基准一行就能整档放大。 */
.wps-set {
  font: 15px/1.6 "Segoe UI", "Microsoft YaHei", Arial, sans-serif;
  color: #e6e6e6;
  min-width: 460px;
  max-width: 620px;
}
.wps-set h1 {
  font-size: 22px; font-weight: 600; color: #ffd479;
  margin: 0 0 14px 0; padding-bottom: 10px; border-bottom: 1px solid #3a3a3a;
}
.wps-set h2 {
  font-size: 18px; font-weight: 600; color: #e2e6ea;
  margin: 0 0 10px 0;
}
.wps-set .sec { margin-top: 16px; padding-top: 14px; border-top: 1px solid #33373d; }
.wps-set .hint { font-size: 0.94em; color: #9aa0a8; line-height: 1.6; margin: 0 0 8px 0; }
.wps-set .row { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.wps-set .row > label { font-size: 0.94em; color: #aeb4bb; flex: none; }

.wps-set input[type="text"],
.wps-set input[type="number"] {
  box-sizing: border-box; padding: 9px 11px; border-radius: 6px;
  border: 1px solid #555; background: #1b1b1b; color: #e6e6e6;
  font-size: 15px; font-family: inherit;
}
.wps-set input[type="number"] { width: 92px; }
.wps-set input[type="text"]:focus,
.wps-set input[type="number"]:focus { outline: none; border-color: #79a9ff; }

#wps-hotkey-input {
  width: 100%; text-align: center; cursor: pointer;
  font: 600 18px Consolas, monospace; color: #ffd479; padding: 14px;
}
.wps-set .status { font-size: 0.94em; line-height: 1.6; margin: 10px 0 12px 0; }
.wps-set .btns { display: flex; gap: 10px; flex-wrap: wrap; }

.wps-set button.comfy-btn,
.wps-set .wps-btn2 {
  padding: 9px 16px; border-radius: 6px; border: 1px solid #555;
  background: #3a3a3a; color: #ddd; cursor: pointer; font-size: 15px;
}
.wps-set button.comfy-btn:hover { background: #4a4a4a; border-color: #6a707a; }

.wps-set .radios { display: flex; flex-direction: column; gap: 9px; }
.wps-set .radios label {
  display: flex; align-items: flex-start; gap: 10px;
  font-size: 15px; color: #cfd4da; cursor: pointer; line-height: 1.55;
}
.wps-set .radios input { margin: 3px 0 0 0; flex: none; }
.wps-set .check {
  display: flex; align-items: flex-start; gap: 10px;
  font-size: 15px; color: #cfd4da; cursor: pointer; line-height: 1.55;
}
.wps-set .check input { margin: 3px 0 0 0; flex: none; }

.wps-set .card {
  display: flex; align-items: center; gap: 14px;
  background: #1b1b1b; border: 1px solid #3a3a3a; border-radius: 8px;
  padding: 12px 14px; margin-bottom: 10px;
  /* 卡片不许横向撑满：用户反馈"里面内容铺太开"，把人名和链接甩到两头去了 */
  max-width: 470px;
}
.wps-set .card img {
  width: 96px; height: 96px; object-fit: contain; flex: none;
  background: #f4f5f7; border: 1px solid #c9ced4; border-radius: 8px;
}
/* 文字列必须能收缩，否则 flex 会把它顶到卡片最右边 */
.wps-set .card > div:not([class]) { min-width: 0; flex: 1 1 auto; }
.wps-set .card .who { font-size: 17px; font-weight: 600; color: #ffd479; margin-bottom: 5px; }
.wps-set .card .what { font-size: 14px; color: #9aa0a8; line-height: 1.65; }
.wps-set .card a { color: #79a9ff; text-decoration: underline; font-size: 14px; }
.wps-set .card a:hover { color: #a8c8ff; }

.wps-set .ver {
  margin-top: 20px; padding-top: 14px; border-top: 1px solid #33373d;
  font-size: 12px; color: #6f757d; text-align: center; line-height: 1.9;
}

/* 顶掉 ComfyUI 原生那两套会把设置窗口撑开的规则。
   ComfyDialog 把内容塞进一个 <p> 里，而 bundle 里写着
   .comfy-modal p{white-space:pre-line;margin-bottom:20px;overflow:auto} ——
   pre-line 会把模板字符串里的**每一个换行都当成真换行**，
   于是 buildSettingsBody() 里所有缩进都变成标题下面一大片空行。 */
.comfy-modal > .comfy-modal-content > p {
  white-space: normal;
  margin-bottom: 0;
  overflow: visible;
}

/* 作者卡片那一段没有分隔线，也不该有上边距 */
.wps-set .sec.first { margin-top: 0; padding-top: 0; border-top: none; }

/* ------------------------------------------------------------------ *
 *  设置窗口：自建 DOM，不再走 ComfyUI 的 .comfy-modal
 *
 *  v0.12.14 换的。以前是给原生 .comfy-modal 打补丁（它的
 *  max-height:80vh + overflow:hidden 会把下半截连关闭按钮一起裁掉，
 *  用户实测「图1 无法看全。还关不了」），再给 ComfyDialog 的构造函数
 *  包一层去重（它每 new 一次就往 body 追加一个窗口，点两次就叠两个，
 *  用户实测「又出现了上面那个弹开的问题」）。
 *
 *  两个补丁都是在改别人的东西：人家的 CSS 一升级就白打，人家的构造函数
 *  只要有一条路绕过我们的包装，叠窗就回来了。现在窗口完全是我们自己的节点
 *  （buildSettingsWindow()），这三件事一次性都没了：
 *    · 唯一性 = 结构保证（先拆旧的再造新的），不再靠包装构造函数；
 *    · 高度 = 我们自己写 max-height: 88vh，正文那一栏自己滚；
 *    · 尺寸 = resize: both，用户可以像普通窗口一样拖宽拖窄。
 *
 *  resize 只在 overflow 不是 visible 时才生效，所以这里是 overflow:auto
 *  而不是 visible —— 这个组合是 CSS 规范要求的，不是随手写的。
 *
 *  【注意】本段整个位于一个 JS 模板字符串里，注释里**不能出现反引号**：
 *  一个反引号就会把模板字符串提前闭合，整份文件当场变成语法错误
 *  （v0.12.14 写这段时就踩了一次，而且是连着踩了两次 —— 第二次是在
 *    这条警告自己的文字里又写了一个反引号。所以别指望肉眼检查：
 *    必须复制成 .mjs 再跑 node --check，对 .js 直接 check 是按 CommonJS
 *    解析的，不报这个错。）
 * ------------------------------------------------------------------ */
/* 层级读数（2026-12-31 实测）：预设面板 .wpd-panel = 2001，toast = 100000，
   宿主弹层最高 2001。旧值 1400 排在面板下面 ⇒ 打开设置时那块面板压在窗口上、
   挡住下半截（用户报的「设置置顶」）。现在取 5000：压过面板，仍在 toast 之下，
   所以提示条照样浮在最上面。 */
.wps-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 5000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}
.wps-modal {
  display: flex;
  flex-direction: column;
  width: min(680px, 92vw);
  min-width: 360px;
  height: min(760px, 88vh);
  min-height: 240px;
  max-width: 96vw;
  max-height: 92vh;
  padding: 16px 20px 12px;
  box-sizing: border-box;
  background: var(--comfy-menu-bg, #202020);
  color: var(--fg-color, #ddd);
  border: 1px solid #4a4a4a;
  border-radius: 10px;
  box-shadow: 0 0 24px #000a;
  font-family: monospace;
  font-size: 14px;
  overflow: auto;
  resize: both;
}
.wps-modal-title {
  flex: none;
  margin-bottom: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid #3a3a3a;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.5px;
}
.wps-modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding-right: 8px;
  /* 长名字、长网址不许把窗口撑破 */
  overflow-wrap: anywhere;
}
.wps-modal-foot {
  flex: none;
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid #3a3a3a;
}
.wps-modal-close {
  padding: 6px 18px;
  border-radius: 5px;
  border: 1px solid #555;
  background: #3a3a3a;
  color: #eee;
  cursor: pointer;
  font-size: 13px;
}
.wps-modal-close:hover {
  background: #4a4a4a;
}

/* 排除清单 / 帮助文档：比设置窗口宽一点，列表和文档都要横向空间
   （注意：CSS 注释里绝对不能出现反引号，外层是模板字符串） */
.wps-modal-wide {
  width: min(980px, 96vw);
  height: min(820px, 92vh);
}
.wps-help-host {
  padding: 0;
  overflow: hidden;
  position: relative;
}
.wps-help-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  background: #1b1e24;
}
.wps-help-open {
  margin-right: auto;
  align-self: center;
  color: #7fb2ff;
  font-size: 13px;
  text-decoration: none;
}
.wps-help-open:hover {
  text-decoration: underline;
}
.wps-ex-head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin: 10px 0 8px;
}
.wps-ex-search {
  flex: 1 1 220px;
  min-width: 160px;
  padding: 5px 8px;
  border-radius: 5px;
  border: 1px solid #555;
  background: #2a2a2a;
  color: #eee;
  font-family: inherit;
  font-size: 13px;
}
/* Ultra 需求2：分段分类切换器（全部 / 聚焦锁定 / 已排除） */
.wps-ex-cats {
  display: inline-flex;
  flex: none;
  border: 1px solid #555;
  border-radius: 6px;
  overflow: hidden;
}
.wps-ex-cat {
  padding: 5px 12px;
  border: 0;
  border-right: 1px solid #4a4a4a;
  background: #2f2f2f;
  color: #b9bec6;
  cursor: pointer;
  font-size: 13px;
  font-family: inherit;
}
.wps-ex-cat:last-child {
  border-right: 0;
}
.wps-ex-cat:hover {
  background: #3d3d3d;
}
.wps-ex-cat[data-active="1"] {
  background: #4a6fa5;
  color: #fff;
  font-weight: 600;
}
.wps-ex-only {
  flex: none;
  color: #b9bec6;
  font-size: 13px;
  cursor: pointer;
}
.wps-ex-clear {
  flex: none;
  padding: 5px 12px;
  border-radius: 5px;
  border: 1px solid #555;
  background: #3a3a3a;
  color: #eee;
  cursor: pointer;
  font-size: 13px;
}
.wps-ex-clear:hover {
  background: #4a4a4a;
}
.wps-ex-summary {
  margin-bottom: 6px;
  color: #8b9199;
  font-size: 13px;
}
.wps-ex-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.wps-ex-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 6px;
  border-radius: 4px;
  background: #262626;
}
.wps-ex-row.is-excluded {
  background: #33272a;
}
.wps-ex-toggle {
  flex: none;
  width: 74px;
  padding: 3px 0;
  border-radius: 4px;
  border: 1px solid #555;
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
}
.wps-ex-toggle.is-on {
  background: #2f6b3f;
  border-color: #4c9a5e;
  color: #d8f5e0;
}
.wps-ex-toggle.is-off {
  background: #6e2626;
  border-color: #b3352f;
  color: #ffd7d7;
}
.wps-ex-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wps-ex-row.is-excluded .wps-ex-name {
  color: #e59a9a;
}
.wps-ex-type {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #8b9199;
  font-size: 12px;
}
.wps-ex-id {
  flex: none;
  color: #6b7079;
  font-size: 12px;
}
.wps-ex-empty {
  padding: 14px 4px;
  color: #8b9199;
}
 `;
  document.head.appendChild(style);
}

function installOverlayStyle() {
  if (document.getElementById("wps-overlay-style")) return;
  const style = document.createElement("style");
  style.id = "wps-overlay-style";
  style.textContent = `
    .wps-layer {
      position: absolute; top: 0; left: 0; width: 100%; height: 100%;
      overflow: hidden; pointer-events: none; z-index: ${OVERLAY_Z};
    }
    .wps-el {
      position: absolute; box-sizing: border-box; margin: 0;
      transform-origin: top left; pointer-events: auto;
    }

    /* 红点 */
    .wps-dot {
      border: 2px solid #7a1f1f; border-radius: 50%;
      background: #ff3b3b; cursor: pointer; padding: 0;
      transition: background .12s, box-shadow .12s;
    }
    .wps-dot:hover {
      background: #ff6b6b;
      box-shadow: 0 0 0 3px rgba(255,60,60,.45), 0 0 10px rgba(255,60,60,.7);
    }

    /* 清爽模式开关 */
    .wps-badge {
      border-radius: 8px; border: 1px solid #4a4f57;
      background: #33373d; color: #aeb4bb;
      cursor: pointer; padding: 0;
      display: flex; align-items: center; justify-content: center;
      white-space: nowrap; transition: background .12s, border-color .12s, color .12s;
    }
    .wps-badge:hover { border-color: #6a707a; color: #dfe3e8; }
    .wps-badge.wps-on { background: #3f6f4a; border-color: #5c9c6b; color: #e8f5ec; }

    /* 署名徽章（可点，打开作者主页） */
    .wps-brand {
      border-radius: 8px; border: 1px solid #4a4f57;
      background: #2a2d31; color: #9aa0a8;
      cursor: pointer; padding: 0;
      display: flex; align-items: center; justify-content: center;
      white-space: nowrap; overflow: hidden;
      font: 11px/1 Arial, sans-serif;
      transition: background .12s, border-color .12s, color .12s;
    }
    .wps-brand:hover {
      background: #3a3f46; border-color: #ff7ba8; color: #ffd7e4;
    }

    /* 工具栏按钮 */
    .wps-btn {
      border-radius: 6px; border: 1px solid #454a52;
      background: #2f3339; color: #d7dbe0;
      cursor: pointer; padding: 0;
      display: flex; align-items: center; justify-content: center;
      white-space: nowrap; overflow: hidden;
      transition: background .1s, border-color .1s, color .1s;
    }
    .wps-btn:hover { background: #3c424a; border-color: #6a707a; color: #ffffff; }
    .wps-btn:active { background: #262a2f; }

    .wps-btn.wps-primary {
      background: #7a5a1f; border-color: #b98c33; color: #ffe9b8; font-weight: 600;
    }
    .wps-btn.wps-primary:hover { background: #946d26; border-color: #d9a63f; color: #fff4da; }

    .wps-btn.wps-danger { border-color: #6e3a3a; color: #e8b6b6; }
    .wps-btn.wps-danger:hover { background: #4a2a2a; border-color: #a05050; color: #ffd9d9; }

    .wps-gap { pointer-events: none; background: transparent; border: none; }
  `;
  document.head.appendChild(style);
}

function ensureOverlayLayer() {
  if (overlay.layer && overlay.layer.isConnected) return overlay.layer;
  const parent =
    document.querySelector(".graph-canvas-container") ||
    document.querySelector("#graph-canvas")?.parentElement ||
    document.body;
  const layer = document.createElement("div");
  layer.className = "wps-layer";
  parent.appendChild(layer);
  overlay.layer = layer;
  overlay.buttons = new Map();
  return layer;
}

/** 节点被删除时，把它的浮层控件一并清掉 */
function disposeOverlayButtons(node) {
  const prefix = `${node?.id ?? "?"}::`;
  for (const [key, btn] of Array.from(overlay.buttons.entries())) {
    if (!key.startsWith(prefix)) continue;
    btn.remove();
    overlay.buttons.delete(key);
  }
}

const overlay = {
  layer: null,
  buttons: new Map(),
  raf: 0,
  node: null,
  lastReject: null, // 最近一次被判定为不可信的控件画布实测值（排查用）
  sync: (node) => syncOverlays(node),
  ensureLayer: () => ensureOverlayLayer(),
  anchor: () => panelAnchor(),
  state: (key) => computePresetState(key),
  refresh: (node) => refreshPresetWidgets(node),
  scale: () => overlayScale(),
};

/**
 * 自绘控件的画布元素。addCustomWidget 的绘制坐标以它为原点，
 * 浮层定位也必须以它为基准，否则会整体偏移。
 */
let nodeWidgetCanvasEl = null;

/*
 * 注意：控制台排查入口（__wpsOverlay / __wpsGeom / __wpsDiag / __wpsLib …）
 * 统一挪到文件末尾再挂。原因见文件末尾那一段的注释（TDZ）。
 */



function overlayKey(node, suffix) {
  return `${node.id ?? "?"}::${suffix}`;
}

/** 画布缩放比：浮层要按它缩放，才能和节点一起变大变小 */
function canvasScale() {
  const scale = app?.canvas?.ds?.scale;
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/**
 * 浮层实际使用的缩放系数：跟随画布，但夹在用户设定的上下限之间。
 * 上限防止画布放大时按钮变成巨块挡住面板，下限防止缩小时点不中。
 */
function overlayScale() {
  const anchor = panelAnchor();
  const raw = anchor ? anchor.pxPerUnit : canvasScale();
  // Ultra 需求5：默认开启时下限抬到 1 —— 画布拉多远面板都保持正常大小，
  // 只有用户显式关掉才回落到 scaleMin 的老行为（跟随画布一起缩小）。
  const lo = config.panelFixedOnZoomOut ? Math.max(1, config.scaleMin) : config.scaleMin;
  return clampNumber(raw, lo, config.scaleMax, 1);
}

/*
 * Ultra 需求5「画布拉远时面板保持大小」的真实执行体（v0.14.1）。
 *
 * 上一版为什么没生效（可复现）：panelFixedOnZoomOut 全文只被 overlayScale()
 * 读过，而 overlayScale() 只喂给按钮浮层的反向补偿（L684 附近）；面板主体是
 * ComfyUI 在 canvas 上自绘的，屏幕像素尺寸 = node.size × ds.scale，DOM 层
 * 碰不到它 ⇒ 勾选值存了、持久化了，但没有任何代码改变主体的绘制尺寸。
 *
 * 唯一真生效路径：把节点尺寸按 1/scale 反向放大 ——
 *   屏幕尺寸 = (base / scale) × scale = base（恒定，字号同理恒定）。
 * 基准尺寸记在 node.__wpsBaseSize（运行时属性，不进序列化），每次重排先更新
 * 基准、再套系数，避免"放大后的尺寸被当成新基准"造成累积漂移。
 */
const ZOOM_FIX_MAX_FACTOR = 40; // scale=0.025 以内不再继续放大，防极端值把图撑爆

/** 当前该套的反向系数：未勾选或拉近（scale≥1）时恒为 1。 */
function zoomFixFactor() {
  if (!config.panelFixedOnZoomOut) return 1;
  const s = canvasScale();
  if (!(s > 0) || s >= 1) return 1; // 只处理"拉远"；拉近仍跟随画布
  return Math.min(1 / s, ZOOM_FIX_MAX_FACTOR);
}

/**
 * 面板**内容**该放的系数（Ultra 需求2，2026-12-30）。
 *
 * 与 zoomFixFactor() 同源：外框按 f 放大只让"节点边框"在屏幕上恒定，
 * 里面的行高字号还是设计像素 ⇒ 拉远后内容缩在上半部挤成一叠、下面大片空白。
 * 所以绘制时把整块内容也乘同一个 f，屏幕像素才真正恒定。
 *
 * 修订（2026-12-30，判据随需求改）：槽高现在**要**跟绘制一致（含 f），
 * 但外框不再整块 ×f —— 高度只加「面板被放大多占的那一截」，基准一律记 f=1 的纯设计高。
 * panelWidgetHeight / zoomFixSize / rememberBaseSize 三处必须同时成立，
 * 缺一个就退化成「缩放一次永久长一截」或 f²。
 */
function panelContentFactor() {
  return zoomFixFactor();
}

/**
 * 面板被内容放大**多占**的那一截高度：设计高 ×(f−1)。
 *
 * 用户原话（2026-12-30）：「按钮区盖住列表项」＋「设置下方大片空白」。
 * 病根是同一条算式：预留槽只有设计高，而 drawPanel 按 scale(f,f) 画到 设计高×f
 * ⇒ `_arrangeWidgets` 把第一排按钮放进放大内容中段（压住列表）；
 * 反过来外框若整块 ×f，那 7 个按钮 + preset_index 实际只占设计高
 * ⇒ 底部空出 (f−1)×非面板部分（那块空洞）。
 * 所以高度这条链只允许「面板那一截」带 f，记账一律以 f=1 的纯设计高为基准。
 */
function panelExtraHeight(node, f) {
  if (!node || node.__wpsPanelHidden) return 0;
  // DOM 浮层模式：节点不再为面板长高一寸 ⇒ 补偿那一截恒为 0
  if (domPanelActive(node)) return 0;
  const design = panelHeightOf(node.__wpsPanelRows || []);
  if (!Number.isFinite(design) || design <= 0) return 0;
  return Math.max(0, design * ((Number(f) || 1) - 1));
}

/**
 * 记下不含补偿的自然基准尺寸（高度先扣回面板多占那截，保住纯设计基准）。
 * **返回**记下来的纯基准：调用方紧接着要用它去 `zoomFixSize`，
 * 若把原始值（已含面板槽 ×f）再喂进去就会加两次（实测 344 而非 200）。
 */
function rememberBaseSize(node, size) {
  if (!node || !Array.isArray(size)) return null;
  const w = Math.round(Number(size[0]) || 0);
  let h = Math.round(Number(size[1]) || 0);
  if (!(w > 0) || !(h > 0)) return;
  h -= Math.round(panelExtraHeight(node, panelContentFactor()));
  if (!(h > 0)) return;
  node.__wpsBaseSize = [w, h];
  return node.__wpsBaseSize;
}

/** 自然尺寸 → 套上当前缩放补偿后的尺寸（宽度 ×f；高度只加面板那一截）。 */
function zoomFixSize(node, base) {
  const f = zoomFixFactor();
  // DOM 浮层模式：宽度也不乘 f —— 面板挂在 body 上，节点只是锚点
  const fw = domPanelActive(node) ? 1 : f;
  const ff = domPanelActive(node) ? 1 : f;
  const w = Math.round((Number(base?.[0]) || 0) * fw);
  const h = Math.round((Number(base?.[1]) || 0) + panelExtraHeight(node, ff));
  return [w, h];
}

/** 按当前缩放重设单个节点尺寸；真的改了才返回 true。 */
function applyZoomCompensation(node) {
  if (!node || typeof node.setSize !== "function") return false;
  try {
    if (!Array.isArray(node.__wpsBaseSize)) rememberBaseSize(node, node.size);
    const base = node.__wpsBaseSize;
    if (!Array.isArray(base)) return false;
    const want = zoomFixSize(node, base);
    const cur = Array.isArray(node.size) ? node.size : [];
    if (
      Math.abs((Number(cur[0]) || 0) - want[0]) <= 0.5 &&
      Math.abs((Number(cur[1]) || 0) - want[1]) <= 0.5
    ) return false;
    node.setSize(want);
    return true;
  } catch (error) {
    return false;
  }
}

/** 全场套用：勾选切换、缩放变化时调用。返回改动的节点数。 */
function applyZoomCompensationAll() {
  let changed = 0;
  try {
    for (const n of allPresetNodes()) if (applyZoomCompensation(n)) changed += 1;
  } catch (error) {}
  if (changed) {
    try { app.graph?.setDirtyCanvas(true, true); } catch (error) {}
  }
  return changed;
}

/* 缩放巡检：只在 ds.scale 真变了的那一拍重设尺寸，平时零开销。 */
let zoomFixWatchScale = null;
let zoomFixWatchTimer = 0;

function ensureZoomFixWatch() {
  if (zoomFixWatchTimer) return;
  const id = globalThis.setInterval?.(() => {
    const s = canvasScale();
    if (zoomFixWatchScale === s) return;
    zoomFixWatchScale = s;
    applyZoomCompensationAll();
  }, 250);
  zoomFixWatchTimer = Number(id) || 0;
}

/**
 * 找出"面板局部坐标 (0,0)"在屏幕上的位置。
 *
 * 只用 ComfyUI 自己拖节点时用的那套画布变换来算，不依赖任何 DOM 元素的
 * 测量值 —— 自绘控件的画布元素在 ComfyUI 重建 DOM widget 时会返回 (0,0)，
 * 那正是浮层跑到画面左上角的原因。
 *
 * 如果控件的画布元素确实存在、且它的测量结果与画布变换一致，就采用测量值
 * （能顺带修正 ComfyUI 内部的边距）；否则一律用画布变换的结果。
 */
function panelAnchor() {
  const layer = overlay.layer;
  if (!layer) return null;

  const layerRect = layer.getBoundingClientRect();
  const scale = canvasScale();
  const ds = app?.canvas?.ds;

  // 1) 由画布变换推出的、稳定的基准点
  const canvasEl = app?.canvas?.canvas;
  const canvasRect = canvasEl?.getBoundingClientRect?.();
  const baseLeft = canvasRect ? canvasRect.left - layerRect.left : 0;
  const baseTop = canvasRect ? canvasRect.top - layerRect.top : 0;

  const hasDs = ds && Number.isFinite(ds.offset?.[0]) && Number.isFinite(ds.offset?.[1]);
  const fromTransform = hasDs
    ? {
        left: baseLeft + ds.offset[0] * scale,
        top: baseTop + ds.offset[1] * scale,
      }
    : { left: baseLeft, top: baseTop };

  // 2) 用控件画布的实测值校验；只有两者吻合时才采信实测值
  const el = nodeWidgetCanvasEl;
  if (el && typeof el.getBoundingClientRect === "function") {
    const rect = el.getBoundingClientRect();
    const logicalW = Number(el.width) || rect.width;
    const sane =
      rect.width > 1 &&
      rect.height > 1 &&
      logicalW > 1 &&
      Number.isFinite(rect.left) &&
      Number.isFinite(rect.top);

    if (sane) {
      const measuredLeft = rect.left - layerRect.left;
      const measuredTop = rect.top - layerRect.top;
      const dx = Math.abs(measuredLeft - fromTransform.left);
      const dy = Math.abs(measuredTop - fromTransform.top);
      const tolerance = 48 + 24 * Math.abs(scale);

      if (dx <= tolerance && dy <= tolerance) {
        return {
          left: measuredLeft,
          top: measuredTop,
          pxPerUnit: rect.width / logicalW,
        };
      }

      overlay.lastReject = { dx: Math.round(dx), dy: Math.round(dy), tolerance: Math.round(tolerance) };
    }
  }

  return { left: fromTransform.left, top: fromTransform.top, pxPerUnit: scale };
}

function toLayerPoint(layer, localX, localY) {
  const anchor = panelAnchor();
  if (!anchor) return { x: 0, y: 0 };
  return {
    x: anchor.left + localX * anchor.pxPerUnit,
    y: anchor.top + localY * anchor.pxPerUnit,
  };
}

function ensureOverlayButton(node, suffix, className, spec) {
  const layer = ensureOverlayLayer();
  const key = overlayKey(node, suffix);
  let btn = overlay.buttons.get(key);

  if (!btn || !btn.isConnected) {
    btn = document.createElement("button");
    btn.type = "button";
    btn.className = `wps-el ${className}`;
    layer.appendChild(btn);
    overlay.buttons.set(key, btn);
    uiLogEvent("overlay+", `${key} (${className})`);
  }

  // 位置按面板局部坐标换算；尺寸再乘一次反向缩放抵消。
  // 反向缩放夹在 min/max 之间——画布放大到 3x 时如果完全跟随，
  // 按钮会变得巨大并把节点整个挡住，所以超过上限就保持固定屏幕尺寸。
  const inv = 1 / overlayScale();

  btn.style.left = `${spec.x}px`;
  btn.style.top = `${spec.y}px`;
  btn.style.width = `${spec.w}px`;
  btn.style.height = `${spec.h}px`;
  btn.style.transform = `scale(${inv})`;

  // 内容：署名徽章可以用图片（logo）代替文字。
  // 每次都重建，避免"文字→图片→文字"切换后留下空按钮。
  const wantImage = spec.image || "";
  const wantText = wantImage ? "" : spec.text || "";
  if (btn.__wpsImage !== wantImage || btn.__wpsText !== wantText) {
    btn.__wpsImage = wantImage;
    btn.__wpsText = wantText;
    btn.textContent = "";
    if (wantImage) {
      const img = document.createElement("img");
      img.src = wantImage;
      img.alt = spec.text || "logo";
      img.draggable = false;
      img.style.cssText =
        "width:100%;height:100%;object-fit:contain;display:block;pointer-events:none;";
      btn.appendChild(img);
    } else {
      btn.textContent = wantText;
    }
  }

  if (btn.dataset.wpsOn !== String(!!spec.on)) {
    btn.dataset.wpsOn = String(!!spec.on);
    btn.classList.toggle("wps-on", !!spec.on);
  }

  if (btn.title !== (spec.title || "")) btn.title = spec.title || "";

  if (btn.dataset.wpsBound !== spec.action) {
    btn.dataset.wpsBound = spec.action;
    btn.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      spec.handler(event);
    };
    // 阻止画布拖动 / 框选 / 右键菜单被顺带触发
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "contextmenu"]) {
      btn.addEventListener(type, (event) => event.stopPropagation());
    }
  }

  btn.style.display = "";
  return btn;
}

function hideOverlayButton(node, suffix) {
  const btn = overlay.buttons.get(overlayKey(node, suffix));
  if (btn) btn.style.display = "none";
}

/** 每个动画帧同步一次浮层位置，跟随平移/缩放 */
function scheduleOverlaySync(node) {
  overlay.node = node;
  if (overlay.raf) return;
  overlay.raf = requestAnimationFrame(() => {
    overlay.raf = 0;
    const target = overlay.node;
    if (target) syncOverlays(target);
  });
}

/**
 * 浮层同步：已经全部停用。
 *
 * 早先红点 / 清爽开关 / 署名徽章都是浮在画布上的 HTML 元素，
 * 在真实 ComfyUI 里会整层失效（看得见槽、点不到、甚至完全不显示）。
 * 现在这些元素一律改为画布绘制 + 行级命中，浮层退出关键路径。
 * 保留本函数只为兼容旧调用点，不再创建任何浮层控件。
 */
function syncOverlays(node) {
  if (!node) return;
  for (const [key, btn] of overlay.buttons) {
    if (key.startsWith(`${node.id ?? "?"}::`)) btn.style.display = "none";
  }
}
function buildMissingTitle(key, tokens) {
  if (!tokens.length) return "";
  const names = tokens.map((t) => nodeInfoOf(t).title || nodeInfoOf(t).type);
  const shown = names.slice(0, 4).join("、");
  const more = names.length > 4 ? ` 等 ${names.length} 个` : "";
  return `缺少 ${tokens.length} 个节点：${shown}${more}\n点一下查看详情 / 忽略这条记录`;
}

/**
 * 让节点尺寸贴合当前面板高度。
 *
 * 【高度】用 `Math.max` 而不是直接取 `computeSize()`：
 * `computeSize()` 算的是"控件自然高度之和"，**不含** ComfyUI 自己给控件加的
 * 4px 间距和分给弹性控件的空间；而 `_arrangeWidgets` 在内容超出 bodyHeight 时
 * 会按累加值 `setSize`。如果这里用了更小的值，就会形成
 * "我们缩小 → 前端下一帧又撑大"的来回抖动（实机上表现为面板/按钮忽大忽小、
 * 底下多出一块）。高度只增不减，收窄的活儿交给 `fitNodeToContent()`。
 *
 * 【宽度】**不动它**，只保一个下限。
 * v0.12.14 之前这里是 `Math.max(cur[0] ?? size[0], size[0])` —— 用的是
 * `computeSize()` 算出来的"自然宽度"，也就是**按钮标签不被截断所需的最小宽度**。
 * 它比用户手拖出来的宽度大得多，于是用户每拖窄一点，250ms 后这一句就把宽度
 * 顶回去，表现就是"节点拖不窄"（用户 m05646 第 1 条问的正是这件事）。
 *
 * 宽度本来就该由用户说了算：面板里的名字有省略号截断、按钮画不下就裁掉，
 * 都不会坏掉；反倒是"控件说了算"会让人以为节点卡住了。
 * 唯一的例外是下限 `NODE_MIN_WIDTH` —— 比它还窄的话连一行都放不下，
 * 那不是"用户想要的窄"，是拖过头了。
 */
/*
 * ============================ 界面事件日志 ============================
 *
 * 用户 m06099：「图1多出来了一块又回去了」「那个菜单又生出一大块来，就忽然间，
 * 我不确认是什么问题造成的弹出来了」「节点在执行过程中发生错误」。
 *
 * 这种"闪一下就没了"的界面变化，截图截不到、读代码读不出来 —— 靠猜只会
 * 越改越糟。所以这里全程留一份证据：凡是**我们这边动了界面**（开窗、建
 * DOM、改节点尺寸、重建面板行）就记一条，环形缓冲，最多 200 条。
 *
 * 它还能反过来证明清白：如果用户看到多出一块，而这段时间的日志里
 * 一条记录都没有，那就不是这个插件干的。
 *
 * 用法（F12 控制台）：`__wpsUILog()` 拿数组，`__wpsUILogDump()` 打印成表。
 * 开销可以忽略：一次 push 加一次字符串拼接，而且只在界面真的动时才跑。
 */
const UI_LOG_LIMIT = 200;
const uiLog = [];

function uiLogEvent(kind, detail = "") {
  try {
    const d = new Date();
    const pad = (n, w = 2) => String(n).padStart(w, "0");
    uiLog.push({
      t: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`,
      kind: String(kind),
      detail: String(detail),
    });
    if (uiLog.length > UI_LOG_LIMIT) uiLog.shift();
  } catch (_) {
    // 日志本身绝不能把界面搞崩
  }
}

/** 节点当前尺寸的短标签，用在日志里 */
function sizeTag(node) {
  const s = Array.isArray(node?.size) ? node.size : null;
  if (!s) return "?";
  const w = Number.isFinite(s[0]) ? Math.round(s[0]) : "?";
  const h = Number.isFinite(s[1]) ? Math.round(s[1]) : "?";
  return `${w}x${h}`;
}

/**
 * 面板行变化监视：行数/签名一变就记一条。
 *
 * "多出一大块又回去了"最可能就是行集合短暂地多出几行（子模式展开、
 * 缺失节点刚被检测到、预设被临时读成空……），节点跟着变高又变回去。
 * 这里把每一次变化都钉下来，带上前后行数和签名。
 */
function watchPanelRows(node, rows, signature) {
  try {
    const prev = node.__wpsRowWatch;
    const count = rows.length;
    if (!prev) {
      node.__wpsRowWatch = { count, signature };
      return;
    }
    if (prev.count !== count || prev.signature !== signature) {
      uiLogEvent(
        "rows",
        `#${numericNodeId(node)} ${prev.count} -> ${count} 行  ${sizeTag(node)}`
      );
      prev.count = count;
      prev.signature = signature;
    }
  } catch (_) {}
}

/** 节点尺寸监视，在每 250ms 那轮轮询里顺手跑，比包 setSize 稳 */
function watchNodeSize(node) {
  try {
    const now = sizeTag(node);
    const prev = node.__wpsSizeWatch;
    if (prev === undefined) {
      node.__wpsSizeWatch = now;
      return;
    }
    if (prev !== now) {
      uiLogEvent("size", `#${numericNodeId(node)} ${prev} -> ${now}`);
      node.__wpsSizeWatch = now;
    }
  } catch (_) {}
}

function relayoutNode(node) {
  if (!node || typeof node.computeSize !== "function") return;
  try {
    /*
     * Ultra 需求5：这里必须拿**基准尺寸**参与比较，不能拿 node.size ——
     * 勾选后 node.size 是被 1/scale 放大过的，`Math.max(cur[1], size[1])`
     * 会把放大值当成新的自然高度，缩放一次就永久长一截（累积漂移）。
     */
    const raw = Array.isArray(node.size) ? node.size : [300, 100];
    const cur = Array.isArray(node.__wpsBaseSize) ? node.__wpsBaseSize : raw;
    const size = node.computeSize();
    if (!Array.isArray(size) || !(size[1] > 0)) return;

    const hasWidth = Number.isFinite(cur[0]) && cur[0] > 0;
    const width = hasWidth ? Math.max(cur[0], NODE_MIN_WIDTH) : Math.max(size[0], NODE_MIN_WIDTH);

    const next = [Math.round(width), Math.round(Math.max(cur[1] ?? size[1], size[1]))];
    const before = Array.isArray(node.size) ? [Math.round(node.size[0]), Math.round(node.size[1])] : null;
    if (!before || before[0] !== next[0] || before[1] !== next[1]) {
      uiLogEvent("grow", `#${numericNodeId(node)} ${before ? before.join("x") : "?"} -> ${next.join("x")}`);
    }
    // 先记自然基准，再用**记下来的纯基准**套补偿：computeSize() 里那截面板槽
    // 已经含 f，直接拿 next 去 zoomFixSize 会把同一截加两次。
    const pure = rememberBaseSize(node, next) || next;
    node.setSize(zoomFixSize(node, pure));  // 未勾选时系数=1，等于原行为
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] relayout failed`, error);
  }
  app.graph?.setDirtyCanvas(true, true);
  ensureZoomFixWatch();
}

/**
 * 把多余的空白收掉：节点高度应当等于"控件自然高度之和"。
 *
 * 为什么需要它：`relayoutNode()` 只许变大不许变小（那是为了不和前端的
 * `_arrangeWidgets` 打架），可一旦节点的 `size[1]` 被别的东西撑大了 ——
 * 用户手动拖拽、前端按 DOM 内容尺寸给的渲染尺寸、或者早期版本的遗留 ——
 * 那个高度就**再也回不去了**，节点底部就会一直挂一大块死空白。
 *
 * 这个函数只做一件事：算出控件真正需要的高度，比当前小就缩回去。
 * 它自己会和前端的重排收敛（同样输入 → 同样输出），不会来回抖。
 *
 * 什么时候不该动：正在被拖拽（`node.resizing`）、或者用户正把节点当"手写备注板"
 * 用（`node.flags.pinned`）时不动手。
 */
function fitNodeToContent(node) {
  if (!node || node.flags?.collapsed || node.__wpsPanelHidden) return;
  if (node.resizing || node.flags?.pinned) return;
  if (!Array.isArray(node.size) || !(node.size[1] > 0)) return;
  if (typeof node.computeSize !== "function") return;
  /*
   * DOM 浮层模式：外框尺寸由 syncDomPanelPosition 按面板实测的屏幕盒写死，
   * 这里一律不收窄。否则节点框塌成一条细杠、420px 的面板还留在原地，
   * 就是用户看到的「外框和预设面板分开了、错位了」（2026-12-30 真因）。
   */
  if (domPanelActive(node)) return;

  /*
   * Ultra 需求5第二片：比较必须用**自然基准**，不能用 `node.size`。
   * 勾选「画布拉远时面板保持大小」后，`node.size` 是套过 1/scale 的膨胀值，
   * 而 `computeSize()` 算的是自然高度 —— 直接相减会得到一个巨大的差，
   * 于是这个函数每拍都把刚放大的尺寸当"底部空白"收回去，补偿当场被撤销
   * （表现：勾上了、缩一下又变小，且和 relayoutNode 来回抖）。
   */
  const baseW = Array.isArray(node.__wpsBaseSize) ? node.__wpsBaseSize[0] : node.size[0];
  const curH = Array.isArray(node.__wpsBaseSize) ? node.__wpsBaseSize[1] : node.size[1];
  let nextH = 0;
  try {
    const size = node.computeSize();
    if (!Array.isArray(size) || !(size[1] > 0)) return;
    nextH = size[1];
  } catch (error) {
    return;
  }

  /*
   * `node.computeSize()` 是"控件净高度"，**不含每个控件那 4px 间距**，
   * 而前端的 `_arrangeWidgets` 是 `e.computeSize()[1] + 4` 逐个累加的。
   * 直接用 computeSize() 的值会缩得过头，下一帧前端又按累加值撑回来 ——
   * 那就成了来回抖。这里按前端的算法自己累一遍，才是真正"够用"的高度。
   */
  try {
    const widgets = (node.widgets || []).filter((w) => w && !w.hidden && w.type !== "hidden");
    if (widgets.length) {
      let acc = 2; // _arrangeWidgets 的起始偏移 `n`
      for (const w of widgets) {
        if (typeof w.computeSize === "function") {
          const s = w.computeSize();
          const hh = Array.isArray(s) ? s[1] : NaN;
          acc += Number.isFinite(hh) ? hh + 4 : 28;
        } else {
          acc += 28; // NODE_WIDGET_HEIGHT + 4
        }
      }
      const titleH = Number.isFinite(globalThis?.LiteGraph?.NODE_TITLE_HEIGHT)
        ? globalThis.LiteGraph.NODE_TITLE_HEIGHT
        : 30;
      const arranged = Math.max(nextH, acc + titleH);
      if (Number.isFinite(arranged) && arranged > 0) nextH = arranged;
    }
  } catch (error) {
    /* 累加失败就退回 computeSize() 的值，不因为兜底逻辑本身出错而不干活 */
  }

  // 多出来的空白还不够一行（26px）就别折腾了，免得每帧都在动
  if (curH - nextH < 26) return;

  try {
    const prev = node.__wpsLastFit;
    uiLogEvent("shrink", `#${numericNodeId(node)} 收掉底部空白 ${Math.round(curH)} -> ${Math.round(nextH)}`);
    // 同上：nextH 是按前端算法累出来的**实际**高度（面板槽已含 f），
    // 必须先扣成纯基准再套补偿，否则那一截加两次＝底部又长出一块。
    const pureFit = rememberBaseSize(node, [baseW, nextH]) || [baseW, nextH];
    node.setSize(zoomFixSize(node, pureFit));
    node.__wpsLastFit = { from: Math.round(curH), to: Math.round(nextH), at: Date.now() };
    if (!prev || Date.now() - prev.at > 2000) {
      console.log(
        `[${EXTENSION_NAME}] 节点底部有多余空白，已收掉：${Math.round(curH)} → ${Math.round(nextH)}`
      );
    }
    app.graph?.setDirtyCanvas(true, true);
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] fitNodeToContent failed`, error);
  }
}

/* ------------------------------------------------------------------ *
 *  全局配置（存 localStorage，所有工作流共用）
 *
 *  快捷键、缩放上下限这类偏好属于"人"而不属于"某个工作流"，
 *  所以放在 localStorage；预设数据仍然跟着工作流走。
 * ------------------------------------------------------------------ */

const CONFIG_KEY = "xwide_preset_switch_config";

/*
 * 帮助文档的语言。
 *
 * 单独一个扁平键，而不是塞进 CONFIG_DEFAULTS 那个 JSON：写它的有**两方** ——
 * 插件这边（下面 helpDocUrl 读它），以及 help.html / help.en.html 里那一行
 * 「🌐 简体中文 · English」的 onclick。文档页是同源的静态 HTML，让它去读写
 * 整份配置 JSON 太脆，一个 key 一个值最不容易坏。
 * 值："en" = 英文；其它（含缺失）= 中文，与默认语言一致。
 */
const HELP_LANG_KEY = "xwide_preset_switch_help_lang";

const CONFIG_DEFAULTS = {
  hotkey: "alt+x",        // 空字符串 = 关闭快捷键
  hotkeyAction: "compact", // compact = 切清爽/完整模式（默认）；collapse = 收起整个面板
  /*
   * 第二个快捷键：把画面移到 Preset Switch 节点上。
   *
   * 和上面那个刻意分开，而不是塞进 hotkeyAction 里当第三个选项：
   * 这两个是**不同频率**的动作。切清爽模式是高频操作，跳转是"找不着它了"
   * 时候用的低频操作 —— 挤在同一个键上，用另一个就得先改设置。
   *
   * 默认 alt+z：alt+字母 是画布快捷键常见形式，而 alt+z 没被 ComfyUI
   * 占用（KEY_CONFLICTS 里 alt+c / alt+s / alt+a 都已占用）。
   * 空字符串 = 关闭。
   */
  jumpHotkey: "alt+z",
  /*
   * 第三个快捷键：切换聚焦模式（隐藏当前状态没用到的节点）。
   * 用户要求「聚焦模式能设置快捷键，帮我加个默认绑定」。
   * 默认 ctrl+f（2026-12-29 第三次改）：用户原话「默认 改为Ctrl + F」。
   * 历史：最早 alt+g → 用户要求「把红点"全取消"Alt+F 改成 Alt+D，然后 Alt+F
   * 改为聚焦模式」挪到 alt+f → 本次按原话改 ctrl+f。清红点仍在 alt+d。
   * 监听器用 capture 抢先拦截并 preventDefault（见 installFocusHotkey），
   * 所以浏览器自带的「查找」弹不出来，外部命令也抢不走。
   * 空字符串 = 关闭。
   */
  focusHotkey: "ctrl+f",
  /*
   * 第四个快捷键：一键清除所有红点（缺失节点提示）。
   * 用户原话同上：「红点"全取消"……改成 Alt+D」。命中调 forgetAllMissingNodes()，
   * 和弹窗里「清除所有红点」按钮走同一套摘除逻辑。空字符串 = 关闭。
   */
  clearRedsHotkey: "alt+d",
  /*
   * 聚焦居中（Ultra 需求，2027-01-01）：开聚焦时把「当前显示中」的节点与组
   * 整体框进视野正中。只动视图 offset/scale，不改任何 node.pos。默认关。
   */
  focusCenter: false,
  /*
   * 分页快捷键开关（Ultra 需求4，2026-12-30 用户点名「快捷键设置没有」）：
   * Alt+1..9 跳页这组写死键的总闸。true = 装监听器；false = 完全不拦，
   * Alt+数字留给别的插件。旧配置没有这个键 ⇒ normalizeConfig 补成 true。
   */
  pagerHotkeysEnabled: true,
  /*
   * 强制使用本插件快捷键（Ultra 需求4，2026-12-30 用户点名「强制键勾选没有」）：
   * true = 命中我们的键时除了 preventDefault + stopPropagation，再加
   * stopImmediatePropagation，把同一元素上别的插件注册的 keydown 监听器
   * 一起掐掉（曾被外部『清红点』命令抢键的根治）。false = 只拦默认行为，
   * 同键的其他监听器照收。输入框例外不受这条影响（isTypingTarget 照常放行）。
   */
  forceHotkeys: true,
  /*
   * 画布拉远时面板不跟着缩（Ultra 需求5，2026-12-30 用户点名「界面这样看不清，
   * 拉远时保持这个大小」）：true = 缩放系数下限抬到 1，画布无论多小，面板都保持
   * 正常大小（屏幕像素近似 1:1）；false = 老行为，跟随 scaleMin。
   */
  panelFixedOnZoomOut: true,
  /*
   * 面板改挂顶层 DOM 浮层（2026-12-30 用户点名「缩放时面板跳大跳小 / 底部按钮压住列表 /
   * 按钮区下面大片无用空白」）。原话要求：①彻底放弃对动态高度面板做 scale(1/scale)
   * 数值补偿 ②把整个面板移出画布缩放容器，挂到不随画布缩放的顶层浮层，尺寸用正常屏幕像素
   * ③内部三段纵向 flex（顶固定 / 中列表 flex:1 自己滚 / 底按钮区普通文档流排在列表下方，
   * 禁 absolute 覆盖、禁负 margin、禁写死居中悬浮）。
   * true = 走这条新路；false = 回到画布自绘 + 缩放补偿的老路（保底回退口）。
   */
  panelDomOverlay: true,
  /*
   * 分页：面板每页显示多少个"根模式"（子模式跟着父项走，不单独占额）。
   * 0 = 关闭分页，列表再长也一屏画完（回到老行为）。
   * Alt+1..9 直接跳页，页码行也有 ◀ ▶ 按钮。
   */
  /*
   * 默认改成 0（不分页）——2026-12-30 用户报「红点还没给改回来」，
   * 对照开源仓最后一版无分页的 v0.12.66：那一版全文没有 pageRoots/pager/__wpsPage，
   * 所有预设一次列全，每条行尾的黄点都在屏上。加了分页之后，面板又自动翻到
   * 当前生效预设所在页（buildPanelModel :6812），其余预设连同红点被折走 ⇒
   * 看起来就像"红点改没了"。要分页在设置页自己填（>0 即开）。
   */
  /*
   * v0.14.1（需求4「真生效」）：分页默认开 = 每页 8 条。
   * 旧值 0 = 关闭分页，而 installPagerHotkeys() 又拿 pageRoots 当总闸，
   * 结果 Alt+1..9 / 分页菜单 / 设置页勾选「装了但永不触发」——
   * 这就是上一轮「感觉什么都没改」的机制。用户在设置页填 0 仍是关闭。
   */
  /*
   * v0.14.2 需求4（判据随需求改，第 2 次）：默认改成每页 10 条。
   * 用户原话「每页数量默认 = 10」。0 仍表示不分页；范围在 loadConfig 里钳到 0~100。
   */
  pageRoots: 10,
  /*
   * 红点（待记录）是否把**新建的、还没被这份预设记录的节点**算成改动。
   * v0.14.2 需求1，用户原话「红点是记录所有的改动，方便回去之前的参数」
   * 「新建节点 -> 立即出现红点」⇒ 默认开。设 false 回到旧行为（只比已记录节点）。
   *
   * v0.14.3 默认改回 false（用户指令「去我的开源网站看一下，之前的这个状态记录是什么
   * 样子的，先恢复回来」）。实测证据：这份工作流图上有 ~246 个节点，单条预设只记
   * 120~181 个 ⇒ 这条分支对每条预设恒为真，满屏橙点、状态毫无区分度，正是报的病。
   * 发布版 v0.12.66 的 computePresetState 明确写着「故意不把后来又加了新节点算成改动」,
   * 现在按它恢复；想要这条行为在设置里把 redOnNewNodes 打开即可（键名不变、老数据不动）。
   */
  redOnNewNodes: false,
  scaleMin: 0.8,          // 浮层缩放下限（画布缩小到很小时）
  scaleMax: 1.4,          // 浮层缩放上限（画布放大到很大时，防止按钮挡住面板）
  brand: "X-WIDE",        // 作者署名
  brandUrl: "https://space.bilibili.com/374064919", // 作者主页
  repoUrl: "https://github.com/XWIDE/comfyui-preset-switch-plus", // 开源项目首页（用户 m06099 要求补上）
  brandImage: "./logo_xwide.png", // 设置窗口里展示的 logo
  /*
   * 停放（PARK）：切换预设时，把这份预设用不到的节点**从图里整个摘走**，
   * 数据存进 graph.extra，切回来时原样装回。
   * 节点不在图里 = 不画、不算、不占工作流体积 → 正面打「看到很多节点就卡」。
   * 默认关闭；开启入口见 Console 的 __wpsPark.on()（面板开关下一轮再加）。
   */
  parkUntracked: false,
       parkBypass: false,
       compressPool: false,
  /*
   * 聚焦模式·硬摘（Ultra 需求2加强，2026-12-29）：勾了「视图中隐藏没被使用的节点」
   * 这条 = 没用到的节点**从图里整个摘走**（复用停放 PARK 机制），不画、不算、
   * 不参与出图＝切断后面的数据流；取消勾选原样装回，连线位置属性一个不丢。
   * 默认开启（2026-12-29 改，判据随需求改第 1 次）：实测本机这版前端
   * （comfyui_frontend_package / treeUtil-D6DGCNuK.js）的 drawNode 与
   * computeVisibleNodes 通篇不看 node.visible，可见性只由 _visible_node_ids
   * （每帧按视口重叠重算）决定 ⇒ 纯显示层隐藏在这版前端是空转，
   * 用户原话「现在是组做到了，节点你没有给不显示」。关掉这条 = 什么都不藏。
   */
  focusHardRemove: true,
  /*
   * 镜像去重：序列化时把与 widgets_values 逐字相同的派生镜像
   * （widgets_values_named）换成下标表，载入时展开回来。
   * 实测这条能把草稿负载从 4.4M 字符压到 ~3.2M，让浏览器
   * 配额装得下 → 「保存工作流草稿失败」消失。小图（镜像 <64KB）不动。
   */
  slimMirror: true,
  draftGuard: true,
  draftSlim: true,
  tickThrottle: true,
  imageClear: true,
  imageTitleButton: false,
  // v0.12.66：勾上 = 清空图片不弹提示框，撤销交给 Ctrl+Z
  imageClearNoAsk: false,
  // v0.13.9：调试日志开关。开 = dbg() 的详细日志上控制台（平时静默，省刷屏）。
  debugLog: false,
  // v0.14.0 自定义跳页键：{ "页码(1起)": "combo" }，空对象 = 默认 Alt+1..9。
  // combo 由 normalizeKeyEvent 生成（如 "alt+2"、"ctrl+alt+q"），与键盘布局无关。
  pagerKeyMap: {},
};

/**
 * 本版本自己的开源项目首页。
 *
 * 用户 m06099：「图二应该加上我的那个，开源的那个首页 https://github.com/XWIDE」。
 * 单独拎出来是为了让 `config.repoUrl` 被清空时卡片里也还能显示出来 ——
 * 署名链接丢掉比多显示一条糟得多。
 */
const PROJECT_REPO_URL = "https://github.com/XWIDE/comfyui-preset-switch-plus";

/** 原作者信息（GPL-3.0 要求署名，且本版本是在其基础上升级） */
const ORIGINAL_AUTHOR = {
  name: "CarlMarkswx",
  project: "comfyui_workflow_preset_switch",
  url: "https://github.com/CarlMarkswx/comfyui_workflow_preset_switch",
};

/**
 * 把插件目录内的相对路径转成可直接给 <img> 用的地址。
 * 插件的前端文件是通过 /extensions/<插件目录名>/… 暴露的。
 */
function pluginAssetUrl(relPath) {
  const p = String(relPath || "").trim();
  if (!p) return "";
  if (/^(https?:|data:|blob:)/i.test(p)) return p;
  const clean = p.replace(/^\.?\//, "");
  return `/extensions/comfyui-preset-switch-Ultra/${clean}`;
}

/** 署名文案；留空则显示作者主页图标 */
function brandName() {
  const name = String(config.brand ?? "").trim();
  return name || "作者主页";
}

/**
 * 打开外部链接。只放行 http/https —— 防止把配置改成 javascript: 之类的伪协议。
 * 浏览器会把它开在新标签页；DSH / Electron 这类外壳则由系统浏览器接管。
 */
function openExternalLink(url) {
  const target = String(url || "").trim();
  if (!target) {
    console.warn(`[${EXTENSION_NAME}] 未设置跳转地址，可在设置里填写`);
    return false;
  }
  if (!/^https?:\/\//i.test(target)) {
    console.warn(`[${EXTENSION_NAME}] 只允许 http/https 链接，已拒绝：${target}`);
    return false;
  }
  try {
    const win = globalThis.open(target, "_blank", "noopener,noreferrer");
    if (win) win.opener = null;
    console.log(`[${EXTENSION_NAME}] 已打开：${target}`);
    return true;
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 打开链接失败：${target}`, error);
    return false;
  }
}

const config = { ...CONFIG_DEFAULTS };

function loadConfig() {
  try {
    const raw = globalThis.localStorage?.getItem(CONFIG_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && typeof saved === "object") {
      for (const key of Object.keys(CONFIG_DEFAULTS)) {
        if (saved[key] === undefined || saved[key] === null) continue;
        config[key] = saved[key];
      }
    }
    /*
     * 一次性迁移：浏览器里存着旧默认（每页 8 条）的，一律归零回到老行为，
     * 否则改了默认值对已有偏好无效（这条坑用户已吃过一次）。迁完打标记，
     * 之后他在设置页主动填的分页值不再被动。
     */
    /*
     * v0.14.1 反转上一版的一次性迁移（判据随需求改，第 1 次；
     * 用户原话「修复功能4：分页菜单 + Alt+1..9 …必须真实生效」）。
     * 旧迁移把所有人的 pageRoots 强制清零 = 永久关掉分页。
     * 现在改成：被那次迁移清零过、且没再主动改过的，抬回默认 8 条；
     * 用户显式设过非零值的原样保留（迁移不丢数据）。
     */
    if (!localStorage.getItem(`${CONFIG_KEY}:paging-on`)) {
      if (Number(config.pageRoots) === 0) config.pageRoots = CONFIG_DEFAULTS.pageRoots;
      globalThis.localStorage?.setItem(`${CONFIG_KEY}:paging-on`, "1");
    }
    /*
     * v0.14.2 需求4 一次性迁移：默认值从 8 抬到 10，但老用户 localStorage 里存着
     * 一份 pageRoots=8，loadConfig 会照抄它 ⇒ 光改 CONFIG_DEFAULTS 对已有偏好无效
     * （同一个坑第二次）。这里只把**恰好等于旧默认 8** 的抬成 10；他主动填过的
     * 任何其它值（3、5、20…）原样保留 = 迁移不丢数据。迁完打标记，只做一次。
     */
    if (!localStorage.getItem(`${CONFIG_KEY}:pager-10`)) {
      if (Number(config.pageRoots) === 8) config.pageRoots = CONFIG_DEFAULTS.pageRoots;
      globalThis.localStorage?.setItem(`${CONFIG_KEY}:pager-10`, "1");
    }
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] config load failed`, error);
  }

  // 兜底校验，避免手改 localStorage 后出现奇怪数值
  if (typeof config.hotkey !== "string") config.hotkey = CONFIG_DEFAULTS.hotkey;
  if (!["compact", "collapse"].includes(config.hotkeyAction)) config.hotkeyAction = "compact";
  if (typeof config.jumpHotkey !== "string") config.jumpHotkey = CONFIG_DEFAULTS.jumpHotkey;
  /*
   * 两个快捷键撞在一起时，把跳转那个让出来。
   *
   * 撞了的话 keydown 里先跑的那个会 preventDefault，第二个永远收不到，
   * 用户看到的是"设了跳转键但按了没反应"，很难自己想到是撞键。
   * 主快捷键是用户明确选过动作的，优先级更高，所以让跳转键退回默认。
   */
  if (
    config.jumpHotkey &&
    config.hotkey &&
    config.jumpHotkey === config.hotkey
  ) {
    console.warn(
      `[${EXTENSION_NAME}] 跳转快捷键与主快捷键撞了（${config.hotkey}），跳转键已退回默认 ${CONFIG_DEFAULTS.jumpHotkey}`
    );
    config.jumpHotkey =
      CONFIG_DEFAULTS.jumpHotkey === config.hotkey ? "" : CONFIG_DEFAULTS.jumpHotkey;
  }
  if (typeof config.focusHotkey !== "string") config.focusHotkey = CONFIG_DEFAULTS.focusHotkey;
  if (typeof config.debugLog !== "boolean") config.debugLog = CONFIG_DEFAULTS.debugLog; // v0.13.9 迁移守卫
  if (!config.pagerKeyMap || typeof config.pagerKeyMap !== "object" || Array.isArray(config.pagerKeyMap)) config.pagerKeyMap = {}; // v0.14.0 迁移守卫
  /*
   * 一次性迁移（方向反转，判据随需求改第 1 次）：上一版把默认值从 alt+f 挪到了
   * alt+g；现在用户点名「Alt+F 改为聚焦模式」，见到旧默认值 alt+g 挪回 alt+f。
   * 与上版同口径：宁可多挪不可漏挪，设置面板里随时能再改。
   */
  if (config.focusHotkey === "alt+g") {
    console.warn(
      `[${EXTENSION_NAME}] 聚焦快捷键按新约定从 alt+g 挪回 ${CONFIG_DEFAULTS.focusHotkey}（清红点改走 ${CONFIG_DEFAULTS.clearRedsHotkey}）`
    );
    config.focusHotkey = CONFIG_DEFAULTS.focusHotkey;
  }
  /*
   * 聚焦快捷键和上面两个一样要互斥：三键里它优先级最低（最新加的），
   * 撞了主键或跳转键都让它退回默认；默认值本身也撞就让位成空（关闭）。
   */
  if (
    config.focusHotkey &&
    (config.focusHotkey === config.hotkey || config.focusHotkey === config.jumpHotkey)
  ) {
    console.warn(
      `[${EXTENSION_NAME}] 聚焦快捷键与主/跳转快捷键撞了（${config.focusHotkey}），已退回默认`
    );
    const fd = CONFIG_DEFAULTS.focusHotkey;
    config.focusHotkey =
      fd === config.hotkey || fd === config.jumpHotkey ? "" : fd;
  }
  // 第四个快捷键（清除所有红点）：同样四键互斥，它优先级最低，撞了退回默认。
  if (typeof config.clearRedsHotkey !== "string")
    config.clearRedsHotkey = CONFIG_DEFAULTS.clearRedsHotkey;
  if (
    config.clearRedsHotkey &&
    (config.clearRedsHotkey === config.hotkey ||
      config.clearRedsHotkey === config.jumpHotkey ||
      config.clearRedsHotkey === config.focusHotkey)
  ) {
    console.warn(
      `[${EXTENSION_NAME}] 清除红点快捷键与其他快捷键撞了（${config.clearRedsHotkey}），已退回默认`
    );
    const cd = CONFIG_DEFAULTS.clearRedsHotkey;
    config.clearRedsHotkey =
      cd === config.hotkey || cd === config.jumpHotkey || cd === config.focusHotkey
        ? ""
        : cd;
  }
  // 空字符串也视为"未设置"并回退默认值，否则清空过一次署名/网址后，
  // 默认的作者主页链接就永久失效了
  if (!String(config.brand || "").trim()) config.brand = CONFIG_DEFAULTS.brand;
  if (!String(config.brandUrl || "").trim()) config.brandUrl = CONFIG_DEFAULTS.brandUrl;
  if (!String(config.repoUrl || "").trim()) config.repoUrl = CONFIG_DEFAULTS.repoUrl;
  if (!String(config.brandImage || "").trim()) config.brandImage = CONFIG_DEFAULTS.brandImage;
  config.scaleMin = clampNumber(config.scaleMin, 0.2, 3, CONFIG_DEFAULTS.scaleMin);
  config.scaleMax = clampNumber(config.scaleMax, 0.2, 3, CONFIG_DEFAULTS.scaleMax);
  if (config.scaleMax < config.scaleMin) {
    const swap = config.scaleMin;
    config.scaleMin = config.scaleMax;
    config.scaleMax = swap;
  }
  // Ultra 需求4/5 新增三键：旧配置缺键 ⇒ 按默认（开启）迁移，不许静默变 false。
  if (typeof config.pagerHotkeysEnabled !== "boolean")
    config.pagerHotkeysEnabled = CONFIG_DEFAULTS.pagerHotkeysEnabled;
  if (typeof config.forceHotkeys !== "boolean")
    config.forceHotkeys = CONFIG_DEFAULTS.forceHotkeys;
  if (typeof config.panelFixedOnZoomOut !== "boolean")
    config.panelFixedOnZoomOut = CONFIG_DEFAULTS.panelFixedOnZoomOut;
  // v0.14.x 面板 DOM 浮层开关：旧配置没有这个键 ⇒ 补成默认值（开）
  if (typeof config.panelDomOverlay !== "boolean") {
    config.panelDomOverlay = CONFIG_DEFAULTS.panelDomOverlay;
  }
  // 分页大小：0 = 关闭；取整防手改出 2.5 这类值
  // 需求4：上限放宽到 100（用户要的输入范围），0 = 不分页照旧允许
  config.pageRoots = Math.round(clampNumber(config.pageRoots, 0, 100, CONFIG_DEFAULTS.pageRoots));
}

function saveConfig() {
  try {
    globalThis.localStorage?.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] config save failed`, error);
  }
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/* ------------------------------------------------------------------ *
 *  基础工具
 * ------------------------------------------------------------------ */

function getGraph() {
  return app?.graph ?? null;
}

function asFiniteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeIndex(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.floor(n));
}

function isChildKey(key) {
  return String(key).includes(".");
}

function rootKeyOf(key) {
  return String(key).split(".")[0];
}

function childSuffixOf(key) {
  const parts = String(key).split(".");
  return parts.length > 1 ? normalizeIndex(parts[1]) : null;
}

function makeChildKey(rootKey, suffix) {
  return `${rootKeyOf(rootKey)}.${normalizeIndex(suffix)}`;
}

/** 稳定排序：0, 1, 2, 0.1, 0.2 … 先按根序号，再按父级归拢子项 */
function compareKeys(a, b) {
  const ra = normalizeIndex(rootKeyOf(a));
  const rb = normalizeIndex(rootKeyOf(b));
  if (ra !== rb) return ra - rb;
  const sa = childSuffixOf(a);
  const sb = childSuffixOf(b);
  if (sa === null && sb === null) return 0;
  if (sa === null) return -1; // 父项排在自己的子项之前
  if (sb === null) return 1;
  return sa - sb;
}

function sortKeys(keys) {
  return keys.slice().sort(compareKeys);
}

/* ------------------------------------------------------------------ *
 *  数据存储
 * ------------------------------------------------------------------ */

function newPresetRecord(key) {
  return {
    name: defaultPresetName(key),
    nodes: {},
    node_ids: [],
    updated_at: null,
  };
}

function ensureStore() {
  const graph = getGraph();
  if (!graph) return null;

  graph.extra = graph.extra || {};

  /*
   * 这里必须**原地**返回同一个 store 对象，绝不能再造一个新的。
   *
   * 老写法是每调一次就 `graph.extra[STORE_KEY] = { ...一整套新对象... }`。
   * 可 ensureStore() 在 250ms 那一轮里要被调好几次（面板模型、缺失核对、
   * 状态检测各一次），于是每 0.25 秒就凭空造出一整套新对象、还把 graph.extra
   * 里的引用换掉。后果有两个：
   *   1. 白白制造垃圾，白白触发一轮重画；
   *   2. ComfyUI 靠"序列化结果变没变"判断工作流是否被修改 —— 引用被反复换掉
   *      会让自动保存反复触发。而工作流草稿是写进浏览器 localStorage 的
   *      （配额约 5MB），一超就弹一片"保存工作流草稿失败"。
   *      实机报告里右边那一摞红框就是被这种反复触发喂出来的。
   */
  const store =
    graph.extra[STORE_KEY] && typeof graph.extra[STORE_KEY] === "object"
      ? graph.extra[STORE_KEY]
      : {};
  graph.extra[STORE_KEY] = store;

  store.version = STORE_VERSION;
  if (!store.presets || typeof store.presets !== "object") store.presets = {};
  if (!store.child_ack || typeof store.child_ack !== "object") store.child_ack = {};
  if (!store.pool || typeof store.pool !== "object") store.pool = {};
  if (!store.excluded || typeof store.excluded !== "object") store.excluded = {};

  if (!store.options || typeof store.options !== "object") store.options = {};
  const optionDefaults = {
    onMissingNode: "skip",
    indexOutOfRange: "warn",
    onUntrackedNode: "bypass",
    hideCrudButtons: false,
  };
  for (const [name, value] of Object.entries(optionDefaults)) {
    if (typeof store.options[name] === "undefined") store.options[name] = value;
  }

  /*
   * 一次性迁移。做完在 store 上钉一个**不可枚举**的记号 —— 不可枚举才不会
   * 跟着工作流一起被序列化 —— 之后每次 ensureStore() 都是 O(1) 直接返回，
   * 绝不会每帧去遍历几 MB 的控件值。
   */
  if (store.__wpsReady !== true) {
    // 老版本记录（Phase 1/2）没有 node_ids，补上，红点检测才能工作
    for (const record of Object.values(store.presets)) {
      if (!record || typeof record !== "object") continue;
      if (!Array.isArray(record.node_ids)) {
        record.node_ids = record.nodes && typeof record.nodes === "object"
          ? Object.keys(record.nodes)
          : [];
      }
    }

    // 老格式是每份预设各存一份控件值明文，先就地池化一遍，
    // 这样用户下次保存工作流时体积立刻减半（实测省 1113KB）
    for (const record of Object.values(store.presets)) {
      poolPresetWidgets(store, record);
    }

    Object.defineProperty(store, "__wpsReady", {
      value: true,
      enumerable: false,
      writable: true,
      configurable: true,
    });
  }

  return store;
}

function listRootKeys() {
  const store = ensureStore();
  if (!store) return [];
  return sortKeys(
    Object.keys(store.presets || {}).filter((k) => !isChildKey(k) && store.presets[k])
  );
}

function listChildKeys(rootKey) {
  const store = ensureStore();
  if (!store) return [];
  const root = rootKeyOf(rootKey);
  return sortKeys(
    Object.keys(store.presets || {}).filter(
      (k) => isChildKey(k) && rootKeyOf(k) === root && store.presets[k]
    )
  );
}

/** 扁平化遍历顺序：[根, 根的子项…, 下一个根, …] */
function listAllKeys() {
  const result = [];
  for (const rootKey of listRootKeys()) {
    result.push(rootKey);
    result.push(...listChildKeys(rootKey));
  }
  return result;
}

function defaultPresetName(key) {
  const suffix = childSuffixOf(key);
  if (suffix === null) return `Preset ${normalizeIndex(key)} 预设`;
  return `Preset ${rootKeyOf(key)}-${suffix} 预设`;
}

function isDefaultPresetName(name, key) {
  return String(name ?? "") === defaultPresetName(key);
}

function getPresetName(key) {
  const store = ensureStore();
  if (!store) return defaultPresetName(key);
  return store.presets?.[String(key)]?.name || defaultPresetName(key);
}

function setPresetName(key, name) {
  const store = ensureStore();
  if (!store) return false;

  const preset = store.presets?.[String(key)];
  if (!preset) return false;

  const normalized = String(name ?? "").trim() || defaultPresetName(key);
  if (preset.name === normalized) return true;

  preset.name = normalized;
  preset.updated_at = Date.now();
  app.graph?.setDirtyCanvas(true, true);
  return true;
}

function nextRootKey() {
  const roots = listRootKeys().map((k) => normalizeIndex(k));
  if (!roots.length) return "0";
  return String(Math.max(...roots) + 1);
}

function nextChildKey(parentKey) {
  const existing = listChildKeys(parentKey)
    .map((k) => childSuffixOf(k))
    .filter((v) => v !== null);
  const next = existing.length ? Math.max(...existing) + 1 : 1;
  return makeChildKey(parentKey, next);
}

/* ------------------------------------------------------------------ *
 *  widget 快照 / 还原
 * ------------------------------------------------------------------ */

function readNumericWidgetValue(node, names = []) {
  if (!node?.widgets?.length) return null;

  for (const name of names) {
    const widget = node.widgets.find((w) => w?.name === name);
    if (!widget) continue;
    const n = asFiniteNumber(widget.value);
    if (n !== null) return n;
  }

  for (const widget of node.widgets) {
    const n = asFiniteNumber(widget?.value);
    if (n !== null) return n;
  }

  return null;
}

function resolvePresetIndexFromLink(node) {
  const graph = getGraph();
  if (!graph) return null;

  const presetInput = node?.inputs?.find((i) => i?.name === "preset_index");
  if (!presetInput || presetInput.link == null) return null;

  const visitedLinks = new Set();
  const visitedNodes = new Set();

  function resolveFromLink(linkId) {
    if (linkId == null || visitedLinks.has(linkId)) return null;
    visitedLinks.add(linkId);

    const link = graph.links?.[linkId];
    if (!link) return null;

    const sourceNode = graph.getNodeById?.(link.origin_id);
    if (!sourceNode || visitedNodes.has(sourceNode.id)) return null;
    visitedNodes.add(sourceNode.id);

    // 穿透 Reroute，继续向上游查找
    if (sourceNode.type === "Reroute") {
      const inputLink = sourceNode.inputs?.[0]?.link;
      return resolveFromLink(inputLink);
    }

    const fromNamedWidget = readNumericWidgetValue(sourceNode, [
      "preset_index",
      "value",
      "index",
    ]);
    if (fromNamedWidget !== null) return fromNamedWidget;

    if (Array.isArray(sourceNode.widgets_values)) {
      for (const value of sourceNode.widgets_values) {
        const n = asFiniteNumber(value);
        if (n !== null) return n;
      }
    }

    return null;
  }

  return resolveFromLink(presetInput.link);
}

function getPresetIndexFromNode(node) {
  const linkedValue = resolvePresetIndexFromLink(node);
  if (linkedValue !== null) return normalizeIndex(linkedValue);

  const widget = node?.widgets?.find((w) => w?.name === "preset_index");
  if (!widget) return 0;
  return normalizeIndex(widget.value);
}

function isPresetInputLinked(node) {
  const presetInput = node?.inputs?.find((i) => i?.name === "preset_index");
  return !!presetInput && presetInput.link != null;
}

function getAllNodes() {
  const graph = getGraph();
  return graph?._nodes || [];
}

/* ------------------------------------------------------------------ *
 *  控件按钮定义
 *
 *  用节点自带的按钮控件（不是 HTML 浮层）。理由见 injectNodeButtons。
 *  图标前缀表达分组，悬停说明写清楚用途。
 * ------------------------------------------------------------------ */

const WIDGET_BUTTONS = [
  {
    id: "addPreset",
    group: "create",
    color: "#2b3b52",
    textColor: "#cfe0f5",
    name: "＋ 新增预设 / Add Preset",
    title: "新增一个顶层预设（Add Preset）",
    run: (node) => {
      // 新建的预设故意"不记录"，保持未记录状态（暗红），
      // 由用户确认当前画布摆好后自己点「记录当前」。
      ensureRootPages();
      const store = ensureStore();
      if (!store) return;
      /* 站在哪一页新增，这条就住哪一页（2027-01-01 原话「你可以在1里面建一个，你可以在2里面建两个，
       * 你可以在3里面第三页里面建4个……每个页面的数量是固定的」）。这一页住满 config.pageRoots 条就拦住：
       * 不往别的页塞、不自动翻页，只在这一页说清楚为什么没建出来。 */
      const size = config.pageRoots || 0;
      const page = Math.min(PAGER_PAGE_SLOTS - 1, Math.max(0, Math.floor(node?.__wpsPage || 0)));
      if (size && pagerSliceRoots(listRootKeys(), page).length >= size) {
        const rect = node?.__wpsDomPanel?.getBoundingClientRect?.();
        const tx = rect ? rect.left : window.innerWidth - 344;
        const ty = rect ? rect.bottom : window.innerHeight - 30;
        /* 延一拍再喊（探针实测出来的坑）：toast 是 body 上的单例元素，面板「已点击 · …」那条委托监听
         * 挂在 panel 上、在冒泡阶段比这里更晚写同一行字 ⇒ 直接喊会被覆盖成「已点击 · ＋ 新增预设」，
         * 用户看不见"为什么没建出来"。延后 140ms 让原因活满它自己那一秒，两个功能都不改。 */
        setTimeout(
          () => wpsToast(`第 ${page + 1} 页已住满 ${size}/${size} · 翻到没满的页再新增`, tx, ty),
          140,
        );
        console.warn(
          `[${EXTENSION_NAME}] 第 ${page + 1} 页已满 ${size}/${size}：未新增（每页数量固定，不跨页搬）`,
        );
        return;
      }
      const key = nextRootKey();
      if (!store.presets[key]) {
        store.presets[key] = {
          name: defaultPresetName(key),
          nodes: {},
          node_ids: [],
          updated_at: null,
          page, // 页归属：跟着这条预设存进 workflow，翻页/重启都还在
        };
      }
      /* 聚焦下新增预设放行（2026-12-31 用户拍板）：新建＝切到新空预设，允许 */
      switchPreset.__forcePass = true;
      try { switchPreset(node, key); } finally { switchPreset.__forcePass = false; }
      app.graph?.setDirtyCanvas(true, true);
    },
  },
  {
    id: "addSub",
    group: "create",
    color: "#2b3b52",
    textColor: "#cfe0f5",
    name: "＋ 新增子模式 / Add Sub-mode",
    title: "在当前模式下面新增一个子模式，并记录当前状态（Add Sub-mode）",
    run: (node) => {
      const parentKey = activeParentKey(node);
      if (!parentKey) {
        console.warn(`[${EXTENSION_NAME}] 请先新增一个顶层预设，再添加子模式`);
        return;
      }
      const key = nextChildKey(parentKey);
      if (!recordPreset(key)) return;
      node.__wpsExpanded = node.__wpsExpanded || {};
      node.__wpsExpanded[parentKey] = true;
      /* 聚焦下新增子模式放行（同上） */
      switchPreset.__forcePass = true;
      try { switchPreset(node, key); } finally { switchPreset.__forcePass = false; }
    },
  },
  {
    id: "record",
    group: "edit",
    name: "● 记录当前 / Record",
    title: "把当前画布状态覆盖存进当前生效的预设（Record Current）",
    run: (node) => {
      recordPreset(currentKeyOfNode(node));
      refreshPresetWidgets(node);
    },
  },
  {
    id: "delete",
    group: "edit",
    color: "#4a2a2a",
    textColor: "#f5d5d2",
    name: "🗑 删除 / Delete",
    title: "删除当前预设（删除父模式会连同它的子模式一起删）",
    run: (node) => {
      const active = currentKeyOfNode(node);
      const ok = deletePreset(active);
      if (!ok) {
        refreshPresetWidgets(node);
        return;
      }
      const all = listAllKeys();
      if (all.length) {
        /* 删除后的兜底落位必须放行：否则控制器停在已删预设上＝状态污染 */
        switchPreset.__forcePass = true;
        try { switchPreset(node, all.includes(active) ? active : all[0]); } finally { switchPreset.__forcePass = false; }
      } else {
        refreshPresetWidgets(node);
      }
    },
  },
  {
    id: "prev",
    group: "nav",
    color: "#2f3339",
    textColor: "#d5dae0",
    name: "◀ 上一个 / Prev",
    title: "上一个预设 / 子模式（Prev Preset）",
    run: (node) => {
      switchPreset(node, stepPresetKey(currentKeyOfNode(node), -1));
    },
  },
  {
    id: "next",
    group: "nav",
    color: "#2f3339",
    textColor: "#d5dae0",
    name: "▶ 下一个 / Next",
    title: "下一个预设 / 子模式（Next Preset）",
    run: (node) => {
      switchPreset(node, stepPresetKey(currentKeyOfNode(node), 1));
    },
  },
  {
    id: "settings",
    group: "misc",
    color: "#25282d",
    textColor: "#b9bfc6",
    name: "⚙ 设置 / Settings",
    title: "快捷键、署名、浮层缩放范围（X-WIDE Preset Switch 设置）",
    run: (node) => showSettingsDialog(node),
  },
];

/** 面板内框宽度：工具栏换行、面板高度都以它为准 */
function panelContentWidth(node) {
  const w = node?.size?.[0] ?? NODE_WIDTH;
  return Math.max(180, w - 20);
}
function isWidgetSnapshotSkipped(widget) {
  if (!widget || typeof widget.name !== "string") return true;
  if (widget.name === "preset_index") return true;
  // 自建面板是纯 UI，不参与快照
  if (widget.__wpsPresetPanel) return true;
  if (widget.__wpsDynamicPresetItem) return true;
  if (typeof widget.value === "function") return true;
  return false;
}

function snapshotWidgetValue(value) {
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean") return value;
  if (value === null) return null;
  if (Array.isArray(value)) return value.slice();
  if (t === "object") {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (error) {
      return undefined;
    }
  }
  return undefined;
}

/* ------------------------------------------------------------------ *
 *  排除记录：哪些节点不参与预设的记录与套用
 *
 *  用户 m06692 的原话：
 *    「因为现在所有的节点都会改，我刚才试了一下，包括模型都会换，应该加一个
 *      排除功能。就是比如说，我选择这几个节点不参与记录」
 *  以及他给出的真实痛点：
 *    「我的编辑模型里面载入了 6 张图，然后我切过去到文生图的时候，他之前可能
 *      只是载入了一张图，这会顶掉我之前在编辑模型下的载入的多张图」
 *
 *  这个痛点其实有**两半机制**，只堵一半不够：
 *    1. 套用预设时会把记录里的控件值写回去 —— 包括 LoadImage 的图片、
 *       模型加载器的模型名。切到"只有 1 张图"的那份预设，6 张图就被顶掉了。
 *    2. 更隐蔽的一半：`onUntrackedNode` 的默认策略是 bypass，也就是
 *       「这份预设没记录过的节点一律旁路掉」。那几个 LoadImage 如果没被
 *       文生图那份预设记录过，切过去时它们会被**整个跳过** ——
 *       图不是被覆盖，是节点当场失效。
 *  所以排除名单必须同时挡住这两条路（见 applyStateToNode 与
 *  applyUntrackedNodePolicy 里的判断），否则用户排除了节点、图还是会丢。
 *
 *  作用范围：整个工作流共用一份名单，**对所有预设生效**（用户原话
 *  「这个是做全局的」）。名单存进工作流自己的 store 里 —— 节点 id 只在
 *  本工作流内有意义，存进浏览器全局设置的话，换个工作流就会误伤同号的节点。
 * ------------------------------------------------------------------ */

/** store.excluded 的引用；顺带保证它存在 */
function excludedMap() {
  const store = ensureStore();
  if (!store) return {};
  if (!store.excluded || typeof store.excluded !== "object") store.excluded = {};
  return store.excluded;
}

/** 节点在本工作流里的稳定标识；拿不到 id 的节点没法被排除 */
function exclusionKeyOf(node) {
  const id = numericNodeId(node);
  return id === null ? null : String(id);
}

/** 这个节点是不是被"排除记录"了 */
function isNodeExcluded(node) {
  const key = exclusionKeyOf(node);
  if (key === null) return false;
  return Object.prototype.hasOwnProperty.call(excludedMap(), key);
}

/** 名单里的 id 集合。批量遍历时比逐个查对象省事 */
function excludedIdSet() {
  const ids = new Set();
  for (const key of Object.keys(excludedMap())) ids.add(String(key));
  return ids;
}

/**
 * 把一个节点加进 / 移出排除名单。
 * 返回 true 表示名单真的变了（调用方据此决定要不要重画）。
 */
function setNodeExcluded(node, excluded) {
  const key = exclusionKeyOf(node);
  if (key === null) return false;

  const map = excludedMap();
  if (excluded) {
    const title = String(node?.title || node?.type || "");
    const type = String(node?.type || "");
    const before = map[key];
    if (before && before.title === title && before.type === type) return false;
    map[key] = { title, type, at: Date.now() };
    return true;
  }

  if (!Object.prototype.hasOwnProperty.call(map, key)) return false;
  delete map[key];
  return true;
}

/** 清空整份名单，返回清掉了几个 */
function clearExclusions() {
  const map = excludedMap();
  const keys = Object.keys(map);
  for (const key of keys) delete map[key];
  return keys.length;
}

/* ------------------------------------------------------------------ *
 *  聚焦排除（Ultra 需求6，2026-12-30 用户点名「还有聚焦排除功能，和里面
 *  类似，可以把他放到一起」）：名单里的节点聚焦模式永不藏、永不摘走，
 *  哪怕当前预设没用到它。与「排除记录」同住工作流 store（节点 id 只在
 *  本工作流内有意义），UI 共用排除清单对话框 + 右键菜单入口。
 * ------------------------------------------------------------------ */

/**
 * 调试日志（v0.13.9）：config.debugLog 开着才往控制台打。
 * 用法：dbg("停放耗时", ms) ⇒ 输出 "[PresetSwitchUltra][dbg] 停放耗时 12"。
 * 日常详细日志一律走这里，别再裸 console.log 刷屏。
 */
function dbg(...args) {
  if (config.debugLog !== true) return;
  console.log(`[${EXTENSION_NAME}][dbg]`, ...args);
}

/** store.focusExcluded 的引用；顺带保证它存在 */
function focusExcludedMap() {
  const store = ensureStore();
  if (!store) return {};
  if (!store.focusExcluded || typeof store.focusExcluded !== "object") store.focusExcluded = {};
  return store.focusExcluded;
}

/** 这个节点是不是被"聚焦排除"了（聚焦时永远可见） */
function isNodeFocusExcluded(node) {
  const key = exclusionKeyOf(node);
  if (key === null) return false;
  return Object.prototype.hasOwnProperty.call(focusExcludedMap(), key);
}

/** 把一个节点加进 / 移出聚焦排除名单。返回 true = 名单真的变了 */
function setNodeFocusExcluded(node, excluded) {
  const key = exclusionKeyOf(node);
  if (key === null) return false;
  const map = focusExcludedMap();
  if (excluded) {
    const title = String(node?.title || node?.type || "");
    const type = String(node?.type || "");
    const before = map[key];
    if (before && before.title === title && before.type === type) return false;
    map[key] = { title, type, at: Date.now() };
    return true;
  }
  if (!Object.prototype.hasOwnProperty.call(map, key)) return false;
  delete map[key];
  return true;
}

/** 名单里仍然存在的节点，按 id 排序，供界面显示 */
function excludedNodeList() {
  const map = excludedMap();
  const list = [];
  for (const [key, info] of Object.entries(map)) {
    const id = Number(key);
    if (!Number.isFinite(id)) continue;
    const node = app.graph?.getNodeById?.(id) || null;
    list.push({
      id: key,
      title: String(node?.title || info?.title || info?.type || `#${key}`),
      type: String(node?.type || info?.type || ""),
      alive: Boolean(node),
    });
  }
  list.sort((a, b) => Number(a.id) - Number(b.id));
  return list;
}

/** 名单变了之后，把面板状态与画布刷一遍 */
function refreshAfterExclusionChange() {
  for (const target of getAllNodes()) {
    if (target?.type !== TARGET_NODE_NAME) continue;
    refreshPresetWidgets(target);
  }
  app.graph?.setDirtyCanvas(true, true);
}

/**
 * 右键菜单要对哪些节点下手。
 *
 * 用户说的是「你可以选择几个节点，然后菜单点一下」——所以如果右键点中的节点
 * 正好在多选里，就整批处理；否则只处理点中的那一个。
 *
 * Preset Switch 自己不出现在菜单里：它本来就不参与这套记录
 * （快照里一律记成启用、也不走未记录策略），把它排除掉只会让人困惑。
 */
function exclusionMenuTargets(canvas, clickedNode) {
  const list = [];
  const seen = new Set();
  const push = (node) => {
    if (!node || node.type === TARGET_NODE_NAME) return;
    const key = exclusionKeyOf(node);
    if (key === null || seen.has(key)) return;
    seen.add(key);
    list.push(node);
  };

  const selected = canvas?.selected_nodes;
  const clickedId = clickedNode?.id;
  const clickedIsSelected =
    clickedNode && selected && Object.prototype.hasOwnProperty.call(selected, clickedId);
  if (clickedIsSelected) {
    for (const node of Object.values(selected)) push(node);
  }
  push(clickedNode);
  return list;
}

/**
 * 给**任意节点**的右键菜单加上「排除记录 / 恢复记录」。
 *
 * 为什么要包 LGraphCanvas 而不是包节点类型：插件只 registerExtension 了
 * Preset Switch 自己那一种节点，而用户要排除的是 LoadImage、模型加载器……
 * 这些节点类型五花八门，一个一个包既不现实、也迟早漏。画布这一层是唯一
 * 的必经之路。
 *
 * 已核对过 ComfyUI 前端（comfyui_frontend_package 的 settingStore 里）：
 *   - 空画布右键走 this.getCanvasMenuOptions()
 *   - 节点右键走   this.getNodeMenuOptions(node)
 * 两者都必须**返回数组**（ComfyUI 自己也是这么包的），所以这里一律
 * `return result`，只在原数组上追加，绝不替换。
 */
function installExclusionContextMenu() {
  const proto = app?.canvas?.constructor?.prototype;
  if (!proto) return false;
  if (proto.__wpsExcludeMenuPatched === true) return true;

  const originalNodeMenu = proto.getNodeMenuOptions;
  if (typeof originalNodeMenu !== "function") return false;

  proto.getNodeMenuOptions = function getNodeMenuOptionsWithExclusion(node) {
    const result = originalNodeMenu.apply(this, arguments);
    try {
      if (Array.isArray(result)) {
        const targets = exclusionMenuTargets(this, node);
        if (targets.length) {
          const excludedCount = targets.filter((n) => isNodeExcluded(n)).length;
          const allExcluded = excludedCount === targets.length;
          const focusCount = targets.filter((n) => isNodeFocusExcluded(n)).length;
          const allFocusLocked = focusCount === targets.length;
          const suffix = targets.length > 1 ? `（${targets.length} 个节点）` : "";

          result.push(null);
          result.push({
            content: allExcluded
              ? `✅ 恢复记录 / Include${suffix}`
              : `🚫 排除记录 / Exclude from recording${suffix}`,
            callback: () => {
              const want = !allExcluded;
              let changed = 0;
              for (const target of targets) {
                if (setNodeExcluded(target, want)) changed += 1;
              }
              if (changed) refreshAfterExclusionChange();
              console.log(
                `[${EXTENSION_NAME}] ${want ? "排除" : "恢复"}了 ${changed} 个节点的记录` +
                  `（右键菜单，共选中 ${targets.length} 个）`
              );
            },
          });
          result.push({
            content: allFocusLocked
              ? `🔓 聚焦时不再总显示 / Auto-hide in focus${suffix}`
              : `🔒 聚焦时总显示 / Always show in focus${suffix}`, // Ultra 需求6
            callback: () => {
              const want = !allFocusLocked;
              let changed = 0;
              for (const target of targets) {
                if (setNodeFocusExcluded(target, want)) changed += 1;
              }
              if (changed) {
                try { applyFocusVisibility(); } catch (error) {}
                try { syncFocusHard(); } catch (error) {}
                app.graph?.setDirtyCanvas(true, true);
              }
              console.log(
                `[${EXTENSION_NAME}] ${want ? "锁定" : "解锁"}了 ${changed} 个节点的聚焦可见` +
                  `（右键菜单，共选中 ${targets.length} 个）`
              );
            },
          });
          result.push({
            content: "📋 查看排除清单 / Excluded nodes…",
            callback: () => showExclusionDialog(),
          });
        }
      }
    } catch (error) {
      // 菜单挂不上不能让右键整个坏掉
      console.warn(`[${EXTENSION_NAME}] 排除菜单挂载失败`, error);
    }
    return result;
  };

  const originalCanvasMenu = proto.getCanvasMenuOptions;
  if (typeof originalCanvasMenu === "function") {
    proto.getCanvasMenuOptions = function getCanvasMenuOptionsWithExclusion() {
      const result = originalCanvasMenu.apply(this, arguments);
      try {
        if (Array.isArray(result)) {
          const count = excludedNodeList().filter((e) => e.alive).length;
          result.push(null);
          result.push({
            content: count
              ? `📋 排除记录清单（已排除 ${count} 个）/ Excluded nodes…`
              : "📋 排除记录清单 / Excluded nodes…",
            callback: () => showExclusionDialog(),
          });
        }
      } catch (error) {
        console.warn(`[${EXTENSION_NAME}] 排除菜单挂载失败`, error);
      }
      return result;
    };
  }

  proto.__wpsExcludeMenuPatched = true;
  console.log(`[${EXTENSION_NAME}] 节点右键菜单已挂上「排除记录」`);
  return true;
}

function captureNodeWidgetValues(node) {
  const widgets = {};
  if (!Array.isArray(node?.widgets)) return widgets;
  /*
   * Ultra 需求1「风格节点选择有时不能被记录」的三洞修复（2026-12-29）：
   *  ① combo 的 widget.value 尚未同步（部分插件只写 node.widgets_values）
   *     → 值取不到时按索引回退读 widgets_values；
   *  ② 同名 / 空名控件在同名键上互相覆盖 → 第二个起改用 "name#索引" 键；
   *  ③ 读取侧（nodeMatchesSnapshot / applyStateToNode）用 snapshotKeyFor
   *     同时认旧键（纯 name）和新键，老记录全兼容。
   */
  const seen = {};
  const arr = Array.isArray(node.widgets_values) ? node.widgets_values : null;
  for (let i = 0; i < node.widgets.length; i += 1) {
    const widget = node.widgets[i];
    if (isWidgetSnapshotSkipped(widget)) continue;
    let value = snapshotWidgetValue(widget.value);
    if (typeof value === "undefined" && arr) {
      value = snapshotWidgetValue(arr[Number.isInteger(widget.index) ? widget.index : i]);
    }
    if (typeof value === "undefined") continue;
    const base = typeof widget.name === "string" ? widget.name : "";
    const key = Object.prototype.hasOwnProperty.call(seen, base)
      ? `${base || "widget"}#${i}`
      : base;
    seen[base] = true;
    widgets[key] = value;
  }
  return widgets;
}

/**
 * 在快照对象里找一个控件对应的键：先认旧键（widget.name），再认 Ultra 新加的
 * 消重键 "name#索引"。找不到返回 null。比对与套用两侧共用，保证口径一致。
 */
function snapshotKeyFor(widget, index, snapshotWidgets) {
  if (!widget || !snapshotWidgets) return null;
  const base = typeof widget.name === "string" ? widget.name : "";
  if (Object.prototype.hasOwnProperty.call(snapshotWidgets, base)) return base;
  const alt = `${base || "widget"}#${index}`;
  return Object.prototype.hasOwnProperty.call(snapshotWidgets, alt) ? alt : null;
}

function captureNodeState(node) {
  /*
   * 快照里的 Preset Switch 节点**一律记成"启用"**。
   *
   * 理由和 applyUntrackedNodePolicy() 里那段一样：控制器不能被自己关掉。
   * 用户有可能先手动旁路了开关、再去点「记录当前」，那样这份预设就永久记住了
   * "把开关也旁路掉"——下次应用这份预设，控制器当场自锁，谁也切不回来。
   * 记录这一刻就把它归一成启用，从源头堵死。
   */
  const isSwitch = node?.type === TARGET_NODE_NAME;

  return {
    id: typeof node?.id !== "undefined" ? String(node.id) : null,
    type: node?.type || "",
    title: node?.title || node?.type || "",
    mode: isSwitch ? MODE_ENABLE : typeof node?.mode === "number" ? node.mode : null,
    bypass: isSwitch ? false : typeof node?.bypass === "boolean" ? node.bypass : null,
    widgets: captureNodeWidgetValues(node),
  };
}

function snapshotPresetGraph() {
  /* FOCUS_V2 R3（2027-01-01）：聚焦硬摘开着时，被摘走的节点不在图上 ⇒ 快照会缺、
     之后切过去误报"缺N个"。先把 owner="focus" 的全部临时装回，拍完完整快照再重摘。 */
  return focusSuspendForOperation("记录快照", snapshotPresetGraphRaw);
}

function snapshotPresetGraphRaw() {
  const nodes = {};
  const nodeIds = [];

  for (const node of getAllNodes()) {
    if (!node || typeof node.id === "undefined") continue;
    // 被"排除记录"的节点根本不进快照 —— 这就是"不参与记录"的字面意思
    if (isNodeExcluded(node)) continue;
    const state = captureNodeState(node);
    nodes[String(node.id)] = state;
    nodeIds.push(String(node.id));
  }

  return { nodes, nodeIds };
}

/* ------------------------------------------------------------------ *
 *  控件值池化：同一段控件值在多份预设里只存一份
 *
 *  为什么非做不可（实机实测，用户那份 Qwen 大工作流）：
 *    - 整个工作流存盘 4398KB，其中我们的预设数据 2195KB（占 49.9%）；
 *    - 元凶是单个节点的巨型字符串：节点 #726 的 `scene_json` 一个控件就 843KB，
 *      被 #0 / #1.1 两份预设各存一份 = 1686KB；
 *    - 四份预设的控件值内联合计 2156KB，按内容池化后只要 1043KB，**省 1113KB**。
 *  而工作流草稿是存进 localStorage 的（配额约 5MB），省下来的这 1MB
 *  正好是"保存工作流草稿失败"弹不弹的分界线。
 *
 *  形态：store.pool = { "<指纹>": "<JSON 文本>" }，节点条目上留 state.__w = 指纹。
 *  内存里 state.widgets 仍然是真对象，只是改成**不可枚举** —— 这样
 *  JSON.stringify 自然只写 __w、不会把明文又写一遍，所有既有读取方也都不用改。
 * ------------------------------------------------------------------ */

/** FNV-1a 32 位 + 长度后缀。撞车了 poolPresetWidgets 里还会顺延，不会覆盖。 */
function hashWidgetJson(json) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i += 1) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(36)}_${json.length.toString(36)}`;
}

/** 把一份预设记录的控件值搬进 store.pool，节点条目上只留 __w 指纹。 */
function poolPresetWidgets(store, record) {
  if (!store || !record || typeof record !== "object") return 0;
  if (!record.nodes || typeof record.nodes !== "object") return 0;
  if (!store.pool || typeof store.pool !== "object") store.pool = {};

  let pooled = 0;
  for (const state of Object.values(record.nodes)) {
    if (!state || typeof state !== "object") continue;
    const widgets = state.widgets;
    if (!widgets || typeof widgets !== "object") continue;

    let json = null;
    try {
      json = JSON.stringify(widgets);
    } catch (error) {
      continue;
    }
    if (typeof json !== "string") continue;

    const base = hashWidgetJson(json);
    let key = base;
    let suffix = 0;
    // 同一个指纹下如果已经躺着一段**不一样**的 JSON，就往后顺延。
    // 绝不能覆盖 —— 覆盖等于悄悄把别的预设的控件值改掉。
    while (typeof store.pool[key] === "string" && store.pool[key] !== json) {
      suffix += 1;
      key = `${base}_${suffix}`;
    }

    try {
      Object.defineProperty(state, "widgets", {
        value: widgets,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    } catch (error) {
      // 定义不了就保持明文。功能完全不受影响，只是这份省不下体积，
      // 所以也**不写 __w** —— 否则会变成"明文 + 池"双份，反而更肥。
      continue;
    }

    store.pool[key] = json;
    state.__w = key;
    pooled += 1;
  }
  return pooled;
}

/** 删预设之后把没人再引用的池条目清掉，否则删了预设体积也不降。 */
function pruneWidgetPool(store) {
  if (!store || !store.pool || typeof store.pool !== "object") return 0;

  const live = new Set();
  for (const record of Object.values(store.presets || {})) {
    if (!record || typeof record.nodes !== "object" || !record.nodes) continue;
    for (const state of Object.values(record.nodes)) {
      if (state && typeof state.__w === "string") live.add(state.__w);
    }
  }

  let removed = 0;
  for (const key of Object.keys(store.pool)) {
    if (!live.has(key)) {
      delete store.pool[key];
      removed += 1;
    }
  }
  return removed;
}

/* ------------------------------------------------------------------ *
 *  镜像去重（v0.12.34）—— 打通「保存工作流草稿失败」。
 *
 *  实测根因（浏览器 Console 探针，2026-10-19）：
 *    localStorage 用量 9,071 KB / 配额 ≈10 MB；最大一键
 *    「Comfy.Workflow.Draft.v2:personal…」独占 **8,635 KB**，
 *    连 1 MB 的单条写入都 QuotaExceededError → 官方前端每次图变化
 *    都要写这条草稿（= 整张图 JSON.stringify），写完把配额顶满，
 *    之后每次写入都失败 → 界面连排「保存工作流草稿失败」。
 *
 *  体积从哪来（脚本 _wf_where.mjs → _wf_where.txt，全树扫描）：
 *    4,177 KB 里 8 条大字符串占 3,562 KB(83%)。其中
 *    `widgets_values_named` 这个**派生镜像**与 `widgets_values` 数组
 *    **逐字相同**（实测 183/223 节点带镜像、每个键都能在数组里找到同值），
 *    光两条大的就重复存了 842 KB + 235 KB = 1,077 KB —— 等于每次序列化
 *    都把同样的巨型控件数据写两遍。
 *  gzip / 砍小数位都实测无效（姿态 JSON 熵太高：gzip 0.73、base64 涨回
 *  0.97；长小数只有 25–99 个，砍完只省 4 KB），所以不压缩，只**去重**。
 *
 *  做法（通用判据，不写死任何节点 id / 类型名）：
 *    · 只改「刚序列化出来的那份新 JSON」—— 画布上的活节点一个字节都不动，
 *      所以运行期任何插件读 widgets_values_named 都照旧拿全量。
 *    · 只删「值能在 widgets_values 里按下标逐字找到」的条目；
 *      找不到的原样保留（无损优先）。
 *    · 用一张极小的下标表 `{键: 下标}` 顶替被删的巨型值，载入时按
 *      `widgets_values[下标]` 原样展开回来（不依赖控件名——实测镜像键
 *      与控件名 0/180 对应，靠名字重建这条路是死的）。
 *    · 闸门：单节点镜像总量 < 64 KB 就完全不动手 → 小工作流零改动。
 * ------------------------------------------------------------------ */
const SLIM_MARK = "__wpsIdx";
const SLIM_MIN_CHARS = 64 * 1024;

/** 本次运行的成绩单，给 Console 看。 */
let slimLastRun = null;
/** 载入展开的成绩单，给 Console 看。 */
let slimLastRestore = null;

function slimEnabled() {
  return config.slimMirror !== false;
}

/**
 * 序列化后置处理：把派生镜像换成下标表。
 *
 * @param {object} info LGraph.serialize() 刚产出的新对象（不是活节点）
 */
function slimStrip(info) {
  const nodes = Array.isArray(info && info.nodes) ? info.nodes : [];
  const t0 = performance.now();
  let strippedNodes = 0;
  let savedChars = 0;
  for (const n of nodes) {
    const named = n && n.widgets_values_named;
    if (!named || typeof named !== "object") continue;
    const keys = Object.keys(named).filter((k) => k !== SLIM_MARK);
    if (!keys.length) continue;
    const arr = Array.isArray(n.widgets_values) ? n.widgets_values : null;
    if (!arr) continue;

    /* 闸门：这条镜像小就不值得动，保持原样（通用：小图零改动） */
    let mirrorChars = 0;
    for (const k of keys) {
      const v = named[k];
      if (typeof v === "string") mirrorChars += v.length;
      else mirrorChars += 8;
    }
    if (mirrorChars < SLIM_MIN_CHARS) continue;

    const idxMap = {};
    const keep = {};
    for (const k of keys) {
      const v = named[k];
      const i = arr.indexOf(v); // 严格相等：同类型同值才算重复
      if (i >= 0) {
        idxMap[k] = i;
        savedChars += typeof v === "string" ? v.length : JSON.stringify(v).length;
      } else {
        keep[k] = v; // 找不到同值的，原样留着
      }
    }
    if (!Object.keys(idxMap).length) continue;

    /* 关键：整体替换 info 上的属性，绝不改活节点共用的那个对象 */
    n.widgets_values_named = Object.keys(keep).length
      ? Object.assign({}, keep, { [SLIM_MARK]: idxMap })
      : { [SLIM_MARK]: idxMap };
    strippedNodes += 1;
  }
  slimLastRun = { 时间: new Date().toISOString(), 摘掉的节点: strippedNodes, 省下KB: Math.round(savedChars / 1024), 用时ms: Math.round((performance.now() - t0) * 10) / 10 };
  return slimLastRun;
}

/** 载入后把下标表展开回全量镜像（活节点上），逐键自证。 */
function slimRestore() {
  const nodes = (app && app.graph && app.graph._nodes) || [];
  let fixed = 0;
  const bad = [];
  for (const n of nodes) {
    const named = n && n.widgets_values_named;
    const map = named && named[SLIM_MARK];
    if (!map || typeof map !== "object") continue;
    const arr = Array.isArray(n.widgets_values) ? n.widgets_values : null;
    delete named[SLIM_MARK];
    for (const [k, i] of Object.entries(map)) {
      if (!arr || !Number.isInteger(i) || i < 0 || i >= arr.length) {
        bad.push(`#${n.id} ${n.type} 键=${k} 下标=${i} 越界`);
        continue;
      }
      named[k] = arr[i];
    }
    if (!Object.keys(named).length) delete n.widgets_values_named;
    fixed += 1;
  }
  if (fixed || bad.length) {
    console.log(`[${EXTENSION_NAME}] 镜像去重：载入时展开回 ${fixed} 个节点${bad.length ? "，异常 " + bad.length + " 条" : ""}`);
    if (bad.length) console.warn(bad.slice(0, 8).join("\n"));
  }
  slimLastRestore = { fixed, bad: bad.length };
  return { fixed, bad };
}

/** 包一层 LGraph.serialize（草稿和 Ctrl+S 都走这里），只装一次。 */
function slimInstall() {
  const proto = globalThis.LiteGraph && globalThis.LiteGraph.LGraph && globalThis.LiteGraph.LGraph.prototype;
  if (!proto || typeof proto.serialize !== "function") {
    console.warn(`[${EXTENSION_NAME}] 镜像去重没装上：找不到 LGraph.prototype.serialize`);
    return false;
  }
  if (proto.__wpsSlimPatched) return true;
  const orig = proto.serialize;
  proto.serialize = function wpsSlimSerialize(...args) {
    const info = orig.apply(this, args);
    try {
      if (slimEnabled()) slimStrip(info);
    } catch (error) {
      // 装挂了必须喊出来：宁可不省体积，也不能让序列化坏掉
      console.warn(`[${EXTENSION_NAME}] 镜像去重跳过本次序列化`, error);
    }
    return info;
  };
  proto.__wpsSlimPatched = true;
  return true;
}

/**
 * 包一层 LGraph.configure（图载入的唯一入口：草稿恢复、Ctrl+O、模板）。
 * 实测 v0.12.34 只在扩展 configure() 里展开是不够的——那时 #726/#744
 * 的镜像还没落地，刷新后活节点身上残留 {__wpsIdx:{…}}，读镜像键拿到 undefined。
 */
function slimInstallConfigure() {
  const proto = globalThis.LiteGraph && globalThis.LiteGraph.LGraph && globalThis.LiteGraph.LGraph.prototype;
  if (!proto || typeof proto.configure !== "function") return false;
  if (proto.__wpsSlimConfPatched) return true;
  const orig = proto.configure;
  proto.configure = function wpsSlimConfigure(...args) {
    const r = orig.apply(this, args);
    const fix = () => {
      try {
        slimRestore();
      } catch (error) {
        console.warn(`[${EXTENSION_NAME}] 镜像展开跳过`, error);
      }
    };
    fix();
    /* 属性落地可能比 configure 晚一拍，下一帧再补一轮（幂等，第二次是空转） */
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(fix);
    return r;
  };
  proto.__wpsSlimConfPatched = true;
  return true;
}

globalThis.__wpsSlim = {
  get enabled() {
    return slimEnabled();
  },
  on() {
    config.slimMirror = true;
    saveConfig();
    slimInstall();
    console.log(`[${EXTENSION_NAME}] 镜像去重已开启`);
  },
  off() {
    config.slimMirror = false;
    saveConfig();
    console.log(`[${EXTENSION_NAME}] 镜像去重已关闭（下次序列化起恢复原样）`);
  },
  stats() {
    const p = globalThis.LiteGraph && globalThis.LiteGraph.LGraph && globalThis.LiteGraph.LGraph.prototype;
    return {
      开关: slimEnabled(),
      闸门KB: SLIM_MIN_CHARS / 1024,
      序列化钩子: !!(p && p.__wpsSlimPatched),
      载入钩子: !!(p && p.__wpsSlimConfPatched),
      展开节点: slimLastRestore ? slimLastRestore.fixed : 0,
      最近一次: slimLastRun,
    };
  },
  /** 立刻量一次「去掉镜像能省多少」，不写任何东西。 */
  preview() {
    const info = app.graph.serialize();
    return slimLastRun;
  },
};

slimInstall();
slimInstallConfigure();

/* ------------------------------------------------------------------ *
 *  草稿配额守卫（v0.12.37）—— 根治「保存工作流草稿失败」弹窗风暴。
 *
 *  实测机制（本机 Edge + 官方前端 settingStore-CUTKo1HX.js 的源码，脚本
 *  _draft_src.mjs → _draft_src.txt，行号 @558482 起）：
 *    persistActiveWorkflowDraft(...) → saveDraft(path, JSON.stringify(activeState), meta)
 *    是【同步】写 localStorage，负载键 = `Comfy.Workflow.Draft.v2:<ws>:<hashPath>`，
 *    值 = {"data":"<整份工作流 JSON>","updatedAt":<ms>}；
 *    upsertEntry(index, path, meta, 32) ⇒ 官方最多留 **32 份** 草稿；
 *    单份草稿 = 用户那份大工作流 ≈ 3.2M 字符 ≈ 6.4 MB（UTF-16 计），
 *    站点配额约 10 MB ⇒ 第 2 份必然 QuotaExceededError →
 *    handleQuotaExceeded 逐条删旧重试，全删完还不行 → reportQuotaExhausted →
 *    界面弹一串红色「保存工作流草稿失败」。
 *
 *  本守卫的做法（只在写入【之前】动手，官方根本撞不到配额）：
 *    包住 Storage.prototype.setItem：要写的是草稿负载键时，先按字节预算看总用量，
 *    不够就【从最旧的开始】删草稿负载键，只保留最新 1 份（自动恢复够用），
 *    再交给官方写。索引键不动 —— 官方 loadIndex() 自带 removeOrphanedEntries /
 *    deleteOrphanPayloads，会在下次装载时把指向已删负载的索引项自己清掉。
 *
 *  「最旧」怎么判：官方把 updatedAt 放在负载值的【末尾】（data 在前面且巨大），
 *    切片取不到 ⇒ 我们自己记一张很小的时间表（comfyui_preset_switch_plus.draftTimes），
 *    每次观察到草稿写入就更新；表里没有的当最旧。
 *
 *  任何异常 → 原样交给官方（等于没装）。默认开，__wpsDraft 可关。
 * ------------------------------------------------------------------ */

const DG_BUDGET_BYTES = 8.5 * 1024 * 1024; // 站点配额约 10 MB（UTF-16 计），留 1.5 MB 余量
const DG_KEEP_NEWEST = 1; // 最新的这几份永不驱逐（崩溃自动恢复要用）
const DG_TIMES_KEY = "comfyui_preset_switch_plus.draftTimes"; // 我们自己的小时间表
const DG_PAYLOAD_RE = /\.Draft\.v\d:/; // 只清负载键，索引/顺序键不动

let dgUsageBytes = null; // 总用量缓存，靠 setItem/removeItem 包装维护增量
let dgEvicted = 0;
let dgLastRun = null;
let dgWarnedOversize = false;

function dgEnabled() {
  return config.draftGuard === true;
}

function dgSize(key, value) {
  // UTF-16：键和值都算字节数；再加一点每键固定开销
  return (String(key).length + String(value == null ? "" : value).length) * 2 + 32;
}

function dgComputeUsage() {
  let total = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k == null) continue;
    total += dgSize(k, localStorage.getItem(k));
  }
  return total;
}

function dgTouch(deltaBytes) {
  if (dgUsageBytes == null) dgUsageBytes = dgComputeUsage();
  else dgUsageBytes += deltaBytes;
}

/** 我们自己的草稿写入时间表（很小）：{负载键: 最后写入毫秒}。 */
function dgLoadTimes() {
  try {
    const raw = localStorage.getItem(DG_TIMES_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : {};
  } catch (_) {
    return {};
  }
}

function dgSaveTimes(times, origSet) {
  try {
    // 顺手把已经不存在的键从表里剔掉，这张表永远只有几 KB
    const alive = {};
    for (const k of Object.keys(times)) {
      if (localStorage.getItem(k) != null) alive[k] = times[k];
    }
    origSet.call(localStorage, DG_TIMES_KEY, JSON.stringify(alive));
  } catch (_) {
    // 时间表坏了不影响主流程（退化按体积排序）
  }
}

/* ------------------------------------------------------------------ *
 *  真实配额探测 + 写失败兜底（v0.12.39）—— 一次修好红框风暴。
 *
 *  官方源码实测（settingStore-CUTKo1HX.js @559396，handleQuotaExceeded 末尾）：
 *      return persistIndex(a),reportQuotaExhausted(...),markStorageUnavailable(),!1
 *  而 saveDraft 第一行就是  if(!isStorageAvailable())return!1;
 *  → 只要有一次写入撑爆配额、删光草稿重试仍失败，全局闸门 availability 被永久关掉，
 *    之后每次自动保存连 setItem 都不调用就返回 false，GraphView 立刻弹
 *    「保存工作流草稿失败」（挂在 graphChanged + 512ms 防抖上）→ 红框连刷。
 *
 *  所以本模块做三件事：
 *   ① 用一次真写探测出这台浏览器**单条能写多大**（官方按 UTF-16 计，不同机器差别极大），
 *      预算取实测值的 85%，不再写死；
 *   ② 真不够时把除本次目标外的全部草稿负载删掉再重试（官方自己也会删，我们提前删干净）；
 *   ③ 还写不进就**把这次异常吞掉**：官方以为写成功 → 不弹红框、不关闸门。
 *      小工作流的崩溃自动恢复完全照旧；超大工作流本来就有 Ctrl+S / 预设池 / 文件快照三层保底。
 * ------------------------------------------------------------------ */

/** 官方判配额异常的写法（isQuotaExceeded），照抄一份，别依赖它内部实现。 */
function dgIsQuotaError(error) {
  if (error instanceof DOMException) {
    return (
      error.name === "QuotaExceededError" ||
      error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      error.code === 22 ||
      error.code === 1014
    );
  }
  const text = `${(error && error.name) || ""} ${(error && error.message) || ""}`;
  return /quota/i.test(text);
}

let dgBudgetCached = null;
// v0.12.40：最高只试 2 MB —— 探测本身不许变成卡顿源（8 MB 那档实测会同步卡住主线程）
const DG_PROBE_SIZES = [2 * 1024 * 1024, 1024 * 1024, 512 * 1024, 256 * 1024];
const DG_PROBE_KEY = "__wpsQuotaProbe__";

/** 真写一次探出单条上限；只往 localStorage 塞一个临时键，立刻删掉。 */
function dgProbeBudget(origSet) {
  if (dgBudgetCached != null) return dgBudgetCached;
  let okBytes = 0;
  for (const n of DG_PROBE_SIZES) {
    try {
      origSet.call(globalThis.localStorage, DG_PROBE_KEY, "x".repeat(n));
      okBytes = n;
      break;
    } catch (_) {
      // 撑爆就试下一档
    }
  }
  try {
    globalThis.localStorage.removeItem(DG_PROBE_KEY);
  } catch (_) {}
  dgBudgetCached = okBytes ? Math.floor(okBytes * 0.85) : 256 * 1024;
  console.log(
    `[${EXTENSION_NAME}] 草稿守卫：实测本机单条最多写 ${Math.round((okBytes || 0) / 1024)} KB，预算取 ${Math.round(dgBudgetCached / 1024)} KB`
  );
  return dgBudgetCached;
}

function dgBudget() {
  return dgBudgetCached == null ? DG_BUDGET_BYTES : dgBudgetCached;
}

let dgSwallowed = 0;
let dgWarnedSwallow = false;
let dgLastWrite = null;

/** 删掉除 keepKey 以外的全部草稿负载键，返回释放字节。 */
function dgEvictAllExcept(keepKey) {
  let freed = 0;
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k != null && k !== keepKey && DG_PAYLOAD_RE.test(k)) keys.push(k);
  }
  for (const k of keys) {
    try {
      freed += dgSize(k, localStorage.getItem(k));
      localStorage.removeItem(k);
      dgEvicted++;
    } catch (_) {}
  }
  if (freed) dgTouch(-freed);
  return freed;
}

/** 真正落盘。草稿负载键写不进时：先删光旧的重试，还不行就吞掉异常（挡住红框与闸门关闭）。 */
function dgWritePayload(key, slimmed, origSet) {
  const bytes = dgSize(key, slimmed);
  try {
    origSet.call(globalThis.localStorage, key, slimmed);
    dgLastWrite = { 键: key.slice(0, 42), KB: Math.round(bytes / 1024), 结果: "写入成功" };
    return true;
  } catch (error) {
    if (!dgIsQuotaError(error)) throw error;
  }
  // 第一次撑爆：把除本次之外的草稿全清掉再试
  const freed = dgEvictAllExcept(key);
  try {
    origSet.call(globalThis.localStorage, key, slimmed);
    dgLastWrite = { 键: key.slice(0, 42), KB: Math.round(bytes / 1024), 清出KB: Math.round(freed / 1024), 结果: "清空旧草稿后写入成功" };
    console.log(
      `[${EXTENSION_NAME}] 草稿守卫：这一份 ${Math.round(bytes / 1024)} KB 撑爆配额，已清掉旧草稿腾出 ${Math.round(freed / 1024)} KB 后写入成功`
    );
    return true;
  } catch (error) {
    if (!dgIsQuotaError(error)) throw error;
    dgSwallowed++;
    dgLastWrite = { 键: key.slice(0, 42), KB: Math.round(bytes / 1024), 预算KB: Math.round(dgBudget() / 1024), 结果: "单条超上限，本次跳过（红框已挡住）" };
    if (!dgWarnedSwallow) {
      dgWarnedSwallow = true;
      console.warn(
        `[${EXTENSION_NAME}] 草稿守卫：这份草稿本身 ${Math.round(bytes / 1024)} KB，超过本机单条约 ` +
          `${Math.round(dgBudget() / 1024)} KB 上限，删光旧的也存不下 → 这次自动保存跳过，` +
          `红框与「存储不可用」闸门都已挡住。工作流请用 Ctrl+S 存盘（预设池/快照不受影响）。`
      );
    }
    return false; // 吞掉：官方以为写成功，不弹红框、不关闸门
  }
}


/** 预算不够时驱逐最旧的草稿负载键，直到装得下 incoming。返回释放的字节数。 */
function dgMakeRoom(incomingBytes, origSet) {
  dgProbeBudget(origSet); // 预算必须用实测值，否则第一次就会按猜测的数多删
  if (dgUsageBytes == null) dgUsageBytes = dgComputeUsage();
  const need = dgUsageBytes + incomingBytes - dgBudget();
  if (need <= 0) return 0;

  const times = dgLoadTimes();
  const payloads = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k == null || !DG_PAYLOAD_RE.test(k)) continue;
    payloads.push({ key: k, bytes: dgSize(k, localStorage.getItem(k)), stamp: Number(times[k]) || 0 });
  }
  if (!payloads.length) return 0;

  payloads.sort((a, b) => a.stamp - b.stamp || a.bytes - b.bytes); // 最旧在前
  let freed = 0;
  const keepFrom = payloads.length - DG_KEEP_NEWEST; // 最新的这些不删
  for (let i = 0; i < payloads.length && freed < need; i++) {
    if (i >= keepFrom) break;
    const rec = payloads[i];
    try {
      localStorage.removeItem(rec.key);
      dgEvicted++;
      freed += rec.bytes;
    } catch (_) {
      break;
    }
  }
  if (freed) {
    dgUsageBytes -= freed;
    dgSaveTimes(times, origSet);
    dgLastRun = { 释放KB: Math.round(freed / 1024), 累计驱逐: dgEvicted, 用量KB: Math.round(dgUsageBytes / 1024) };
    console.log(
      `[${EXTENSION_NAME}] 草稿守卫：写前驱逐最旧草稿，释放 ${Math.round(freed / 1024)} KB（累计 ${dgEvicted} 条）`
    );
  }
  // 单份就超预算 → 我们无能为力，喊一句让人能定位（例如镜像去重被关掉的大工作流）
  if (!dgWarnedOversize && incomingBytes + 64 * 1024 > dgBudget()) {
    dgWarnedOversize = true;
    console.warn(
      `[${EXTENSION_NAME}] 草稿守卫：这一份草稿本身 ${Math.round(incomingBytes / 1024)} KB 已超预算 ` +
        `${Math.round(dgBudget() / 1024)} KB，删光旧的也装不下（详见 __wpsDraft.stats()）`
    );
  }
  return freed;
}

let dgInstalled = false;
function draftGuardInstall() {
  if (dgInstalled) return true;
  const proto = globalThis.Storage?.prototype;
  if (!proto?.setItem) return false;
  const origSet = proto.setItem;
  const origRemove = proto.removeItem || null;

  proto.setItem = function (key, value) {
    const k = String(key);
    const bytes = dgSize(k, value);
    const isPayload = DG_PAYLOAD_RE.test(k);
    try {
      if (dgEnabled() && isPayload) dgMakeRoom(bytes, origSet);
    } catch (error) {
      // 守卫自己出任何事都不许影响官方写入
      console.warn(`[${EXTENSION_NAME}] 草稿守卫跳过本次检查`, error);
    }
    let oldBytes = 0;
    try {
      oldBytes = localStorage.getItem(k) != null ? dgSize(k, localStorage.getItem(k)) : 0;
    } catch (_) {
      oldBytes = 0;
    }
    const slimmed = dgSlimFor(k, value);
    let wrote = true;
    if (isPayload && dgEnabled()) {
      dgProbeBudget(origSet); // 第一次用到时探一次真实上限
      wrote = dgWritePayload(k, slimmed, origSet);
    } else {
      origSet.call(this, k, slimmed);
    }
    if (wrote) dgTouch(dgSize(k, slimmed) - oldBytes);
    if (isPayload) {
      try {
        const times = dgLoadTimes();
        times[k] = Date.now();
        dgSaveTimes(times, origSet);
      } catch (_) {}
    }
  };

  if (origRemove) {
    proto.removeItem = function (key) {
      const k = String(key);
      let oldBytes = 0;
      try {
        oldBytes = dgSize(k, localStorage.getItem(k));
      } catch (_) {
        oldBytes = 0;
      }
      origRemove.call(this, key);
      dgTouch(-oldBytes);
    };
  }

  // 空闲时先探一次预算，避免「第一次自动保存」那一刻才去探测（那正是用户在操作的时候）
  try {
    const idle = globalThis.requestIdleCallback || ((f) => setTimeout(f, 3000));
    idle(() => {
      try {
        dgProbeBudget(origSet);
      } catch (_) {}
    });
  } catch (_) {}

  dgInstalled = true;
  return true;
}

globalThis.__wpsDraft = {
  get enabled() {
    return dgEnabled();
  },
  on() {
    config.draftGuard = true;
    saveConfig();
    draftGuardInstall();
    console.log(`[${EXTENSION_NAME}] 草稿守卫已开启`);
  },
  off() {
    config.draftGuard = false;
    saveConfig();
    console.log(`[${EXTENSION_NAME}] 草稿守卫已关闭（官方行为恢复原样）`);
  },
  stats() {
    if (dgUsageBytes == null) dgUsageBytes = dgComputeUsage();
    let drafts = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && DG_PAYLOAD_RE.test(k)) drafts++;
    }
    return {
      开关: dgEnabled(),
      装钩子: dgInstalled,
      用量KB: Math.round(dgUsageBytes / 1024),
      预算KB: Math.round(dgBudget() / 1024),
    实测单条上限KB: dgBudgetCached == null ? '未探测' : Math.round(dgBudgetCached / 0.85 / 1024),
    吞掉次数: dgSwallowed,
    最近写入: dgLastWrite,
      草稿条数: drafts,
      保留份数: DG_KEEP_NEWEST,
      累计驱逐: dgEvicted,
      最近一次: dgLastRun,
    };
  },
  /** 立刻重算一次总用量（觉得缓存不准时用）。 */
  refresh() {
    dgUsageBytes = dgComputeUsage();
    return { 用量KB: Math.round(dgUsageBytes / 1024) };
  },
};

draftGuardInstall();

/* ------------------------------------------------------------------ *
 *  池子载入迁移（v0.12.38）—— 修掉 v0.12.33 留下的坑。
 *
 *  实测（用户 Console 截图 2026-10-19 16:12）：每次切预设都刷一条
 *  「控件值池条目 xxx 是压缩态且内存里没有明文（载入展开未跑完），这次先不套用」，
 *  而且同一批条目被反复展开多轮（屏上出现 已展开 8 / 6 / 3 / 8 条）。
 *  两宗罪：① 刷屏；② 那几份大控件值（姿态/场景）在切换时【静默没套用】。
 *
 *  改法：整轮展开只跑一次（wpsPoolUnpacking 当闸门，防重复 kick）；
 *  警告每个键只喊一句；展开成功后标脏画布（下次保存把明文写回文件），
 *  并自动重跑一次套用，把刚才跳过的控件值补回来。
 * ------------------------------------------------------------------ */

let wpsPoolUnpacking = null; // 正在进行的一轮展开；有值 = 不再重复起头
const wpsPoolWarned = new Set(); // 每个键只警告一次

function wpsPoolWarnOnce(key) {
  if (wpsPoolWarned.has(key)) return;
  wpsPoolWarned.add(key);
  console.warn(
    `[${EXTENSION_NAME}] 控件值池条目 ${key} 是压缩态且明文还没展开，这次先不套用（同一键本会话只喊一次）`
  );
}

/** 起一轮展开（幂等）。展开完：标脏 + 补跑一次套用。 */
function wpsPoolKickUnpack() {
  if (wpsPoolUnpacking) return wpsPoolUnpacking;
  wpsPoolUnpacking = wpsUnpackPool()
    .then((n) => {
      wpsPoolUnpacking = null;
      if (!n) return 0;
      try {
        app.graph?.setDirtyCanvas?.(true, false);
        app.workflow?.markActiveStateAsDirty?.();
      } catch (_) {
        /* 标脏失败不影响功能，最多晚点才写回明文 */
      }
      console.log(`[${EXTENSION_NAME}] 预设池：本轮展开 ${n} 条，已标脏，下次保存把明文写回文件`);
      try {
        autoApplyByIndexChange({ panel: true }); // 把刚才跳过的控件值补回来
      } catch (error) {
        console.warn(`[${EXTENSION_NAME}] 展开后补跑套用失败（手动切一次预设即可）`, error);
      }
      return n;
    })
    .catch((error) => {
      wpsPoolUnpacking = null;
      console.warn(`[${EXTENSION_NAME}] 预设池展开这一轮失败`, error);
      return 0;
    });
  return wpsPoolUnpacking;
}

try {
  globalThis.__wpsPool = {
    get unpacking() {
      return !!wpsPoolUnpacking;
    },
    get 已警告过的键() {
      return [...wpsPoolWarned];
    },
    unpack() {
      return wpsPoolKickUnpack();
    },
  };
} catch (_) {
  /* 调试入口挂不上不影响功能 */
}

/* ------------------------------------------------------------------ *
 *  草稿瘦身（v0.12.38）—— 红框「保存工作流草稿失败」的根因修法。
 *
 *  证据链：官方 persistActiveWorkflowDraft 写的是 JSON.stringify(activeState)，
 *  这条路径【不经过】LiteGraph.LGraph.prototype.serialize，所以镜像去重(slim)
 *  对它一直没生效；实测单份草稿 4.4M 字符 ≈ 8.8 MB（UTF-16），站点配额约 10 MB
 *  ⇒ 载入后第一次自动保存就撞 QuotaExceededError → 官方 handleQuotaExceeded
 *  删光草稿重试仍失败 → reportQuotaExhausted 弹红框，并把全局闸门
 *  markStorageUnavailable() 关掉 ⇒ 本会话之后每次自动保存【连 setItem 都不调用】
 *  直接返回失败 —— 与实测读数完全吻合（探针 __wpsLog 全空、草稿条数 0、用量 487 KB）。
 *
 *  改法：就在我们已包好的 setItem 里，把要写进草稿负载键的那一大串【当场瘦身】：
 *  解一层 outer {data,updatedAt} → 找到 nodes 数组 → 把和 widgets_values
 *  逐字相同的 widgets_values_named 条目换成 {键:下标} 小表（和 __wpsSlim 同一套
 *  规则，载入时 slimRestore 会原样展开）→ 明显变小才替换写入。
 *  任何一步出岔子 → 原样写入（等于没做），绝不拦官方写入。
 * ------------------------------------------------------------------ */

const DG_SLIM_MIN_CHARS = 2 * 1024 * 1024; // 小于 2M 字符的草稿不值得动（解析本身有成本）
let dgSlimLast = null;
let dgSlimTotalKB = 0;
// v0.12.40：解析 4 MB 草稿要 100 ms 级，连续编辑时不能每次都解析 —— 限流
const DG_SLIM_MIN_INTERVAL_MS = 5000;
let dgSlimLastAt = 0;
let dgSlimSkipBurst = 0;

/** 就一个节点：镜像键里凡是在 widgets_values 里有同名同值条目的，换成下标表。 */
function dgStripNodeMirror(node) {
  const named = node.widgets_values_named;
  const vals = node.widgets_values;
  if (!named || typeof named !== "object" || !Array.isArray(vals)) return 0;
  if (named[SLIM_MARK]) return 0; // 已经是下标表
  const idx = {};
  for (const k of Object.keys(named)) {
    const v = named[k];
    for (let i = 0; i < vals.length; i++) {
      if (vals[i] === v) {
        idx[k] = i;
        break;
      }
    }
  }
  const keys = Object.keys(idx);
  if (!keys.length) return 0;
  const fresh = {};
  for (const k of Object.keys(named)) {
    if (!(k in idx)) fresh[k] = named[k]; // 对不上的原样留着，一个都不丢
  }
  fresh[SLIM_MARK] = idx;
  node.widgets_values_named = fresh;
  return keys.length;
}

/** 要写进 localStorage 的一串：草稿负载键且够大才瘦身。返回替换后的值（默认原样）。 */
function dgSlimFor(key, value) {
  try {
    if (config.draftSlim !== true) return value;
    if (!DG_PAYLOAD_RE.test(String(key))) return value;
    const str = String(value);
    if (str.length < DG_SLIM_MIN_CHARS) return value;
    const nowMs = Date.now();
    if (nowMs - dgSlimLastAt < DG_SLIM_MIN_INTERVAL_MS) {
      dgSlimSkipBurst++; // 突发编辑：这次不解析，原样写（撑爆由 dgWritePayload 兜底）
      return value;
    }
    dgSlimLastAt = nowMs;
    const t0 = performance.now();
    const outer = JSON.parse(str);
    const raw = typeof outer.data === "string" ? JSON.parse(outer.data) : outer.data;
    const nodes = Array.isArray(raw?.nodes) ? raw.nodes : Array.isArray(raw?.workflow?.nodes) ? raw.workflow.nodes : null;
    if (!nodes || !nodes.length) return value;
    let stripped = 0;
    for (const n of nodes) stripped += dgStripNodeMirror(n);
    if (!stripped) return value;
    const inner = JSON.stringify(raw);
    const out = typeof outer.data === "string" ? JSON.stringify({ ...outer, data: inner }) : JSON.stringify({ ...outer, data: raw });
    // 只省了不到 15% 就别动，免得白折腾
    if (out.length > str.length * 0.85) return value;
    dgSlimLast = {
      原KB: Math.round(str.length / 1024),
      瘦后KB: Math.round(out.length / 1024),
      去重键数: stripped,
      节点数: nodes.length,
      用时ms: Math.round(performance.now() - t0),
    };
    dgSlimTotalKB += Math.round((str.length - out.length) / 1024);
    console.log(
      `[${EXTENSION_NAME}] 草稿瘦身：${dgSlimLast.原KB} KB → ${dgSlimLast.瘦后KB} KB（去重 ${stripped} 个镜像键，${dgSlimLast.用时ms} ms）`
    );
    return out;
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 草稿瘦身跳过（原样写入）`, error);
    return value;
  }
}

try {
  globalThis.__wpsDraftSlim = {
    get 最近一次() {
      return dgSlimLast;
    },
    get 累计省KB() {
      return dgSlimTotalKB;
    },
    get 突发跳过() {
      return dgSlimSkipBurst;
    },
    get 限流ms() {
      return DG_SLIM_MIN_INTERVAL_MS;
    },
    get 开关() {
      return config.draftSlim === true;
    },
    on() {
      config.draftSlim = true;
      saveConfig();
    },
    off() {
      config.draftSlim = false;
      saveConfig();
    },
  };
} catch (_) {
  /* 调试入口挂不上不影响功能 */
}



/* ------------------------------------------------------------------ *
 *  预设池压缩（v0.12.33）—— 实测定位后的针对性瘦身。
 *
 *  实测（用户那份 Qwen 大工作流，脚本 _wf_fat.mjs → _wf_fat.txt）：
 *    graph.extra 预设 store = 1593 KB；其中 store.pool 147 条 = 1453 KB；
 *    前 4 条就占 1406 KB（97%）：scene_json 843 KB(#726 FisherQwenPose)、
 *    pose_json 235 KB(#744)、pose_json 164 KB ×2。
 *    去重已经生效（同内容只存一份），剩下的全是这几个巨型 JSON 字符串控件。
 *  所以：把 >128 KB 的池条目 gzip 后 base64 存进池，
 *  载入时展开回明文，运行期读取路径保持同步、不用改任何调用方。
 *
 *  安全网：压完立刻解回来逐字节比对，对不上就不替换（宁可不省）。
 * ------------------------------------------------------------------ */
const POOL_GZ_MARK = "~gz:";
const POOL_PACK_MIN = 128 * 1024;

/** 池条目压起来之后，明文留一份在内存里给同步读取口用（不参与序列化）。 */
const wpsPoolCache = new Map();

async function wpsGzipText(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 4096) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
  }
  return POOL_GZ_MARK + btoa(bin);
}

async function wpsGunzipText(marked) {
  const bin = atob(marked.slice(POOL_GZ_MARK.length));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

/** 把池里的大条目压起来；逐字节自证通过才替换。 */
async function wpsPackPool(minBytes) {
  const store = ensureStore();
  if (!store || !store.pool) return null;
  const min = Number(minBytes) > 0 ? Number(minBytes) : POOL_PACK_MIN;
  const t0 = performance.now();
  let packed = 0;
  let saved = 0;
  const failed = [];
  for (const [key, val] of Object.entries(store.pool)) {
    if (typeof val !== "string" || val.length < min || val.startsWith(POOL_GZ_MARK)) continue;
    try {
      const gz = await wpsGzipText(val);
      const back = await wpsGunzipText(gz);
      if (back !== val) {
        failed.push(key + "(逐字节不一致)");
        continue;
      }
      if (gz.length >= val.length) continue; // 压不动就保持明文
      wpsPoolCache.set(key, val);
      store.pool[key] = gz;
      packed += 1;
      saved += val.length - gz.length;
    } catch (error) {
      failed.push(key + "(" + error.message + ")");
    }
  }
  console.log(
    `[${EXTENSION_NAME}] 预设池压缩：压了 ${packed} 条，省 ${Math.round(saved / 1024)} KB` +
      (failed.length ? "，失败 " + failed.join(", ") : "") +
      `（${Math.round(performance.now() - t0)} ms）`
  );
  return { packed, savedKB: Math.round(saved / 1024), failed };
}

/** 载入时把压缩条目展开回明文：运行期读取路径保持同步。 */
async function wpsUnpackPool() {
  const store = ensureStore();
  if (!store || !store.pool) return 0;
  let n = 0;
  for (const [key, val] of Object.entries(store.pool)) {
    if (typeof val !== "string" || !val.startsWith(POOL_GZ_MARK)) continue;
    try {
      const text = await wpsGunzipText(val);
      JSON.parse(text); // 解出来必须是合法 JSON 才敢替换
      store.pool[key] = text;
      wpsPoolCache.delete(key);
      n += 1;
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] 预设池条目 ${key} 解压失败，保持原样（这份预设的控件值读不回来）`, error);
    }
  }
  if (n) console.log(`[${EXTENSION_NAME}] 预设池：已展开 ${n} 条压缩条目`);
  return n;
}

/** Console 入口：__wpsStore.stats() / pack() / unpack() */
try {
  globalThis.__wpsStore = {
    stats() {
      const store = ensureStore();
      const pool = store?.pool || {};
      const keys = Object.keys(pool);
      let total = 0;
      let gz = 0;
      for (const k of keys) {
        const v = pool[k];
        if (typeof v === "string") {
          total += v.length;
          if (v.startsWith(POOL_GZ_MARK)) gz += 1;
        }
      }
      const out = { 条目: keys.length, 已压缩: gz, 合计KB: Math.round(total / 1024), 阈值KB: Math.round(POOL_PACK_MIN / 1024) };
      console.log(out);
      return out;
    },
    pack(minBytes) {
      return wpsPackPool(minBytes);
    },
    unpack() {
      return wpsUnpackPool();
    },
  };
} catch (error) {
  /* 调试入口挂不上不影响功能 */
}

/**
 * 取一条节点状态里存的控件值。
 *
 * 池化之后节点条目上可能只有一个 __w 指纹，值躺在 store.pool 里 —— 所有
 * 读取方都必须走这里，不要直接摸 state.widgets。首次解析会回填到内存并
 * 钉成不可枚举，所以同一份数据只会 JSON.parse 一次。
 */
function stateWidgets(state) {
  if (!state || typeof state !== "object") return null;

  const direct = state.widgets;
  if (direct && typeof direct === "object") return direct;

  const key = typeof state.__w === "string" ? state.__w : null;
  if (!key) return null;

  let json = ensureStore()?.pool?.[key];
  if (typeof json !== "string") {
    console.warn(
      `[${EXTENSION_NAME}] 控件值池里找不到 ${key}（节点 #${state.id}），这份预设的控件值读不回来`
    );
    return null;
  }

  if (json.startsWith(POOL_GZ_MARK)) {
    const cached = wpsPoolCache.get(key);
    if (typeof cached === "string") {
      json = cached; // 本会话刚压的：明文还在内存里，照常用
    } else {
      wpsPoolWarnOnce(key);
      wpsPoolKickUnpack();
      return null;
    }
  }
  let parsed = null;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 控件值池条目 ${key} 不是合法 JSON`, error);
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  try {
    Object.defineProperty(state, "widgets", {
      value: parsed,
      enumerable: false,
      writable: true,
      configurable: true,
    });
  } catch (error) {
    // 对象被冻结之类：解析一次照样能用，只是下次还得再解析一遍
  }
  return parsed;
}

/* ------------------------------------------------------------------ *
 *  记录状态检测：未记录 / 待记录 / 已记录
 * ------------------------------------------------------------------ */

const STATE_UNRECORDED = "unrecorded";
const STATE_DIRTY = "dirty";
const STATE_SYNCED = "synced";
const STATE_MISSING = "missing";

/** 状态配色：暗红 / 黄 / 绿 */
/** 「记录当前」按钮的三态文案与配色 */
const RECORD_BUTTON_STATES = {
  [STATE_UNRECORDED]: { name: "● 记录当前 / Record", color: "#6e2626", textColor: "#ffd7d7" },
  [STATE_DIRTY]: { name: "● 记录改动 / Record Changes", color: "#8a6a1f", textColor: "#fff0c2" },
  [STATE_SYNCED]: { name: "● 覆盖 / Overwrite", color: "#2f6b3f", textColor: "#d8f5e0" },
  [STATE_MISSING]: { name: "● 覆盖 / Overwrite", color: "#8a6a1f", textColor: "#fff0c2" },
};

/*
 * 「需要你动手」的两个状态，让按钮**亮起来**。
 *
 * 用户的反馈（m04872）：「这里在变成记录改动的时候，字体能不能变颜色，
 * 或者说是亮度，边框之类的提醒人点」。光是背景色由绿变黄太含蓄了 ——
 * 按钮排成一列，扫一眼根本注意不到。
 *
 * 做法是让底色在两个色调之间呼吸：亮度周期变化比静态的高饱和色更容易
 * 被余光抓到。相位跟着时钟走而不是跟着刷新次数走，所以刷新快慢都不会
 * 改变节奏，也不会因为节点重新渲染而重置。
 *
 * 配色只动底色，不动文字：绿/黄底配浅色文字是我们已经调过的对比度，
 * 一改文字颜色就得重新验证一遍可读性。
 */
const RECORD_GLOW = {
  [STATE_DIRTY]: { from: "#8a6a1f", to: "#e8b53c", period: 1600 },
  [STATE_MISSING]: { from: "#8a6a1f", to: "#e8b53c", period: 1600 },
};

function hexToRgb(hex) {
  const s = String(hex || "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

function rgbToHex(rgb) {
  return (
    "#" +
    rgb
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
      .join("")
  );
}

/** 把两个颜色按 t（0~1）混合 */
function mixHex(from, to, t) {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  if (!a || !b) return from;
  const k = Math.max(0, Math.min(1, Number(t) || 0));
  return rgbToHex([0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * k));
}

/** 按当前时钟算出呼吸中的底色；不需要呼吸的状态原样返回 */
function glowingRecordColor(state, base) {
  const glow = RECORD_GLOW[state];
  if (!glow) return base;
  const phase = (Date.now() % glow.period) / glow.period;
  // 0 → 1 → 0 的平滑呼吸，用余弦而不是三角波，免得亮度突变
  const t = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
  return mixHex(glow.from, glow.to, t);
}

const STATE_COLORS = {
  [STATE_UNRECORDED]: { dot: "#8f2b2b", text: "#e59a9a", label: "未记录" },
  [STATE_DIRTY]: { dot: "#d9a441", text: "#ffd479", label: "待记录" },
  [STATE_SYNCED]: { dot: "#4c9a5e", text: "#8fd8a0", label: "已记录" },
  [STATE_MISSING]: { dot: "#b3352f", text: "#ff9a90", label: "待记录 · 缺节点" },
};

function sameWidgetValue(a, b) {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-9;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => sameWidgetValue(v, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => sameWidgetValue(a[k], b[k]));
  }
  return false;
}

/** 某个节点当前是否与快照一致 */
function nodeMatchesSnapshot(node, snap) {
  if (!node || !snap) return false;

  /*
   * v0.14.2 需求1：改名也算动过 ⇒ 要比标题。原来这里只比 mode/bypass/widgets，
   * 快照里明明存了 title（captureNodeState）却没人比，所以重命名永远不冒红点。
   * 取值口径与 captureNodeState 完全一致（title 空时回落到 type），否则每次刷新
   * 都会因为"未命名 vs 类型名"这种写法差异误报黄点。
   * fail-open：老快照没有 title 字段（typeof !== "string"）就跳过这项，别把历史预设集体判脏。
   */
  if (typeof snap.title === "string") {
    const titleNow = node.title || node.type || "";
    if (titleNow !== snap.title) return false;
  }

  const modeNow = typeof node.mode === "number" ? node.mode : null;
  const modeWas = typeof snap.mode === "number" ? snap.mode : null;
  if (modeNow !== modeWas) return false;

  const bypassNow = typeof node.bypass === "boolean" ? node.bypass : null;
  const bypassWas = typeof snap.bypass === "boolean" ? snap.bypass : null;
  if (bypassNow !== bypassWas) return false;

  const snapWidgets = stateWidgets(snap);
  if (!snapWidgets || !Array.isArray(node.widgets)) return true;
  for (let i = 0; i < node.widgets.length; i += 1) {
    const widget = node.widgets[i];
    if (isWidgetSnapshotSkipped(widget)) continue;
    /*
     * v0.14.3 回退（用户指令：去开源仓看之前的状态记录是什么样，先恢复回来）。
     * 主口径回到发布版 v0.12.66：按 widget.name 直接取值比对。Ultra 中间那版
     * 只认 snapshotKeyFor，一旦实时控件下标与记录时不一致就返回 null → continue,
     * 整条比对被静默跳过（红点该冒不冒）。消重键 "name#i" 降级为附加命中。
     */
    const base = typeof widget.name === "string" ? widget.name : "";
    let wanted;
    if (Object.prototype.hasOwnProperty.call(snapWidgets, base)) {
      wanted = snapWidgets[base];
    } else {
      const alt = `${base || "widget"}#${i}`;
      if (!Object.prototype.hasOwnProperty.call(snapWidgets, alt)) continue;
      wanted = snapWidgets[alt];
    }
    if (!sameWidgetValue(widget.value, wanted)) return false;
  }
  return true;
}

/**
 * 节点被聚焦模式硬摘走（parkOne：从图上 remove，不是删除）之后，
 * app.graph.getNodeById 拿不到它，原来的写法一律 continue ⇒
 * 用户改了提示词也不冒"待记录"黄点（2026-12-29 用户报「红点给改没了」）。
 * 这里改成：停放区里有这条记录，就用停放时存下的 serialize 造一个不入图的
 * 幽灵节点，照旧走 nodeMatchesSnapshot 比对。
 * 保守判定：只有明确比出不一致才算脏；任何一步取不到都返回 false，
 * 免得面板一直黄着。
 */
function parkedNodeDiffers(nodeId, snap) {
  if (!snap) return false;
  const rec = parkStore()?.nodes?.[String(nodeId)];
  if (!rec || typeof rec.json !== "string") return false;
  let data = null;
  try {
    data = JSON.parse(rec.json);
  } catch (_) {
    return false;
  }
  if (!data || !data.type || typeof LiteGraph === "undefined") return false;
  let ghost = null;
  try {
    ghost = LiteGraph.createNode(data.type);
    if (!ghost) return false;
    ghost.configure(data);
  } catch (_) {
    return false;
  }
  return !nodeMatchesSnapshot(ghost, snap);
}

/** 未记录 / 待记录 / 已记录 */
function computePresetState(key) {
  const preset = ensureStore()?.presets?.[String(key)];
  if (!preset || !preset.updated_at) return STATE_UNRECORDED;
  if (!preset.nodes || !Object.keys(preset.nodes).length) return STATE_UNRECORDED;

  const excludedIds = excludedIdSet();
  for (const nodeId of Object.keys(preset.nodes)) {
    // 被排除的节点不参与"待记录"判定：它本来就不该被记录，
    // 拿"它变没变"来判定这份预设脏不脏是错的（会让面板一直黄着）
    if (excludedIds.has(String(nodeId))) continue;
    const node = app.graph?.getNodeById?.(Number(nodeId));
    // 节点不在图上：可能是真删了（属"缺失节点"，交给下面的 missing_nodes），
    // 也可能是被聚焦摘走了 —— 摘走的照样要判改动，否则红点会消失。
    if (!node) {
      if (parkedNodeDiffers(nodeId, preset.nodes[nodeId])) return STATE_DIRTY;
      continue;
    }
    if (!nodeMatchesSnapshot(node, preset.nodes[nodeId])) return STATE_DIRTY;
  }

  // 记录过的节点被删掉了：预设已经不完整，单独一个状态
  if (Array.isArray(preset.missing_nodes) && preset.missing_nodes.length) return STATE_MISSING;

  /*
   * v0.14.2 需求1（判据随需求改，第 1 次）：这里原来写着「故意不把后来又加了
   * 新节点算成改动」，理由是怕别的预设集体变黄 —— 代价就是用户报的病：
   * 新建节点、加一条 UNet加载器，面板照样"已记录"，红点只剩删除才冒。
   * 用户原话「红点是记录所有的改动，方便回去之前的参数」⇒ 曾按他要的补回来。
   * 图上存在**这份预设没记录、也没被排除**的节点 = 有没记进去的改动 ⇒ 待记录。
   * v0.14.3 回退（用户指令：先恢复开源仓那版状态记录）：这条在发布版 v0.12.66 里
   * 是明确关掉的，实测你这份工作流图上有 ~246 个节点、单条预设只记 120~181 个，
   * 于是它恒为真 —— 面板一片橙点、和底部「待记录·当前 0」互相对不上，正是报的病。
   * （本行一度改成 === true 想默认关掉它，实测是空刀：CONFIG_DEFAULTS L1223 就是
   *  redOnNewNodes:true，两种写法真机等价 ⇒ 已还原，口径问题改在计数侧统一。）
   */
  if (config.redOnNewNodes !== false) {
    for (const node of getAllNodes()) {
      if (!node || typeof node.id === "undefined") continue;
      const id = String(node.id);
      if (preset.nodes[id]) continue;
      if (excludedIds.has(id)) continue;
      return STATE_DIRTY;
    }
  }

  // 已记录节点全部一致、也没有未记录的新节点 ⇒ 已记录
  return STATE_SYNCED;
}
/* ------------------------------------------------------------------ *
 *  记录 / 套用
 * ------------------------------------------------------------------ */

function recordPreset(key) {
  const store = ensureStore();
  if (!store) return false;

  const k = String(key);
  const existing = store.presets[k];
  const { nodes, nodeIds } = snapshotPresetGraph();

  store.presets[k] = {
    name: existing?.name || defaultPresetName(k),
    nodes,
    node_ids: nodeIds,
    updated_at: Date.now(),
    /* 「记录当前」是整条重建对象 ⇒ 页归属必须带回来，
     * 否则点一次记录就把预设从它那一页甩回第 1 页。 */
    page:
      explicitRootPage(k) ??
      pageIndexAt(listRootKeys().indexOf(rootKeyOf(k)), config.pageRoots || 0),
  };

  // 新记录已经包含了当前真实节点，旧的红点提示自动失效
  delete store.child_ack[k];

  // 立刻池化：否则这一份会以明文躺在工作流里，直到下次重新打开工作流才被迁移
  poolPresetWidgets(store, store.presets[k]);
  pruneWidgetPool(store);
  if (config.compressPool === true) wpsPackPool();

  app.graph?.setDirtyCanvas(true, true);
  console.log(`[${EXTENSION_NAME}] recorded preset ${k}`, store.presets[k]);
  return true;
}

/*
 * 视图卡顿修复（自 ultra v0.15.2 移植，只搬这一件事，不带其它功能）。
 * 病因：套用一次预设时，每个节点各自 setDirtyCanvas(true,true)，大流几百次全量重绘
 *      = 用户说的"视图刷新快不起来"。
 * 做法：批量期间节点不各自标脏，整批结束只标一次（app.canvas.setDirty + setDirtyCanvas(true,false)）。
 * 开关：WPS_BATCH_DIRTY = false 时走完全一样的旧路径。
 */
const WPS_BATCH_DIRTY = true;
let wpsBatchDepth = 0;
function wpsBeginBatch() {
  if (!WPS_BATCH_DIRTY) return;
  // 重入（父子预设连套）保持 1；异常留下的残留也在下一次开始时自愈
  wpsBatchDepth = 1;
}
function wpsEndBatch() {
  if (!WPS_BATCH_DIRTY) {
    app.graph?.setDirtyCanvas(true, true);
    return;
  }
  if (wpsBatchDepth <= 0) return;
  wpsBatchDepth -= 1;
  if (wpsBatchDepth === 0) {
    app.canvas?.setDirty?.(true, true);
    app.graph?.setDirtyCanvas?.(true, false);
  }
}

/* ------------------------------------------------------------------ *
 *  停放（PARK）—— 用户 m00434 的方案：把这份预设用不到的节点从图里整个摘走，
 *  数据存进 graph.extra[PARK_KEY]，切回来时原样装回。
 *
 *  为什么这样能打「看到很多节点就卡」：节点不在图里 → 每帧不用画它、插件的
 *  每节点钩子不会跑它、保存工作流也不带它。实测签名就是「可见节点数↑→越卡」。
 *
 *  三条硬规矩：
 *   ① 只存 JSON 字符串 —— 纯数据、不带 DOM 循环引用（页面里 configure 活对象会
 *      撞 Converting circular structure to JSON），而且能逐字节比对；
 *   ② 装回后立刻拿 node.serialize() 与存的那份逐字节比，对不上就不删记录
 *      （宁可不删，绝不把用户数据弄丢）；
 *   ③ 控制器节点 / 被排除记录的节点永不停放。
 * ------------------------------------------------------------------ */
const PARK_KEY = "comfyui_preset_switch_plus_parked";
const PARK_VERSION = 1;

function parkEnabled() {
  /* 聚焦硬摘开着时也走停放通道：切预设前的"先装回"与套用后的"再摘走"自动生效 */
  return config.parkUntracked === true ||
    (config.focusHideUnused === true && config.focusHardRemove !== false);
}

function parkStore() {
  const graph = getGraph();
  if (!graph) return null;
  graph.extra = graph.extra || {};
  let store = graph.extra[PARK_KEY];
  if (!store || typeof store !== "object") {
    store = { version: PARK_VERSION, nodes: {} };
    graph.extra[PARK_KEY] = store;
  }
  if (!store.nodes || typeof store.nodes !== "object") store.nodes = {};
  return store;
}

/* graph.links 新版是对象、个别分支是 Map：两个小助手抹平 */
/** 把一条连线抹平成数组形状；已经是数组的原样返回。 */
function wpsLinkNorm(l) {
  if (!l || Array.isArray(l)) return l;
  return [l.id, l.origin_id, l.origin_slot, l.target_id, l.target_slot, l.type];
}

function wpsLinksAll() {
  const links = app.graph?.links;
  if (!links) return [];
  const raw =
    typeof Map === "function" && links instanceof Map
      ? Array.from(links.values())
      : Object.keys(links).map((key) => links[key]);
  // 新前端运行时 link 表存的是 LLink 对象（字段 origin_id/target_id），老版是数组。
  // 统一抹平成数组形状，否则按 l[1]/l[3] 下标的读法在新前端全是 undefined
  // （实测：停放时一条线都存不下，装回后连线全丢）。
  return raw.map((l) => wpsLinkNorm(l));
}
function wpsLinkPut(link) {
  const links = app.graph?.links;
  if (!links) return;
  if (typeof Map === "function" && links instanceof Map) {
    // 实测：新版这个 Map 塞普通数组会被静默吞掉（set 完 get 就没了），只认 LLink 实例。
    const Ctor = LiteGraph.LLink;
    if (!Ctor) return;
    const ll = new Ctor();
    ll.id = link[0];
    ll.origin_id = link[1];
    ll.origin_slot = link[2];
    ll.target_id = link[3];
    ll.target_slot = link[4];
    ll.type = link[5];
    links.set(ll.id, ll);
  } else links[link[0]] = link;
}

/** 摘走一个节点：先把它自己 + 碰到的连线存进 extra，再从图里删掉。 */
function parkOne(node, ownerKey) {
  const id = Number(node.id);
  if (!Number.isFinite(id)) return false;
  let json;
  try {
    json = JSON.stringify(node.serialize());
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 停放失败（序列化不了）#${id}`, error);
    return false;
  }
  const links = wpsLinksAll()
    .filter((l) => l && (Number(l[1]) === id || Number(l[3]) === id))
    .map((l) => JSON.parse(JSON.stringify(l)));
  const store = parkStore();
  if (!store) return false;
  // idx：摘走前它在 graph._nodes 里的**基线下标**。装回时按这个位置插回去，
  // 否则 add() 只能追加到末尾 ⇒ 全图次序被打乱（判定器 orderSame=false）。
  // 必须读摘之前打好的 __wpsBaseIdx，不能当场 indexOf：摘的循环每删一个
  // _nodes 就缩一位，相邻一批的 indexOf 会全部塌成同一个数
  // （实测 8 条记录的 idx 全是 221 ⇒ 同位互顶、组内反序，_up29\probe_order.py）。
  const idx = Number.isFinite(node.__wpsBaseIdx)
    ? node.__wpsBaseIdx
    : (Array.isArray(app.graph?._nodes) ? app.graph._nodes.indexOf(node) : -1);
  store.nodes[String(id)] = {
    json,
    links,
    idx: Number.isFinite(idx) ? idx : -1,
    owner: String(ownerKey),
    ts: Date.now(),
    type: String(node.type || ""),
    title: String(node.title || node.type || ""),
    bytes: json.length,
  };
  try {
    app.graph.remove(node); // LiteGraph 自己负责断开两端连线
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 停放失败（remove 报错）#${id}`, error);
    delete store.nodes[String(id)];
    return false;
  }
  return true;
}

/** 把一条连线接回两端：configure 只还原停放节点那一侧，活着的那一侧要补。 */
function wpsRelink(link) {
  const lid = Number(link[0]);
  const origin = app.graph?.getNodeById?.(Number(link[1]));
  const target = app.graph?.getNodeById?.(Number(link[3]));
  if (!origin || !target) return false;
  wpsLinkPut(link);
  const out = origin.outputs && origin.outputs[Number(link[2])];
  if (out) {
    out.links = Array.isArray(out.links) ? out.links : [];
    if (!out.links.some((x) => Number(x) === lid)) out.links.push(lid);
  }
  const inp = target.inputs && target.inputs[Number(link[4])];
  if (inp) inp.link = lid;
  return true;
}

/** 装回一个被停放的节点，装完立刻逐字节自证。 */
function restoreOne(rec) {
  const data = JSON.parse(rec.json);
  /*
   * 未注册类型也要装得回来（2027-01-01 · 关聚焦少 2 个节点的真因）：
   * 实测（_guidshape_probe.out）5615 / 5693 的 type 是 GUID（ae6b6fa6… / 4f0e449f…），
   * LiteGraph.registered_node_types（7014 项）里查不到 ⇒ createNode 必然返回空，
   * 但它们在图里活得好好的——宿主 loadGraphData 对没注册的类型就是直接 new LGraphNode()
   * （实测这俩 constructor.name === "LGraphNode"）。所以这里照同一姿势裸建，
   * type 自己补上（configure 不管 type，serialize 要它），下面的 configure/add/接线照旧走。
   */
  let node = LiteGraph.createNode(data.type);
  if (!node) {
    const Bare = LiteGraph.LGraphNode;
    if (typeof Bare !== "function") throw new Error("createNode(" + data.type + ") 返回空");
    node = new Bare();
    node.type = String(data.type || "");
    console.warn(`[${EXTENSION_NAME}] #${data.id} 的类型 ${data.type} 未注册，按裸节点装回（与宿主载入未知类型的做法一致）`);
  }
  node.configure(data); // id / pos / mode / widgets / 槽位连线 id 一起回来
  if (app.graph?.getNodeById?.(node.id)) throw new Error("#" + node.id + " 已被占用，不覆盖");
  app.graph.add(node);
  if (Number(app.graph.last_node_id || 0) < Number(node.id)) app.graph.last_node_id = Number(node.id);
  // 回到摘走前的下标（老记录没有 idx 的就保持追加，不动）。
  if (Number.isFinite(rec.idx) && rec.idx >= 0 && Array.isArray(app.graph._nodes)) {
    const at = app.graph._nodes.indexOf(node);
    if (at > -1) {
      app.graph._nodes.splice(at, 1);
      app.graph._nodes.splice(Math.min(Number(rec.idx), app.graph._nodes.length), 0, node);
    }
  }
  let linksOk = 0;
  for (const l of Array.isArray(rec.links) ? rec.links : []) {
    if (wpsRelink(l)) linksOk += 1;
  }
  const got = JSON.stringify(node.serialize());
  // order 是 LiteGraph computeExecutionOrder 算出的全图序号：装回必然打乱它
  // （依赖关系没变、执行结果不变），不属于节点自身数据，自证时剔除后再比。
  const stripOrder = (s) => {
    try {
      const o = JSON.parse(s);
      delete o.order;
      return JSON.stringify(o);
    } catch (error) {
      return s;
    }
  };
  /*
   * 放宽的那把尺子（只放宽易变字段，其余仍逐字节全等）：
   * LiteGraph 装回后会把 properties / inputs / outputs 重新序列化一遍
   * （实测残留 22 条的差异键几乎全是这几个），逐字节比必然不过 ⇒ 僵尸记录越攒越多。
   * 这里只允许差异落在 VOLATILE_KEYS 内，且语义字段 SEM_KEYS 必须一模一样、
   * 槽位数量必须一样；任何其它字段不同一律算不通过（宁可不删）。
   */
  const VOLATILE_KEYS = new Set(["order", "properties", "inputs", "outputs"]);
  const SEM_KEYS = ["type", "pos", "size", "mode", "title", "color", "bgcolor", "widgets_values"];
  /*
   * 「两边都是空值」视作一样（真因读数 _up29\bad4.txt：5796 / 5813 卡在
   *   widgets_values：[""] → undefined）。摘走时那个 widget 存的是空串，
   *   configure + add 之后 LiteGraph 重新序列化时干脆不输出这个键。
   *   空串和"没这个键"出图都走默认值，不是丢数据。
   * 边界钉死：必须 A、B **同时**为空才放行 —— A=["一只猫"] B=undefined 照样判不过，
   *   那正是 widget 内容被吃掉的样子，宁可不删记录也不许装作装好了。
   */
  const allEmpty = (v) => {
    if (v === undefined || v === null || v === "") return true;
    // 数组和对象看叶子：{"gh_image_video_comparer":""} 这种第三方私有字段
    // （读数 _up29\bad6.txt）configure() 不认、序列化回来必然消失，全空即无损。
    if (Array.isArray(v) || typeof v === "object") return Object.values(v).every(allEmpty);
    // 0 / false 是合法的 widget 值，绝不当成空 —— A=[0] B=undefined 照样判死。
    return false;
  };
  // 返回 ""＝通过；否则返回第一个致命差异（装不回来时用户得看见到底差在哪，
  // 不能只说"字段差有"——实测有两条事后逐键比只差 order/inputs/properties 三个
  // 易变字段却仍判不过，没有这个原因串就只能靠猜（_up29\probe_two.py）。
  const looseWhy = (a, b) => {
    try {
      const A = JSON.parse(a);
      const B = JSON.parse(b);
      for (const key of SEM_KEYS) {
        if (JSON.stringify(A[key]) !== JSON.stringify(B[key]) && !(allEmpty(A[key]) && allEmpty(B[key]))) {
          return "语义字段 " + key + "：" + String(JSON.stringify(A[key])).slice(0, 60) +
            " → " + String(JSON.stringify(B[key])).slice(0, 60);
        }
      }
      const count = (o, key) => (Array.isArray(o[key]) ? o[key].length : -1);
      if (count(A, "inputs") !== count(B, "inputs")) return "输入槽数 " + count(A, "inputs") + "→" + count(B, "inputs");
      if (count(A, "outputs") !== count(B, "outputs")) return "输出槽数 " + count(A, "outputs") + "→" + count(B, "outputs");
      for (const key of new Set([...Object.keys(A), ...Object.keys(B)])) {
        if (VOLATILE_KEYS.has(key)) continue;
        // 同一条空值豁免（真因读数 _up29\bad5.txt：致命串写的是"字段 widgets_values"
        // 而不是"语义字段"，说明它死在这个通用遍历上 —— 上面放行了一半、这里漏了）。
        if (JSON.stringify(A[key]) !== JSON.stringify(B[key]) && !(allEmpty(A[key]) && allEmpty(B[key]))) {
          return "字段 " + key + "：" + String(JSON.stringify(A[key])).slice(0, 60) +
            " → " + String(JSON.stringify(B[key])).slice(0, 60);
        }
      }
      return "";
    } catch (error) {
      return "解析失败 " + error.message;
    }
  };
  const why = looseWhy(rec.json, got);
  return {
    node,
    same: rec.json === got || stripOrder(rec.json) === stripOrder(got) || why === "",
    why,
    linksMissing: (Array.isArray(rec.links) ? rec.links.length : 0) - linksOk,
  };
}

/** 切到 k 之前：这份预设要用的节点如果正停着，先原样装回来。 */
function wpsRestoreFor(k, trackedNodeIds) {
  const store = parkStore();
  if (!store) return 0;
  let done = 0;
  const bad = [];
  // 失败记录的 id 另存一份，给下面的"补线轮"用（bad 里是给人看的文案）。
  const badIds = new Set();
  // 按摘走时的原下标升序装回：定位插入只有在 idx 从小到大处理时才互不干扰。
  const pending = Array.from(new Set((trackedNodeIds || []).map(String))).filter((id) => {
    if (app.graph?.getNodeById?.(Number(id))) return false;
    const rec = store.nodes[id];
    return !!(rec && typeof rec.json === "string");
  });
  pending.sort((a, b) => {
    const ia = Number.isFinite(store.nodes[a].idx) ? store.nodes[a].idx : Number.MAX_SAFE_INTEGER;
    const ib = Number.isFinite(store.nodes[b].idx) ? store.nodes[b].idx : Number.MAX_SAFE_INTEGER;
    return ia - ib;
  });
  for (const id of pending) {
    if (app.graph?.getNodeById?.(Number(id))) continue;
    const rec = store.nodes[id];
    if (!rec || typeof rec.json !== "string") continue;
    try {
      const r = restoreOne(rec);
      if (r.same && r.linksMissing === 0) {
        delete store.nodes[id];
        done += 1;
      } else {
        bad.push(id + "(字段差" + (r.same ? "无" : "有:" + r.why) + " 缺线" + r.linksMissing + ")");
        if (r.same) badIds.add(String(id)); // 字段过得去、只差线的才有救
      }
    } catch (error) {
      bad.push(id + "(" + error.message + ")");
    }
  }
  /*
   * 补线轮。上面是一个一个装的，而 wpsRelink 拿不到连线对端就返回 false ——
   * 只要那条线的另一头此刻还停在 extra 里（没轮到它装回），这条线当场就算"缺线"，
   * 记录于是赖着不删（实测 11 条残留全是缺线≥1，_up29\probe_bad.py 的 error 读数）。
   * 全部装完后再扫一遍：这会儿两端都在图上了，接得上就销账。
   */
  const fixedIds = new Set();
  if (badIds.size) {
    for (const id of badIds) {
      const rec = store.nodes[id];
      if (!rec || !app.graph?.getNodeById?.(Number(id))) continue;
      const all = Array.isArray(rec.links) ? rec.links : [];
      let ok = 0;
      for (const l of all) if (wpsRelink(l)) ok += 1;
      if (all.length === ok) {
        delete store.nodes[id];
        done += 1;
        fixedIds.add(id);
      }
    }
    if (fixedIds.size) {
      console.log(`[${EXTENSION_NAME}] 停放：补线轮接好并销账 ${fixedIds.size} 个（预设 ${k}）`);
    }
  }
  if (done) console.log(`[${EXTENSION_NAME}] 停放：装回 ${done} 个节点（预设 ${k}）`);
  const still = bad.filter((s) => !fixedIds.has(String(s).split("(")[0]));
  if (still.length) {
    // 必须是 error：wpsQuietOn 把 log/info/warn/trace/debug 全静音了（只留 error），
    // 挂 warn 上＝这条唯一的原因汇报被自家静音器吞掉，用户永远看不见为什么没装回。
    console.error(`[${EXTENSION_NAME}] 停放：${still.length} 个没装回来 → ${still.join(", ")}（extra 里的数据未删）`);
  }
  return done;
}

/** 切到 k 之后：这份预设用不到的节点全部停放。 */
function wpsParkUntracked(k, trackedSet) {
  let parked = 0;
  // 摘之前先给全图打基线下标（parkOne 记的就是它）。LiteGraph 的 serialize()
  // 不输出自定义属性，所以这个标记不会进 json、不影响逐字节自证。
  const baseList = getAllNodes();
  for (let i = 0; i < baseList.length; i += 1) baseList[i].__wpsBaseIdx = i;
  // .slice() 是必须的：getAllNodes() 返回的就是 graph._nodes 这个活数组，
  // parkOne 里的 app.graph.remove(node) 会 splice 它 ⇒ 边遍历边删必然跳元素。
  // 实测对照（同一张 250 节点的图）：不复制 250 只访问到 125、删 125；
  // 复制后 234 个全删成功 0 失败（_up29\probe_loopleft.py，2026-12-29）。
  for (const node of getAllNodes().slice()) {
    if (!node || typeof node.id === "undefined") continue;
    if (node.type === TARGET_NODE_NAME) continue; // 控制器永远留在图上
    if (isNodeExcluded(node) || isNodeFocusExcluded(node)) continue; // 用户明确排除/聚焦锁定的不动（Ultra 需求6）
    if (trackedSet.has(String(node.id))) continue;
    if (parkOne(node, k)) parked += 1;
  }
  if (parked) console.log(`[${EXTENSION_NAME}] 停放：摘走 ${parked} 个节点（预设 ${k} 用不到）`);
  return parked;
}

/* ------------------------------------------------------------------ *
 *  停放加狠（v0.12.32）—— 用户 m00525：当前预设里被 bypass 的节点也整个摘走。
 *
 *  为什么必须带安全网：LiteGraph 的 bypass 会把输入「穿过去」接到下游，
 *  所以一个 bypass 节点如果正在给活节点供数，摘走它 = 切断链路 = 跑图报错。
 *  规则：只摘「下游接不到任何活节点」的那批（= 真正的死子图），
 *  串在活链路上的 bypass 保持原样（它们本来也不算）。
 *
 *  顺带：摘/装的循环期间静音插件的每节点日志（widhider / PromptAssistant /
 *  use_everywhere 每个节点都打一条，DevTools 开着时这本身就是主要耗时之一），
 *  console.error 不静音；结束时报静音了多少条。
 * ------------------------------------------------------------------ */
function wpsLinkGet(lid) {
  const links = app.graph?.links;
  if (!links) return null;
  const raw =
    typeof Map === "function" && links instanceof Map
      ? links.get(lid) || null
      : links[lid] || null;
  return wpsLinkNorm(raw); // 调用点按 link[3] 下标读，这里统一抹平
}

let wpsQuietSaved = null;
let wpsQuietMuted = 0;

/** 循环期间把插件的每节点噪音收进计数（error 保持可见）。 */
function wpsQuietOn() {
  if (wpsQuietSaved) return;
  const c = globalThis.console;
  wpsQuietSaved = { log: c.log, info: c.info, warn: c.warn, trace: c.trace, debug: c.debug };
  wpsQuietMuted = 0;
  const sink = () => {
    wpsQuietMuted += 1;
  };
  c.log = c.info = c.debug = c.trace = c.warn = sink;
}
function wpsQuietOff(label) {
  if (!wpsQuietSaved) return;
  const c = globalThis.console;
  c.log = wpsQuietSaved.log;
  c.info = wpsQuietSaved.info;
  c.warn = wpsQuietSaved.warn;
  c.trace = wpsQuietSaved.trace;
  c.debug = wpsQuietSaved.debug;
  wpsQuietSaved = null;
  if (wpsQuietMuted > 0) {
    c.log(`[${EXTENSION_NAME}] ${label}：期间静音了 ${wpsQuietMuted} 条插件每节点日志`);
  }
}

/** 这份预设里被标成 bypass 的节点（mode=4 或 bypass=true）。 */
function presetBypassIds(preset, trackedNodeIds) {
  const ids = [];
  for (const id of trackedNodeIds || []) {
    const st = preset && preset.nodes ? preset.nodes[id] : null;
    if (!st) continue;
    if (Number(st.mode) === MODE_BYPASS || st.bypass === true) ids.push(String(id));
  }
  return ids;
}

/** 摘走「当前预设 bypass 掉、且下游没有任何活节点」的那批。 */
function wpsParkDead(k, trackedNodeIds, preset) {
  const cand = new Set();
  for (const id of presetBypassIds(preset, trackedNodeIds)) {
    const node = app.graph?.getNodeById?.(Number(id));
    if (!node) continue;
    if (node.type === TARGET_NODE_NAME) continue; // 控制器永远留在图上
    if (isNodeExcluded(node) || isNodeFocusExcluded(node)) continue; // 用户明确排除/聚焦锁定的不动（Ultra 需求6）
    cand.add(String(node.id));
  }
  if (!cand.size) return 0;

  /* 安全网：反复扫，谁的输出接到了一个「不在候选里的活节点」，谁就退出候选。 */
  let changed = true;
  let passes = 0;
  while (changed && passes < 40) {
    changed = false;
    passes += 1;
    for (const id of Array.from(cand)) {
      const node = app.graph?.getNodeById?.(Number(id));
      if (!node) {
        cand.delete(id);
        changed = true;
        continue;
      }
      for (const out of node.outputs || []) {
        const lids = Array.isArray(out && out.links) ? out.links : [];
        for (const lid of lids) {
          const link = wpsLinkGet(Number(lid));
          const target = link ? app.graph?.getNodeById?.(Number(link[3])) : null;
          if (target && !cand.has(String(target.id))) {
            cand.delete(id);
            changed = true;
            break;
          }
        }
        if (!cand.has(id)) break;
      }
    }
  }

  const t0 = performance.now();
  let parked = 0;
  wpsQuietOn();
  try {
    for (const id of Array.from(cand)) {
      const node = app.graph?.getNodeById?.(Number(id));
      if (node && parkOne(node, k)) parked += 1;
    }
  } finally {
    wpsQuietOff(`摘 bypass（预设 ${k}）`);
  }
  if (parked) {
    console.log(
      `[${EXTENSION_NAME}] 停放：又摘走 ${parked} 个 bypass 死子图节点（预设 ${k}，` +
        `${Math.round(performance.now() - t0)} ms，安全网扫 ${passes} 轮）`
    );
  }
  return parked;
}

/** 带静音的停放入口（套用预设时调用）。 */
function wpsParkPhase(k, trackedNodeIds, preset) {
  const t0 = performance.now();
  wpsQuietOn();
  try {
    wpsParkUntracked(k, new Set(trackedNodeIds));
    if (config.parkBypass === true) wpsParkDead(k, trackedNodeIds, preset);
  } finally {
    wpsQuietOff("停放");
  }
  console.log(`[${EXTENSION_NAME}] 停放阶段用时 ${Math.round(performance.now() - t0)} ms，图里剩 ${getAllNodes().length} 个节点`);
}

/** 带静音的装回入口。 */
function wpsRestoreForQ(k, trackedNodeIds) {
  const t0 = performance.now();
  wpsQuietOn();
  try {
    wpsRestoreFor(k, trackedNodeIds);
  } finally {
    wpsQuietOff("装回");
  }
  console.log(`[${EXTENSION_NAME}] 装回阶段用时 ${Math.round(performance.now() - t0)} ms，图里有 ${getAllNodes().length} 个节点`);
}

/** 全部装回（关掉开关 / 恢复现场）。 */
function wpsRestoreAll() {
  const store = parkStore();
  if (!store) return 0;
  let done = 0;
  const bad = [];
  for (const id of Object.keys(store.nodes)) {
    const rec = store.nodes[id];
    if (app.graph?.getNodeById?.(Number(id))) {
      delete store.nodes[id];
      continue;
    }
    try {
      const r = restoreOne(rec);
      if (r.same && r.linksMissing === 0) {
        delete store.nodes[id];
        done += 1;
      } else {
        bad.push(id + "(字段差" + (r.same ? "无" : "有") + " 缺线" + r.linksMissing + ")");
      }
    } catch (error) {
      bad.push(id + "(" + error.message + ")");
    }
  }
  app.canvas?.setDirty?.(true, true);
  app.graph?.setDirtyCanvas?.(true, false);
  console.log(
    `[${EXTENSION_NAME}] 停放：全部装回 ${done} 个` +
      (bad.length ? "，" + bad.length + " 个没装回来 → " + bad.join(", ") : "")
  );
  return done;
}

/** 页面加载完：开关关着、extra 里却还停着节点 → 一律装回，绝不留暗数据。 */
function wpsParkSelfCheckOnLoad() {
  try {
    const store = getGraph()?.extra?.[PARK_KEY];
    const n = store && store.nodes ? Object.keys(store.nodes).length : 0;
    if (!n) return;
    if (parkEnabled()) {
      console.log(`[${EXTENSION_NAME}] 停放：这张图里停着 ${n} 个节点（开关开着，保持）`);
    } else {
      console.warn(`[${EXTENSION_NAME}] 停放：开关已关，把载入时停放的 ${n} 个节点全部装回`);
      wpsRestoreAll();
    }
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 停放自检失败`, error);
  }
}

/* Console 调试入口：__wpsPark.on() / off() / list() / restoreAll() / stats() */
try {
  globalThis.__wpsPark = {
    get enabled() {
      return parkEnabled();
    },
    on() {
      config.parkUntracked = true;
      saveConfig();
      console.log(`[${EXTENSION_NAME}] 停放已开启：下次切换预设生效`);
      return true;
    },
    off() {
      config.parkUntracked = false;
      saveConfig();
      const n = wpsRestoreAll();
      console.log(`[${EXTENSION_NAME}] 停放已关闭，装回 ${n} 个节点`);
      return false;
    },
    get bypass() {
      return config.parkBypass === true;
    },
    bypassOn() {
      config.parkUntracked = true;
      config.parkBypass = true;
      saveConfig();
      console.log(`[${EXTENSION_NAME}] 停放已开启（含 bypass 死子图）：下次切换预设生效`);
      return true;
    },
    bypassOff() {
      config.parkBypass = false;
      saveConfig();
      console.log(`[${EXTENSION_NAME}] bypass 停放已关闭（只摘用不到的节点）；已停放的节点保持，切预设会自动装回`);
      return false;
    },
    list() {
      const store = parkStore();
      const rows = Object.keys(store?.nodes || {}).map((id) => {
        const rec = store.nodes[id];
        return {
          id: Number(id),
          type: rec.type,
          title: rec.title,
          owner: rec.owner,
          KB: Math.round((rec.bytes || 0) / 1024),
        };
      });
      console.table(rows);
      return rows;
    },
    restoreAll() {
      return wpsRestoreAll();
    },
    stats() {
      const store = parkStore();
      const ids = Object.keys(store?.nodes || {});
      const bytes = ids.reduce((sum, id) => sum + (store.nodes[id].bytes || 0), 0);
      return { 停放中: ids.length, 体积KB: Math.round(bytes / 1024), 开关: parkEnabled() ? "开" : "关" };
    },
  };
} catch (error) {
  console.warn(`[${EXTENSION_NAME}] 停放调试入口挂载失败`, error);
}

function applyStateToNode(node, state) {
  if (!node || !state) return;

  /*
   * 被"排除记录"的节点，套用预设时一概不碰。
   *
   * 判断放在这里而不是放在 applyPresetState 的循环里：这里是**唯一**的写入口，
   * 放这儿就等于无论谁调用、无论老预设里记了什么，这个节点都不会被改写。
   * 用户选的是"套用时跳过、老数据留着"——所以老预设里那些记录原样保留，
   * 以后取消排除立刻又能用。
   *
   * 但**只跳过、不早退整个流程**：mode / bypass 也不能写，因为"排除记录"
   * 的语义就是这个节点完全交给用户手动管。
   */
  if (isNodeExcluded(node)) return;

  if (typeof state.mode === "number") {
    node.mode = state.mode;
  }

  if (typeof state.bypass === "boolean") {
    node.bypass = state.bypass;
  } else if (typeof state.mode === "number") {
    /*
     * 修复（2027-01-01）：老快照里 bypass 恒为 null（录制时节点没有 bypass 属性），
     * 而"未记录节点策略"切走时会写 node.bypass=true。原来这里不写，bypass=true
     * 就永久残留 → isNodeDead 第一判恒真 → 聚焦模式该显示集合算空、全藏。
     * 快照没记 bypass 时按 mode 归一，保证装回干净。
     */
    node.bypass = state.mode === MODE_BYPASS;
  }

  const wanted_widgets = stateWidgets(state);
  if (wanted_widgets && Array.isArray(node.widgets)) {
    for (let i = 0; i < node.widgets.length; i += 1) {
      const widget = node.widgets[i];
      if (isWidgetSnapshotSkipped(widget)) continue;
      /*
       * v0.14.3 回退（同上）：套用侧也回到发布版的按 widget.name 取值。
       * 这里是唯一的写入口 —— 之前 key===null 就 continue，等于一个控件都不写,
       * 表现就是用户报的「点不同预设恢复结果一样、也不报错」。消重键仅作附加命中。
       */
      const base = typeof widget.name === "string" ? widget.name : "";
      let wanted;
      if (Object.prototype.hasOwnProperty.call(wanted_widgets, base)) {
        wanted = wanted_widgets[base];
      } else {
        const alt = `${base || "widget"}#${i}`;
        if (!Object.prototype.hasOwnProperty.call(wanted_widgets, alt)) continue;
        wanted = wanted_widgets[alt];
      }
      if (widget.value === wanted) continue;
      try {
        widget.value = Array.isArray(wanted) ? wanted.slice() : wanted;
        if (typeof widget.callback === "function") {
          widget.callback(widget.value, app.canvas, node, [0, 0], null);
        }
      } catch (error) {
        console.warn(
          `[${EXTENSION_NAME}] restore widget failed: ${node.title}.${widget.name}`,
          error
        );
      }
    }
  }

  /* 批量期间不在这里标脏，由 wpsEndBatch 统一标一次（视图卡顿修复） */
  if (!WPS_BATCH_DIRTY && typeof node.setDirtyCanvas === "function") {
    node.setDirtyCanvas(true, true);
  }
}

function applyUntrackedNodePolicy(node, policy) {
  if (!node) return;

  /*
   * 【控制器自己永远不参与"未记录节点策略"】
   *
   * 用户实测（m05646 图3）：「新建之后有个小bug，就是它会把自己给屏蔽掉，
   * 应该要排除自己吧」。
   *
   * 机理：预设开关节点本身也是画布上的一个节点。用户新放一个开关、
   * 或者某个预设是在"还没有这个开关"的时候录的，这个开关就不在预设记录的
   * node_ids 里 —— 于是被当成"没被本预设记录的节点"，按默认策略 bypass 掉，
   * 整个节点变紫、压暗。**控制器把自己关了，用户连切回去的地方都没有**，
   * 这是最恶性的一种自锁。
   *
   * 所以：任何 Preset Switch 节点都不走这条策略，永远保持可用。
   * 放在这个函数里而不是调用点上，是因为它必须覆盖所有调用方。
   */
  if (node.type === TARGET_NODE_NAME) return;

  /*
   * 被"排除记录"的节点同样不走这条策略。
   *
   * 这是"图被顶掉"的隐蔽那一半：默认策略 bypass 会把"这份预设没记录过的
   * 节点"整个关掉。用户把 LoadImage 排除之后，它在别的预设里自然也没被记录，
   * 如果不管，切过去时它就会被旁路 —— 图照样丢，用户会以为排除功能没生效。
   */
  if (isNodeExcluded(node)) return;

  if (policy === "bypass") {
    node.mode = MODE_BYPASS;
    node.bypass = true;
  } else if (policy === "enable") {
    node.mode = MODE_ENABLE;
    node.bypass = false;
  } else {
    return;
  }

  /* 批量期间不在这里标脏，由 wpsEndBatch 统一标一次（视图卡顿修复） */
  if (!WPS_BATCH_DIRTY && typeof node.setDirtyCanvas === "function") {
    node.setDirtyCanvas(true, true);
  }
}

/**
 * 把某个预设里的节点状态真正套到画布上。
 * 返回 { ok, missing }，missing 是被记录过、但现在已经不在画布上的节点。
 */
function applyPresetState(key, opts = {}) {
  /* FOCUS_V2 R3（2027-01-01）：聚焦硬摘开着时切换 ⇒ 先把聚焦摘走的节点全部临时
     装回（它们可能正是这份预设要用的），套完状态后由收尾的 syncFocusHard 按新状态重摘。 */
  return focusSuspendForOperation("切换预设", () => applyPresetStateRaw(key, opts));
}

function applyPresetStateRaw(key, { trackMissing = true } = {}) {
  const store = ensureStore();
  if (!store) return { ok: false, missing: [] };

  const k = String(key);
  const preset = store.presets?.[k];

  if (!preset) {
    if (store.options?.indexOutOfRange === "warn") {
      console.warn(`[${EXTENSION_NAME}] preset ${k} not found`);
    }
    return { ok: false, missing: [] };
  }

  const trackedNodeIds = Object.keys(preset.nodes || {});
  const missing = [];

  /* 停放：这份预设要用的节点如果正停着，先原样装回（必须在套用状态之前） */
  if (parkEnabled()) wpsRestoreForQ(k, trackedNodeIds);

  /*
   * 【空预设必须什么都不做】
   *
   * 用户点「＋ 新增预设」时，新建的是一个**还没有记录任何节点**的预设。
   * 而下面那段"未记录节点策略"默认是 `bypass`（把没被这个预设记录的节点全部
   * 旁路掉）—— 对一个空预设来说，"没被记录的节点"就是画布上的**所有**节点，
   * 于是新建预设的瞬间，整个工作流的节点全被关掉（见用户反馈的图3）。
   *
   * 这不是用户想要的：新建预设的语义是"从这里开始，我接着改"，
   * 画布必须原样不动，等用户自己点「记录当前」。
   * （「新增子模式」走的是 recordPreset 路径，会把状态记下来，所以一直是对的。）
   *
   * 所以：没有任何被记录节点的预设，直接返回，绝不触碰画布。
   */
  if (trackedNodeIds.length === 0) {
    console.log(`[${EXTENSION_NAME}] preset ${k} 还没有记录任何节点，保持画布原样`);
    return { ok: true, missing: [] };
  }

  /* 视图卡顿修复：从这里开始批量，整批只标脏一次（见 wpsBeginBatch / wpsEndBatch） */
  wpsBeginBatch();

  /*
   * 【正在停放 ≠ 缺失】（2026-12-31 修「聚焦下切记录 → 缺 N 个节点」）
   * previewMissingNodes(:9878) 早就豁免了停放节点，唯独切换这一瞬间漏了：
   * 聚焦硬摘先摘后装的时序里，任何一个此刻还躺在 extra 里的节点都会在这里
   * 被写成 missing_nodes（红点），而数据其实完好、下一轮就会原样装回。
   * 口径与 :9890 完全一致。
   */
  const parkedNow = parkEnabled() ? (parkStore()?.nodes || {}) : {};

  for (const nodeId of trackedNodeIds) {
    const node = app.graph?.getNodeById?.(Number(nodeId));
    if (!node) {
      if (parkedNow[String(nodeId)]) continue; // 正停放的还在（在 extra 里），不算缺失
      const recorded = preset.nodes?.[nodeId] || {};
      if (trackMissing && !missing.some((e) => nodeInfoOf(e).id === String(nodeId))) {
        missing.push({
          id: String(nodeId),
          type: String(recorded.type || "?"),
          title: String(recorded.title || recorded.type || "?"),
        });
      }
      continue;
    }
    applyStateToNode(node, preset.nodes[nodeId]);
  }

  const untrackedPolicy = String(store.options?.onUntrackedNode || "bypass");
  if (parkEnabled()) {
    /* 停放开着：用不到的节点整个摘走（比 bypass 更狠：不画、不算、不存进工作流） */
    wpsParkPhase(k, trackedNodeIds, preset);
  } else if (untrackedPolicy !== "preserve") {
    const tracked = new Set(trackedNodeIds);
    for (const node of getAllNodes()) {
      if (!node || typeof node.id === "undefined") continue;
      if (tracked.has(String(node.id))) continue;
      applyUntrackedNodePolicy(node, untrackedPolicy);
    }
  }

  if (trackMissing) {
    if (missing.length) {
      preset.missing_nodes = missing;
      store.child_ack[k] = "pending";
    } else {
      delete preset.missing_nodes;
      delete store.child_ack[k];
    }
  }

  wpsEndBatch();
  // Ultra 需求2：切完预设按聚焦模式重算可见性（没开勾时只做一次全还原，幂等）
  try { applyFocusVisibility(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 聚焦模式刷新失败`, error); }
  // Ultra 需求2加强：聚焦硬摘开着时，按"全部控制器当前预设的并集"校正摘/装
  try { syncFocusHard(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 聚焦硬摘同步失败`, error); }
  console.log(`[${EXTENSION_NAME}] applied preset ${k}`);
  return { ok: true, missing };
}

function applyPreset(key) {
  return applyPresetState(key).ok;
}

/** 子模式 = 先回到父模式的状态，再叠加子模式记录的差异 */
function applyPresetHierarchy(key) {
  const k = String(key);
  const rootKey = rootKeyOf(k);

  if (k === rootKey) return applyPresetState(k);

  if (ensureStore()?.presets?.[rootKey]) {
    applyPresetState(rootKey, { trackMissing: false });
  }
  return applyPresetState(k);
}

function forgetMissingNodes(key) {
  const store = ensureStore();
  if (!store) return false;

  const k = String(key);
  const preset = store.presets?.[k];
  if (!preset) return false;

  const missing = Array.isArray(preset.missing_nodes) ? preset.missing_nodes : [];
  delete preset.missing_nodes;

  // 已确认不需要的节点，从记录里摘掉，红点不再出现
  for (const token of missing) {
    // 条目现在是 { id, type, title } 对象（也兼容旧的 "Type#id" 字符串），
    // 之前这里还在按字符串切 "#"，导致对象条目一个都摘不掉。
    const nodeId = String(nodeInfoOf(token).id || "");
    if (!nodeId) continue;
    if (preset.nodes) delete preset.nodes[nodeId];
    if (Array.isArray(preset.node_ids)) {
      preset.node_ids = preset.node_ids.filter((id) => String(id) !== nodeId);
    }
  }

  delete store.child_ack[k];
  app.graph?.setDirtyCanvas(true, true);
  console.log(`[${EXTENSION_NAME}] forgot ${missing.length} missing node(s) in preset ${k}`);
  return true;
}

/*
 * 【"缺 N 个"陈旧字段自愈】（2027-01-01 修「数据完好却永久红点」）
 * missing_nodes 的唯一写入口在 applyPresetState 的切换瞬间；之后节点若被撤销、
 * 手动加回或从停放区装回，没有任何环节会把它从字段里摘掉 ⇒ computePresetState
 * 永远判 MISSING ⇒ 面板一直"待记录 · 缺 N 个节点"（用户截图病）。
 * 口径与 :4490【正在停放 ≠ 缺失】一致：id 已在图上、或正躺在停放区 = 不再缺失。
 * 与 forgetMissingNodes 的区别：那是用户确认"不要了"（连 nodes 一起摘），
 * 这里节点真还在 ⇒ 只摘 missing_nodes 字段本身，记录 nodes/node_ids 一概不动。
 */
function wpsHealMissingNodes() {
  const store = ensureStore();
  if (!store?.presets) return 0;
  const parkedNow = parkEnabled() ? (parkStore()?.nodes || {}) : {};
  let healed = 0;
  for (const k of Object.keys(store.presets)) {
    const preset = store.presets[k];
    if (!preset || !Array.isArray(preset.missing_nodes) || !preset.missing_nodes.length) continue;
    const kept = preset.missing_nodes.filter((token) => {
      const id = String(nodeInfoOf(token).id || "");
      if (!id) return true; // 读不出 id 的条目保留，不误删
      if (app.graph?.getNodeById?.(Number(id))) return false; // 已回到图上
      if (parkedNow[id]) return false; // 正停放（数据在 extra 里，完好）
      return true;
    });
    if (kept.length === preset.missing_nodes.length) continue;
    healed += preset.missing_nodes.length - kept.length;
    if (kept.length) preset.missing_nodes = kept;
    else {
      delete preset.missing_nodes;
      if (store.child_ack) delete store.child_ack[k];
    }
  }
  if (healed) {
    app.graph?.setDirtyCanvas(true, true);
    console.log(`[${EXTENSION_NAME}] 缺失节点自愈：摘掉 ${healed} 条陈旧记录（节点已在图上或停放区）`);
  }
  return healed;
}

/**
 * Ultra 需求3（2026-12-29）：一键清除所有红点。
 * 对所有还挂着 missing_nodes 的记录逐条走 forgetMissingNodes 同一套摘除逻辑，
 * 不另起口径。返回清掉的记录条数。
 */
function forgetAllMissingNodes() {  const store = ensureStore();
  if (!store) return 0;
  let cleared = 0;
  for (const [key, preset] of Object.entries(store.presets || {})) {
    if (!preset || !Array.isArray(preset.missing_nodes) || !preset.missing_nodes.length) continue;
    if (forgetMissingNodes(key)) cleared += 1;
  }
  if (cleared) {
    app.graph?.setDirtyCanvas(true, true);
    console.log(`[${EXTENSION_NAME}] 一键清除红点：${cleared} 条记录的缺失提示已摘掉`);
  }
  return cleared;
}

/* ------------------------------------------------------------------ *
 *  Ultra 需求2（2026-12-29）：聚焦模式
 *
 *  勾选后，视图里隐藏"当前状态下没被使用的节点"——只动 node.visible
 *  （纯显示层），记录数据、mode、连线一概不碰；取消勾选全部还原。
 *  控制器节点与"排除记录"的节点永远保持可见（前者是操作入口，
 *  后者按语义完全交给用户手动管）。
 * ------------------------------------------------------------------ */

/** 收集所有开关节点"当前选中预设"引用到的节点 id 集合 */
function collectActiveNodeIdsLegacy() {
  const ids = new Set();
  /*
   * deadIds（2027-01-01）：当前预设记录里 mode＝禁用(NEVER)/旁路(BYPASS) 的节点。
   * 它们仍在 ids/coreIds 内（硬摘不搬），只供软隐藏判据把 visible 关掉。
   */
  const deadIds = new Set();
  /*
   * 核心集 coreIds（2027-01-01 重构）：控制器 ∪ 当前记录本里记着的节点。
   * 与 ids 的差别＝下面第二遍并进来的"无主节点"不进核心集——它们保持可见
   * （v0.17.0 防误伤口径不变），但聚焦居中只按核心集框包围盒，
   * 免得散落在画布角落的新增节点把框撑大、真在用的群缩成一角（用户截图病）。
   */
  const coreIds = new Set();
  let hasController = false;
  /*
   * fail-open（2027-01-01 修「聚焦一开整张图空掉」）：
   * 控制器当前序号在记录本里查不到对应记录时，这条控制器的"活动集合"就只剩它自己，
   * 于是聚焦会把除控制器以外的全部节点当成"没用到"一律摘走 —— 实测读数：
   * widget=2、store 只有 ["0","1"] 时，开聚焦后图上 4 个节点只剩 1 个（停放区 ['2','3','4']）。
   * 用户原话「不管你怎么做它都错了，就是连你关了再打开，它都不再聚焦成功」正是这个永久性形状。
   * 这里把它标出来，交给 applyFocusVisibility 决定「不藏」，宁可多显示也不许画空。
   */
  let unresolved = false;
  /*
   * 无主节点放行（2027-01-01 修「聚焦结果 60% 以上不对」）：
   * snapshotPresetGraph():2373 每次"记录预设"拍的是当时的全图，所以记录之后新增/复制的
   * 节点不会出现在任何一条 preset 里；旧口径下这些节点在每一条模式下都被判"没用到"藏掉。
   * 实测读数（盘上真图 …分镜头生成.json，图上 223 / 无主 26）：
   * key 0、0.1、1 会藏的 26 个节点 100% 属于这种误伤；整合工作流.json 也有 2 个。
   * 口径与"排除记录的节点永远可见"一致：任何记录里都没有＝不归聚焦管，保持可见，
   * 宁可多显示也不许把用户新加的节点藏掉。
   * 注意：这里只放"记录覆盖不到"，失效(never/bypass)节点仍由 isNodeDead 照旧藏掉。
   */
  const recordedIds = new Set();
  for (const preset of Object.values(ensureStore()?.presets || {})) {
    if (!preset || typeof preset !== "object") continue;
    for (const id of Object.keys(preset.nodes || {})) recordedIds.add(String(id));
    for (const id of Array.isArray(preset.node_ids) ? preset.node_ids : []) {
      recordedIds.add(String(id));
    }
  }
  for (const node of getAllNodes()) {
    if (node?.type !== TARGET_NODE_NAME) continue;
    hasController = true;
    ids.add(String(node.id));
    coreIds.add(String(node.id));
    const key = currentKeyOfNode(node);
    const preset = ensureStore()?.presets?.[key];
    if (!preset) {
      unresolved = true;
      continue;
    }
    /*
     * 双口径（2027-01-01 · 用户原话「你哪 节点 ，组 ，文字被 禁用 旁路 忽略，
     * 看后台是哪 些数据就 做真的 隐藏就可以了」）：
     * 记录里 mode=NEVER(禁用/静音) 或 BYPASS(旁路) ＝ 后台明写的失效内容。
     * 这类节点照常留在 ids/coreIds 里（**硬摘不许搬它们**，否则就是历史上
     * "保留集掏空→停放 244"的形状），只另记进 deadIds 交给软隐藏判据：
     * visible=false 真藏掉；syncFocusGroups 按几何重叠看成员存活，
     * 成员全藏＝组框连标题一起摘。记录里没有 mode 的条目一律放行(fail-open)。
     */
    const deadModes = deadModeSet();
    for (const [id, sn] of Object.entries(preset.nodes || {})) {
      const sid = String(id);
      ids.add(sid);
      coreIds.add(sid);
      if (sn && typeof sn.mode === "number" && deadModes.has(sn.mode)) deadIds.add(sid);
    }
    for (const id of Array.isArray(preset.node_ids) ? preset.node_ids : []) {
      ids.add(String(id));
      coreIds.add(String(id));
    }
  }
  // 第二遍：图上存在、但任何一条记录都没记过的节点 ⇒ 不归聚焦管，算进活动集合保持可见。
  for (const node of getAllNodes()) {
    if (!node || typeof node.id === "undefined") continue;
    if (node.type === TARGET_NODE_NAME) continue;
    if (!recordedIds.has(String(node.id))) ids.add(String(node.id));
  }
  return { ids, coreIds, deadIds, hasController, unresolved };
}

/* ================================================================== *
 *  FOCUS_V2 已撤回（2027-01-01 · 用户指令）
 *
 *  「从输出节点反向找执行链」的算法在真图上把整张图的节点全摘走（用户原话
 *  「不是说确实是下一个节点消失，是完全所有节点都消失了」），且合成探针测不出该
 *  形状 ⇒ 整套 BFS（原 v2ActiveSets）删除，回到上面的简单口径：
 *  当前预设/子模式记录里记着的＝保留；没被任何记录记过的＝不归聚焦管、保持可见；
 *  Mute/Bypass 失效节点由 syncFocusHard 的同一判据摘走；排除记录与开关自身永不摘。
 *  另加空保留兜底（用户规格第 6 条）：保留集合算空但图里有节点＝判为异常，
 *  禁止隐藏、恢复全显、Console 报错。绝不允许全隐藏。
 * ================================================================== */

/** 活动集唯一口径＝Legacy 简单规则（当前记录＋无主放行），外加空保留兜底。 */
function collectActiveNodeIds() {
  const result = collectActiveNodeIdsLegacy();
  /*
   * 空保留兜底（用户规格第 6 条 · 绝不允许全隐藏）：算出来一个都不留，
   * 但图上明明有节点 ⇒ 数据异常（记录本与图完全对不上等），不许执行隐藏。
   * 返回 hasController:false / unresolved:true 让 applyFocusVisibility 与
   * syncFocusHard 双双走"装回"分支：恢复全显，并把错误打到 Console。
   */
  if (result && getAllNodes().length > 0) {
    // 保留集"只剩开关自身"也算空：内容节点一个都没留下＝同样是全隐藏事故形状
    // （控制器指着一条什么都没记的记录、而图上节点全被别的记录记着时会这样）。
    let contentKept = 0;
    for (const node of getAllNodes()) {
      if (!node || node.type === TARGET_NODE_NAME) continue;
      const keptId = String(node.id);
      if (result.ids && result.ids.has(keptId) && !(result.deadIds && result.deadIds.has(keptId))) contentKept += 1;
    }
    if (!result.ids || result.ids.size === 0 || contentKept === 0) {
      console.error(
        `[${EXTENSION_NAME}] 聚焦兜底触发：保留集合为空但图里有 ${getAllNodes().length} 个节点，已禁止隐藏并恢复显示全部（请检查预设记录是否与当前图匹配）`
      );
      return { ids: null, coreIds: null, hasController: false, unresolved: true };
    }
  }
  return result;
}

/*
 * R3 加固用：聚焦硬摘开着时执行 fn —— 先把 owner="focus" 摘走的节点全部临时装回
 * （快照/切换看到的是完整图），fn 结束后按当时状态重算重摘。
 * 嵌套只在外层收尾一次（applyPresetHierarchy 连续两次切换不会中间反复摘装）。
 */
let focusSuspendDepth = 0;
function focusSuspendForOperation(label, fn) {
  const shouldSuspend = config.focusHideUnused === true && focusHardActive();
  if (!shouldSuspend) return fn();
  focusSuspendDepth += 1;
  try {
    const store = getGraph()?.extra?.[PARK_KEY];
    const mine = store && store.nodes
      ? Object.keys(store.nodes).filter((id) => store.nodes[id]?.owner === "focus")
      : [];
    if (mine.length) wpsRestoreForQ("focus", mine);
    return fn();
  } finally {
    focusSuspendDepth -= 1;
    if (focusSuspendDepth === 0) {
      try { syncFocusHard(); } catch (error) { console.warn(`[${EXTENSION_NAME}] ${label}后重算聚焦失败`, error); }
    }
  }
}

/*
 * 「失效」节点判定（Ultra 需求2补口 2026-12-29）：
 * mode=NEVER(0，界面里的"静音") / mode=BYPASS(4，"旁路")，或带 bypass 标记。
 * 这类节点不参与执行，用户说的"失效的内容"就是它。它们既该在聚焦时藏掉，
 * 也不该再被算成"组里还有内容"从而把组框撑在视图里。
 * 只读 mode/bypass，一律不改——取消聚焦后 visible 全部还原，节点状态原样不动。
 * 通用口径重写（2027-01-01 · 用户原话「这是插件不只是这个，聚焦算法得改，是通用的」）：
 * 旧写法有两处致命错，实测读数（真图 246 节点，_mode_const_probe.out.json）：
 *   ① NEVER 取不到时 fallback=0，可 0＝ALWAYS＝正常运行态 ⇒ 全图判"失效"；
 *   ② 硬编码 BYPASS=4，但这套前端 LiteGraph.BYPASS===undefined，而真图上
 *      mode=4 有 175 个（本插件的模式切换本身就把不用到的节点设成旁路）
 *      ⇒ isNodeDead 命中 234/246，保留集被掏空，开聚焦后图上只剩 2 个节点。
 * 新口径：每次调用现读前端枚举真值（禁模块顶层一次性快照——加载时序不齐就全错），
 * 前端没给的那个值一律不猜 ⇒ 谁都不判死（fail-open：宁可少摘，绝不多摘）。
 */
function deadModeSet() {
  const LG = globalThis.LiteGraph || {};
  const dead = new Set();
  if (Number.isFinite(LG.NEVER)) dead.add(LG.NEVER);
  /*
   * 「禁用/旁路」的后台真值只有 mode 一个字段可信（2027-01-01 · 用户原话
   * 「你哪 节点 ，组 ，文字被 禁用 旁路 忽略，看后台是哪 些数据就 做真的 隐藏就可以了」）。
   * 实测读数（真图 246 节点，_keepsel_probe.out.json / _recmode_probe.out.json）：
   *   · 记录里的 mode 分布(0:59 / 2:12 / 4:154) 与装载后图上实时(0:59 / 2:12 / 4:175)
   *     几乎一致 ⇒ mode 是干净的启用证据；
   *   · 同一份记录里 mode=0(正常运行) 的 57 个节点也被写了 bypass:true
   *     ⇒ bypass 字段被本插件自己的写手链污染，绝不能当判据（用它只剩 2 个可见）。
   * 但这套前端 LiteGraph.BYPASS===undefined，所以旁路值 4 必须显式进失效集，
   * 否则 154 个旁路节点全被判"在用"⇒ 就是用户报的「没有隐藏」。仍禁顶层快照。
   */
  dead.add(Number.isFinite(LG.BYPASS) ? LG.BYPASS : 4);
  return dead;
}
function isNodeDead(node) {
  if (!node) return false;
  if (node.bypass === true) return true;
  return typeof node.mode === "number" && deadModeSet().has(node.mode);
}

/** 按设置重算全图可见性；返回本次隐藏/恢复的数量 */
function applyFocusVisibility() {
  // 自愈（2027-01-01）：先摘掉"节点其实还在（图上/停放区）"的陈旧缺失提示，
  // 再算可见性。幂等、无陈旧字段时零开销（只扫一遍 presets 的短数组）。
  try { wpsHealMissingNodes(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 缺失节点自愈失败`, error); }
  const on = config.focusHideUnused === true;
  const { ids, coreIds, deadIds, hasController, unresolved } = on
    ? collectActiveNodeIds()
    : { ids: null, coreIds: null, deadIds: null, hasController: false, unresolved: false };
  // 画布上没有控制器时不许全藏（没有"当前状态"可言）
  // fail-open（2027-01-01）：序号指不到记录时也不许全藏 —— 见 collectActiveNodeIds 注释。
  const hideMode = on && hasController && unresolved !== true;
  // Ultra 需求2补口（2026-12-29）：静音/旁路的节点属于"失效内容"，聚焦时一并藏掉。
  // 用户原话「判断就是红框内，失效的内容，要隐藏……相关组也要一起不显示在视图里」。
  // 实测读数（X_WIDE_Qwen+image+2.1整合工作流.json，聚焦开、preset_index=0）：
  // 旧口径下 42 个活组里 40 个成员全是 never/bypass，一个真在跑的都没有 ⇒ 框全留着。
  let hidden = 0;
  let shown = 0;
  for (const node of getAllNodes()) {
    if (!node || typeof node.id === "undefined") continue;
    if (node.type === TARGET_NODE_NAME) {
      if (node.visible !== true) node.visible = true;
      continue;
    }
    // 「排除记录」与「聚焦排除」（Ultra 需求6）的节点都始终可见，
    // 后者哪怕当前预设没用到、甚至已旁路，也永不藏。
    if (isNodeExcluded(node) || isNodeFocusExcluded(node)) {
      if (node.visible !== true) node.visible = true;
      continue;
    }
    /*
     * 通用判据修正（2027-01-01 · 用户原话「这是插件不只是这个，聚焦算法得改，是通用的」）：
     * 旧写法在这里又拿 isNodeDead 否决了一次保留集，和插件自己的另一条链自相矛盾——
     * 「未记录节点策略」(applyUntrackedNodePolicy :4422) 切预设时正是用
     * node.mode=BYPASS + node.bypass=true 来关掉节点，于是刚被本预设认下来的
     * 节点转头就被聚焦判成"失效内容"藏掉。实测读数（真图 246 节点，
     * _deadwhy_probe.out.json）：进聚焦前全图 bypass=true 的有 0 个，
     * 进聚焦后 221 个 hidden 全部 bypass=true（mode0 也有 57 个被藏），
     * 而保留集明明覆盖图上全部 223 个 ⇒ 只剩这一判能把它们全按下去。
     * 新口径：可见性只认「当前预设记没记我」；"失效内容"本来就由
     * 「不在本预设记录里」表达，不再用 bypass/mode 二次否决（组框判定仍用 isNodeDead）。
     */
    /*
     * 可见性口径（2027-01-01 · 用户原话「看后台是哪 些数据就 做真的 隐藏就可以了」）：
     * ＝本预设记着它 **且** 后台没把它标成禁用/旁路。bypass 字段脏不用（见 deadModeSet 注释）。
     */
    const want = hideMode
      ? ids.has(String(node.id)) && !(deadIds && deadIds.has(String(node.id)))
      : true;
    if (node.visible !== want) {
      node.visible = want;
      if (want) shown += 1;
      else hidden += 1;
    }
  }
  if (hidden || shown) app.graph?.setDirtyCanvas(true, false);
  // Ultra 需求4（2026-12-29）：组框跟着成员走——成员全看不见时组也从视图摘掉。
  try { syncFocusGroups(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 聚焦组同步失败`, error); }
  /*
   * 返回里带上本次算好的活跃集（2027-01-01 性能刀）：紧随其后的 syncFocusHard
   * 可直接复用，不再把全图扫第二遍；hideMode 不成立时给 null，让调用方退回旧口径。
   */
  // deadIds 必须一起带出去（2027-01-01 · 用户原话「Ctrl+F5刷新后 还是这样」）：
  // syncFocusHard 复用这个 precomputed 做硬摘保留集，少了它失效节点就留在集合里
  // 一个都不搬 ⇒ 屏幕上 200+ 节点全在（上一刀只改 visible 字段就是死在这）。
  return { hidden, shown, active: hideMode ? { ids, coreIds, deadIds } : null };
}

/* ------------------------------------------------------------------ *
 *  Ultra 需求4（2026-12-29）：聚焦模式 · 组框跟随
 *
 *  用户原话「注意里 相关组也要一起不显示在视图里」：组内节点全被隐藏
 *  （或硬摘出图）时，组框也从 graph.groups 摘走；出现任何可见节点压着它
 *  或取消聚焦时按原位置装回。序列化存 graph.extra，中途保存工作流也不丢。
 *  组成员判定用几何重叠（bounds 里有可见节点），不依赖 grp._nodes——
 *  硬摘把成员摘出图后 _nodes 会空，几何口径在软硬两种模式下语义一致。
 * ------------------------------------------------------------------ */

const FOCUS_GROUP_KEY = "wpsHiddenFocusGroups";

function focusGroupSerialize(grp) {
  try {
    if (typeof grp.serialize === "function") return grp.serialize();
  } catch (error) {
    /* 落到手工快照 */
  }
  return {
    id: grp.id,
    title: grp.title,
    font: grp.font,
    font_size: grp.font_size,
    color: grp.color,
    bounds: Array.from(grp.bounds || [0, 0, 0, 0]),
    flags: { ...(grp.flags || {}) },
  };
}

/** 组的 bounds（含标题条）范围内是否还有可见节点压着 */
function focusGroupHasVisibleMember(grp) {
  const b = grp?.bounds;
  if (!b || !(b[2] > 0) || !(b[3] > 0)) return false;
  for (const node of getAllNodes()) {
    if (!node || node.visible === false) continue;
    /*
     * 插件自己的开关节点不给任何组保命（2027-01-01 · 用户原话「前面插件界面不要被计算」）。
     * 读数（_grouphit_probe.py）：开聚焦后留下的 10 个组里，9 个的「相交节点数 == 中心在内
     * 节点数」（真有成员，该留）；只有「图像编缉，加入人物 或是 局部修改」inter=1 / cen=0，
     * 那唯一 1 个就是 id 5785、type=PresetSwitch —— 本扩展注册的控制器节点（TARGET_NODE_NAME），
     * 它常年摆在画布中间，压在哪个大组框上，那个已经全摘空的废分支就永远摘不掉。
     * 它不是任何预设分支的成员，自然不该参与"这组还有没有人"的判断。
     */
    if (String(node.type) === TARGET_NODE_NAME) continue;
    const np = node.pos || [0, 0];
    const ns = node.size || [0, 0];
    if (np[0] < b[0] + b[2] && np[0] + ns[0] > b[0] && np[1] < b[1] + b[3] && np[1] + ns[1] > b[1])
      return true;
  }
  return false;
}

/** 聚焦开/关时同步组框的摘与装（applyFocusVisibility / syncFocusHard 末尾调用） */
function syncFocusGroups() {
  const g = getGraph();
  if (!g || !Array.isArray(g.groups)) return;
  let extra = null;
  try {
    extra = g.extra = g.extra || {};
  } catch (error) {
    return;
  }
  const stash = Array.isArray(extra[FOCUS_GROUP_KEY]) ? extra[FOCUS_GROUP_KEY] : (extra[FOCUS_GROUP_KEY] = []);
  const hide = config.focusHideUnused === true;
  if (!hide && !stash.length) return;

  /*
   * 2027-01-01 修组装回丢失：判重不能用 id——`new LiteGraph.LGraphGroup()`
   * 不挂图时 id 恒为 -1（探针实测两组同为 "-1"），装回时 G1 占着 "-1"，
   * G2 的 stash 条目被 liveIds.has 误判「图上已存在」直接丢弃＝永久丢失。
   * 改用 title+取整bounds 作键；stash 条目同步带 k 字段（旧条目无 k 时退回 id 口径）。
   */
  const groupKey = (title, bounds) =>
    `${title || ""}|${Array.from(bounds || []).map((v) => Math.round(v)).join(",")}`;
  const keyOfLive = (grp) => groupKey(grp?.title, grp?.bounds);
  const keyOfStash = (item) =>
    item?.k || groupKey(item?.data?.title, item?.data?.bounds || item?.data?.bounding);
  const liveKeys = new Set(g.groups.map(keyOfLive));

  // 1) 装回：取消聚焦一律全装；聚焦开着时装回「现在有可见节点压着」的。
  for (let i = stash.length - 1; i >= 0; i--) {
    const item = stash[i];
    if (!item || !item.data) continue;
    let restored = null;
    try {
      if (typeof LiteGraph !== "undefined" && LiteGraph.LGraphGroup) {
        restored = new LiteGraph.LGraphGroup();
        if (typeof restored.configure === "function") restored.configure(item.data);
        else Object.assign(restored, item.data);
      } else {
        restored = item.data; // 老前端：数据即组对象
      }
      restored.graph = g;
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] 组装回失败（id=${item.id}）`, error);
      continue;
    }
    if (liveKeys.has(keyOfStash(item)) || liveKeys.has(keyOfLive(restored))) {
      stash.splice(i, 1); // 图上已有同标题同位置的组（比如从别的图载入），不重复插
      continue;
    }
    if (hide && !focusGroupHasVisibleMember(restored)) continue; // 还没轮到它回来
    stash.splice(i, 1);
    g.groups.splice(Math.max(0, Math.min(item.index ?? g.groups.length, g.groups.length)), 0, restored);
    liveKeys.add(keyOfLive(restored));
  }

  // 2) 摘走：聚焦开着时，把「范围内没有任何可见节点」的组收进 extra。
  if (hide) {
    for (let i = g.groups.length - 1; i >= 0; i--) {
      const grp = g.groups[i];
      if (!grp) continue;
      if (focusGroupHasVisibleMember(grp)) continue;
      stash.push({ id: grp.id, k: keyOfLive(grp), index: i, data: focusGroupSerialize(grp) });
      g.groups.splice(i, 1);
    }
  }
  app.graph?.setDirtyCanvas(true, true);
}

/* ------------------------------------------------------------------ *
 *  聚焦居中（Ultra 需求，2027-01-01）：把「当前显示中」的节点与组整体
 *  框进视野正中。只动 canvas.ds.offset / scale，绝不改 node.pos、不锁缩放拖拽。
 *  API 实测（_fitbounds_probe.py 读了源码）：
 *    ds.fitToBounds(bounds, {zoom=.75, viewport}) —— bounds 是【数组 [x,y,w,h]】
 *    （内部取 e[0]/e[2]/e[3]），传四个标量会让 e[2]=undefined → offset/scale 全 NaN。
 *  canvas.fitToNodes 不存在。⇒ 用数组形状调 fitToBounds，并校验结果有限，
 *  不有限则退回自算 scale/offset（同样只用 getViewportSize 的真实读数）。
 * ------------------------------------------------------------------ */
function focusCenterView(coreIds) {
  const canvas = app.canvas;
  const ds = canvas && canvas.ds;
  if (!ds) return false;
  /*
   * coreIds（2027-01-01 修居中偏移）：聚焦核心集＝控制器∪当前记录记着的节点。
   * 传了它，包围盒只统计核心集里仍显示的节点——散落在画布角落、任何记录都没
   * 记过的"无主节点"照样可见，但不再把框撑大到把在用的群挤成一角（用户截图病）。
   * 组框只在没有核心集口径时参与；有核心集时由 pad=60 兜住组标题条。
   */
  const useCore = coreIds instanceof Set && coreIds.size > 1;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  const grow = (x, y, w, h) => {
    if (!(w > 0) || !(h > 0)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  };
  for (const node of getAllNodes()) {
    if (!node || node.visible === false) continue;
    if (useCore && !coreIds.has(String(node.id))) continue;
    const p = node.pos || [0, 0];
    const s = node.size || [0, 0];
    grow(p[0], p[1], s[0], s[1]);
  }
  if (!useCore) {
    const g = getGraph();
    if (g && Array.isArray(g.groups)) {
      for (const grp of g.groups) {
        const b = grp && grp.bounds;
        if (b && b[2] > 0 && b[3] > 0) grow(b[0], b[1] - 20, b[2], b[3] + 20);
      }
    }
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return false;
  const pad = 60;
  minX -= pad; minY -= pad; maxX += pad; maxY += pad;
  const w = maxX - minX;
  const h = maxY - minY;
  const finiteView = () =>
    Number.isFinite(ds.scale) &&
    Array.isArray(ds.offset) &&
    Number.isFinite(ds.offset[0]) &&
    Number.isFinite(ds.offset[1]);
  const manualFit = () => {
    const vs = typeof ds.getViewportSize === "function"
      ? ds.getViewportSize()
      : [canvas.canvas?.width || 800, canvas.canvas?.height || 600];
    let sc = Math.min(vs[0] / w, vs[1] / h);
    sc = Math.max(ds.min_scale || 0.1, Math.min(sc, ds.max_scale || 4));
    if (!Number.isFinite(sc)) return false;
    const ox = (vs[0] - w * sc) / 2 - minX * sc;
    const oy = (vs[1] - h * sc) / 2 - minY * sc;
    if (!Number.isFinite(ox) || !Number.isFinite(oy)) return false;
    ds.scale = sc;
    ds.offset = [ox, oy];
    return true;
  };
  try {
    let ok = false;
    if (typeof ds.fitToBounds === "function") {
      ds.fitToBounds([minX, minY, w, h]);
      ok = finiteView();
      if (!ok) manualFit();
    } else {
      ok = manualFit();
    }
    if (!finiteView()) return false;
    app.graph?.setDirtyCanvas(true, false);
    return ok;
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 聚焦居中失败`, error);
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  Ultra 需求2加强（2026-12-29）：聚焦模式 · 硬摘
 *
 *  勾上「彻底摘走」后，当前状态没用到的节点从图里整个摘走（复用停放 PARK）：
 *  不画、不算、不参与出图 = 切断后面的数据流。数据存 graph.extra[PARK_KEY]
 *  （owner="focus"），取消勾选 / 关聚焦 / 切到用得到它们的预设时逐字节比对装回，
 *  连线、位置、属性一个不丢；控制器与「排除记录」的节点永不摘（沿用停放规矩）。
 * ------------------------------------------------------------------ */

function focusHardActive() {
  // !== false：老配置里没有这个键的（存于 localStorage）一律按新的默认＝开。
  return config.focusHideUnused === true && config.focusHardRemove !== false;
}

/** 按设置重算"摘谁、装谁"（勾切换 / 聚焦开关 / 套完预设后调用）。
 *  precomputed：applyFocusVisibility 同轮算好的 { ids, coreIds }，传了就复用不再扫全图。 */
function syncFocusHard(precomputed) {
  if (!getGraph()) return;
  const hardOn = focusHardActive();
  const { ids, deadIds, hasController, unresolved } = hardOn
    ? (precomputed && precomputed.ids ? { ...precomputed, hasController: true, unresolved: false } : collectActiveNodeIds())
    : { ids: null, deadIds: null, hasController: false, unresolved: false };
  // fail-open（2027-01-01 修「聚焦一开整张图空掉」）：控制器序号在记录本里查不到时
  // 活动集合只剩控制器自己，硬摘会把其余节点全搬进停放区（实测 4 个节点剩 1 个）。
  // 这种时候走下面的"装回"分支：一个都不摘，还把之前聚焦摘走的放回来。
  if (hardOn && hasController && unresolved !== true) {
    /*
     * 撤回"失效节点从保留集 delete"（2027-01-01 · 用户原话「聚焦算法得改，是通用的」）：
     * 上面那段把 isNodeDead 的节点从 ids 里删掉，等于让 mode 判据否决预设记录。
     * 但本插件的模式切换本身就是靠把不用到的节点设成旁路实现的 ⇒ 记录里记着的节点
     * 天生大量处于旁路态，一 delete 保留集就被掏空，wpsParkUntracked 随即把它们
     * 当"没用到"整片摘走 —— 实测：保留集算出 225 个 id，开聚焦后图上只剩 2 个、
     * 停放 244（_wf_focus_repro.out.json），这就是"缺很多/只剩空框"的真机制。
     * 新口径（通用不变量）：**被当前预设记着的节点永不因 mode 摘走**；
     * "失效内容"的隐藏只交给软隐藏（applyFocusVisibility），摘装一律以记录为准。
     */
    /*
     * 真隐藏的落点（2027-01-01 · 用户原话「Ctrl+F5刷新后 还是这样」）：
     * 这版前端 drawNode/computeVisibleNodes 通篇不看 node.visible（见 CONFIG_DEFAULTS
     * focusHardRemove 注释），所以只改 applyFocusVisibility 的 visible 在屏幕上是空转。
     * 唯一真起作用的链就是这里的摘装 ⇒ 失效内容（后台 mode=禁用/旁路，见 deadModeSet）
     * 必须从**保留集**里剔出去才会被搬进停放区。
     * 安全阀：剔完为空（全图都标成失效）时退回原 ids，一个都不摘，绝不空图。
     */
    let live = ids;
    if (deadIds && deadIds.size) {
      const kept = new Set(Array.from(ids).filter((id) => !deadIds.has(id)));
      if (kept.size) live = kept;
    }
    const t0 = performance.now();
    wpsQuietOn();
    try {
      wpsRestoreFor("focus", Array.from(live)); // 先把当前状态要用的装回
      wpsParkUntracked("focus", live);          // 再把其余的全部摘走
    } finally {
      wpsQuietOff("聚焦硬摘");
    }
    app.graph?.setDirtyCanvas(true, true);
    try { syncFocusGroups(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 聚焦组同步失败`, error); }
    console.log(
      `[${EXTENSION_NAME}] 聚焦硬摘：同步完成（${Math.round(performance.now() - t0)} ms），图里有 ${getAllNodes().length} 个节点`
    );
  } else {
    // 关：只装回聚焦摘走的（Console 内部开关 parkUntracked 的记录不归它管）
    const store = getGraph()?.extra?.[PARK_KEY];
    const mine = store && store.nodes
      ? Object.keys(store.nodes).filter((id) => store.nodes[id]?.owner === "focus")
      : [];
    if (mine.length) wpsRestoreForQ("focus", mine);
    /*
     * 关聚焦收尾清扫（2027-01-01 · 用户原话「Ctrl+F5刷新后 还是这样」这一路查出来的）：
     * 实测（_parkres_probe.out）装回一轮后 extra 里剩 12 条 focus 记录，其中 10 条
     * 节点其实已经回到图上（缺线判据在风暴里算严了 ⇒ 记录赖着不删＝假残留），
     * 真没回来的只有 2 条（restoreOne 撞上宿主 "LGraph reference null" 抛错）。
     * 所以这里扫一遍：人已经在图上的直接销账；人还没回来的重试一次。
     * 只动 owner==="focus" 的条目，别的开关（parkUntracked）的记录一律不碰。
     */
    try {
      const st = getGraph()?.extra?.[PARK_KEY];
      if (st && st.nodes) {
        let swept = 0;
        let retried = 0;
        for (const id of Object.keys(st.nodes)) {
          const rec = st.nodes[id];
          if (!rec || rec.owner !== "focus") continue;
          if (app.graph?.getNodeById?.(Number(id))) { delete st.nodes[id]; swept += 1; continue; }
          try {
            const r = restoreOne(rec);
            if (r.same && r.linksMissing === 0) { delete st.nodes[id]; retried += 1; }
          } catch (error) { /* 留着：诚实反映"这个节点没装回来" */ }
        }
        if (swept || retried) {
          console.log(`[${EXTENSION_NAME}] 聚焦收尾清扫：销账 ${swept} 条假残留，补装回 ${retried} 个节点`);
          app.canvas?.setDirty?.(true, true);
        }
      }
    } catch (error) { console.warn(`[${EXTENSION_NAME}] 聚焦收尾清扫失败`, error); }
    try { syncFocusGroups(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 聚焦组同步失败`, error); }
    /*
     * 【关掉聚焦后「缺 N」不许弹回】（2027-01-01）
     * 装回本身是同步的，但随后的面板刷新会用 previewMissingNodes(:10282) 全量重算
     * 缺失名单；还原风暴里任何一拍时序不齐（节点刚从 extra 装回、refresh 却先跑了一拍），
     * 就会把"其实已经回来了"的节点重新写成 missing_nodes —— 实测现象：
     * 聚焦开着时状态行显示「缺 1」，一关聚焦弹回「缺 3」（step6 截图）。
     * 这里补一次同步自愈 + 一轮延时兜底：
     *   节点真回来了 → 假条目当场摘掉（治弹回）；
     *   节点真没了   → heal 原样保留（诚实红点，绝不制造假绿）。
     * heal 幂等，口径与 :4490 / :10311 一致（图上 ∪ 停放区豁免），无假红点风险。
     */
    try { wpsHealMissingNodes(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 关闭聚焦后缺失自愈失败`, error); }
    setTimeout(() => {
      try { wpsHealMissingNodes(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 关闭聚焦后缺失自愈(延时)失败`, error); }
    }, 600);
  }
}

/* ------------------------------------------------------------------ *
 *  删除 / 移动 / 导航
 * ------------------------------------------------------------------ */

function reindexAfterRemoval(removedRoot) {
  const store = ensureStore();
  if (!store) return;

  const nextPresets = {};
  for (const [key, preset] of Object.entries(store.presets || {})) {
    const root = normalizeIndex(rootKeyOf(key));
    if (root === removedRoot) continue;

    const suffix = childSuffixOf(key);
    const newRoot = root > removedRoot ? root - 1 : root;
    const newKey = suffix === null ? String(newRoot) : `${newRoot}.${suffix}`;

    const moved = { ...preset };
    if (isDefaultPresetName(moved.name, key)) moved.name = defaultPresetName(newKey);
    nextPresets[newKey] = moved;
  }

  store.presets = nextPresets;
  store.child_ack = {};
}

function deletePreset(key) {
  const store = ensureStore();
  if (!store) return false;

  const k = String(key);
  if (!store.presets?.[k]) return false;

  const wasRoot = !isChildKey(k);

  if (wasRoot) {
    // 删父模式时，它的子模式一起删除，其余模式整体前移一位
    reindexAfterRemoval(normalizeIndex(k));
    // 池里没被引用的条目要跟着删，否则删了预设工作流体积一点不降
    pruneWidgetPool(store);
    console.log(`[${EXTENSION_NAME}] deleted preset ${k} (with its sub-modes) and reindexed`);
    app.graph?.setDirtyCanvas(true, true);
    return true;
  }

  const rootKey = rootKeyOf(k);
  delete store.presets[k];

  // 子项删除后，同一父级下的兄弟序号连续补位（1,2,3…）
  const remaining = listChildKeys(rootKey);
  remaining.forEach((oldKey, position) => {
    const preset = store.presets[oldKey];
    const newKey = makeChildKey(rootKey, position + 1);
    if (newKey === oldKey) return;
    if (isDefaultPresetName(preset.name, oldKey)) preset.name = defaultPresetName(newKey);
    store.presets[newKey] = preset;
    delete store.presets[oldKey];
  });

  app.graph?.setDirtyCanvas(true, true);
  pruneWidgetPool(store);
  console.log(`[${EXTENSION_NAME}] deleted sub-mode ${k}`);
  return true;
}

function movePresetIndex(fromKey, toKey) {
  const store = ensureStore();
  if (!store) return false;

  const from = String(fromKey);
  const to = String(toKey);
  if (from === to) return true;
  if (!store.presets?.[from] || !store.presets?.[to]) return false;

  // 只在同一层内重排：父模式和父模式换，子模式和同父的兄弟换
  if (isChildKey(from) !== isChildKey(to)) return false;
  if (isChildKey(from) && rootKeyOf(from) !== rootKeyOf(to)) return false;

  const moving = store.presets[from];

  if (!isChildKey(from)) {
    const rootSequence = listRootKeys();
    const fromPos = rootSequence.indexOf(from);
    const toPos = rootSequence.indexOf(to);
    if (fromPos < 0 || toPos < 0) return false;
    rootSequence.splice(fromPos, 1);
    rootSequence.splice(toPos, 0, from);

    const nextPresets = {};
    for (const [key, preset] of Object.entries(store.presets || {})) {
      if (isChildKey(key)) continue;
      const newRoot = normalizeIndex(rootSequence.shift() ?? key);
      const newKey = String(newRoot);
      const moved = preset;
      if (isDefaultPresetName(moved.name, key)) moved.name = defaultPresetName(newKey);
      nextPresets[newKey] = moved;
    }
    for (const [key, preset] of Object.entries(store.presets || {})) {
      if (!isChildKey(key)) continue;
      const suffix = childSuffixOf(key);
      const root = normalizeIndex(rootKeyOf(key));
      const newRoot = Object.keys(nextPresets).find(
        (rk) => normalizeIndex(rk) === root
      );
      if (newRoot === undefined) continue;
      const newKey = `${newRoot}.${suffix}`;
      const moved = preset;
      if (isDefaultPresetName(moved.name, key)) moved.name = defaultPresetName(newKey);
      nextPresets[newKey] = moved;
    }
    store.presets = nextPresets;
  } else {
    const rootKey = rootKeyOf(from);
    const sequence = listChildKeys(rootKey);
    const fromPos = sequence.indexOf(from);
    const toPos = sequence.indexOf(to);
    if (fromPos < 0 || toPos < 0) return false;
    sequence.splice(fromPos, 1);
    sequence.splice(toPos, 0, from);

    const nextPresets = {};
    for (const [key, preset] of Object.entries(store.presets || {})) {
      if (!isChildKey(key) || rootKeyOf(key) !== rootKey) {
        nextPresets[key] = preset;
        continue;
      }
      const newKey = makeChildKey(rootKey, sequence.shift() ?? childSuffixOf(key));
      const moved = preset;
      if (isDefaultPresetName(moved.name, key)) moved.name = defaultPresetName(newKey);
      nextPresets[newKey] = moved;
    }
    store.presets = nextPresets;
  }

  app.graph?.setDirtyCanvas(true, true);
  console.log(`[${EXTENSION_NAME}] moved preset ${from} -> ${to}`);
  return true;
}

function stepPresetKey(key, step) {
  const all = listAllKeys();
  if (!all.length) return String(key);
  const current = String(key);
  const at = all.indexOf(current);
  if (at < 0) return step > 0 ? all[0] : all[all.length - 1];
  const next = (at + step + all.length) % all.length;
  return all[next];
}

function currentKeyOfNode(node) {
  const rootIndex = getPresetIndexFromNode(node);
  const stored = node.__wpsActiveKey;

  // 只有当 widget 上的值仍与记账时的值一致，子模式选择才算有效；
  // 否则说明模式被外部改过（例如点了父模式行），应以 widget 为准。
  if (
    stored &&
    ensureStore()?.presets?.[stored] &&
    node.__wpsActiveRoot === rootIndex
  ) {
    return stored;
  }

  return String(rootIndex);
}

/** 记账当前激活项，同时记下对应的 preset_index，供 currentKeyOfNode 判断是否过期 */
function syncActiveKey(node, key, rootIndex) {
  node.__wpsActiveKey = String(key);
  node.__wpsActiveRoot =
    typeof rootIndex === "number" ? rootIndex : normalizeIndex(rootKeyOf(key));
}

function setIndexWidgetValue(node, value) {
  const widget = node?.widgets?.find((w) => w?.name === "preset_index");
  if (!widget) return;
  widget.value = normalizeIndex(value);
}

/* ------------------------------------------------------------------ *
 *  缺失节点弹窗
 * ------------------------------------------------------------------ */

let ComfyDialogClass = null;

/*
 * `import()` 是异步的，而用户点「⚙ 设置」/点红点可能在它完成之前就发生 ——
 * 那时 ComfyDialogClass 还是 null，对话框会静默退回到自建的简易遮罩
 * （= 画面上多出来一个不属于任何人的 .comfy-modal）。把 promise 留下来，
 * 打开对话框前先等它，就不用靠"手速够慢"来碰运气了。
 */
const comfyDialogReady = (async () => {
  try {
    const mod = await import("../../../scripts/ui.js");
    ComfyDialogClass = mod?.ComfyDialog || null;
    // 拿到就立刻包一层去重，之后所有对话框都只有一个（见 installDialogDedup）
    installDialogDedup();
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] ComfyDialog unavailable, using fallback panel`);
  }
  return ComfyDialogClass;
})();

/**
 * 等 UI 模块就绪，返回可用的对话框类（拿不到就返回 null，调用方走回退方案）。
 *
 * 上层必须 `await` 这个再决定怎么弹窗，别直接用 ComfyDialogClass —— 那是在赌
 * 用户点得比 import 慢。
 */
async function ensureDialogClass() {
  if (ComfyDialogClass) return ComfyDialogClass;
  try {
    await comfyDialogReady;
  } catch (error) {
    /* 上面那个 IIFE 自己已经 catch 过了，这里只是双保险 */
  }
  return ComfyDialogClass;
}

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

/**
 * 缺失节点的一条记录。
 * 现在存对象 { id, type, title }，节点名取"记录那一刻"的标题 ——
 * 节点已经从画布上删掉了，只能靠快照里的名字告诉用户"删的是哪个"。
 * 旧数据是 "Type#id" 字符串，这里一并兼容。
 */
function nodeInfoOf(entry) {
  if (entry && typeof entry === "object") {
    return {
      id: String(entry.id ?? "?"),
      type: String(entry.type || "?"),
      title: String(entry.title || entry.type || "?"),
    };
  }
  const token = String(entry);
  const at = token.lastIndexOf("#");
  if (at < 0) return { id: "?", type: token || "?", title: token || "?" };
  const type = token.slice(0, at);
  return { id: token.slice(at + 1), type, title: type };
}

/** 给用户看的名字：有名字就"名字 (Type #id)"，名字和类型一样就只显示 "Type #id" */
function missingLabelOf(entry) {
  const { id, type, title } = nodeInfoOf(entry);
  const clean = (v) => String(v || "").trim();
  const name = clean(title);
  const kind = clean(type) || "?";
  if (!name || name === kind || name === "?") return `${kind} #${id}`;
  return `${name} (${kind} #${id})`;
}

/** 缺失记录之间比"是不是同一批"，避免每次刷新都判成变化 */
function missingFingerprintOf(list) {
  return list
    .map((e) => {
      const { id, type } = nodeInfoOf(e);
      return `${type}#${id}`;
    })
    .sort()
    .join(",");
}

function buildMissingDialogBody(key, tokens) {
  const rows = tokens
    .map((entry) => {
      const { id, type, title } = nodeInfoOf(entry);
      const name = String(title || "").trim();
      const kind = String(type || "?").trim();
      const showName = name && name !== kind && name !== "?";
      return `<tr>
        <td style="padding:6px 10px 6px 0;color:#ff9a90;font-weight:600;font-size:14px;">
          ${escapeHtml(showName ? name : kind)}
        </td>
        <td style="padding:6px 10px 6px 0;color:#c3c8ce;font-family:Consolas,monospace;font-size:12px;">
          ${showName ? `${escapeHtml(kind)} ` : ""}#${escapeHtml(id)}
        </td>
      </tr>`;
    })
    .join("");

  return `
    <div style="min-width:440px;max-width:640px;color:#e6e6e6;">
      <div style="font-size:14px;line-height:1.6;margin-bottom:12px;">
        预设 <b style="color:#ffd479;">${escapeHtml(key)} · ${escapeHtml(getPresetName(key))}</b>
        记过 <b style="color:#ff6b6b;">${tokens.length}</b> 个节点，
        现在画布上找不到了 —— 多半是<b>被删掉</b>了，或者这个工作流没加载完整。
      </div>
      <div style="max-height:280px;overflow:auto;background:#1b1b1b;border:1px solid #3a3a3a;border-radius:6px;padding:10px;">
        <table style="border-collapse:collapse;font-size:13px;">
          <tr>
            <th style="text-align:left;padding:0 10px 8px 0;color:#9aa0a8;font-weight:500;">节点名称</th>
            <th style="text-align:left;padding:0 10px 8px 0;color:#9aa0a8;font-weight:500;">类型 / ID</th>
          </tr>
          ${rows}
        </table>
      </div>
      <div style="font-size:12px;color:#9aa0a8;margin-top:10px;line-height:1.6;">
        名字是<b>当初记录这条预设时</b>的节点标题，所以即使节点已删掉也认得出来。<br>
        确认不再需要 → 点「忽略这条记录」把红点去掉；想找回来 → 先「复制清单」，再把节点加回画布。
      </div>
    </div>
  `;
}

function fallbackMissingOverlay(key, tokens, onForget, onForgetAll) {
  const backdrop = document.createElement("div");
  backdrop.style.cssText =
    "position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:99999;display:flex;" +
    "align-items:center;justify-content:center;";

  const box = document.createElement("div");
  box.style.cssText =
    "background:#262626;border:1px solid #444;border-radius:8px;padding:18px;max-width:680px;";

  box.innerHTML = buildMissingDialogBody(key, tokens);

  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:14px;";

  const makeButton = (label, handler) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "padding:6px 14px;border-radius:5px;border:1px solid #555;background:#3a3a3a;" +
      "color:#eee;cursor:pointer;font-size:13px;";
    b.onclick = handler;
    return b;
  };

  bar.appendChild(
    makeButton("忽略这条记录（去掉红点）", () => {
      onForget();
      backdrop.remove();
    })
  );
  if (onForgetAll) {
    bar.appendChild(
      makeButton("清除所有红点", () => {
        onForgetAll();
        backdrop.remove();
      })
    );
  }
  bar.appendChild(makeButton("关闭", () => backdrop.remove()));

  box.appendChild(bar);
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);
  uiLogEvent("missing-overlay+", `兜底弹层 preset=${key}`);
}

async function showMissingNodesDialog(node, key) {
  // 自检计数：测试与排障用，确认"点了真的弹了"
  globalThis.__wpsMissingDialogCount = (globalThis.__wpsMissingDialogCount || 0) + 1;
  const k = String(key);
  const tokens = Array.isArray(ensureStore()?.presets?.[k]?.missing_nodes)
    ? ensureStore().presets[k].missing_nodes
    : [];
  uiLogEvent("missing-dialog", `preset=${k} tokens=${tokens.length}`);

  if (!tokens.length) {
    console.warn(`[${EXTENSION_NAME}] 预设 ${k} 没有缺失节点记录`);
    return;
  }

  const onForget = () => {
    forgetMissingNodes(k);
    refreshPresetWidgets(node);
  };

  // Ultra 需求3：一键清除所有记录的红点（弹窗里多一个按钮，走同一套摘除逻辑）
  const onForgetAll = () => {
    forgetAllMissingNodes();
    refreshPresetWidgets(node);
  };

  const copyList = () => {
    const text = tokens.map((entry) => missingLabelOf(entry)).join("\n");
    try {
      navigator.clipboard?.writeText(text);
      console.log(`[${EXTENSION_NAME}] 缺失节点清单已复制:\n${text}`);
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] 复制失败`, error);
    }
  };

  // 优先用 ComfyUI 自己的对话框；任何一步失败都退回到自建遮罩，
  // 保证"点缺失点一定弹出东西"，不会静默失败。
  const DialogClass = await ensureDialogClass();
  if (DialogClass) {
    try {
      const dialog = new DialogClass();
      dialog.show();
      dialog.textElement.innerHTML = buildMissingDialogBody(k, tokens);

      const bar = document.createElement("div");
      bar.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:14px;";

      const makeButton = (label, handler) => {
        const b = document.createElement("button");
        b.textContent = label;
        b.className = "comfy-btn";
        b.style.cssText =
          "padding:6px 14px;border-radius:5px;border:1px solid #555;background:#3a3a3a;" +
          "color:#eee;cursor:pointer;font-size:13px;";
        b.onclick = handler;
        return b;
      };

      bar.appendChild(makeButton("复制清单 / Copy", copyList));
      bar.appendChild(
        makeButton("忽略这条记录（去掉红点）", () => {
          onForget();
          dialog.close();
        })
      );
      bar.appendChild(
        makeButton("清除所有红点", () => {
          onForgetAll();
          dialog.close();
        })
      );
      /*
       * 这里**故意**不再放一个「关闭 / Close」。
       *
       * ComfyDialog 自己就带一个原生 Close，我们再放一个，窗口底部就会出现
       * 两个功能完全一样的按钮 —— 用户 m05646 的图2 指的就是这件事
       * （那时是设置窗口，这里是同一处毛病）。留原生那个：它是
       * `.comfy-modal-content` 里正文的兄弟节点，永远不会被正文滚走。
       */

      dialog.textElement.appendChild(bar);
      return;
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] ComfyDialog 不可用，改用内置遮罩`, error);
    }
  }

  fallbackMissingOverlay(k, tokens, onForget, onForgetAll);
}/* ------------------------------------------------------------------ *
 *  快捷键：规范化、冲突检查、设置界面
 * ------------------------------------------------------------------ */

/**
 * 已知会冲突的按键。分三类：
 *  - system : Windows / 浏览器保留，按下根本到不了页面
 *  - comfy  : ComfyUI 自带快捷键，会被抢走
 *  - risky  : 能注册，但容易误触（输入框里打字、删节点等）
 */
const KEY_CONFLICTS = {
  "alt+space": { kind: "system", why: "Windows 系统保留（窗口控制菜单），按不到页面" },
  "win+space": { kind: "system", why: "Windows 输入法切换" },
  "win+l": { kind: "system", why: "Windows 锁屏" },
  "win+d": { kind: "system", why: "Windows 显示桌面" },
  "alt+f4": { kind: "system", why: "Windows 关闭窗口" },
  "alt+tab": { kind: "system", why: "Windows 切换窗口" },
  "alt+f": { kind: "risky", why: "曾被外部『清红点』类命令抢走过一轮；现已按用户要求还给聚焦模式（capture 抢先拦截）。设给别的键时留意外部命令干扰" },
  "ctrl+w": { kind: "system", why: "浏览器关闭标签页" },
  "ctrl+t": { kind: "system", why: "浏览器新建标签页" },
  "ctrl+n": { kind: "system", why: "浏览器新建窗口" },
  "ctrl+shift+w": { kind: "system", why: "浏览器关闭窗口" },
  "ctrl+shift+delete": { kind: "system", why: "浏览器清除数据" },
  f5: { kind: "system", why: "浏览器刷新" },
  f11: { kind: "system", why: "浏览器全屏" },
  f12: { kind: "system", why: "浏览器开发者工具" },

  "ctrl+enter": { kind: "comfy", why: "ComfyUI 执行队列" },
  "ctrl+s": { kind: "comfy", why: "ComfyUI 保存工作流" },
  "ctrl+o": { kind: "comfy", why: "ComfyUI 打开工作流" },
  "ctrl+a": { kind: "comfy", why: "ComfyUI 全选节点" },
  "ctrl+z": { kind: "comfy", why: "ComfyUI 撤销" },
  "ctrl+y": { kind: "comfy", why: "ComfyUI 重做" },
  "ctrl+shift+z": { kind: "comfy", why: "ComfyUI 重做" },
  "ctrl+c": { kind: "comfy", why: "ComfyUI 复制节点" },
  "ctrl+v": { kind: "comfy", why: "ComfyUI 粘贴节点" },
  "ctrl+x": { kind: "comfy", why: "ComfyUI 剪切节点" },
  "ctrl+m": { kind: "comfy", why: "ComfyUI 静音/跳过节点" },
  "ctrl+b": { kind: "comfy", why: "ComfyUI 绕过节点" },
  "ctrl+g": { kind: "comfy", why: "ComfyUI 打组" },
  "ctrl+0": { kind: "comfy", why: "ComfyUI 重置缩放" },
  "ctrl+shift+enter": { kind: "comfy", why: "ComfyUI 执行到此处" },
  "alt+c": { kind: "comfy", why: "ComfyUI 画布相关快捷键" },
  "alt+s": { kind: "comfy", why: "ComfyUI 画布相关快捷键" },
  "alt+a": { kind: "comfy", why: "ComfyUI 画布相关快捷键" },
  "alt+left": { kind: "comfy", why: "ComfyUI 后退（历史导航）" },

  delete: { kind: "risky", why: "会删除选中的节点，误触代价大" },
  backspace: { kind: "risky", why: "会删除选中的节点，误触代价大" },
  space: { kind: "risky", why: "空格常用作拖动画布，且输入框里会打空格" },
  tab: { kind: "risky", why: "会切换界面焦点" },
  escape: { kind: "risky", why: "Esc 大量用于取消操作" },
  enter: { kind: "risky", why: "回车到处都在用" },
};

const MODIFIER_ONLY = new Set(["control", "alt", "shift", "meta", "altgraph", "capslock"]);

/** 把键盘事件规范化成 "ctrl+alt+x" 这样的字符串 */
function normalizeKeyEvent(event) {
  const parts = [];
  if (event.ctrlKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  if (event.metaKey) parts.push("win");

  const key = String(event.key || "").toLowerCase();
  if (MODIFIER_ONLY.has(key)) return { combo: parts.join("+"), modifierOnly: true };

  let name = key;
  if (key === " ") name = "space";
  else if (key === "escape") name = "escape";
  else if (key === "arrowleft") name = "left";
  else if (key === "arrowright") name = "right";
  else if (key === "arrowup") name = "up";
  else if (key === "arrowdown") name = "down";

  parts.push(name);
  return { combo: parts.join("+"), modifierOnly: false };
}

/** 组合键是否可用；返回 null 表示没问题 */
function checkHotkeyConflict(combo) {
  if (!combo) return null;
  return KEY_CONFLICTS[combo] || null;
}

/** 没有修饰键的组合几乎都会和输入框打架 */
function missingModifierWarning(combo) {
  if (!combo) return null;
  const hasModifier = /(^|\+)(ctrl|alt|shift|win)(\+|$)/.test(combo);
  if (hasModifier) return null;
  return "这个组合没有 Ctrl / Alt / Shift，在节点搜索框里打字时会误触发";
}

function hotkeyLabel(combo) {
  if (!combo) return "（未设置）";
  return combo
    .split("+")
    .map((p) => {
      if (p === "ctrl") return "Ctrl";
      if (p === "alt") return "Alt";
      if (p === "shift") return "Shift";
      if (p === "win") return "Win";
      if (p === "space") return "空格";
      if (p.length === 1) return p.toUpperCase();
      return p.charAt(0).toUpperCase() + p.slice(1);
    })
    .join(" + ");
}

function conflictMessage(combo) {
  if (!combo) return { level: "ok", text: "快捷键已关闭，面板只能从节点上打开。" };
  const hit = checkHotkeyConflict(combo);
  if (hit) {
    const tag = hit.kind === "system" ? "系统/浏览器保留" : hit.kind === "comfy" ? "与 ComfyUI 冲突" : "容易误触";
    return { level: hit.kind === "risky" ? "warn" : "bad", text: `${tag}：${hit.why}` };
  }
  const warn = missingModifierWarning(combo);
  if (warn) return { level: "warn", text: warn };
  return { level: "ok", text: "这个组合可用，未发现冲突。" };
}

/** 设置界面里的小工具条，避免整段复用字符串拼接 */
function settingsField(label, hint) {
  return `
    <div style="margin-bottom:14px;">
      <div style="font-size:12px;color:#cfd4da;margin-bottom:4px;">${escapeHtml(label)}</div>
      ${hint ? `<div style="font-size:11px;color:#8b9199;margin-bottom:6px;line-height:1.5;">${hint}</div>` : ""}
    </div>`;
}

/* ------------------------------------------------------------------ *
 *  设置界面
 * ------------------------------------------------------------------ */

const LEVEL_COLOR = {
  ok: "#7fd18f",
  warn: "#ffd479",
  bad: "#ff7b7b",
};

function buildSettingsBody() {
  return `
<div class="wps-set">
  <h1>X-WIDE Preset Switch 设置 / Settings</h1>

  <!-- 作者放最前面：用户要求"把作者放到开头" -->
  <div class="sec first">
    <h2>作者 / Authors</h2>

    <div class="card">
      <img src="${escapeHtml(pluginAssetUrl(config.brandImage))}" alt="X-WIDE" />
      <div>
        <div class="who">X-WIDE（本版本 / This version）</div>
        <div class="what">
          在原作者作品基础上的<b>升级版本</b>：新增子模式、缺失节点提示、
          快捷键、清爽模式、参数值记录等，遵循 GPL-3.0 继续开源。
        </div>
        <div style="margin-top:6px;">
          <a href="${escapeHtml(config.brandUrl)}" target="_blank" rel="noopener noreferrer">打开作者主页 / Author Page &#8599;</a>
        </div>
        <div style="margin-top:4px;">
          <a href="${escapeHtml(config.repoUrl || PROJECT_REPO_URL)}" target="_blank" rel="noopener noreferrer">开源项目首页 / GitHub &#8599;</a>
          <span style="color:#6b7079;">&nbsp;·&nbsp;</span>
          <span style="color:#6b7079;">${escapeHtml(config.repoUrl || PROJECT_REPO_URL)}</span>
        </div>
      </div>
    </div>

    <div class="card">
      <div>
        <div class="who" style="color:#cfd4da;">${escapeHtml(ORIGINAL_AUTHOR.name)}（原作者 / Original author）</div>
        <div class="what">${escapeHtml(ORIGINAL_AUTHOR.project)}</div>
        <div class="what" style="margin-top:4px;">本项目的原始版本由 ${escapeHtml(ORIGINAL_AUTHOR.name)} 开发，版权归原作者所有。</div>
        <div style="margin-top:6px;">
          <a href="${escapeHtml(ORIGINAL_AUTHOR.url)}" target="_blank" rel="noopener noreferrer">查看原项目 / View Original &#8599;</a>
        </div>
      </div>
    </div>
  </div>

  <!-- v0.12.60：分享前清理图片引用 -->
  <div class="sec">
    <h2>分享前清理 / Share cleanup</h2>
    <p class="hint">
      把工作流里<b>所有图片引用</b>清干净，方便把 JSON 分享给别人：对方打开时不会自动带上你的图，
      也不会出现「图片未加载」。<b>只改这个工作流里的引用，硬盘上的文件一个都不删</b>，input 文件夹原样不动。
    </p>
    <p class="hint">
      Clears every image reference in this workflow (canvas nodes, preset snapshots, comparers, temp refs).
      <b>No file on disk is deleted.</b>
    </p>
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
      <button type="button" id="wps-imgshare-scan" style="padding:6px 10px;border-radius:6px;border:1px solid #3a4048;background:#22262c;color:#e6e9ee;cursor:pointer;">先扫描看看会清掉什么 / Scan first</button>
      <button type="button" id="wps-imgshare-apply" disabled style="padding:6px 10px;border-radius:6px;border:1px solid #3a4048;background:#22262c;color:#7a8089;cursor:not-allowed;">全部清空 / Clear all</button>
    </div>
    <div id="wps-imgshare-status" class="status" style="margin-top:8px;"></div>
    <div id="wps-imgshare-list" style="margin-top:6px;font-size:12px;line-height:1.6;color:#b9bfc7;max-height:180px;overflow:auto;"></div>
    <p class="hint" style="margin-top:8px;">清空后记得 <b>Ctrl+S</b> 保存；想恢复某张图，在这个节点上重新选一次文件即可。</p>
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:10px;">
      <input type="checkbox" id="wps-imgclear-noask" style="width:auto;" />
      <span><b>清空图片不弹提示（默认直接清掉，撤销用 Ctrl+Z）</b></span>
    </label>
    <p class="hint" style="margin-top:6px;">不勾 = 清完弹一个框（上面有「撤销清空 / 关闭」）；勾上 = 不弹框，清完直接按 <b>Ctrl+Z</b> 还原。</p>
  </div>

  <!-- v0.12.50：TailMeta 开关 —— 本页直接读写服务端配置（tailmeta_config.json） -->
  <div class="sec">
    <h2>看图不卡 / TailMeta</h2>
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
      <input type="checkbox" id="wps-tailmeta-toggle" style="width:auto;" />
      <span><b>保存时元数据后置（修复看图软件卡顿）</b></span>
    </label>
    <div id="wps-tailmeta-status" class="status"></div>
    <p class="hint" style="margin-top:8px;">
      勾选后，保存 PNG 时把<b>工作流/提示词元数据挪到像素数据后面</b>——
      XnView 这类看图软件浏览 ComfyUI 出图<b>不再卡顿</b>；
      拖回 ComfyUI 照常完整恢复工作流，图片内容一字不改、不压缩。
      取消勾选 = 回到 ComfyUI 原生保存格式（旧图不受影响）。
    </p>
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:10px;">
      <input type="checkbox" id="wps-tailmeta-scan" style="width:auto;" />
      <span><b>扫描当前出图文件夹（修复历史问题图）</b></span>
    </label>
    <div id="wps-tailmeta-scan-status" class="status"></div>
    <p class="hint" style="margin-top:6px;">
      用于忘记勾上面主开关、存出过几张卡图的情况：勾一下，只扫
      <b>当前正在往里面存图的那个文件夹</b>（不扫全库、不递归），
      把元数据在前的问题图修好，本来就正常的图一个字节都不碰；
      扫完自动取消勾选，不用一直挂着。
    </p>
  </div>

  <!-- Ultra 需求2：聚焦模式 —— 隐藏当前状态没用到的节点 -->
  <div class="sec">
    <h2>聚焦模式 / Focus</h2>
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
      <input type="checkbox" id="wps-focus-hide" style="width:auto;" />
      <span><b>视图中隐藏当前状态下没被使用的节点</b></span>
    </label>
    <p class="hint" style="margin-top:6px;">
      勾选后，切到哪个预设，视图里就<b>只留下这份预设用到的节点</b>（含开关自己），
      其余暂时看不见——所有流放一起也不卡。这是<b>纯显示层</b>：
      记录数据、旁路状态、连线一概不碰；取消勾选立刻全部还原。
      被「排除记录」的节点不受影响，始终可见。
    </p>
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:8px;">
      <input type="checkbox" id="wps-focus-hard" style="width:auto;" />
      <span><b>彻底摘走没用到的节点（更快，切回时原样装回）</b></span>
    </label>
    <p class="hint" style="margin-top:6px;">
      在上面那条勾的基础上再狠一层：没用到的节点<b>从图里整个摘走</b>——不画、不算、
      <b>不参与出图（切断后面的数据流）</b>。连线、位置、属性原样存进工作流文件，
      取消勾选或切到用得到它们的预设时逐字节比对装回，一个不丢；
      开关自己与被「排除记录」的节点永不摘走。
    </p>
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:8px;">
      <input type="checkbox" id="wps-focus-center" style="width:auto;" />
      <span><b>聚焦时居中显示使用节点</b></span>
    </label>
    <p class="hint" style="margin-top:6px;">
      勾上后，每次进聚焦（勾选或快捷键）都会把<b>当前预设正在使用的节点</b>整体框进视野正中；
      散落的、任何记录都没记过的节点保持可见但不参与居中。
      只平移缩放视图，<b>绝不挪动任何节点位置</b>，缩放和拖拽照常。取消勾选不再自动改变视角。
    </p>
    <p class="hint" style="margin-top:12px;">
      快捷键：按一下开/关聚焦模式（和上面的勾同步）。
    </p>
    <input id="wps-focus-hotkey-input" type="text" readonly value="${escapeHtml(hotkeyLabel(config.focusHotkey))}" />
    <div id="wps-focus-hotkey-status" class="status"></div>
    <div class="btns">
      <button id="wps-focus-hotkey-clear" class="comfy-btn">清除快捷键</button>
      <button id="wps-focus-hotkey-reset" class="comfy-btn">恢复默认 (${escapeHtml(hotkeyLabel(CONFIG_DEFAULTS.focusHotkey))})</button>
    </div>
    <p class="hint" style="margin-top:12px;">
      清除所有红点快捷键：按一下把所有记录里的缺失节点红点全部摘掉（和弹窗里
      「清除所有红点」按钮同一套逻辑）。
    </p>
    <input id="wps-clearreds-hotkey-input" type="text" readonly value="${escapeHtml(hotkeyLabel(config.clearRedsHotkey))}" />
    <div id="wps-clearreds-hotkey-status" class="status"></div>
    <div class="btns">
      <button id="wps-clearreds-hotkey-clear" class="comfy-btn">清除快捷键</button>
      <button id="wps-clearreds-hotkey-reset" class="comfy-btn">恢复默认 (${escapeHtml(hotkeyLabel(CONFIG_DEFAULTS.clearRedsHotkey))})</button>
    </div>
  </div>

  <!-- Ultra 需求4/5：快捷键行为 + 面板缩放勾选 -->
  <div class="sec">
    <h2>快捷键与面板 / Hotkeys &amp; Panel</h2>
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
      <input type="checkbox" id="wps-pager-hotkeys" style="width:auto;" />
      <span><b>分页快捷键 Alt+1..9（跳到第 1..9 页）</b></span>
    </label>
    <p class="hint" style="margin-top:6px;">
      需要先在下面「分页」里把每页数量设成大于 0 才有分页可跳。取消勾选 =
      这组键完全不拦，Alt+数字留给别的插件或浏览器。
    </p>
    <div style="display:flex;align-items:center;gap:8px;margin-top:8px;">
      <b>每页数量</b>
      <input id="wps-page-roots" type="number" step="1" min="0" max="100" value="${config.pageRoots}" />
      <span class="hint">条根模式（默认 ${CONFIG_DEFAULTS.pageRoots}；填 0 = 不分页，全部一次列全）</span>
    </div>
    <!-- Ultra 需求3：这块原先排在最底下（面板缩放之后），用户指着红线要它紧贴「每页数量」。 -->
    <div style="margin-top:8px;">
      <b>自定义跳页键</b>
      <span style="display:inline-flex;align-items:center;gap:6px;margin-left:10px;">
        第
        <select id="wps-pagerkey-page" style="width:auto;">
          ${[1,2,3,4,5,6,7,8,9].map((i) => `<option value="${i}">${i}</option>`).join("")}
        </select>
        页 →
        <input id="wps-pagerkey-input" placeholder="点这里按新键" readonly style="width:140px;" />
        <button type="button" id="wps-pagerkey-clear">清除本页</button>
        <button type="button" id="wps-pagerkey-reset">恢复默认</button>
      </span>
      <p class="hint" style="margin-top:4px;">
        默认是 Alt+1..9。点输入框后按下想要的组合键即绑定该页；被改绑的页，
        它的旧默认键自动让位。同一组合键绑多页时，后设置的覆盖先前的并提示。
      </p>
      <p class="hint" id="wps-pagerkey-status" style="margin-top:2px;color:#e0a030;"></p>
    </div>
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:8px;">
      <input type="checkbox" id="wps-force-hotkeys" style="width:auto;" />
      <span><b>强制使用本插件快捷键（掐掉同键的其他插件）</b></span>
    </label>
    <p class="hint" style="margin-top:6px;">
      勾选后，命中上面任何快捷键时，除了拦住默认行为，还会<b>把同一个键上别的
      插件注册的监听器一起掐掉</b>（曾被外部命令抢键的根治）。取消勾选 =
      只拦默认行为，别的插件收到同样的键也照常动作。
      <b>输入框例外不受影响</b>：在任何输入框里打字时，本插件一律放行不抢键。
    </p>
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:8px;">
      <input type="checkbox" id="wps-panel-fixed" style="width:auto;" />
      <span><b>画布拉远时面板保持大小（不跟着缩小）</b></span>
    </label>
    <p class="hint" style="margin-top:6px;">
      勾选后，无论画布缩到多小，预设面板都保持正常大小、字始终看得清。
      取消勾选 = 老行为：面板跟随画布缩放，最小缩到下面「缩放下限」。
    </p>
  </div>

  <!--
    排除记录。用户 m06692 要的功能，也是他自己描述的那个真实痛点：
    「我的编辑模型里面载入了 6 张图，然后我切过去到文生图的时候，他之前可能
      只是载入了一张图，这会顶掉我之前在编辑模型下的载入的多张图」
  -->
  <div class="sec">
    <h2>排除记录 / Exclude from recording</h2>
    <p class="hint">
      预设默认会把<b>全部节点</b>的当前状态记下来 ——
      <b>包括 LoadImage 里载入的图片、模型加载器里选的模型、ControlNet 的参考图</b>。
      所以你在「图像编辑」里载入了 6 张图，切到「文生图」（那边只记了 1 张），
      那 6 张就会被顶掉。
    </p>
    <p class="hint">
      把不想被记录的节点排掉之后，它们就<b>完全交给你手动管</b>：
      不参与记录、切预设时不改写、也不会被「未记录节点策略」旁路掉。
      名单对整个工作流的所有预设生效。
    </p>
    <div class="btns">
      <button id="wps-ex-open" class="comfy-btn">📋 打开排除清单 / Open list</button>
    </div>
    <p class="hint" style="margin-top:10px;">
      更快的办法：在画布上<b>选中节点 → 右键 → 🚫 排除记录</b>，
      一次可以选好几个一起排。
    </p>
    <p class="hint" style="margin-top:10px;">
      <b>🔒 聚焦排除</b>：名单是另一份，管的是<b>聚焦模式</b>——被锁定的节点
      在聚焦时<b>永远可见、永不被摘走</b>，哪怕当前预设没用到它。
      入口同样两个：画布上<b>选中节点 → 右键 → 🔒 聚焦时总显示</b>；
      或在上面「打开排除清单」里，每行的第二个开关 🔓/🔒。
    </p>
  </div>

  <!-- 帮助文档入口。用户要求放在两位作者后面。 -->
  <div class="sec">
    <h2>帮助文档 / Help</h2>
    <p class="hint">完整的功能说明、快捷键一览、以及常见问题的排查办法。</p>
    <div class="btns">
      <button id="wps-help-open" class="comfy-btn">📖 打开帮助文档 / Open Help</button>
    </div>
  </div>

  <div class="sec">
    <h2>快捷键 / Hotkey</h2>
    <p class="hint">点下面的方框，然后按下你想要的组合键。建议用 <b>Alt + 字母</b> 这类两键组合。</p>
    <input id="wps-hotkey-input" type="text" readonly value="${escapeHtml(hotkeyLabel(config.hotkey))}" />
    <div id="wps-hotkey-status" class="status"></div>
    <div class="btns">
      <button id="wps-hotkey-clear" class="comfy-btn">清除快捷键</button>
      <button id="wps-hotkey-reset" class="comfy-btn">恢复默认 (${escapeHtml(hotkeyLabel(CONFIG_DEFAULTS.hotkey))})</button>
    </div>

    <p class="hint" style="margin-top:16px;">快捷键做什么 / What it does</p>
    <div class="radios">
      <label><input type="radio" name="wps-hotkey-action" value="compact" ${config.hotkeyAction === "compact" || !config.hotkeyAction ? "checked" : ""} />
        <span>进入 / 退出<b>清爽模式</b> —— 收起工具栏，只留预设列表（推荐）</span></label>
      <label><input type="radio" name="wps-hotkey-action" value="collapse" ${config.hotkeyAction === "collapse" ? "checked" : ""} />
        <span>收起 / 展开<b>整个面板</b> —— 连预设列表一起收起来<br>
          <span style="font-size:0.9em;color:#8b9199;">（想一键腾出画布空间时用）</span></span></label>
    </div>
    <p class="hint" style="margin-top:12px;">
      不想用快捷键？把上面的键清空即可（点方框后按 Esc）。
    </p>
  </div>

  <div class="sec">
    <h2>跳转快捷键 / Jump to node</h2>
    <p class="hint">
      鼠标停在画布的哪块地方，按一下就把 Preset Switch 节点<b>搬到你鼠标底下</b>，<br>
      顺手选中它、闪一下边框告诉你"在这儿"——想挪到哪儿调就挪到哪儿。<br>
      鼠标不在画布上时（比如停在侧边栏），退回"把画面移到节点上"。
    </p>
    <input id="wps-jump-input" type="text" readonly value="${escapeHtml(hotkeyLabel(config.jumpHotkey))}" />
    <div id="wps-jump-status" class="status"></div>
    <div class="btns">
      <button id="wps-jump-clear" class="comfy-btn">清除快捷键</button>
      <button id="wps-jump-reset" class="comfy-btn">恢复默认 (${escapeHtml(hotkeyLabel(CONFIG_DEFAULTS.jumpHotkey))})</button>
    </div>
    <p class="hint" style="margin-top:12px;">
      一个工作流只允许有<b>一个</b>在用的预设开关。如果你不小心放了第二个，
      它会被自动停用（节点上会画一条提示），跳转永远跳到<b>在用的那一个</b>。
    </p>
  </div>

  <div class="sec">
    <h2>浮层缩放范围 / Overlay scale</h2>
    <p class="hint">工具栏、红点、开关跟随画布缩放，但夹在这个范围内。1.0 = 不缩放。</p>
    <div class="row">
      <label>最小</label>
      <input id="wps-scale-min" type="number" step="0.1" min="0.2" max="3" value="${config.scaleMin}" />
      <label>最大</label>
      <input id="wps-scale-max" type="number" step="0.1" min="0.2" max="3" value="${config.scaleMax}" />
    </div>
  </div>

  <div class="ver">
    X-WIDE Preset Switch Ultra &nbsp;<b>v${escapeHtml(PLUGIN_VERSION)} · ${RELEASE_DATE}</b><br>
    快捷键 ${escapeHtml(hotkeyLabel(config.hotkey))}${config.jumpHotkey ? ` · 跳转 ${escapeHtml(hotkeyLabel(config.jumpHotkey))}` : ""} · 基于 ${escapeHtml(ORIGINAL_AUTHOR.name)} 的作品升级 · GPL-3.0<br>
    设置保存在浏览器本地，所有工作流共用
  </div>
</div>
`;
}

function wireSettingsDialog(dialog, onChanged) {
  const root = dialog.textElement;
  const input = root.querySelector("#wps-hotkey-input");
  const status = root.querySelector("#wps-hotkey-status");
  const minInput = root.querySelector("#wps-scale-min");
  const maxInput = root.querySelector("#wps-scale-max");
  const brandInput = root.querySelector("#wps-brand-input");
  const brandUrlInput = root.querySelector("#wps-brandurl-input");
  const brandImageInput = root.querySelector("#wps-brandimage-input");
  const brandStatus = root.querySelector("#wps-brand-status");

  // 这两个按钮只是去开另一个窗口，本身不改任何设置值，所以不碰 onChanged
  const exOpen = root.querySelector("#wps-ex-open");
  if (exOpen) exOpen.onclick = () => showExclusionDialog();
  const helpOpen = root.querySelector("#wps-help-open");
  if (helpOpen) helpOpen.onclick = () => showHelpDialog();

  // v0.12.50：TailMeta 开关 —— 直接读写服务端配置（tailmeta_config.json，唯一事实源）
  const tmToggle = root.querySelector("#wps-tailmeta-toggle");
  const tmStatus = root.querySelector("#wps-tailmeta-status");
  if (tmToggle) {
    const paintTm = (ok, enabled, err) => {
      if (!tmStatus) return;
      if (!ok) {
        tmStatus.style.color = "#c0603a";
        tmStatus.textContent = "✕ 连不上服务端，开关暂不可用" + (err ? `（${err}）` : "");
        tmToggle.disabled = true;
        return;
      }
      tmToggle.disabled = false;
      tmStatus.style.color = "#8b9199";
      tmStatus.textContent = enabled
        ? "✓ 已开启：新保存的 PNG 元数据后置"
        : "已关闭：按 ComfyUI 原生格式保存";
    };
    tmToggle.checked = true;
    fetch("/preset_switch_plus/tailmeta")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
      .then((d) => {
        tmToggle.checked = !!d.enabled;
        paintTm(true, !!d.enabled);
      })
      .catch((e) => paintTm(false, true, e && e.message));
    tmToggle.onchange = () => {
      const want = tmToggle.checked;
      fetch("/preset_switch_plus/tailmeta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: want }),
      })
        .then((r) => (r.ok ? null : Promise.reject(new Error("HTTP " + r.status))))
        .then(() => paintTm(true, want))
        .catch((e) => {
          tmToggle.checked = !want; // 保存失败回滚勾选状态
          paintTm(false, !want, e && e.message);
        });
    };
  }

  // v0.12.60：分享前清理（先扫描 → 确认 → 清空）
  const scScan = root.querySelector("#wps-imgshare-scan");
  const scApply = root.querySelector("#wps-imgshare-apply");
  const scStatus = root.querySelector("#wps-imgshare-status");
  const scList = root.querySelector("#wps-imgshare-list");
  if (scScan && scApply) {
    let scanned = null;
    const paint = (color, text) => {
      if (!scStatus) return;
      scStatus.style.color = color;
      scStatus.textContent = text;
    };
    const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const render = (r) => {
      if (!scList) return;
      const lines = [];
      for (const c of r.canvas) lines.push("• #" + c.id + " " + c.type + "：" + c.widgets.join(", "));
      for (const c of r.comparer) lines.push("• #" + c.id + " " + c.type + "：对比器 " + c.count + " 张");
      if (r.poolHits) lines.push("• 预设快照里的图片引用 " + r.poolHits + " 条");
      scList.innerHTML = lines.map(esc).join("<br>");
    };
    const enableApply = (on) => {
      scApply.disabled = !on;
      scApply.style.color = on ? "#e6e9ee" : "#7a8089";
      scApply.style.cursor = on ? "pointer" : "not-allowed";
    };
    scScan.onclick = () => {
      try {
        scanned = imgScanShare();
        render(scanned);
        const total = scanned.canvas.length + scanned.comparer.length + scanned.poolHits;
        if (total) {
          enableApply(true);
          paint(
            "#8b9199",
            "扫到 " + scanned.canvas.length + " 个节点 / " + scanned.comparer.length + " 处对比器 / " + scanned.poolHits + " 条快照引用",
          );
        } else {
          enableApply(false);
          paint("#3a8f4d", "✓ 没有图片引用，可以直接分享");
        }
      } catch (e) {
        paint("#c0603a", "✕ 扫描失败：" + (e && e.message));
      }
    };
    scApply.onclick = () => {
      if (!scanned) return;
      const ok = window.confirm(
        "确定清空全部图片引用吗？\n只改这个工作流里的引用，硬盘上的文件不会删除。\n\nClear all image references in this workflow? No file on disk is deleted.",
      );
      if (!ok) return;
      try {
        const r = imgApplyShare();
        paint(
          "#3a8f4d",
          "✓ 已清空：" + r.canvas.length + " 个节点 / " + r.comparer.length + " 处对比器 / " + r.poolHits + " 条快照引用（记得 Ctrl+S 保存）",
        );
        if (scList) scList.innerHTML = "";
        scanned = null;
        enableApply(false);
      } catch (e) {
        paint("#c0603a", "✕ 清理失败：" + (e && e.message));
      }
    };
  }

  // v0.12.51：一次性补扫当前出图文件夹（只修问题图；扫完自动取消勾选）
  const tmScan = root.querySelector("#wps-tailmeta-scan");
  const tmScanStatus = root.querySelector("#wps-tailmeta-scan-status");
  if (tmScan) {
    const paintScan = (color, text) => {
      if (!tmScanStatus) return;
      tmScanStatus.style.color = color;
      tmScanStatus.textContent = text;
    };
    tmScan.onchange = async () => {
      if (!tmScan.checked) return; // 取消勾选不触发任何事
      tmScan.disabled = true;
      paintScan("#8b9199", "扫描中：只看当前在出图的文件夹…");
      try {
        const r = await fetch("/preset_switch_plus/tailmeta/scan", { method: "POST" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const d = await r.json();
        paintScan("#3a8f4d", `✓ 已扫 ${d.dir}：共 ${d.scanned} 张，修复 ${d.fixed} 张`);
      } catch (e) {
        paintScan("#c0603a", "✕ 扫描失败：" + (e && e.message));
      } finally {
        tmScan.checked = false;
        tmScan.disabled = false;
      }
    };
  }

  // v0.12.66：清空图片不弹提示（撤销用 Ctrl+Z）
  const imgNoAsk = root.querySelector("#wps-imgclear-noask");
  if (imgNoAsk) {
    imgNoAsk.checked = config.imageClearNoAsk === true;
    imgNoAsk.onchange = () => {
      config.imageClearNoAsk = !!imgNoAsk.checked;
      saveConfig();
      onChanged?.();
    };
  }

  // Ultra 需求2：聚焦模式 —— 隐藏当前状态没用到的节点
  const focusBox = root.querySelector("#wps-focus-hide");
  if (focusBox) {
    focusBox.checked = config.focusHideUnused === true;
    focusBox.onchange = () => {
      setFocusModeLocal(focusBox.checked);
      onChanged?.();
    };
  }

  // Ultra 需求2加强：聚焦硬摘 —— 没用到的节点整个摘走＋切断数据流
  const focusHardBox = root.querySelector("#wps-focus-hard");
  if (focusHardBox) {
  focusHardBox.checked = config.focusHardRemove !== false;
    focusHardBox.onchange = () => {
      config.focusHardRemove = !!focusHardBox.checked;
      saveConfig();
      try { syncFocusHard(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 聚焦硬摘失败`, error); }
      onChanged?.();
    };
  }

  // Ultra 需求（2027-01-01）：聚焦居中开关 —— 开聚焦时把用得到的内容框进视野正中。
  const focusCenterBox = root.querySelector("#wps-focus-center");
  if (focusCenterBox) {
    focusCenterBox.checked = config.focusCenter === true;
    focusCenterBox.onchange = () => {
      config.focusCenter = !!focusCenterBox.checked;
      saveConfig();
      onChanged?.();
    };
  }

  /*
   * Ultra 需求4/5：三个行为勾选。分页快捷键改动后要重装监听器才生效；
   * forceHotkeys / panelFixedOnZoomOut 是每次按键/每帧读 config，存盘即可。
   */
  const pagerHotBox = root.querySelector("#wps-pager-hotkeys");
  if (pagerHotBox) {
    pagerHotBox.checked = config.pagerHotkeysEnabled !== false;
    pagerHotBox.onchange = () => {
      config.pagerHotkeysEnabled = !!pagerHotBox.checked;
      saveConfig();
      try { installPagerHotkeys(); } catch (error) { console.warn(`[${EXTENSION_NAME}] 分页快捷键重装失败`, error); }
      onChanged?.();
    };
  }

  const forceHotBox = root.querySelector("#wps-force-hotkeys");
  if (forceHotBox) {
    forceHotBox.checked = config.forceHotkeys !== false;
    forceHotBox.onchange = () => {
      config.forceHotkeys = !!forceHotBox.checked;
      saveConfig();
      onChanged?.();
    };
  }

  const panelFixedBox = root.querySelector("#wps-panel-fixed");
  /*
   * 需求4：每页数量。以前设置页根本没有这个输入框（提示语却写着"在下面填"），
   * 用户只能改 localStorage ⇒ 现在补上。改动即钳到 0~100 的整数、存盘、当场重画
   * 浮层（页数立刻重算），并把当前页夹回合法范围，免得停在越界页看到空列表。
   */
  const pageRootsInput = root.querySelector("#wps-page-roots");
  if (pageRootsInput) {
    pageRootsInput.value = String(config.pageRoots);
    pageRootsInput.onchange = () => {
      const raw = Math.round(Number(pageRootsInput.value));
      const n = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : CONFIG_DEFAULTS.pageRoots;
      config.pageRoots = n;
      pageRootsInput.value = String(n);
      saveConfig();
      // 页数与当前页由 buildPanelModel 每次重画时夹回合法范围（见 :7356），这里只需触发重画。
      try { app.graph?.setDirtyCanvas(true, true); } catch (error) {}
      onChanged?.();
    };
  }

  if (panelFixedBox) {
    panelFixedBox.checked = config.panelFixedOnZoomOut !== false;
    panelFixedBox.onchange = () => {
      config.panelFixedOnZoomOut = !!panelFixedBox.checked;
      saveConfig();
      /* Ultra 需求5：当场把尺寸套上/还原，不等下一次缩放事件。 */
      try { applyZoomCompensationAll(); } catch (error) {}
      // 立刻重画一次浮层，勾完当场见效，不用等下一次缩放事件。
      try { app.graph?.setDirtyCanvas(true, true); } catch (error) {}
      onChanged?.();
    };
  }

  /*
   * 自定义跳页键（v0.14.0）：选页 → 点输入框按组合键 → 写入 config.pagerKeyMap。
   * 冲突策略＝后设覆盖先设并提示（任务书不允许静默失效）。
   */
  const pagerKeyInput = root.querySelector("#wps-pagerkey-input");
  const pagerKeyPage = root.querySelector("#wps-pagerkey-page");
  const pagerKeyStatus = root.querySelector("#wps-pagerkey-status");
  const paintPagerKeys = () => {
    if (!pagerKeyInput) return;
    const page = pagerKeyPage ? pagerKeyPage.value : "1";
    pagerKeyInput.value = hotkeyLabel((config.pagerKeyMap || {})[page] || "");
  };
  if (pagerKeyPage) pagerKeyPage.onchange = paintPagerKeys;
  paintPagerKeys();
  if (pagerKeyInput) {
    pagerKeyInput.addEventListener("keydown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const { combo, modifierOnly } = normalizeKeyEvent(event);
      if (event.key === "Escape") { pagerKeyInput.blur(); return; }
      if (modifierOnly || !combo) { pagerKeyInput.value = "按下组合键…"; return; }
      const page = pagerKeyPage ? pagerKeyPage.value : "1";
      if (!config.pagerKeyMap || typeof config.pagerKeyMap !== "object") config.pagerKeyMap = {};
      const owner = Object.entries(config.pagerKeyMap).find(([p, c]) => c === combo && p !== page);
      if (owner) {
        if (pagerKeyStatus) {
          pagerKeyStatus.style.color = LEVEL_COLOR.warn || "#d9a441";
          pagerKeyStatus.textContent = `! ${combo} 原本绑在第 ${owner[0]} 页，已改到第 ${page} 页（原页回落默认 Alt+${owner[0]}）`;
        }
      } else if (pagerKeyStatus) {
        pagerKeyStatus.style.color = LEVEL_COLOR.ok || "#7dc98a";
        pagerKeyStatus.textContent = `✓ 第 ${page} 页已绑定 ${hotkeyLabel(combo)}`;
      }
      config.pagerKeyMap[page] = combo;
      paintPagerKeys();
      saveConfig();
      try { installPagerHotkeys(); } catch (error) {}
      onChanged?.();
    });
  }
  const pagerKeyClear = root.querySelector("#wps-pagerkey-clear");
  if (pagerKeyClear) {
    pagerKeyClear.onclick = () => {
      const page = pagerKeyPage ? pagerKeyPage.value : "1";
      delete (config.pagerKeyMap || {})[page];
      if (pagerKeyStatus) { pagerKeyStatus.style.color = "#8b9199"; pagerKeyStatus.textContent = `第 ${page} 页已恢复默认 Alt+${page}`; }
      paintPagerKeys();
      saveConfig();
      try { installPagerHotkeys(); } catch (error) {}
      onChanged?.();
    };
  }
  const pagerKeyReset = root.querySelector("#wps-pagerkey-reset");
  if (pagerKeyReset) {
    pagerKeyReset.onclick = () => {
      config.pagerKeyMap = {};
      if (pagerKeyStatus) { pagerKeyStatus.style.color = "#8b9199"; pagerKeyStatus.textContent = "全部恢复默认 Alt+1..9"; }
      paintPagerKeys();
      saveConfig();
      try { installPagerHotkeys(); } catch (error) {}
      onChanged?.();
    };
  }

  /*
   * 聚焦模式快捷键。结构照抄跳转键：录入 / 清除 / 恢复默认三个处理器，
   * 冲突提示独立一行（和主键、跳转键各自比）。
   */
  const focusHotInput = root.querySelector("#wps-focus-hotkey-input");
  const focusHotStatus = root.querySelector("#wps-focus-hotkey-status");

  const paintFocusHotStatus = (combo) => {
    if (!focusHotStatus) return;
    // 四键互斥（2026-12-29 加了清红点键后扩第三项比对）
    if (
      combo &&
      (combo === config.hotkey ||
        combo === config.jumpHotkey ||
        combo === config.clearRedsHotkey)
    ) {
      focusHotStatus.style.color = LEVEL_COLOR.warn || "#d9a441";
      focusHotStatus.textContent = "! 和别的快捷键一样了，两个键会互相抢";
      return;
    }
    const { level, text } = conflictMessage(combo);
    focusHotStatus.style.color = LEVEL_COLOR[level] || "#8b9199";
    focusHotStatus.textContent = (level === "ok" ? "✓ " : level === "warn" ? "! " : "✕ ") + text;
  };

  if (focusHotInput) focusHotInput.value = hotkeyLabel(config.focusHotkey);
  paintFocusHotStatus(config.focusHotkey);

  if (focusHotInput) {
    focusHotInput.addEventListener("keydown", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const { combo, modifierOnly } = normalizeKeyEvent(event);

      if (event.key === "Escape") {
        focusHotInput.blur();
        return;
      }
      if (modifierOnly || !combo) {
        focusHotInput.value = "按下组合键…";
        return;
      }

      config.focusHotkey = combo;
      focusHotInput.value = hotkeyLabel(combo);
      paintFocusHotStatus(combo);
      saveConfig();
      installFocusHotkey();
      onChanged?.();
    });
  }

  const focusHotClear = root.querySelector("#wps-focus-hotkey-clear");
  if (focusHotClear) {
    focusHotClear.onclick = () => {
      config.focusHotkey = "";
      if (focusHotInput) focusHotInput.value = hotkeyLabel("");
      paintFocusHotStatus("");
      saveConfig();
      installFocusHotkey();
      onChanged?.();
    };
  }

  const focusHotReset = root.querySelector("#wps-focus-hotkey-reset");
  if (focusHotReset) {
    focusHotReset.onclick = () => {
      config.focusHotkey = CONFIG_DEFAULTS.focusHotkey;
      if (focusHotInput) focusHotInput.value = hotkeyLabel(config.focusHotkey);
      paintFocusHotStatus(config.focusHotkey);
      saveConfig();
      installFocusHotkey();
      onChanged?.();
    };
  }

  /*
   * 清除所有红点快捷键（Ultra 需求3加强，2026-12-29）：结构照抄聚焦键，
   * 冲突提示要和主键、跳转键、聚焦键三个都比。
   */
  const clearHotInput = root.querySelector("#wps-clearreds-hotkey-input");
  const clearHotStatus = root.querySelector("#wps-clearreds-hotkey-status");

  const paintClearHotStatus = (combo) => {
    if (!clearHotStatus) return;
    if (combo && (combo === config.hotkey || combo === config.jumpHotkey || combo === config.focusHotkey)) {
      clearHotStatus.style.color = LEVEL_COLOR.warn || "#d9a441";
      clearHotStatus.textContent = "! 和别的快捷键一样了，两个键会互相抢";
      return;
    }
    const { level, text } = conflictMessage(combo);
    clearHotStatus.style.color = LEVEL_COLOR[level] || "#8b9199";
    clearHotStatus.textContent = (level === "ok" ? "✓ " : level === "warn" ? "! " : "✕ ") + text;
  };

  if (clearHotInput) clearHotInput.value = hotkeyLabel(config.clearRedsHotkey);
  paintClearHotStatus(config.clearRedsHotkey);

  if (clearHotInput) {
    clearHotInput.addEventListener("keydown", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const { combo, modifierOnly } = normalizeKeyEvent(event);

      if (event.key === "Escape") {
        clearHotInput.blur();
        return;
      }
      if (modifierOnly || !combo) {
        clearHotInput.value = "按下组合键…";
        return;
      }

      config.clearRedsHotkey = combo;
      clearHotInput.value = hotkeyLabel(combo);
      paintClearHotStatus(combo);
      saveConfig();
      installClearRedsHotkey();
      onChanged?.();
    });
  }

  const clearHotClear = root.querySelector("#wps-clearreds-hotkey-clear");
  if (clearHotClear) {
    clearHotClear.onclick = () => {
      config.clearRedsHotkey = "";
      if (clearHotInput) clearHotInput.value = hotkeyLabel("");
      paintClearHotStatus("");
      saveConfig();
      installClearRedsHotkey();
      onChanged?.();
    };
  }

  const clearHotReset = root.querySelector("#wps-clearreds-hotkey-reset");
  if (clearHotReset) {
    clearHotReset.onclick = () => {
      config.clearRedsHotkey = CONFIG_DEFAULTS.clearRedsHotkey;
      if (clearHotInput) clearHotInput.value = hotkeyLabel(config.clearRedsHotkey);
      paintClearHotStatus(config.clearRedsHotkey);
      saveConfig();
      installClearRedsHotkey();
      onChanged?.();
    };
  }

  // 快捷键动作：清爽模式 / 整个面板收起
  const actionRadios = root.querySelectorAll
    ? Array.from(root.querySelectorAll('input[name="wps-hotkey-action"]'))
    : [];
  for (const radio of actionRadios) {
    radio.onchange = () => {
      if (!radio.checked) return;
      const v = radio.value;
      config.hotkeyAction = v === "collapse" ? "collapse" : "compact";
      saveConfig();
      onChanged?.();
    };
  }

  const paintStatus = (combo) => {
    if (!status) return;
    const { level, text } = conflictMessage(combo);
    status.style.color = LEVEL_COLOR[level] || "#8b9199";
    status.textContent = (level === "ok" ? "✓ " : level === "warn" ? "! " : "✕ ") + text;
  };

  paintStatus(config.hotkey);

  // 显式回填当前值，不依赖 HTML 属性
  if (input) input.value = hotkeyLabel(config.hotkey);
  if (minInput) minInput.value = config.scaleMin;
  if (maxInput) maxInput.value = config.scaleMax;

  if (input) {
    input.addEventListener("keydown", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const { combo, modifierOnly } = normalizeKeyEvent(event);

      if (event.key === "Escape") {
        input.blur();
        return;
      }
      if (modifierOnly || !combo) {
        input.value = "按下组合键…";
        return;
      }

      config.hotkey = combo;
      input.value = hotkeyLabel(combo);
      paintStatus(combo);
      saveConfig();
      installHotkey();
      onChanged?.();
    });
  }

  const clearBtn = root.querySelector("#wps-hotkey-clear");
  if (clearBtn) {
    clearBtn.onclick = () => {
      config.hotkey = "";
      if (input) input.value = hotkeyLabel("");
      paintStatus("");
      saveConfig();
      installHotkey();
      onChanged?.();
    };
  }

  const resetBtn = root.querySelector("#wps-hotkey-reset");
  if (resetBtn) {
    resetBtn.onclick = () => {
      config.hotkey = CONFIG_DEFAULTS.hotkey;
      if (input) input.value = hotkeyLabel(config.hotkey);
      paintStatus(config.hotkey);
      saveConfig();
      installHotkey();
      onChanged?.();
    };
  }

  /*
   * 跳转快捷键。结构跟上面那个一样，但**状态与冲突提示各自独立**：
   * 一个键可用不代表另一个也可用，共用一个提示行会互相盖掉。
   */
  const jumpInput = root.querySelector("#wps-jump-input");
  const jumpStatus = root.querySelector("#wps-jump-status");

  const paintJumpStatus = (combo) => {
    if (!jumpStatus) return;
    if (combo && combo === config.hotkey) {
      jumpStatus.style.color = LEVEL_COLOR.warn || "#d9a441";
      jumpStatus.textContent = "! 和上面的主快捷键一样了，两个键会互相抢";
      return;
    }
    const { level, text } = conflictMessage(combo);
    jumpStatus.style.color = LEVEL_COLOR[level] || "#8b9199";
    jumpStatus.textContent = (level === "ok" ? "✓ " : level === "warn" ? "! " : "✕ ") + text;
  };

  if (jumpInput) jumpInput.value = hotkeyLabel(config.jumpHotkey);
  paintJumpStatus(config.jumpHotkey);

  if (jumpInput) {
    jumpInput.addEventListener("keydown", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const { combo, modifierOnly } = normalizeKeyEvent(event);

      if (event.key === "Escape") {
        jumpInput.blur();
        return;
      }
      if (modifierOnly || !combo) {
        jumpInput.value = "按下组合键…";
        return;
      }

      config.jumpHotkey = combo;
      jumpInput.value = hotkeyLabel(combo);
      paintJumpStatus(combo);
      saveConfig();
      installJumpHotkey();
      onChanged?.();
    });
  }

  const jumpClear = root.querySelector("#wps-jump-clear");
  if (jumpClear) {
    jumpClear.onclick = () => {
      config.jumpHotkey = "";
      if (jumpInput) jumpInput.value = hotkeyLabel("");
      paintJumpStatus("");
      saveConfig();
      installJumpHotkey();
      onChanged?.();
    };
  }

  const jumpReset = root.querySelector("#wps-jump-reset");
  if (jumpReset) {
    jumpReset.onclick = () => {
      config.jumpHotkey = CONFIG_DEFAULTS.jumpHotkey;
      if (jumpInput) jumpInput.value = hotkeyLabel(config.jumpHotkey);
      paintJumpStatus(config.jumpHotkey);
      saveConfig();
      installJumpHotkey();
      onChanged?.();
    };
  }

  const commitScale = () => {    config.scaleMin = clampNumber(minInput?.value, 0.2, 3, CONFIG_DEFAULTS.scaleMin);
    config.scaleMax = clampNumber(maxInput?.value, 0.2, 3, CONFIG_DEFAULTS.scaleMax);
    if (config.scaleMax < config.scaleMin) {
      const swap = config.scaleMin;
      config.scaleMin = config.scaleMax;
      config.scaleMax = swap;
    }
    if (minInput) minInput.value = config.scaleMin;
    if (maxInput) maxInput.value = config.scaleMax;
    saveConfig();
    onChanged?.();
  };
  if (minInput) minInput.onchange = commitScale;
  if (maxInput) maxInput.onchange = commitScale;

  const commitBrand = () => {
    // 只更新真正存在的输入框，避免"取不到元素"时把配置写成空字符串，
    // 从而把默认的作者主页 / logo 路径清掉
    if (brandInput) config.brand = String(brandInput.value ?? "").trim();
    if (brandUrlInput) config.brandUrl = String(brandUrlInput.value ?? "").trim();
    if (brandImageInput) config.brandImage = String(brandImageInput.value ?? "").trim();

    if (!config.brand) config.brand = CONFIG_DEFAULTS.brand;
    if (!config.brandUrl) config.brandUrl = CONFIG_DEFAULTS.brandUrl;
    if (!config.brandImage) config.brandImage = CONFIG_DEFAULTS.brandImage;

    saveConfig();

    if (brandStatus) {
      const note = config.brandImage
        ? "，logo：" + config.brandImage
        : "，当前用文字显示";
      if (!config.brandUrl) {
        brandStatus.style.color = "#ffd479";
        brandStatus.textContent = "! 未填网址，徽章点了不会有反应" + note;
      } else if (!/^https?:\/\//i.test(config.brandUrl)) {
        brandStatus.style.color = "#ff7b7b";
        brandStatus.textContent = "✕ 只支持 http/https 开头的网址，点了不会打开" + note;
      } else {
        brandStatus.style.color = "#7fd18f";
        brandStatus.textContent = "✓ 点面板左下的署名就会打开这个网址" + note;
      }
    }

    onChanged?.();
  };

  if (brandInput) brandInput.onchange = commitBrand;
  if (brandUrlInput) brandUrlInput.onchange = commitBrand;
  if (brandImageInput) brandImageInput.onchange = commitBrand;
  commitBrand();
}

/*
 * 当前打开着的设置窗口。同一时刻只允许一个。
 *
 * v0.12.14 之前这里是 `let settingsDialog = null;`，存的是一个 ComfyDialog
 * 实例；现在存的是 buildSettingsWindow() 造出来的自建窗口（形状见那个函数）。
 * 变量名一起改掉，是为了让"这里已经不是 ComfyDialog 了"在任何一处都看得见 ——
 * 留个旧名字，下一个读代码的人会以为还能调 dialog.show()。
 */
let settingsWindow = null;

/**
 * 关掉并摘掉当前设置窗口。
 *
 * 不能只调 `dialog.close()` —— 它只做 `element.style.display = "none"`，
 * 节点还留在 document.body 里。反复开关就会往 body 里堆一串隐藏的
 * `.comfy-modal`，而 ComfyUI 判断"有没有弹窗挡着画布"用的
 * `hasVisibleLegacyModal()` 正是遍历这些节点，堆多了迟早出怪事。
 * 直接 remove() 最干净：下次打开会 new 一个全新的对话框。
 */
function closeSettingsDialog() {
  const dialog = settingsWindow;
  settingsWindow = null;
  uiLogEvent("settings-", dialog ? "关闭设置窗口" : "关了个寂寞（本来就没开）");
  if (!dialog) return;
  try {
    dialog.close?.();
  } catch (error) {
    /* 关不掉也要继续摘节点，不能因为这一步失败就把窗口留在屏幕上 */
  }
  try {
    dialog.element?.remove?.();
  } catch (error) {
    /* 节点可能已经不在文档里了 */
  }
}

/*
 * 让所有走 ComfyDialog 的对话框天然只存在一个。
 *
 * 用户实测（m04407）：「在打开设置面板的时候，你再重复点设置面板，它会开 N 个」。
 * 根因在前端里，不在我们的代码里 —— ComfyDialog 的构造函数是：
 *
 *   constructor(e=`div`, t=null) {
 *     super(),
 *     this.element = $el(e + `.comfy-modal`, { parent: document.body }, [...])
 *   }
 *
 * 每 new 一次就往 body 追加一个全新的 div.comfy-modal，自身完全不去重；
 * 而 `close()` 只是 `element.style.display = "none"`，节点永远留在文档里。
 * 于是点 N 次 = N 个弹窗叠着，关掉最上面那个，底下的还在。
 *
 * 这里包一层构造函数：造新窗口之前，先把场上所有遗留的 `.comfy-modal` 摘掉。
 * 放在构造函数这一层，是因为我们自己的每一个对话框（设置窗口、缺失节点弹窗）
 * 都走这条路，改一处就全治好了 —— 不必逐个调用点去补。
 */
function installDialogDedup() {
  if (!ComfyDialogClass || ComfyDialogClass.__wpsDedup) return false;
  const Original = ComfyDialogClass;
  const Wrapped = function (...args) {
    try {
      for (const stale of Array.from(document.querySelectorAll(".comfy-modal"))) {
        stale.remove?.();
      }
    } catch (error) {
      /*
       * 清理失败绝不能挡着开新窗口 —— 但也不能像以前那样"静默"：
       * 这个 catch 曾经把 `document.querySelectorAll is not a function`
       * 吞掉，导致去重看起来完全没生效。留一行 warn，下次一眼能看见。
       */
      console.warn(`[${EXTENSION_NAME}] 清理遗留弹窗失败（不影响开新窗口）`, error);
    }
    return new Original(...args);
  };
  Wrapped.prototype = Original.prototype;
  try {
    Object.setPrototypeOf(Wrapped, Original);
  } catch (error) {
    /* 拿不到静态属性也不影响 new */
  }
  Wrapped.__wpsDedup = true;
  Wrapped.__wpsOriginal = Original;
  ComfyDialogClass = Wrapped;
  return true;
}

/*
 * 设置窗口：**自己建 DOM**，不再用 ComfyUI 的 ComfyDialog。
 *
 * 【为什么换掉】
 * 用 ComfyDialog 换来的三件事全是坑，而且都是用户实机踩出来的：
 *
 *   1. 它会叠。`ComfyDialog` 的构造函数 `$el("div.comfy-modal", {parent: document.body})`
 *      每 new 一次就往 body 追加一个全新的窗口，自身不去重。用户实测点两次
 *      「⚙ 设置」就叠两个（m04407），以为是"弹开"。我给构造函数包了一层去重
 *      （`installDialogDedup()`），但那是**改别人类的行为**，只要有一条路没走到
 *      那层包装（比如 ComfyUI 前端升级换了导出、或者我们自己的 fallback 分支），
 *      叠窗就又回来了 —— 用户 m05646 说的"又出现了上面那个弹开的问题"就是它。
 *   2. 它被原生 CSS 裁。`.comfy-modal { max-height: 80vh; overflow: hidden }`，
 *      我们的设置内容比 80vh 高，于是下半截连关闭按钮一起被裁掉，还滚不动。
 *      靠加一条 `.wps-settings-modal` 覆盖去救，是"跟人家的样式抢"。
 *   3. 它不能拖宽窄。`position: fixed` + 固定 padding，尺寸完全不由我们定。
 *
 * 自己建就没有这三件事：**同一时刻世界上只可能有我们建的那一个窗口**
 * （`closeSettingsDialog()` 先拆旧的，`settingsWindow` 变量就是唯一真相），
 * 尺寸和滚动全由我们的 CSS 说了算。
 *
 * 【为什么接口要长得像 ComfyDialog】
 * `wireSettingsDialog(dialog, onChanged)` 只用到 `dialog.textElement`，
 * `closeSettingsDialog()` 只用到 `close()` 和 `element.remove()` —— 只要
 * 这三样对得上，换掉 ComfyDialog 就不必动那两处已经验证过的代码。
 */
/**
 * 自建弹窗的骨架：标题 + 可滚动正文 + 底栏（底栏里只有一个关闭按钮）。
 *
 * 设置窗口、排除清单、帮助文档三处共用这一份 —— 它们长得一样，行为
 * （点遮罩关闭、正文单独滚动、底栏常驻）也该一样。共用还顺带保证了
 * "一个窗口只有一个关闭按钮"这件事不用在三个地方各写一遍。
 */
function buildModalShell(titleText, { closeLabel = "关闭 / Close", onClose = null, wide = false } = {}) {
  const backdrop = document.createElement("div");
  backdrop.className = "wps-modal-backdrop";

  const box = document.createElement("div");
  box.className = wide ? "wps-modal wps-modal-wide" : "wps-modal";

  const title = document.createElement("div");
  title.className = "wps-modal-title";
  title.textContent = titleText;

  // 正文。滚动条长在这一层，标题和底栏因此永远留在视野里。
  const body = document.createElement("div");
  body.className = "wps-modal-body";

  const foot = document.createElement("div");
  foot.className = "wps-modal-foot";

  const close = document.createElement("button");
  close.type = "button";
  close.className = "wps-modal-close";
  close.textContent = closeLabel;
  close.onclick = () => {
    try {
      onClose?.();
    } catch (error) {
      /* 关窗失败不该再抛出去 */
    }
  };

  foot.appendChild(close);
  box.appendChild(title);
  box.appendChild(body);
  box.appendChild(foot);
  backdrop.appendChild(box);

  /* 点遮罩空白处也关掉（窗口本体上的点击不冒到遮罩）。
   *
   * v0.20.9 修「拖右下角把手调整大小，一松手窗口自己关了」（用户实测）：
   * 原生 resize 把手在 .wps-modal 的角上，拖它时 mousedown 落在窗口上、
   * mouseup 落在窗口外，浏览器把 click 派发给两者的**共同祖先**＝backdrop，
   * 于是只看 click.target 会误判成"点了遮罩"。
   * 现在多记一次按下点：只有按下和松开都在遮罩空白处，才算点遮罩关闭。 */
  let downOnBackdrop = false;
  backdrop.addEventListener("pointerdown", (event) => {
    downOnBackdrop = event?.target === backdrop;
  });
  backdrop.onclick = (event) => {
    if (event?.target !== backdrop || !downOnBackdrop) return;
    downOnBackdrop = false;
    try {
      onClose?.();
    } catch (error) {
      /* 同上 */
    }
  };

  document.body.appendChild(backdrop);

  return {
    element: backdrop,
    box,
    textElement: body,
    foot,
    close() {
      try {
        backdrop.remove();
      } catch (error) {
        /* 已经不在文档里了 */
      }
    },
  };
}

function buildSettingsWindow() {
  const dialog = buildModalShell(`X-WIDE Preset Switch Ultra  v${PLUGIN_VERSION} · ${RELEASE_DATE}`, {
    onClose: () => closeSettingsDialog(),
  });
  uiLogEvent("settings+", "设置窗口挂到 body");
  return dialog;
}

async function showSettingsDialog(node) {
  const onChanged = () => {
    for (const target of getAllNodes()) {
      if (target?.type !== TARGET_NODE_NAME) continue;
      // 署名改了会影响标志区宽度，必须重建面板模型并重算节点高度
      refreshPresetWidgets(target);
      scheduleOverlaySync(target);
    }
    app.graph?.setDirtyCanvas(true, true);
  };

  try {
    /*
     * 设置窗口同一时刻只允许有一个 —— 而且这件事现在是**结构上保证**的：
     * 先把上一个拆干净，再造新的；变量 settingsWindow 就是唯一的那一个。
     * 不再依赖"包装别人的构造函数"。
     */
    closeSettingsDialog();

    installSettingsStyle();
    const dialog = buildSettingsWindow();
    settingsWindow = dialog;

    dialog.textElement.innerHTML = buildSettingsBody();
    wireSettingsDialog(dialog, onChanged);
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] settings dialog failed`, error);
  }
}

/* ------------------------------------------------------------------ *
 *  排除清单窗口
 *
 *  用户要的形态（m06692）：「你点一个地方弹出几个框，你哪几个是被排除的，
 *  然后滑块按钮，比如点亮是包含，再点一下就是排除」。
 *  所以每行一个开关：亮着的 = 参与记录，点一下 = 排除。
 * ------------------------------------------------------------------ */

let exclusionWindow = null;
let exclusionFilterText = "";
let exclusionOnlyExcluded = false;

/*
 * Ultra 需求2：视图分类。用户原话「过滤还是只有一个」——原先只有「只看被排除的」
 * 一个勾，切不出「哪些是聚焦锁定的」。这里加一档分段切换，至少三选：
 *   all      全部节点
 *   focus    聚焦锁定（聚焦模式下永不藏/永不摘走）的那批
 *   excluded 已排除记录的这批
 * 硬线：切分类**只改视图、绝不写数据**——filterExclusionNodes 是纯函数，
 * 不碰 isNodeExcluded / isNodeFocusExcluded 背后的任何集合。
 */
const EXCLUSION_CATEGORIES = ["all", "focus", "excluded"];
let exclusionCategory = "all";

/**
 * 纯过滤：按分类 + 搜索词 + 「只看被排除的」把候选节点收窄成要显示的那批。
 * 不修改入参、不改任何全局状态，返回新数组，方便单测直接喂节点。
 */
function filterExclusionNodes(nodes, opts = {}) {
  const category = EXCLUSION_CATEGORIES.includes(opts.category) ? opts.category : "all";
  const needle = String(opts.needle || "").trim().toLowerCase();
  const onlyExcluded = Boolean(opts.onlyExcluded);
  return (Array.isArray(nodes) ? nodes : []).filter((node) => {
    if (!node) return false;
    if (category === "focus" && !isNodeFocusExcluded(node)) return false;
    if (category === "excluded" && !isNodeExcluded(node)) return false;
    // 「只看被排除的」勾与分类叠加：勾了就再收一刀（与历史行为一致）。
    if (onlyExcluded && !isNodeExcluded(node)) return false;
    if (!needle) return true;
    const hay = `${node.title || ""} ${node.type || ""} ${numericNodeId(node)}`.toLowerCase();
    return hay.includes(needle);
  });
}

/** 当前分类读数（测试/调试用，只读）。 */
function getExclusionCategory() {
  return exclusionCategory;
}

/** 切分类：只改视图状态，返回归一化后的分类名。 */
function setExclusionCategory(cat) {
  exclusionCategory = EXCLUSION_CATEGORIES.includes(cat) ? cat : "all";
  return exclusionCategory;
}

function closeExclusionDialog() {
  const dialog = exclusionWindow;
  exclusionWindow = null;
  if (!dialog) return false;
  try {
    dialog.close();
  } catch (error) {
    /* 已经拆掉了 */
  }
  try {
    dialog.element?.remove?.();
  } catch (error) {
    /* 同上 */
  }
  return true;
}

/** 一行 = 一个节点 + 一个开关 */
function buildExclusionRow(node) {
  const id = numericNodeId(node);
  const excluded = isNodeExcluded(node);

  const row = document.createElement("div");
  row.className = excluded ? "wps-ex-row is-excluded" : "wps-ex-row";

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = excluded ? "wps-ex-toggle is-off" : "wps-ex-toggle is-on";
  toggle.textContent = excluded ? "○ 排除" : "● 记录";
  toggle.title = excluded ? "点一下让它重新参与记录" : "点一下把它排除在记录之外";
  toggle.onclick = () => {
    setNodeExcluded(node, !isNodeExcluded(node));
    refreshAfterExclusionChange();
    refreshExclusionList();
  };

  // Ultra 需求6：同一行第二个开关 = 聚焦排除（聚焦时永不藏/永不摘走）
  const focusLocked = isNodeFocusExcluded(node);
  const lockBtn = document.createElement("button");
  lockBtn.type = "button";
  lockBtn.className = focusLocked ? "wps-ex-toggle is-on" : "wps-ex-toggle is-off";
  lockBtn.textContent = focusLocked ? "🔒 锁定" : "🔓 聚焦";
  lockBtn.title = focusLocked
    ? "聚焦模式下这个节点始终可见；点一下取消锁定"
    : "点一下让它在聚焦模式下也始终可见（不被藏、不被摘走）";
  lockBtn.onclick = () => {
    if (setNodeFocusExcluded(node, !isNodeFocusExcluded(node))) {
      try { applyFocusVisibility(); } catch (error) {}
      try { syncFocusHard(); } catch (error) {}
      app.graph?.setDirtyCanvas(true, true);
    }
    refreshExclusionList();
  };

  const name = document.createElement("span");
  name.className = "wps-ex-name";
  name.textContent = String(node?.title || node?.type || `#${id}`);

  const type = document.createElement("span");
  type.className = "wps-ex-type";
  type.textContent = String(node?.type || "");

  const tag = document.createElement("span");
  tag.className = "wps-ex-id";
  tag.textContent = id === null ? "" : `#${id}`;

  row.appendChild(toggle);
  row.appendChild(lockBtn);
  row.appendChild(name);
  row.appendChild(type);
  row.appendChild(tag);
  return row;
}

function refreshExclusionList() {
  const list = exclusionWindow?.element?.querySelector?.("#wps-ex-list");
  const summary = exclusionWindow?.element?.querySelector?.("#wps-ex-summary");
  if (!list) return;

  const all = getAllNodes()
    .filter((node) => node && numericNodeId(node) !== null)
    .filter((node) => node.type !== TARGET_NODE_NAME)
    .sort((a, b) => Number(numericNodeId(a)) - Number(numericNodeId(b)));

  const excludedCount = all.filter((node) => isNodeExcluded(node)).length;
  const focusCount = all.filter((node) => isNodeFocusExcluded(node)).length;

  const shown = filterExclusionNodes(all, {
    category: exclusionCategory,
    needle: exclusionFilterText,
    onlyExcluded: exclusionOnlyExcluded,
  });

  // 清空列表。用 while + firstChild 而不是 innerHTML，测试桩只实现了前者。
  while (list.firstChild) list.removeChild(list.firstChild);

  if (!shown.length) {
    const empty = document.createElement("div");
    empty.className = "wps-ex-empty";
    empty.textContent = all.length
      ? "没有匹配的节点。"
      : "画布上还没有可以被排除的节点。";
    list.appendChild(empty);
  } else {
    for (const node of shown) list.appendChild(buildExclusionRow(node));
  }

  if (summary) {
    const catLabel = { all: "全部", focus: "聚焦锁定", excluded: "已排除" }[exclusionCategory] || "全部";
    summary.textContent =
      `${catLabel}：显示 ${shown.length} 个 ｜ 已排除 ${excludedCount} 个 ｜ 聚焦锁定 ${focusCount} 个 ｜ 共 ${all.length} 个节点`;
  }
}

function showExclusionDialog() {
  try {
    closeExclusionDialog();
    installSettingsStyle();

    const dialog = buildModalShell("排除记录 / Excluded from recording", {
      closeLabel: "关闭 / Close",
      onClose: () => closeExclusionDialog(),
      wide: true,
    });
    exclusionWindow = dialog;

    const head = document.createElement("div");
    head.className = "wps-ex-head";

    const search = document.createElement("input");
    search.type = "text";
    search.id = "wps-ex-search";
    search.className = "wps-ex-search";
    search.placeholder = "搜索节点名 / 类型 / 编号…";
    search.value = exclusionFilterText;
    search.oninput = () => {
      exclusionFilterText = String(search.value || "");
      refreshExclusionList();
    };

    const only = document.createElement("label");
    only.className = "wps-ex-only";
    const onlyBox = document.createElement("input");
    onlyBox.type = "checkbox";
    onlyBox.id = "wps-ex-only";
    onlyBox.checked = exclusionOnlyExcluded;
    onlyBox.onchange = () => {
      exclusionOnlyExcluded = Boolean(onlyBox.checked);
      refreshExclusionList();
    };
    only.appendChild(onlyBox);
    only.appendChild(document.createTextNode(" 只看被排除的"));

    const clear = document.createElement("button");
    clear.type = "button";
    clear.id = "wps-ex-clear";
    clear.className = "wps-ex-clear";
    clear.textContent = "全部恢复记录";
    clear.onclick = () => {
      const removed = clearExclusions();
      if (removed) {
        refreshAfterExclusionChange();
        refreshExclusionList();
      }
      console.log(`[${EXTENSION_NAME}] 排除了的 ${removed} 个节点已全部恢复记录`);
    };

    // Ultra 需求2：分段分类切换器（全部 / 聚焦锁定 / 已排除）。切它只换视图，不动数据。
    const cats = document.createElement("div");
    cats.className = "wps-ex-cats";
    cats.id = "wps-ex-cats";
    const catDefs = [
      ["all", "全部"],
      ["focus", "聚焦锁定"],
      ["excluded", "已排除"],
    ];
    for (const [key, label] of catDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wps-ex-cat";
      btn.dataset.cat = key;
      btn.textContent = label;
      btn.title =
        key === "focus"
          ? "只看聚焦模式下永不隐藏/永不摘走的节点"
          : key === "excluded"
            ? "只看已排除记录的节点"
            : "看画布上所有可被操作的节点";
      if (key === exclusionCategory) {
        btn.dataset.active = "1";
        btn.textContent = `▸ ${label}`;
      }
      btn.onclick = () => {
        setExclusionCategory(key);
        refreshExclusionList();
      };
      cats.appendChild(btn);
    }

    head.appendChild(cats);
    head.appendChild(search);
    head.appendChild(only);
    head.appendChild(clear);

    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent =
      "亮着 = 参与记录；点一下 = 排除。被排除的节点不记录、切预设时不改写、" +
      "也不会被「未记录节点策略」旁路掉。名单对整个工作流的所有预设生效。";

    const summary = document.createElement("div");
    summary.id = "wps-ex-summary";
    summary.className = "wps-ex-summary";

    const list = document.createElement("div");
    list.id = "wps-ex-list";
    list.className = "wps-ex-list";

    dialog.textElement.appendChild(hint);
    dialog.textElement.appendChild(head);
    dialog.textElement.appendChild(summary);
    dialog.textElement.appendChild(list);

    refreshExclusionList();
    uiLogEvent("exclude+", "排除清单窗口");
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] exclusion dialog failed`, error);
  }
}

/* ------------------------------------------------------------------ *
 *  帮助文档窗口
 *
 *  用户要求（m06692）：「给他一个单独可以打开窗口，里面有更详细的帮助文档，
 *  类似于markdown文件」「在设置里面给他一个地方，可以打开看」。
 *
 *  文档本体是 web/help.html —— 它跟插件一起被打包（__init__.py 里
 *  WEB_DIRECTORY = "./web"），由 ComfyUI 直接以静态文件提供。
 *  用 iframe 而不是往当前页面塞 HTML：文档的样式跟 ComfyUI 的全局样式
 *  彻底隔离，再怎么改设置窗口的 CSS 也不会把文档弄花。
 * ------------------------------------------------------------------ */

let helpWindow = null;

function closeHelpDialog() {
  const dialog = helpWindow;
  helpWindow = null;
  if (!dialog) return false;
  try {
    dialog.close();
  } catch (error) {
    /* 已经拆掉了 */
  }
  try {
    dialog.element?.remove?.();
  } catch (error) {
    /* 同上 */
  }
  return true;
}

function helpLangIsEnglish() {
  try {
    return localStorage.getItem(HELP_LANG_KEY) === "en";
  } catch (error) {
    return false; // 隐私模式等拿不到 localStorage —— 退回中文，不影响使用
  }
}

function helpDocUrl() {
  return pluginAssetUrl(helpLangIsEnglish() ? "help.en.html" : "help.html");
}

function showHelpDialog() {
  try {
    closeHelpDialog();
    installSettingsStyle();

    const dialog = buildModalShell("帮助文档 / Help", {
      closeLabel: "关闭 / Close",
      onClose: () => closeHelpDialog(),
      wide: true,
    });
    helpWindow = dialog;

    // 文档自己撑满正文区；外链按钮放在底栏，跟着常驻
    dialog.textElement.classList.add("wps-help-host");

    const link = document.createElement("a");
    link.className = "wps-help-open";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "在新标签页打开 / Open in a new tab ↗";

    /* 文档里那行「🌐 简体中文 · English」写的是同一个 localStorage 键，
       点完只换 iframe 自己的页面，插件这边的 href 还停在打开时的语言上 ——
       每次 iframe 载入完重算一次，底栏这个链接才不会跟正文对不上。 */
    const syncHelpLink = () => {
      try {
        link.href = helpDocUrl();
      } catch (error) {
        /* 拿不到就用打开时算出的那个地址 */
      }
    };

    const frame = document.createElement("iframe");
    frame.className = "wps-help-frame";
    frame.setAttribute("title", "帮助文档 / Help");
    frame.addEventListener?.("load", syncHelpLink);
    frame.src = helpDocUrl();
    dialog.textElement.appendChild(frame);

    syncHelpLink();
    dialog.foot.insertBefore(link, dialog.foot.firstChild);

    uiLogEvent("help+", "帮助文档窗口");
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] help dialog failed`, error);
  }
}

/* ------------------------------------------------------------------ *
 *  快捷键监听
 * ------------------------------------------------------------------ */

let hotkeyHandler = null;
let jumpHotkeyHandler = null;

function isTypingTarget(target) {
  if (!target) return false;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return !!target.isContentEditable;
}

/*
 * 【强制快捷键：抢在别的插件之前】（Ultra 需求4 补刀，2026-12-31）
 *
 * 原来的写法把 stopImmediatePropagation() 写在各自 handler 里，而注册发生在
 * setup 阶段（L11700 附近）。window + capture 下**同目标同阶段的监听器按注册
 * 顺序执行**：rgthree / xzg_shortcuts / Anomalous 那批插件只要比我们早注册一行，
 * 它们就先跑完了，我们后面这句 stopImmediatePropagation 一句都掐不动 ——
 * 这就是「勾了强制却没生效」的真因（勾选值本身读得到，config.forceHotkeys
 * 默认 true @CONFIG_DEFAULTS，UI change 也写进去了）。
 *
 * 所以这里在**模块求值的第一时间**再挂一个总闸：它比任何扩展的 setup 都早，
 * 命中本插件的键就当场 preventDefault + stopPropagation + stopImmediatePropagation，
 * 然后自己把动作做掉；下面那些常规 handler 看到这一帧已被认领就跳过。
 * 每次按键现读 config：取消勾选＝闸不拦（别的插件恢复），分页总开关关掉＝整闸放行。
 */
let forceGateClaim = "";

/** 同一次按键的指纹：总闸认领后，后面那些 handler 据此跳过第二遍。 */
function forceGateStamp(event, combo) {
  return String(combo) + "@" + event.timeStamp;
}

function forceHotkeyGate(event) {
  if (!config.forceHotkeys) return; // 没勾强制：完全不抢，别的插件照旧

  const { combo } = normalizeKeyEvent(event);
  if (!combo) return;

  const typing = isTypingTarget(event.target); // 输入框例外：打字优先
  const hasAlt = combo.split("+").includes("alt");

  let action = null;

  /* 主键 / 跳转键：输入框里一律放行（沿用这两个 handler 的原口径） */
  if (!typing) {
    if (config.hotkey && combo === config.hotkey) action = runHotkeyAction;
    else if (config.jumpHotkey && combo === config.jumpHotkey) action = jumpToPresetNode;
  }
  /* 聚焦键 / 清红点键：带 Alt 的组合键在输入框里照拦（沿用既有加固口径） */
  if (!action && (!typing || hasAlt)) {
    if (config.focusHotkey && combo === config.focusHotkey) {
      action = () => setFocusModeLocal(!config.focusHideUnused);
    } else if (config.clearRedsHotkey && combo === config.clearRedsHotkey) {
      action = () => {
        if (!forgetAllMissingNodes()) console.log(`[${EXTENSION_NAME}] 没有可清的红点`);
      };
    }
  }
  /* 分页键：总开关关掉＝一概不抢；抢之前把 handler 原有的三道不响应条件照抄，
   * 免得超页数/没主节点时把键吞掉（那时该留给浏览器） */
  if (!action && !typing && config.pagerHotkeysEnabled !== false) {
    const wanted = pagerPageForCombo(combo);
    if (wanted !== null) {
      const target = primaryPresetNode();
      if (target) {
        /*
         * 【Alt+1..9 整族一律先吞掉】（2026-12-31 用户原话「用alt+4时这个是别插件的快捷键冲突了」
         * ＋「后面到9都不能出错」）：
         * 原来这里有两道提前 return——①「不在该页才认领」：人已站在第 3 页再按 Alt+3，
         * preventDefault/stopImmediatePropagation 一行都不跑；②「超出总页数不响应」：
         * 9 条预设每页 5 只有 3 页，于是 Alt+4..9 六颗键整族漏给别的插件。
         * 现在只要这颗键属于本插件的分页键族，就先掐断传播；
         * 同页 / 超出页数 ⇒ 什么都不做（不误跳、也不让别人拿到）。
         */
        action = () => {
          if (wanted >= pagerTotalPages(listRootKeys().length)) return; // 没有这一页：吞键不动
          if (!setNodePage(target, wanted)) return; // 已在该页：吞键不动
          refreshPresetWidgets(target);
          app.graph?.setDirtyCanvas(true, true);
        };
      }
    }
  }
  if (!action) return;

  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation?.();
  forceGateClaim = forceGateStamp(event, combo);
  try {
    action();
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 强制快捷键执行失败`, error);
  }
}

globalThis.addEventListener?.("keydown", forceHotkeyGate, true);

/** 这一帧是否已被总闸认领（认领了下面的 handler 就别再执行第二遍）。 */
function forceGateOwns(event, combo) {
  return forceGateClaim === forceGateStamp(event, combo);
}

function installHotkey() {
  if (hotkeyHandler) {
    globalThis.removeEventListener?.("keydown", hotkeyHandler, true);
    hotkeyHandler = null;
  }

  if (!config.hotkey) return;

  hotkeyHandler = (event) => {
    // 正在输入框里打字时不抢键
    if (isTypingTarget(event.target)) return;

    const { combo } = normalizeKeyEvent(event);
    if (combo !== config.hotkey) return;

    if (forceGateOwns(event, combo)) return; // 总闸已抢先做过，别做两遍
    event.preventDefault();
    event.stopPropagation();
    if (config.forceHotkeys) event.stopImmediatePropagation?.(); // Ultra 需求4：强制模式掐掉同键其他插件
    runHotkeyAction();
  };

  globalThis.addEventListener?.("keydown", hotkeyHandler, true);
}

/*
 * 跳转快捷键单独一个监听器。
 *
 * 为什么不并进上面那个：两个键要做的事不同，而且**用户可以把其中一个清空**
 * （config.hotkey 清空时 installHotkey 会直接 return）。合在一起写就得在
 * 函数体里到处判断"这一半是否启用"，还可能因为 return 的位置让另一个键失效。
 * 分开之后各自独立：清掉主键不影响跳转键，反之亦然。
 */
function installJumpHotkey() {
  if (jumpHotkeyHandler) {
    globalThis.removeEventListener?.("keydown", jumpHotkeyHandler, true);
    jumpHotkeyHandler = null;
  }

  /*
   * 在这里就挂上鼠标跟踪，不是等到第一次按键。
   *
   * 如果拖到按键那一刻才绑，第一次按的时候 `lastCanvasPointer` 还是 null，
   * 于是第一次永远是"居中"——用户会以为搬动功能根本没好。
   */
  trackCanvasPointer();

  if (!config.jumpHotkey) return;

  jumpHotkeyHandler = (event) => {
    if (isTypingTarget(event.target)) return;

    const { combo } = normalizeKeyEvent(event);
    if (combo !== config.jumpHotkey) return;

    if (forceGateOwns(event, combo)) return; // 总闸已抢先做过，别做两遍
    event.preventDefault();
    event.stopPropagation();
    if (config.forceHotkeys) event.stopImmediatePropagation?.(); // Ultra 需求4：强制模式掐掉同键其他插件
    jumpToPresetNode();
  };

  globalThis.addEventListener?.("keydown", jumpHotkeyHandler, true);
}

/*
 * 聚焦模式的统一开关：勾选框和快捷键都走这一个函数，行为不会分叉。
 * 设置面板恰好开着时顺手把勾同步上（面板不在 DOM 里就跳过）。
 */
function setFocusModeLocal(on) {
  config.focusHideUnused = !!on;
  saveConfig();
  /*
   * 【首次开聚焦必错修复·轻量版】（2026-12-31 用户拍板）
   * 开聚焦瞬间若画布与「当前记录」不同步（草稿 index 旧 / 画布被手改），
   * 硬摘按记录并集算"谁没用"会把实际在用的节点摘走 → 第一次必错。
   * 这里内置用户的补救动作：**只把当前记录里的节点装回＋套用参数**，
   * 绝不做停放/摘走（不新增 owner 记录，与后续切换恢复零冲突），
   * 摘谁仍交给紧随其后的 syncFocusHard（原有语义原样）。仅 on=true 生效。
   */
  if (config.focusHideUnused) {
    try {
      for (const node of getAllNodes()) {
        if (node?.type !== TARGET_NODE_NAME) continue;
        const key = currentKeyOfNode(node);
        const preset = ensureStore()?.presets?.[key];
        if (!preset) continue;
        const trackedIds = Object.keys(preset.nodes || {});
        if (parkEnabled() && trackedIds.length) wpsRestoreForQ(key, trackedIds);
        for (const id of trackedIds) {
          const target = app.graph?.getNodeById?.(Number(id));
          if (target) applyStateToNode(target, preset.nodes[id]);
        }
      }
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] 开聚焦前对齐记录失败（按现状继续）`, error);
    }
  }
  const r = applyFocusVisibility();
  // Ultra 需求2加强：聚焦关了就不该再有摘走的节点；开着且勾了硬摘则立刻按当前状态摘
  // （2027-01-01 性能刀：把上一步算好的活跃集透传下去，不再扫第二遍全图）
  try { syncFocusHard(r?.active); } catch (error) { console.warn(`[${EXTENSION_NAME}] 聚焦硬摘同步失败`, error); }
  // Ultra 需求（2027-01-01）：勾了「聚焦居中」且这次是开聚焦 ⇒ 把用得到的内容框进视野正中
  // （修居中偏移：只框核心集＝控制器∪当前记录，散落无主节点不参与撑框）
  if (config.focusHideUnused && config.focusCenter === true) {
    try { focusCenterView(r?.active?.coreIds); } catch (error) { console.warn(`[${EXTENSION_NAME}] 聚焦居中失败`, error); }
  }
  console.log(
    `[${EXTENSION_NAME}] 聚焦模式 ${config.focusHideUnused ? "开" : "关"}：隐藏 ${r.hidden}，恢复 ${r.shown}`
  );
  try {
    const box = document.querySelector("#wps-focus-hide");
    if (box) box.checked = config.focusHideUnused;
  } catch (error) {
    /* 面板没开着，不用管 */
  }
}

/*
 * 聚焦快捷键监听器。同跳转键的理由单独一个：清空任一键互不影响。
 */
let focusHotkeyHandler = null;

function installFocusHotkey() {
  if (focusHotkeyHandler) {
    globalThis.removeEventListener?.("keydown", focusHotkeyHandler, true);
    focusHotkeyHandler = null;
  }

  if (!config.focusHotkey) return;

  focusHotkeyHandler = (event) => {
    const { combo } = normalizeKeyEvent(event);
    if (combo !== config.focusHotkey) return;

    /*
     * 加固（2026-12-29）：以前焦点一进输入框整个监听器就放行，结果用户的
     * alt+f 在输入框里只剩外部命令生效（清红点案）。带 Alt 的组合键几乎
     * 不可能出现在正常打字里，命中了就照样拦；裸键或不含 Alt 的组合
     * （比如用户自己设成 f 或 ctrl+…）仍在输入框放行，不打扰打字。
     */
    if (isTypingTarget(event.target) && !combo.split("+").includes("alt")) return;

    if (forceGateOwns(event, combo)) return; // 总闸已抢先做过，别做两遍
    event.preventDefault();
    event.stopPropagation();
    if (config.forceHotkeys) event.stopImmediatePropagation?.(); // Ultra 需求4：强制模式掐掉同键其他插件
    setFocusModeLocal(!config.focusHideUnused);
  };

  globalThis.addEventListener?.("keydown", focusHotkeyHandler, true);
}

/*
 * 清除所有红点快捷键监听器（Ultra 需求3加强，2026-12-29）。
 * 用户原话「把红点"全取消"Alt+F 改成 Alt+D」——命中调 forgetAllMissingNodes()，
 * 和弹窗里「清除所有红点」按钮同一套摘除逻辑。同样 capture 抢先拦截、
 * 输入框里带 Alt 照拦（沿用聚焦键的加固口径）。
 */
let clearRedsHotkeyHandler = null;

function installClearRedsHotkey() {
  if (clearRedsHotkeyHandler) {
    globalThis.removeEventListener?.("keydown", clearRedsHotkeyHandler, true);
    clearRedsHotkeyHandler = null;
  }

  if (!config.clearRedsHotkey) return;

  clearRedsHotkeyHandler = (event) => {
    const { combo } = normalizeKeyEvent(event);
    if (combo !== config.clearRedsHotkey) return;

    if (isTypingTarget(event.target) && !combo.split("+").includes("alt")) return;

    if (forceGateOwns(event, combo)) return; // 总闸已抢先做过，别做两遍
    event.preventDefault();
    event.stopPropagation();
    if (config.forceHotkeys) event.stopImmediatePropagation?.(); // Ultra 需求4：强制模式掐掉同键其他插件
    if (!forgetAllMissingNodes()) {
      console.log(`[${EXTENSION_NAME}] 没有可清的红点`);
    }
  };

  globalThis.addEventListener?.("keydown", clearRedsHotkeyHandler, true);
}

/*
 * 分页快捷键：Alt+1..9 → 主节点跳到第 1..9 页。
 *
 * 单独一个监听器（同跳转键的理由）：这组键永远启用（只要 pageRoots>0），
 * 不进用户可改的两键系统，也不进冲突检查表——alt+数字不在 ComfyUI 占用里，
 * 但浏览器可能拿它切标签页，所以命中后必须 preventDefault + stopPropagation。
 */
let pagerHotkeyHandler = null;

/**
 * 一个 combo 对应跳第几页（0 起算），不相关返回 null。
 * v0.14.0 自定义快捷键：先查用户自定义表 pagerKeyMap（{"1":"alt+1",...}），
 * 没命中再回退默认 Alt+1..9。自定义优先 = 用户把某页改走后，旧默认键让位。
 */
function pagerPageForCombo(combo) {
  if (!combo) return null;
  const map = config.pagerKeyMap || {};
  for (const [pageStr, c] of Object.entries(map)) {
    if (c === combo) {
      const p = Number(pageStr) - 1;
      if (Number.isInteger(p) && p >= 0 && p <= 8) return p;
    }
  }
  const m = /^alt\+([1-9])$/.exec(combo);
  if (!m) return null;
  // 该页已被用户改绑 ⇒ 旧默认键让位（任务书「自定义后旧键不误触」）
  if (Object.prototype.hasOwnProperty.call(map, m[1])) return null;
  return Number(m[1]) - 1;
}

function installPagerHotkeys() {
  if (pagerHotkeyHandler) {
    globalThis.removeEventListener?.("keydown", pagerHotkeyHandler, true);
    pagerHotkeyHandler = null;
  }
  // v0.14.1：不再拿 pageRoots 当总闸——只要勾选了「分页快捷键」就注册，
  // 超出总页数的键在 handler 里自然不响应（下面 wanted >= pagerTotalPages）。
  if (!config.pagerHotkeysEnabled) return; // Ultra 需求4：设置页可关

  pagerHotkeyHandler = (event) => {
    if (isTypingTarget(event.target)) return;
    const { combo } = normalizeKeyEvent(event);
    const wanted = pagerPageForCombo(combo); // v0.14.0：自定义表优先，回退默认 Alt+1..9
    if (wanted === null) return;

    const target = primaryPresetNode();
    if (!target) return; // 没有主节点时不抢键，留给浏览器

    if (wanted >= pagerTotalPages(listRootKeys().length)) return; // 超出总页数不响应
    if ((target.__wpsPage || 0) === wanted) return;

    if (forceGateOwns(event, combo)) return; // 总闸已抢先做过，别做两遍
    event.preventDefault();
    event.stopPropagation();
    if (config.forceHotkeys) event.stopImmediatePropagation?.(); // 强制模式：掐掉同键的其他插件
    setNodePage(target, wanted);
    refreshPresetWidgets(target);
    app.graph?.setDirtyCanvas(true, true);
  };

  globalThis.addEventListener?.("keydown", pagerHotkeyHandler, true);
}

/** 快捷键的总开关：在鼠标位置弹出/收起面板 */
/**
 * 切换清爽模式：隐藏整条工具栏，只留预设列表。
 * 面板右上角的开关按钮和快捷键走的都是这里。
 */
function toggleCompactMode(node) {
  const store = ensureStore();
  if (!store) return false;

  store.options.hideCrudButtons = !store.options.hideCrudButtons;
  applyCrudVisibility(node);
  refreshPresetWidgets(node);
  relayoutNode(node);
  app.graph?.setDirtyCanvas(true, true);

  console.log(
    `[${EXTENSION_NAME}] ${store.options.hideCrudButtons ? "已进入清爽模式（只留预设列表）" : "已退出清爽模式"}`
  );
  return true;
}

/**
 * 一个节点能不能算出数字 id。
 *
 * 单独写出来是因为 `Number(null)` 是 0、`Number("")` 也是 0，都"有限"，
 * 直接拿 `Number.isFinite(Number(x))` 判会把没有 id 的节点当成 id=0，
 * 于是它永远排在最前面、抢走"主节点"的位置。
 */
function numericNodeId(node) {
  const raw = node?.id;
  if (raw === null || raw === undefined || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * 本工作流**唯一在用的**那个 Preset Switch 节点。
 *
 * 【为什么要挑一个而不是用"列表里的第一个"】
 * `getAllNodes()` 返回的是 `graph._nodes`，而 litegraph 的"置顶"操作
 * （点一下节点就会 bringToFront）会把节点在数组里挪位置 —— 用"第一个"
 * 当主节点，用户点一下另一个节点，主节点就换人了，面板和按钮会跟着搬家。
 *
 * 【为什么按 id 最小】
 * 节点 id 是只增不减的，先放下的那个 id 一定更小，而且删掉别的节点、
 * 拖动、置顶都不会改变它 —— 这是画布上唯一稳定的"谁先来"。
 *
 * `extra` 用来把"还没进 graph 的节点"也算进来：ComfyUI 是先调
 * `onNodeCreated()`、再 `graph.add(node)`，在 onNodeCreated 里看 graph
 * 是看不到自己的。
 */
function primaryPresetNode(extra = null) {
  const pool = allPresetNodes().filter(Boolean);
  if (extra && extra.type === TARGET_NODE_NAME && !pool.includes(extra)) {
    pool.push(extra);
  }
  if (!pool.length) return null;

  const numbered = pool.filter((n) => numericNodeId(n) !== null);
  const list = numbered.length ? numbered : pool;

  let best = list[0];
  for (const n of list) {
    if (numericNodeId(n) !== null && numericNodeId(best) !== null) {
      if (numericNodeId(n) < numericNodeId(best)) best = n;
    }
  }
  return best;
}

function firstPresetNode() {
  // 全插件只有这一个"当前在用的节点"概念，全部走 primaryPresetNode。
  return primaryPresetNode();
}

/** 所有 Preset Switch 节点（只有"找出多余节点"这一个用途了） */
function allPresetNodes() {
  return getAllNodes().filter((n) => n?.type === TARGET_NODE_NAME);
}

/*
 * 跳转后高亮的时长。
 *
 * 900ms 是"够看见、又不碍事"的长度：短于 600ms 容易被当成没反应，
 * 长于 1.5s 会一直挂在那儿，反倒像是选中状态没退掉。
 */
const JUMP_HIGHLIGHT_MS = 900;

/** 某个节点当前是否该画跳转高亮 */
function jumpHighlightAlpha(node) {
  const at = Number(node?.__wpsJumpAt);
  if (!Number.isFinite(at)) return 0;
  const elapsed = Date.now() - at;
  if (elapsed < 0 || elapsed > JUMP_HIGHLIGHT_MS) return 0;
  // 线性淡出；起点不设 1，留一点透明免得盖住节点边框
  return 2.5 * (1 - elapsed / JUMP_HIGHLIGHT_MS) * 0.4;
}

/**
 * 把画面移到 Preset Switch 节点上，或者把它搬到鼠标底下。
 *
 * 【用户 m05344 的原话】
 * 「ALT+Z 的意思理解错了，不是快速对齐到这个节点，而是在你鼠标放的位置上
 *   打开这个页面，或者说把它挪到这个地方直接用」
 *
 * 所以他要么想在鼠标处**开一个浮层面板**，要么想把**节点本身**挪过去。
 * 这里实现的是后者，理由是前者试过并且整体失败：
 * v0.10.0 之前用 HTML 浮层（`ctx.canvas` + `getBoundingClientRect`）在真实
 * ComfyUI 里三次失效 —— 偏移约 104px、跑到画面左上角、整层不可见。
 * 原因是 `addCustomWidget` 的绘制原点在那个控件自己的画布元素上，而
 * `mouse(event, pos)` 的 `pos` 来自 `offsetX/offsetY`，两者坐标系不同源。
 * 搬节点只是往 `node.pos` 写两个数，不碰绘制链路，没有这类风险。
 *
 * 【为什么需要"新鲜度"判断】
 * `canvas.graph_mouse` 在构造时就初始化成 `[0, 0]`，鼠标从未进过画布时它
 * 也是"有限数"，照着搬会把节点直接扔到图的原点去。所以自己挂一个
 * `pointermove` 记下最后一次在画布上的图坐标与时刻，太旧就退回居中。
 */
const POINTER_FRESH_MS = 4000;

let lastCanvasPointer = null;
let pointerTrackerBound = null;

/** 记录"鼠标最后一次在画布上的图坐标"。绑在画布元素上，只绑一次。 */
function trackCanvasPointer() {
  const el = canvasElement();
  if (!el || pointerTrackerBound === el) return;
  pointerTrackerBound = el;
  const onMove = (event) => {
    const canvas = app?.canvas;
    let xy = null;
    try {
      // 用 litegraph 自己的换算，不手算 ds.offset/scale ——
      // 手算在缩放不是 1 或者高分屏上必然错位。
      if (typeof canvas?.convertEventToCanvasOffset === "function") {
        xy = canvas.convertEventToCanvasOffset(event);
      }
    } catch (error) {
      xy = null;
    }
    if (!Array.isArray(xy) || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1])) {
      xy = Array.isArray(canvas?.graph_mouse) ? canvas.graph_mouse : null;
    }
    if (!Array.isArray(xy) || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1])) return;
    lastCanvasPointer = { x: xy[0], y: xy[1], at: Date.now() };
  };
  try {
    el.addEventListener("pointermove", onMove, { passive: true });
    el.addEventListener("mousemove", onMove, { passive: true });
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 鼠标位置跟踪没挂上，Alt+Z 会退回居中`, error);
  }
}

/** 画布那个 <canvas> 元素（不是容器 div）。 */
function canvasElement() {
  try {
    return app?.canvas?.canvas || document.querySelector("#graph-canvas") || null;
  } catch (error) {
    return null;
  }
}

/**
 * 当前视口在"图坐标"里覆盖的矩形；拿不到就返回 null。
 *
 * 与 `viewportCenter()` 同一套换算，只是这里要的是宽高而不是中心点。
 */
function viewportRect() {
  try {
    const canvas = app?.canvas;
    const ds = canvas?.ds;
    const el = canvas?.canvas;
    if (!ds || !el) return null;
    const scale = Number(ds.scale) || 1;
    const dpr = Number(globalThis?.devicePixelRatio) || 1;
    const width = (Number(el.width) || 0) / (scale * dpr);
    const height = (Number(el.height) || 0) / (scale * dpr);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    return { left: -ds.offset[0], top: -ds.offset[1], width, height };
  } catch (error) {
    return null;
  }
}

/**
 * 把节点搬到鼠标底下，顺便夹进可视范围。
 *
 * 夹取是为了"能在鼠标处直接用"：不夹的话，鼠标靠近画布右边或下边时
 * 节点会有一半留在屏幕外，看起来就像又出 bug 了。
 * 节点比可视区还大时**不夹**（那会把左上角推到负数、反而更糟）。
 */
function moveNodeToPointer(node, pointer) {
  const size = Array.isArray(node?.size) ? node.size : [480, 200];
  const nodeW = Number(size[0]) || 480;
  const nodeH = Number(size[1]) || 200;

  let x = Number(pointer.x);
  let y = Number(pointer.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;

  const view = viewportRect();
  if (view && view.width > nodeW + 16 && view.height > nodeH + 16) {
    const margin = 8;
    x = Math.min(Math.max(x, view.left + margin), view.left + view.width - nodeW - margin);
    y = Math.min(Math.max(y, view.top + margin), view.top + view.height - nodeH - margin);
  }

  try {
    node.pos = [x, y];
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] 搬动节点失败`, error);
    return false;
  }
  return true;
}

function jumpToPresetNode() {
  /*
   * 只认主节点。
   *
   * 以前是"在所有 Preset Switch 节点里挑离视口中心最近的那个"——那套逻辑
   * 是给多节点同步时代写的。现在全工作流只有一个节点在干活，多余的那些
   * 已经退休、连面板都被摘掉了，把画面搬到一个退休节点上毫无意义。
   */
  const target = primaryPresetNode();
  if (!target) {
    console.warn(`[${EXTENSION_NAME}] 当前工作流里没有 Preset Switch 节点，跳转快捷键无效`);
    return false;
  }

  const canvas = app?.canvas;
  if (!canvas) {
    console.warn(`[${EXTENSION_NAME}] 拿不到画布，无法跳转`);
    return false;
  }

  trackCanvasPointer();

  /*
   * 鼠标刚在画布上出现过 → 搬过去；否则退回居中。
   *
   * 退回这一支是必需的：鼠标停在侧边栏、对话框或者画布之外时，
   * 记下的坐标是旧的，照着搬会跑到用户没在看的地方。
   */
  const fresh =
    lastCanvasPointer && Date.now() - Number(lastCanvasPointer.at) <= POINTER_FRESH_MS;
  let moved = false;
  if (fresh) moved = moveNodeToPointer(target, lastCanvasPointer);

  if (!moved) {
    if (typeof canvas.centerOnNode !== "function") {
      console.warn(`[${EXTENSION_NAME}] 画布不支持 centerOnNode，也无法搬运节点`);
      return false;
    }
    try {
      canvas.centerOnNode(target);
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] centerOnNode 失败`, error);
      return false;
    }
  }

  // 选中它：用户接着多半就是要操作它，顺手选中省一次点击。
  // 用 `selectNodes` 而不是直接写 selected_nodes —— 后者得自己维护
  // canvas.current_node 和选中框，漏一步就是"看着选中了其实没选中"。
  try {
    const graph = getGraph();
    if (graph && typeof graph.selectNodes === "function") graph.selectNodes([target], false);
    else if (canvas) canvas.selectNodes?.([target], false);
  } catch (error) {
    /* 选中失败不影响跳转本身，别因此中断 */
  }

  target.__wpsJumpAt = Date.now();
  app.graph?.setDirtyCanvas(true, true);

  console.log(
    `[${EXTENSION_NAME}] ${moved ? "已把" : "已移到"} Preset Switch 节点 #${target.id ?? "?"} ` +
      `${moved ? "搬到鼠标处" : "（鼠标不在画布上，退回居中）"}`
  );
  return true;
}

/** 当前视口中心在"图坐标"里的位置；拿不到就退到 0,0（等于只比节点之间的距离） */
function viewportCenter() {
  try {
    const canvas = app?.canvas;
    const ds = canvas?.ds;
    const el = canvas?.canvas;
    if (!ds || !el) return [0, 0];
    const scale = Number(ds.scale) || 1;
    const dpr = Number(globalThis?.devicePixelRatio) || 1;
    const w = Number(el.width) || 0;
    const h = Number(el.height) || 0;
    // 与 LGraphCanvas.centerOnNode 同一套换算，反过来解出视口中心的图坐标
    return [-ds.offset[0] + w / 2 / (scale * dpr), -ds.offset[1] + h / 2 / (scale * dpr)];
  } catch (error) {
    return [0, 0];
  }
}

/** 把整个面板收起来，节点只剩标题栏（备用动作，默认不绑快捷键） */
function togglePanelCollapsed() {
  const node = firstPresetNode();
  if (!node) return false;

  const willHide = !node.__wpsPanelHidden;
  node.__wpsPanelHidden = willHide;

  if (willHide) {
    for (const [key, btn] of overlay.buttons) {
      if (key.startsWith(`${node.id ?? "?"}::`)) btn.style.display = "none";
    }
  } else {
    scheduleOverlaySync(node);
  }

  relayoutNode(node);
  console.log(
    `[${EXTENSION_NAME}] 面板${willHide ? "已收起（只留标题栏）" : "已展开"}`
  );
  return true;
}

/** 快捷键触发的动作：默认切清爽模式 */
function runHotkeyAction() {
  const node = firstPresetNode();
  if (!node) {
    console.warn(`[${EXTENSION_NAME}] 当前工作流里没有 Preset Switch 节点，快捷键无效`);
    return;
  }

  if (config.hotkeyAction === "collapse") {
    togglePanelCollapsed();
  } else {
    toggleCompactMode(node);
  }
}

/* ------------------------------------------------------------------ *
 *  面板绘制
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 *  分页（需求4）：九页＝九个各自独立的容器，每条根模式自己记「住第几页」。
 * ------------------------------------------------------------------ */

/**
 * 总页数：恒为 9（对应 Alt+1..9）。pageRoots=0（关掉分页）时恒为 1。
 * 页数仍然不跟数据量挂钩（2026-12-31 原话「你可以1-9切过去都是空白页，里面空的也行」照旧保留），
 * 但**每一页各自独立、各装 config.pageRoots 条**。
 * 判据随需求改（第 2 次）——2027-01-02 用户原话
 * 「你可以在1里面建一个，你可以在2里面建两个，你可以在3里面第三页里面建4个……每个页面的数量是固定的」
 * ⇒ 一条预设住在哪一页，由「在哪一页点的新增」决定并写进 store（字段 page），不按序号算；
 *   config.pageRoots 是这一页的固定容量，只在「新增」时当闸门；显示只认归属，永不按容量截断（不丢条目）。
 * 第 1 版判据作废（用 pageIndexAt 按序号切片装填）：那样做不到「第 3 页只放 4 个」，
 *   而且条目多于 9×每页数量 时 slice 会把尾巴截掉＝预设藏在看不见的地方。
 * 唯一兜底：page 值非法（越界/非数字）的老数据，按现有顺序一次性补齐，谁都不许没页可住。
 */
const PAGER_PAGE_SLOTS = 9;

function pagerTotalPages(rootCount) {
  const size = config.pageRoots || 0;
  if (!size) return 1;
  return PAGER_PAGE_SLOTS;
}

/** 第 index 条根模式落在哪一页（0 起算）：每页 size 条；装不进前 8 页的一律归第 9 页。
 *  自 v0.20.8 起只给「老数据一次性迁移」用，显示不再走序号。 */
function pageIndexAt(index, size) {
  if (!size) return 0;
  const p = Math.floor(index / size);
  return p > PAGER_PAGE_SLOTS - 1 ? PAGER_PAGE_SLOTS - 1 : p;
}

/** 这条根模式自己声明住哪一页（0 起算）：没写过或值非法 → null（交给迁移兜底） */
function explicitRootPage(rootKey) {
  const rec = ensureStore()?.presets?.[rootKeyOf(String(rootKey))];
  const p = rec?.page;
  if (typeof p !== "number" || !Number.isFinite(p)) return null;
  const i = Math.floor(p);
  if (i < 0 || i > PAGER_PAGE_SLOTS - 1) return null;
  return i;
}

/**
 * 老图兼容（一次性）：给所有没写 page 的根模式按当前顺序补上归属并落盘。
 * 效果＝升级前后看到的分布一模一样（现有这 10 条 / 每页数量 10 ⇒ 全部留在第 1 页）。
 */
function ensureRootPages() {
  const store = ensureStore();
  if (!store) return false;
  const size = config.pageRoots || 0;
  let fixed = 0;
  listRootKeys().forEach((k, i) => {
    const rec = store.presets[k];
    if (!rec || explicitRootPage(k) !== null) return;
    rec.page = pageIndexAt(i, size);
    fixed += 1;
  });
  if (fixed) {
    try {
      app.graph?.setDirtyCanvas(true, false);
    } catch (error) {}
    console.log(`[${EXTENSION_NAME}] 分页归属迁移：${fixed} 条根模式补上 page 字段`);
  }
  return fixed > 0;
}

/** 某一页显示的根模式：只认归属，不按容量截断（永不丢条目）；pageRoots=0（关分页）时全给 */
function pagerSliceRoots(allRoots, page) {
  const size = config.pageRoots || 0;
  if (!size) return allRoots;
  const p = Math.min(PAGER_PAGE_SLOTS - 1, Math.max(0, Math.floor(Number(page) || 0)));
  return allRoots.filter((k) => (explicitRootPage(k) ?? 0) === p);
}

/** 某个 key 所在页（0 起算） */
function pageOfKey(key) {
  const size = config.pageRoots || 0;
  if (!size) return 0;
  const declared = explicitRootPage(key);
  if (declared !== null) return declared;
  const i = listRootKeys().indexOf(rootKeyOf(key));
  if (i < 0) return 0;
  return pageIndexAt(i, size);
}

/** 切页（自动钳位）。返回是否真的变了 */
function setNodePage(node, page) {
  const total = pagerTotalPages(listRootKeys().length);
  const next = Math.min(total - 1, Math.max(0, Math.floor(Number(page) || 0)));
  const cur = node.__wpsPage || 0;
  if (next === cur) return false;
  node.__wpsPage = next;
  return true;
}

function buildPanelModel(node) {
  const activeKey = currentKeyOfNode(node);
  const activeRoot = rootKeyOf(activeKey);
  const hideCrud = !!ensureStore()?.options?.hideCrudButtons;

  const rows = [];
  let index = 0;

  /*
   * 分页切片：
   * - 生效预设变了 → 自动翻到它所在的那一页（新增/切换后不用手找）。
   * - 手动翻页不改 activeKey，所以停在别的页看不会被"拉回去"。
   * - 页数变少（删了预设）时钳位，防止停在空白页。
   */
  ensureRootPages(); // 老数据首次进面板：补齐页归属，保证谁都不消失
  const allRoots = listRootKeys();
  const totalPages = pagerTotalPages(allRoots.length);
  /*
   * 【不再自动跳页】（2026-12-31 用户原话「做任何操作总会切回第一页这不对」）：
   * 原来只要生效预设一变（记录/切换/新增都算），就把面板翻到它所在页。
   * 新语义下生效预设恒落在第 1~2 页，于是人站在第 3~9 页做任何操作都被拽回前面。
   * 现在页码只由你自己控制（Alt+1..9 / ◀▶ / 自定义跳页键），面板不抢。
   */
  node.__wpsLastActiveKey = activeKey;
  let page = Math.min(totalPages - 1, Math.max(0, node.__wpsPage || 0));
  node.__wpsPage = page;
  const pageSize = config.pageRoots || 0;
  const roots =
    pageSize && totalPages > 1 ? pagerSliceRoots(allRoots, page) : allRoots;

  for (const rootKey of roots) {
    const children = listChildKeys(rootKey);
    const isActiveRoot = rootKey === activeRoot;
    // 展开状态按"每一条预设各自记"，不是只有当前生效的那条才展开。
    // 否则点「新增预设」之后，之前展开的子模式会整片消失，看着像"全被关掉了"。
    const isExpanded = !!(node.__wpsExpanded || {})[rootKey];

    rows.push({
      kind: "preset",
      key: rootKey,
      label: getPresetName(rootKey),
      selected: rootKey === activeKey,
      activeRoot: isActiveRoot,
      hasChildren: children.length > 0,
      expanded: isExpanded,
      state: computePresetState(rootKey),
      missing: Array.isArray(ensureStore()?.presets?.[rootKey]?.missing_nodes)
        ? ensureStore().presets[rootKey].missing_nodes.length
        : 0,
      band: index % 2 === 0,
    });
    index += 1;

    if (isExpanded) {
      for (const childKey of children) {
        rows.push({
          kind: "preset",
          key: childKey,
          label: getPresetName(childKey),
          selected: childKey === activeKey,
          activeRoot: false,
          hasChildren: false,
          expanded: false,
          state: computePresetState(childKey),
          missing: Array.isArray(ensureStore()?.presets?.[childKey]?.missing_nodes)
            ? ensureStore().presets[childKey].missing_nodes.length
            : 0,
          child: true,
          band: index % 2 === 0,
        });
        index += 1;
      }
    }
  }

  // 分页条：只有一页时不占位置
  if (totalPages > 1) {
    /*
     * 折到其他页的预设里，有"待记录"的必须在这条上露出来：
     * 面板会自动翻到当前生效预设所在页（上面 :6812），一页又只装 config.pageRoots 条，
     * 于是别的预设的黄点根本不在屏幕上 —— 用户看到的正是"红点给改没了"（2026-12-30）。
     */
    const onPage = new Set(roots);
    let offDirty = 0;
    for (const rk of allRoots) {
      if (onPage.has(rk)) continue;
      if (computePresetState(rk) === STATE_DIRTY) offDirty += 1;
      for (const ck of listChildKeys(rk)) {
        if (computePresetState(ck) === STATE_DIRTY) offDirty += 1;
      }
    }
    rows.push({
      kind: "pager",
      page: page + 1,
      totalPages,
      offDirty,
      onPageCount: roots.length, // 本页实住条数
      cap: pageSize,              // 本页固定容量（设置里的「每页数量」）
    });
  }

  // 面板右上角的小开关 + 分隔线
  rows.push({ kind: "divider" });
  rows.push({
    kind: "header",
    activeKey,
    hideCrud,
    state: computePresetState(activeKey),
    activeMissing: Array.isArray(ensureStore()?.presets?.[activeKey]?.missing_nodes)
      ? ensureStore().presets[activeKey].missing_nodes.length
      : 0,
  });

  // 清爽模式开关：圆形按钮，放在整条列表的下方、原生按钮的上方。
  // 表头那条不再放它 —— 位置太靠上不好点，也把状态文字挤窄了。
  rows.push({
    kind: "toolbar",
    hideCrud,
    hotkey: config.hotkey,
  });

  return rows;
}

function buildPanelSignature(node, rows) {
  const parts = rows.map((row) => {
    if (row.kind === "preset") {
      return `${row.key}|${row.label}|${row.selected ? 1 : 0}|${row.hasChildren ? 1 : 0}` +
        `|${row.expanded ? 1 : 0}|${row.missing}|${row.child ? 1 : 0}|${row.state}`;
    }
    if (row.kind === "header") {
      return `H|${row.activeKey}|${row.hideCrud ? 1 : 0}|${row.activeMissing}` +
        `|${row.state}`;
    }
    if (row.kind === "toolbar") {
      return `T|${row.hideCrud ? 1 : 0}|${row.hotkey || ""}`;
    }
    if (row.kind === "pager") {
      return `P|${row.page}/${row.totalPages}|${row.offDirty || 0}|${row.onPageCount || 0}/${row.cap || 0}`;
    }
    return "D";
  });
  return parts.join("::");
}

function panelRowHeight(row) {
  if (row.kind === "divider") return DIVIDER_HEIGHT;
  if (row.kind === "header") return HEADER_HEIGHT;
  if (row.kind === "toolbar") return TOOLBAR_HEIGHT;
  return ROW_HEIGHT;
}

function panelHeightOf(rows) {
  let h = PANEL_PADDING * 2;
  for (const row of rows) h += panelRowHeight(row);
  return h;
}

function drawPanel(ctx, node, widgetWidth, y, rows) {
  node.__wpsLastPanelDrawY = y;

  // Ultra 需求2：拉远时把面板**内容**也按同一个系数放大（字号/行高一起跟上）。
  // 下面整段仍然用"设计单位"写（x=10、width、rowY、各种 fontSize 一律不动），
  // 只在 save() 之后套一次画布变换 ⇒ 内部所有绘制与 measureText 自洽。
  // widgetWidth 是画布给的**实际**宽度，所以换算成设计宽度要除回去。
  const f = panelContentFactor();
  const x = 10;
  const width = Math.max(180, (widgetWidth - 20 * f) / f);
  const hideCrud = !!ensureStore()?.options?.hideCrudButtons;

  const listHeight = panelHeightOf(rows);
  const totalHeight = listHeight;

  // 真实绘制时的事实，体检报告要用 —— 这些值只有在真机上才拿得到
  node.__wpsLastDrawFacts = {
    widgetWidth,
    panelWidth: width,
    drawY: y,
    panelHeight: totalHeight,
    nodeSize: Array.isArray(node.size) ? [...node.size] : node.size,
    widgetCount: node.widgets?.length,
    hideCrud,
    at: Date.now(),
  };

  // 画布的当前变换矩阵：`drawY` 到底是节点内坐标还是已经带了平移，
  // 光看代码分不清（两种写法都能自圆其说）。这里直接把矩阵记下来，
  // 配合"控件自己的 y"就能判定面板内容有没有整体偏移。
  try {
    const tm = ctx.getTransform ? ctx.getTransform() : null;
    if (tm) {
      node.__wpsLastDrawFacts.transform = {
        a: +tm.a.toFixed(4),
        d: +tm.d.toFixed(4),
        e: +tm.e.toFixed(2),
        f: +tm.f.toFixed(2),
      };
      const cvs = ctx.canvas;
      const el = nodeWidgetCanvasEl || cvs;
      node.__wpsLastDrawFacts.canvas = cvs ? { w: cvs.width, h: cvs.height } : null;
      node.__wpsLastDrawFacts.canvasElem = el
        ? { w: Math.round(el.clientWidth || 0), h: Math.round(el.clientHeight || 0) }
        : null;
      // 面板左上角（本地坐标 y）落在画布上的真实像素位置：
      // 两者差得多，就说明面板内容相对控件框整体偏了。
      node.__wpsLastDrawFacts.canvasPixelOfPanelTop = tm.f + y * tm.d;
    }
  } catch (error) {
    node.__wpsLastDrawFacts.transform = `（读不到：${String(error)}）`;
  }

  const dotCx = x + width - 20;

  ctx.save();

  if (f !== 1) {
    // 一次变换搞定整块内容：x 从节点左边算起（左右缩进跟着放大），
    // y 锚在面板顶边 —— y 本身是画布给的实际坐标，不能再乘 f。
    // 设计点 p → 实际：x 轴 p*f；y 轴 y + (p-y)*f。
    ctx.translate(0, y * (1 - f));
    ctx.scale(f, f);
  }

  ctx.beginPath();
  ctx.rect(x - 4, y - 4, width + 8, totalHeight + 8);
  ctx.clip();

  // 外框
  ctx.fillStyle = "#1e1e1e";
  ctx.strokeStyle = "#3a3a3a";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, width, totalHeight, 6);
  ctx.fill();
  ctx.stroke();

  const dragState = node.__wpsPanelDragState || null;

  // 几何统一从 panelGeomOf 取（同一份数据也供命中使用），这里只做绘制
  const geom = panelGeomOf(node, y);

  let cy = y + PANEL_PADDING;

  for (const row of rows) {
    const h = panelRowHeight(row);
    const rowY = cy;
    cy += h;

    if (row.kind === "divider") {
      ctx.strokeStyle = "#3a3a3a";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 8, rowY + Math.floor(h / 2) + 0.5);
      ctx.lineTo(x + width - 8, rowY + Math.floor(h / 2) + 0.5);
      ctx.stroke();
      continue;
    }

    if (row.kind === "header") {
      ctx.font = "11px Arial";
      ctx.textBaseline = "alphabetic";

      // 左侧：状态点 + 状态文字（未记录 / 待记录 / 已记录）
      const sc = STATE_COLORS[row.state] || STATE_COLORS[STATE_UNRECORDED];
      const statusDotX = x + 14;

      ctx.beginPath();
      ctx.arc(statusDotX, rowY + h / 2, 4, 0, Math.PI * 2);
      ctx.fillStyle = sc.dot;
      ctx.fill();

      ctx.font = "12px Arial";
      ctx.fillStyle = sc.text;
      const stateLabel = `${sc.label} · 当前 ${row.activeKey}`;
      ctx.fillText(stateLabel, statusDotX + 10, rowY + h * 0.66);
      const stateTextW = ctx.measureText(stateLabel).width;

      // 右侧：版本号（清爽切换按钮已移到下方工具栏，这里空间留给状态文字）
      ctx.font = "9px Arial";
      const versionLabel = `v${PLUGIN_VERSION}`;
      const versionW = ctx.measureText(versionLabel).width;
      const versionRight = x + width - 8;
      if (versionRight - versionW - (statusDotX + 10 + stateTextW) > 12) {
        ctx.fillStyle = "#5f656d";
        ctx.fillText(versionLabel, versionRight - versionW, rowY + h * 0.62);
      }
      continue;
    }

    if (row.kind === "pager") {
      // ◀ 第 x/y 页 ▶（左右箭头是按钮，中间页码只读）
      ctx.textBaseline = "alphabetic";
      ctx.font = "12px Arial";
      ctx.fillStyle = row.page <= 1 ? "#5f656d" : "#c9ced4";
      ctx.fillText("◀", x + 16, rowY + h * 0.68);
      ctx.fillStyle = row.page >= row.totalPages ? "#5f656d" : "#c9ced4";
      const nextLabel = "▶";
      ctx.fillText(nextLabel, x + width - 16 - ctx.measureText(nextLabel).width, rowY + h * 0.68);
      const pageLabel = `第 ${row.page}/${row.totalPages} 页`;
      const pw = ctx.measureText(pageLabel).width;
      ctx.fillStyle = "#9aa0a8";
      ctx.fillText(pageLabel, x + (width - pw) / 2, rowY + h * 0.68);
      // 其他页还有待记录 ⇒ 翻页行左端亮黄点并写出条数（不然看着像"没有改动"）
      if (row.offDirty > 0) {
        const sc = STATE_COLORS[STATE_DIRTY];
        const dotX = x + width - 16 - ctx.measureText(nextLabel).width - 16;
        ctx.beginPath();
        ctx.arc(dotX, rowY + h / 2, 4, 0, Math.PI * 2);
        ctx.fillStyle = sc.dot;
        ctx.fill();
        ctx.font = "10px Arial";
        const hint = `另有 ${row.offDirty} 条待记录`;
        ctx.fillStyle = sc.text;
        ctx.fillText(hint, dotX - ctx.measureText(hint).width - 6, rowY + h * 0.64);
      }
      continue;
    }

    /*
     * 只画真正的预设行。
     *
     * 这里必须显式挡一道：`divider` 行没有 `key`/`label`，一旦漏下来，
     * 下面 `String(row.key)` 会得到字符串 "undefined"，
     * 于是"序号"和"名字"两段都画出 `undefined` 八个字母 ——
     * 而且正好落在底部圆形开关上面一行，看起来就是"多出来一块、字叠在一起"。
     */
    if (row.kind !== "preset") continue;

    // 普通预设行
    const isDraggingRow = !!dragState?.active && row.key === dragState.fromKey;
    const isDropTarget = !!dragState?.active && row.key === dragState.overKey;

    if (row.selected) {
      ctx.fillStyle = "#9aa0a8";
      ctx.fillRect(x + 6, rowY + 2, width - 12, h - 4);
    } else if (isDraggingRow) {
      ctx.fillStyle = "#3a4350";
      ctx.fillRect(x + 6, rowY + 2, width - 12, h - 4);
    } else if (row.band) {
      ctx.fillStyle = "#232323";
      ctx.fillRect(x + 6, rowY + 2, width - 12, h - 4);
    }

    if (isDropTarget && dragState.fromKey !== dragState.overKey) {
      ctx.strokeStyle = "#79a9ff";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 6, rowY + 2, width - 12, h - 4);
    }

    // 展开箭头（只给有子模式的父模式）
    if (row.hasChildren) {
      ctx.fillStyle = row.selected ? "#111111" : "#c9ced4";
      ctx.font = "11px Arial";
      ctx.fillText(row.expanded ? "▼" : "▶", x + 11, rowY + h * 0.68);
    }

    // 行文字：行首保留序号（0 / 0.1 / 1 …），便于和 preset_index 对照
    ctx.font = "13px Arial";
    if (row.selected) {
      ctx.fillStyle = "#111111";
    } else if (isDraggingRow) {
      ctx.fillStyle = "#e9edf5";
    } else if (row.child) {
      ctx.fillStyle = "#c3c8ce";
    } else {
      ctx.fillStyle = "#dfdfdf";
    }

    const prefix = row.child ? "└ " : "";
    const textX = row.hasChildren ? x + 26 : row.child ? x + 20 : x + 12;

    // 序号单独一段：等宽字体，颜色比名字淡一档
    const indexLabel = String(row.key);
    ctx.font = "bold 13px Consolas, monospace";
    const indexWidth = ctx.measureText(indexLabel).width;
    const indexColor = row.selected ? "#333333" : row.child ? "#8f959c" : "#a8aeb5";
    const nameX = textX + indexWidth + 8;

    // 行尾右侧：状态点在最右；有缺失节点时，缺失标记在它左边
    const hasMissing = row.missing > 0;
    const statusDotX = x + width - 20;
    const missingX = x + width - 46;
    // 文字右边界只看**画出来**的圆，不看点击区 —— 点击区是可以比圆大一圈的，
    // 但文字不该为它让位置（DOT_HIT 一放大，名字就被白白截短一截）
    const rightEdge = hasMissing ? missingX - DOT_RADIUS - 4 : statusDotX - 10;
    const available = rightEdge - nameX;

    ctx.font = "13px Arial";
    let text = `${prefix}${row.label}`;
    if (ctx.measureText(text).width > available) {
      let cut = text;
      while (cut.length > 1 && ctx.measureText(`${cut}…`).width > available) {
        cut = cut.slice(0, -1);
      }
      text = `${cut}…`;
    }

    // 空间够就"序号 + 名字"两段画，太窄则退回只画名字
    if (available > 24) {
      ctx.font = "bold 13px Consolas, monospace";
      ctx.fillStyle = indexColor;
      ctx.fillText(indexLabel, textX, rowY + h * 0.68);

      ctx.font = "13px Arial";
      if (row.selected) {
        ctx.fillStyle = "#111111";
      } else if (isDraggingRow) {
        ctx.fillStyle = "#e9edf5";
      } else if (row.child) {
        ctx.fillStyle = "#c3c8ce";
      } else {
        ctx.fillStyle = "#dfdfdf";
      }
      ctx.fillText(text, nameX, rowY + h * 0.68);
    } else {
      ctx.fillText(text, textX, rowY + h * 0.68);
    }

    // 状态点：暗红=未记录 / 黄=待记录 / 绿=已记录
    const sc = STATE_COLORS[row.state] || STATE_COLORS[STATE_UNRECORDED];
    ctx.beginPath();
    ctx.arc(statusDotX, rowY + h / 2, 4, 0, Math.PI * 2);
    // 选中行也保持状态本色（之前被改成灰色，看起来像"没有状态"）
    ctx.fillStyle = sc.dot;
    ctx.fill();

    // 缺失节点标记：暗红点 + 感叹号，点它打开"缺了什么"的窗口
    if (hasMissing) {
      ctx.beginPath();
      ctx.arc(missingX, rowY + h / 2, DOT_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = "#b3352f";
      ctx.fill();
      ctx.strokeStyle = "#ff8a80";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "#ffe3e0";
      ctx.font = "bold 11px Arial";
      // 有多个缺失时显示数量，比单纯感叹号信息量大
      const markLabel = row.missing > 1 ? String(row.missing) : "!";
      ctx.fillText(markLabel, missingX - (markLabel.length > 1 ? 5 : 2), rowY + h * 0.63);
    }
  }

  // 底部那条：圆形清爽 / 完整模式开关（表头不再放，位置太高不好点）
  if (geom.toolbar) {
    const tr = geom.toolbar;
    const on = !!hideCrud; // true = 当前是清爽模式
    const rowIsLast = rows.length > 0 && rows[rows.length - 1].kind === "toolbar";
    if (rowIsLast) {
      ctx.strokeStyle = "#3a3a3a";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 8, tr.y + 0.5);
      ctx.lineTo(x + width - 8, tr.y + 0.5);
      ctx.stroke();
    }

    // 圆：清爽=实心绿，完整=空心灰
    ctx.beginPath();
    ctx.arc(tr.cx, tr.cy, tr.r, 0, Math.PI * 2);
    ctx.fillStyle = on ? "#3f6f4a" : "#2f3339";
    ctx.fill();
    ctx.strokeStyle = on ? "#7fd396" : "#5a6068";
    ctx.lineWidth = on ? 2 : 1.5;
    ctx.stroke();

    // 圆里画状态符号：清爽模式一个"▣"，完整模式一个"⤢"
    ctx.fillStyle = on ? "#e8f5ec" : "#c3c8ce";
    ctx.font = "bold 12px Arial";
    ctx.textAlign = "center";
    ctx.fillText(on ? "▣" : "⤢", tr.cx, tr.cy + 4);
    ctx.textAlign = "left";

    // 圆右边：说明文字 + 快捷键提示。
    // 文字一律经过"放得下才画"的判断，否则窄节点上会盖到圆上（以前就是这样）。
    // 画字前把对齐和字体都显式设一遍：这里是复用外部传进来的 ctx，
    // 不能假设上一段绘制留下的状态（曾经因此画出一团重叠的字）。
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const labelX = tr.cx + tr.r + 12;
    const textRight = x + width - 10;
    const keyLabel = hotkeyLabel(config.hotkey);

    // 先量快捷键提示，量完再决定说明文字能用多少宽度
    let keyW = 0;
    if (keyLabel) {
      ctx.font = "10px Consolas, monospace";
      keyW = ctx.measureText(keyLabel).width;
    }

    ctx.font = "12px Arial";
    const compactLabel = on ? "清爽模式 · 点它展开工具栏" : "完整模式 · 点它收起工具栏";
    let labelW = ctx.measureText(compactLabel).width;
    const labelBudget = textRight - labelX - (keyW ? keyW + 10 : 0);

    // 把这一段真正画了什么记下来：实机上"文字糊成一团"时，
    // 光看截图分不清是字号、对齐、还是画了两遍 —— 这里留铁证。
    const tint = {
      labelX,
      textRight,
      labelBudget,
      keyW,
      labelW,
      chosen: null,
      drawn: [],
    };

    // 文字的"禁区"：左边不能让给圆（圆占 x..labelX），右边不能出面板，
    // 上下各留 4px 不越过这一行。越界的一律裁掉。
    const textClip = {
      x: labelX - 4,
      y: tr.y + 3,
      w: Math.max(0, textRight - labelX + 4),
      h: Math.max(1, tr.h - 6),
    };
    const tintDraw = (text, font, align, fill, tx, ty) => {
      // 每一笔都关在自己的矩形里。以前只靠"量出来的宽度够不够"来判断，
      // 只要有一处量错（字体没生效、变换不是 1:1、系统缺字回退字形变宽），
      // 文字就会越界盖到圆上，实机看到的就是"两个字叠在一起"。
      // 裁一下子，越界部分直接不画 —— 这是最后一道保险。
      ctx.save();
      ctx.beginPath();
      ctx.rect(textClip.x, textClip.y, textClip.w, textClip.h);
      ctx.clip();
      ctx.font = font;
      ctx.textAlign = align;
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = fill;
      ctx.fillText(text, tx, ty);
      ctx.restore();
      tint.drawn.push({ text, font, align, x: Math.round(tx), y: Math.round(ty) });
    };
    node.__wpsLastToolbarText = tint;

    if (labelW <= labelBudget) {
      tint.chosen = "full";
      tintDraw(compactLabel, "12px Arial", "left", on ? "#9fdcae" : "#c3c8ce", labelX, tr.cy + 4);
    } else {
      // 放不下完整说明就退到短文案；再放不下就只留圆本身
      const shortLabel = on ? "清爽模式" : "完整模式";
      labelW = ctx.measureText(shortLabel).width;
      if (labelW <= labelBudget) {
        tint.chosen = "short";
        tintDraw(shortLabel, "12px Arial", "left", on ? "#9fdcae" : "#c3c8ce", labelX, tr.cy + 4);
      } else {
        tint.chosen = "none";
      }
    }

    if (keyLabel && labelW > 0) {
      const keyX = labelX + labelW + 10;
      if (keyX + keyW <= textRight) {
        tintDraw(keyLabel, "10px Consolas, monospace", "left", "#5f656d", keyX, tr.cy + 4);
      }
    }

    // 交还给外部绘制前恢复成默认值
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
  }

  // 把这份布局信息交给浮层同步使用（画布坐标，未经变换）
  // Ultra 需求2：上面套了 f 倍变换，所以这里必须写**实际**尺寸，
  // 否则读它的人拿到的是设计值、和屏幕上的面板对不上。
  node.__wpsPanelLayout = {
    panelTop: y,
    panelHeight: totalHeight * f,
    listHeight: listHeight * f,
    panelX: x * f,
    panelWidth: width * f,
    dotCanvasX: dotCx * f,
    contentFactor: f,
  };


  ctx.restore();
}

/* ------------------------------------------------------------------ *
 *  面板交互
 * ------------------------------------------------------------------ */

/**
 * 面板几何的唯一来源。
 *
 * 绘制和命中都从这里取坐标，所以不存在"画在 A、判定在 B"的问题，
 * 也不依赖绘制时机 —— 哪怕这一帧还没重绘，命中区照样算得出来。
 * baseY = 面板顶边在目标坐标系里的 y（画布绘制时传 y，命中时传 0）。
 */
function panelGeomOf(node, baseY = 0) {
  const rows = node.__wpsPanelRows || [];
  // Ultra 需求2：node.size 已经被缩放补偿放大成 基准×f，而本函数算的、
  // hitTestLocal 判的、drawPanel 画的都是**设计坐标**（绘制端另套 ctx.scale(f,f)）。
  // 所以这里必须和 drawPanel 用同一条换算式除回 f —— 之前直接拿 node.size[0]，
  // 导致"画在窄的一条、命中判定按宽 f 倍的一条"⇒ 拉远之后整块点击区错位，
  // 用户症状＝图4「聚焦模式回不去」（点不到那一行）。
  const f = panelContentFactor();
  /*
   * 宽度必须和 drawPanel 用**同一个输入**，否则"画在 A、判在 B"。
   * drawPanel 拿的是 LiteGraph 传进来的控件宽（画布空间），换算式是
   *   width = (widgetWidth - 20f) / f                                   —— @drawPanel
   * 这里以前写的是 `(node.size[0] / f)` 再套同一条式子，等于除了两次 f：
   *   width = node.size[0]/f² - 20                                      ⇒ f=2、外框 600 时
   *   画出 280 宽、命中只有 130 宽 ⇒ 每行右半边（状态点/红点/整行）点不上。
   * 现在直接取绘制那一帧记下的实测控件宽（__wpsLastDrawFacts.widgetWidth），
   * 拿不到就退回外框宽，两种情况都只除一次 f。
   */
  const drawnW = Number(node.__wpsLastDrawFacts?.widgetWidth);
  const widgetWidth = Number.isFinite(drawnW) && drawnW > 0 ? drawnW : (Number(node.size?.[0]) || 300);
  const x = 10;
  const width = Math.max(180, (widgetWidth - 20 * f) / f);

  const geom = {
    x,
    width,
    baseY,
    panelHeight: panelHeightOf(rows),
    rowRects: {},       // 整行（点它切换预设）
    expanderRects: {},  // 展开箭头
    missingRects: {},   // 缺失节点红点（点它开窗口）
    statusDotRects: {}, // 行尾状态点
    header: null,
    toolbar: null,
    compactRect: null,  // 圆形清爽开关
    pagerRect: null,    // 分页条（◀ 第x/y页 ▶）
  };

  let cy = baseY + PANEL_PADDING;

  for (const row of rows) {
    const h = panelRowHeight(row);
    const rowY = cy;
    cy += h;

    if (row.kind === "header") {
      geom.header = {
        y: rowY,
        h,
        stateDotX: x + 14,
        stateDotY: rowY + h / 2,
      };
      continue;
    }
    if (row.kind === "toolbar") {
      // 圆形清爽开关：靠左，坐在"新增预设"按钮的正上方
      const r = 11;
      const cx0 = x + 22;
      const cy0 = rowY + h / 2;
      geom.toolbar = { y: rowY, h, cx: cx0, cy: cy0, r };
      geom.compactRect = {
        x: cx0 - r - 5,
        y: cy0 - r - 5,
        w: (r + 5) * 2,
        h: (r + 5) * 2,
      };
      continue;
    }
    if (row.kind === "pager") {
      geom.pagerRect = { y: rowY, h };
      continue;
    }
    if (row.kind !== "preset") continue;

    const statusDotX = x + width - 20;
    const missingX = x + width - 46;

    geom.rowRects[row.key] = { x: x + 6, y: rowY, w: width - 12, h };
    // 状态点是只读的（没有点击行为），这里保持 20px 的小框，
    // 免得和右边放大到 DOT_HIT 的缺失红点命中区叠在一起
    geom.statusDotRects[row.key] = {
      x: statusDotX - 10,
      y: rowY + (h - 20) / 2,
      w: 20,
      h: 20,
    };

    if (row.hasChildren) {
      geom.expanderRects[row.key] = { x: x + 8, y: rowY, w: 16, h };
    }
    if (row.missing > 0) {
      /*
       * 点击区比画出来的点大一大圈（40 vs 直径 16），手感宽松些。
       *
       * 必须建在这里、不能只靠 hitTestLenient：hitTestLocal 的 rowRects
       * 横跨整行，只要 x 落在行里就一定先返回 "row"，宽松命中那条路
       * 实际上永远走不到。
       */
      geom.missingRects[row.key] = {
        x: missingX - DOT_HIT / 2,
        y: rowY + (h - DOT_HIT) / 2,
        w: DOT_HIT,
        h: DOT_HIT,
      };
    }
  }

  return geom;
}

/** 兼容旧调用：只要行命中区 */
function buildRowRects(node) {
  return panelGeomOf(node, 0).rowRects;
}

function hitTest(node, pos) {
  const drawY = node.__wpsLastPanelDrawY;
  if (typeof drawY !== "number") return null;

  // drawPanel 用"面板局部坐标"（从 0 起算），但 mouse 回调给的坐标在不同
  // ComfyUI 版本里可能是控件画布内部坐标（多了 drawY 偏移）。与其猜，
  // 不如让两种解释各自算一遍，谁落在面板实际高度内就信谁。
  //
  // Ultra 需求2：绘制端套了 f 倍变换 ⇒ 鼠标给的是**实际**像素，必须先除回
  // 设计单位再喂给 geom/hitTestLocal（它们一直算的是设计坐标）。
  // 范围判定用实际高度，容差也保持实际像素，手感不变。
  const f = panelContentFactor();
  const panelH = panelHeightOf(node.__wpsPanelRows || []) * f;
  const xDesign = pos[0] / f;
  const candidates = [];
  const shiftedActual = pos[1] - drawY;
  const rawActual = pos[1];

  // 优先选"落在面板范围内"的那种解释
  const shiftedOk = shiftedActual >= -2 && shiftedActual <= panelH + 2;
  const rawOk = rawActual >= -2 && rawActual <= panelH + 2;

  if (shiftedOk && !rawOk) candidates.push(shiftedActual / f);
  else if (rawOk && !shiftedOk) candidates.push(rawActual / f);
  else if (shiftedOk && rawOk) candidates.push(shiftedActual / f, rawActual / f);
  else candidates.push(shiftedActual / f, rawActual / f); // 都不在范围内也试一遍，交给宽松命中兜底

  for (const localY of candidates) {
    const hit = hitTestLocal(node, xDesign, localY);
    if (hit) return hit;
  }

  // 兜底：整行右侧区域也算点到缺失标记
  for (const localY of candidates) {
    const hit = hitTestLenient(node, xDesign, localY);
    if (hit) return hit;
  }

  return null;
}

/** 宽松命中：点在行尾那一带（状态点 / 缺失红点附近）时也算点了红点 */
function hitTestLenient(node, x, localY) {
  const geom = panelGeomOf(node, 0);
  const rows = node.__wpsPanelRows || [];

  for (const row of rows) {
    if (row.kind !== "preset" || !(row.missing > 0)) continue;
    const rect = geom.rowRects[row.key];
    if (!rect) continue;
    if (localY < rect.y || localY >= rect.y + rect.h) continue;
    // 缺失红点画在 x + width - 46 处。严格命中已经覆盖它左右各 DOT_HIT/2，
    // 这里再往外放 10px 当保险 —— 用户 m06099 报过"点不上"。
    // 行尾那一带本来也没有别的用途（状态点是只读的），放宽不会抢走别的操作。
    const dotX = geom.x + geom.width - 46;
    const slack = DOT_HIT / 2 + 10;
    if (x < dotX - slack || x > dotX + slack) continue;
    return { kind: "missing", key: row.key };
  }
  return null;
}

function hitTestLocal(node, xIn, localY) {
  const x = xIn;
  const rows = node.__wpsPanelRows || [];

  const inside = (rect) =>
    !!rect && x >= rect.x && x <= rect.x + rect.w && localY >= rect.y && localY <= rect.y + rect.h;

  // 全部几何从模型实时算，不再读绘制时留下的缓存 —— 这就是"时灵时不灵"的根因
  const geom = panelGeomOf(node, 0);

  // 圆形清爽开关（现在画在列表下方那一行）
  if (inside(geom.compactRect)) return { kind: "compact" };

  // 分页条：左端 ◀、右端 ▶（中间文字是只读的页码）
  if (geom.pagerRect) {
    const pr = geom.pagerRect;
    if (localY >= pr.y && localY <= pr.y + pr.h) {
      if (x >= geom.x + 6 && x <= geom.x + 42) return { kind: "pagerPrev" };
      if (x >= geom.x + geom.width - 42 && x <= geom.x + geom.width - 6)
        return { kind: "pagerNext" };
    }
  }

  // 缺失节点标记优先（它在最右边那一带，和状态点挨着）
  for (const [key, rect] of Object.entries(geom.missingRects)) {
    if (inside(rect)) return { kind: "missing", key };
  }

  // 展开箭头
  for (const [key, rect] of Object.entries(geom.expanderRects)) {
    if (inside(rect)) return { kind: "expander", key };
  }

  // 普通行（点行切换预设）
  for (const row of rows) {
    if (row.kind !== "preset") continue;
    const rect = geom.rowRects[row.key];
    if (!rect) continue;
    if (localY >= rect.y && localY < rect.y + rect.h) {
      return { kind: "row", key: row.key, row };
    }
  }
  return null;
}

function handlePanelMouse(node, event, pos) {
  // DOM 浮层模式：命中交给原生 DOM 事件，画布侧一律不接
  if (domPanelActive(node)) return false;
  const rows = node.__wpsPanelRows || [];
  if (!rows.length) return false;

  const isDown = event?.type === "pointerdown" || event?.type === "mousedown";
  const isMove = event?.type === "pointermove" || event?.type === "mousemove";
  const isUp = event?.type === "pointerup" || event?.type === "mouseup";
  if (!isDown && !isMove && !isUp) return false;

  const hit = hitTest(node, pos);

  if (isMove) {
    const dragState = node.__wpsPanelDragState;
    if (dragState?.active && hit?.kind === "row") {
      dragState.overKey = hit.key;
      dragState.moved = dragState.moved || dragState.overKey !== dragState.fromKey;
      app.graph?.setDirtyCanvas(true, true);
      return true;
    }
    return false;
  }

  if (isDown) {
    if (hit?.kind === "compact") return true; // 抬手时切换
    if (hit?.kind === "missing") return true; // 抬手时弹窗
    if (hit?.kind === "expander") return true;
    if (hit?.kind === "pagerPrev" || hit?.kind === "pagerNext") return true; // 抬手时翻页

    if (hit?.kind === "row") {
      node.__wpsPanelDragState = {
        active: true,
        fromKey: hit.key,
        overKey: hit.key,
        moved: false,
      };
      return true;
    }
    return false;
  }

  // pointerup
  const dragState = node.__wpsPanelDragState;

  if (dragState?.active) {
    const fromKey = dragState.fromKey;
    const overKey = dragState.overKey;
    const moved = dragState.moved && overKey && overKey !== fromKey;
    node.__wpsPanelDragState = null;

    if (moved) {
      const ok = movePresetIndex(fromKey, overKey);
      if (!ok) {
        refreshPresetWidgets(node);
        return true;
      }
      switchPreset(node, overKey);
      return true;
    }
  }

  if (hit?.kind === "pagerPrev" || hit?.kind === "pagerNext") {
    setNodePage(node, (node.__wpsPage || 0) + (hit.kind === "pagerNext" ? 1 : -1));
    refreshPresetWidgets(node);
    app.graph?.setDirtyCanvas(true, true);
    return true;
  }

  if (hit?.kind === "compact") {
    toggleCompactMode(node);
    return true;
  }

  if (hit?.kind === "missing") {
    showMissingNodesDialog(node, hit.key);
    return true;
  }

  // 三角：只负责展开/收起，不改变当前生效的模式
  if (hit?.kind === "expander") {
    const key = hit.key;
    const root = rootKeyOf(key);
    node.__wpsExpanded = node.__wpsExpanded || {};
    node.__wpsExpanded[root] = !node.__wpsExpanded[root];

    refreshPresetWidgets(node);
    app.graph?.setDirtyCanvas(true, true);
    return true;
  }

  if (hit?.kind === "row") {
    const key = hit.key;
    const now = Date.now();
    const lastAt = node.__wpsPanelLastClickAt || 0;
    const lastKey = node.__wpsPanelLastClickKey;
    const isDoubleClick = lastKey === key && now - lastAt <= 320;

    node.__wpsPanelLastClickAt = now;
    node.__wpsPanelLastClickKey = key;

    if (isDoubleClick) {
      promptRenamePreset(node, key, event);
      return true;
    }

    // 点父模式行的文字：切到该模式，并顺带展开它的子模式
    if (!isChildKey(key) && listChildKeys(key).length) {
      node.__wpsExpanded = node.__wpsExpanded || {};
      node.__wpsExpanded[key] = true;
    }

    switchPreset(node, key);
    return true;
  }

  return false;
}

/* ------------------------------------------------------------------ *
 *  切换 / 刷新
 * ------------------------------------------------------------------ */

/**
 * 给 canvas.prompt 造一个能安全读坐标的锚点对象（修复弹层飞顶，2027-01-01）。
 * 有真鼠标坐标就用它；没有就退到画布元素中心，最差退到窗口中心。
 */
function normalizePromptAnchor(canvas, triggerEvent) {
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  let x = num(triggerEvent?.clientX);
  let y = num(triggerEvent?.clientY);

  if (x == null || y == null) {
    const el = canvas?.element;
    const rect =
      typeof el?.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
    const w = num(rect?.width);
    const h = num(rect?.height);
    x = w != null ? Math.round((num(rect.left) || 0) + w / 2) : Math.round(window.innerWidth / 2);
    y = h != null ? Math.round((num(rect.top) || 0) + h / 2) : Math.round(window.innerHeight / 2);
  }

  return {
    type: typeof triggerEvent?.type === "string" ? triggerEvent.type : "click",
    clientX: x,
    clientY: y,
    canvasX: num(triggerEvent?.canvasX) ?? x,
    canvasY: num(triggerEvent?.canvasY) ?? y,
    stopPropagation() {},
    preventDefault() {},
  };
}

function promptRenamePreset(node, key = null, triggerEvent = null) {
  const target = key == null ? currentKeyOfNode(node) : String(key);
  if (!ensureStore()?.presets?.[target]) {
    console.warn(`[${EXTENSION_NAME}] preset ${target} not found, cannot rename`);
    return false;
  }

  const currentName = getPresetName(target);
  const canvas = app.canvas;
  if (typeof canvas?.prompt !== "function") {
    console.warn(`[${EXTENSION_NAME}] canvas.prompt unavailable, rename aborted`);
    return false;
  }

  /*
   * 修复（2027-01-01）：前端 1.59.15 的 canvas.prompt 第 4 参会被直接读
   * event.clientX / clientY 用来定位弹层。传 null 会当场抛
   * "Cannot read properties of null (reading 'clientX')"，而 .graphdialog 已经
   * append 到 body、只是没来得及定位 ⇒ 停在默认 top:10/left:10，看起来就是
   * 「重命名输入框飞到屏幕最顶上」。这里统一归一化：有鼠标坐标就用它，
   * 没有就退到画布中心，保证 prompt 拿到的永远是一个能读出数字的对象。
   */
  const anchorEvent = normalizePromptAnchor(canvas, triggerEvent);

  uiLogEvent("rename+", `preset=${target} 打开重命名输入框`);
  canvas.prompt(
    "Rename Preset 重命名预设",
    currentName,
    (value) => {
      if (!setPresetName(target, value)) return;
      refreshPresetWidgets(node);
    },
    anchorEvent
  );

  /*
   * 修复（2027-01-01 用户截图 pic-0101-0218）：宿主给 .graphdialog 的是
   * position:fixed; z-index:1500，而 DOM 列表面板 .wpd-panel 是 z-index:2001
   * ⇒ 弹层被面板盖住半截、点不动（实测中心命中 BUTTON.wpd-btn）。
   * 只把"我们自己打开的这一个"提到面板之上，不改宿主样式、不改面板层级。
   */
  const dialogs = document.querySelectorAll(".graphdialog");
  const dlg = dialogs[dialogs.length - 1];
  if (dlg) dlg.style.setProperty("z-index", "2100", "important");

  return true;
}

/*
 * 【聚焦模式提示 toast】（原文案保留给"需要用户先退聚焦"的场景复用）
 * 注意：聚焦下切预设本身已不再走拦截——见下方 switchPreset 的安全流程。
 */
function focusSwitchBlockToast(toastText) {
  const old = document.getElementById("wps-img-toast");
  if (old) old.remove();
  const box = document.createElement("div");
  box.id = "wps-img-toast";
  box.style.cssText =
    "position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:100000;" +
    "max-width:min(720px,92vw);padding:8px 14px;border-radius:10px;" +
    "background:#2a241f;border:1px solid #6b573d;color:#f1ece8;font-size:13px;" +
    "box-shadow:0 6px 24px rgba(0,0,0,.45);";
  box.textContent =
    toastText ||
    "当前处于聚焦模式，请先退出聚焦模式再切换记录 / Exit Focus Mode before switching presets";
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 4000);
}

/*
 * 【安全流程：聚焦下切预设＝先退聚焦再切】（2027-01-01 用户指定，取代"直接拒绝"）
 * 1) setFocusModeLocal(false)：完整图恢复（节点/组/连线/位置/widgets 全回）；
 * 2) 走原有切换链（__forcePass 放行，此时聚焦已关，收敛循环自然不跑）；
 * 3) 切完复核目标记录集是否都在图上：齐 → 重新开启聚焦重算摘谁；
 *    不齐 → 保持退出状态并提示，绝不留下"缺 N 个节点"的残缺视图。
 */
function switchPreset(node, key) {
  const target = String(key);

  if (config.focusHideUnused === true && !switchPreset.__forcePass) {
    switchPreset.__forcePass = true;
    try {
      setFocusModeLocal(false);
      switchPreset(node, target);
    } finally {
      switchPreset.__forcePass = false;
    }
    const trackedIds = Object.keys(ensureStore()?.presets?.[target]?.nodes || {});
    const stillMissing = trackedIds.filter((id) => !app.graph?.getNodeById?.(Number(id)));
    if (!stillMissing.length) {
      setFocusModeLocal(true);
    } else {
      console.warn(`[${EXTENSION_NAME}] 切到 preset ${target} 后仍缺 ${stillMissing.length} 个记录节点，保持退出聚焦`);
      focusSwitchBlockToast(
        "已退出聚焦模式并切换记录，请按需重新开启聚焦 / Exited Focus Mode after switching the record. Re-enable it when needed"
      );
    }
    return;
  }

  if (!isPresetInputLinked(node)) {
    setIndexWidgetValue(node, normalizeIndex(rootKeyOf(target)));
  }

  let { missing } = applyPresetHierarchy(target);

  syncActiveKey(node, target);
  node.__wpsLastAppliedIndex = normalizeIndex(rootKeyOf(target));

  /*
   * 【方案1：聚焦下收敛循环】（2026-12-31 用户指定双算＋同日纠正"必须通用"）
   * 聚焦硬摘的摘/装存在轮间时序抖动，任何工作流都可能出现"这一遍还没轮到装回"。
   * 所以不写死两遍：**重复"装回→套状态→停放→核对"直到缺失为空或名单不再变化**
   * （= 收敛），上限 3 轮防呆。applyStateToNode/停放/装回都可重入，幂等。
   * 这是与工作流内容无关的通用收敛，不针对任何具体节点。
   */
  if (focusHardActive()) {
    /*
     * 完整判据（2026-12-31 探针抓到"记着但停着"漏装后修正）：
     * 收敛目标＝当前预设的记录集 ⊆ 图上 ∪ 真缺失。
     * 「记录里该有、此刻却还躺在停放区」的节点（stuck）和真缺失一样，
     * 都必须再来一遍装回；只看 missing 会被停放豁免骗成 0 而提前收工。
     */
    const stuckIds = () => {
      const parkedRec = parkEnabled() ? (parkStore()?.nodes || {}) : {};
      const tracked = Object.keys(ensureStore()?.presets?.[target]?.nodes || {});
      return tracked.filter((id) => !app.graph?.getNodeById?.(Number(id)) && parkedRec[String(id)]);
    };
    let prevFp = "";
    for (let pass = 2; pass <= 3; pass += 1) {
      const stuck = stuckIds();
      if (!missing.length && !stuck.length) break; // 记录全部在图上：收敛
      try {
        const again = applyPresetHierarchy(target);
        if (!again.ok) break;
        missing = again.missing;
      } catch (error) {
        console.warn(`[${EXTENSION_NAME}] 聚焦收敛第 ${pass} 遍失败（保留上一遍结果）`, error);
        break;
      }
      const fp = [...missing.map((e) => nodeInfoOf(e).id), ...stuckIds()].sort().join(",");
      const afterStuck = stuckIds().length;
      if (fp === prevFp && !afterStuck) break; // 名单与停放都稳定：继续算也不会好
      prevFp = fp;
    }
    const leftoverStuck = stuckIds();
    if (leftoverStuck.length) {
      console.error(
        `[${EXTENSION_NAME}] preset ${target} 收敛后仍有 ${leftoverStuck.length} 个记录节点停在停放区 → ${leftoverStuck.join(", ")}`
      );
    }
    if (missing.length) {
      // 通用诊断：真到收敛上限还缺的，把是谁直接打出来（任何工作流适用）
      console.error(
        `[${EXTENSION_NAME}] preset ${target} 收敛后仍缺 ${missing.length} 个节点 → ` +
          missing.map((e) => `${nodeInfoOf(e).title || "?"}#${nodeInfoOf(e).id}(${nodeInfoOf(e).type || "?"})`).join(", ")
      );
    }
  }

  if (isChildKey(target)) {
    node.__wpsExpanded = node.__wpsExpanded || {};
    node.__wpsExpanded[rootKeyOf(target)] = true;
  }

  if (missing.length) {
    console.warn(
      `[${EXTENSION_NAME}] preset ${target} is missing ${missing.length} node(s):`,
      missing
    );
  }

  refreshPresetWidgets(node);
}

/* ------------------------------------------------------------------ *
 *  界面清爽模式
 *
 *  工具栏的六个按钮现在是 HTML 浮层，清爽模式只是让浮层不再渲染它们，
 *  同时把容器高度收掉工具栏那一块。
 * ------------------------------------------------------------------ */

/**
 * 布局自检：照着 ComfyUI 的 _arrangeWidgets 算一遍，看会不会算出 NaN。
 *
 * 起因：面板控件的 computeSize 以前写成 `width - 20`，而 ComfyUI 调的是
 * computeSize()（不传宽度）→ 宽度那一项算出 NaN。测试里因为传了宽度参数，
 * 一直没发现。
 *
 * 这里只做算术，不依赖画布，返回问题清单（空数组 = 正常）。
 */
function layoutCheck(node) {
  const problems = [];
  const widgets = Array.isArray(node?.widgets) ? node.widgets : [];

  let cursor = 0;
  for (const widget of widgets) {
    if (!widget) continue;

    // 隐藏的控件不参与布局
    if (widget.type === "hidden" && widget.computeSize) {
      const h = widget.computeSize(480)?.[1];
      if (!Number.isFinite(h)) problems.push(`${widget.name || widget.type}: 隐藏控件高度不是有限数`);
      continue;
    }
    if (widget.type === "hidden") continue;

    let h;
    if (typeof widget.computeSize === "function") {
      // 关键：和 ComfyUI 一样不传参数调一次，这正是当初出错的地方
      const bare = widget.computeSize();
      if (!Array.isArray(bare) || !Number.isFinite(bare[0]) || !Number.isFinite(bare[1])) {
        problems.push(
          `${widget.name || widget.type}: computeSize() 不传宽度时返回 ${JSON.stringify(bare)}（宽/高必须是有限数）`
        );
        continue;
      }
      h = bare[1];
    } else {
      h = 20; // NODE_WIDGET_HEIGHT 的近似值，只用于走查
    }

    cursor += h + 4; // _arrangeWidgets 里每次 +4
    if (!Number.isFinite(cursor)) {
      problems.push(`${widget.name || widget.type}: 累加后的控件 y 变成非有限数`);
      break;
    }
  }

  return problems;
}

/**
 * 运行时体检：把面板和每个控件按钮的真实布局状态打出来。
 *
 * 用途：实机上"按钮看不见"这类问题，只有真实运行环境的数据能定位。
 * 加载后会自动跑一次，报告同时存进 globalThis.__wpsLastReport；
 * 想手动再跑一次就在控制台执行 __wpsDiag()。
 */
function diagnose(node) {
  // 不传参数时自己找：先看有没有编辑器里选中/已注入按钮的节点，最后再看 store 里记的
  const target =
    node ||
    (getAllNodes() || []).find((n) => n && n.type === TARGET_NODE_NAME && n.__wpsButtonsInjected) ||
    (getAllNodes() || []).find((n) => n && n.type === TARGET_NODE_NAME);

  if (!target) {
    const msg = "没找到 Preset Switch 节点 —— 先在画布上放一个，再执行 __wpsDiag()";
    console.log(`[${EXTENSION_NAME}] ${msg}`);
    globalThis.__wpsLastReport = msg;
    return msg;
  }

  // 收成一份纯文本报告：console.table 截图看不清，整段复制也方便
  const lines = [];
  /*
   * 报告里要打一堆对象，`String(obj)` 只会得到 "[object Object]" —— 用户贴回来
   * 的关键信息就全丢了（工具栏文字实测、几何、注入记录都是对象）。
   * 所以统一走 JSON，且必须容错：这些对象里可能有循环引用。
   */
  const dump = (value) => {
    if (value === undefined) return "（无）";
    if (value === null || typeof value !== "object") return String(value);
    try {
      return JSON.stringify(value);
    } catch (error) {
      return `（无法序列化：${String(error)}）`;
    }
  };
  const say = (...parts) => lines.push(parts.map((p) => dump(p)).join(" "));

  const rows = target.__wpsPanelRows || [];
  const panel = target.__wpsPresetPanelWidget;
  const store = ensureStore();

  say(`[${EXTENSION_NAME}] ===== 布局体检 v${PLUGIN_VERSION} =====`);
  say("节点 id:", target.id, " size:", target.size, " 选中:", !!target.is_selected);
  say("清爽模式 hideCrudButtons:", !!store?.options?.hideCrudButtons);
  say("面板收起 __wpsPanelHidden:", !!target.__wpsPanelHidden);
  say("行数:", rows.length, " 行类型:", rows.map((r) => r.kind).join(" > "));
  say("行高明细:", rows.map((r) => `${r.kind}:${panelRowHeight(r)}`).join(" "));
  say("面板高 panelHeightOf:", panelHeightOf(rows));
  say("面板 computeSize() [宽,高]:", panel?.computeSize ? panel.computeSize() : "（没有面板控件）");
  say("上次真实绘制:", target.__wpsLastDrawFacts || "（还没画过 —— 面板没被绘制！）");
  say("布局兜底是否触发过:", target.__wpsLastHeal || "（没触发，布局是自洽的）");
  say("按钮补齐记录:", target.__wpsLastInjectReport || "（还没跑过）");
  say("注入/刷新异常:", target.__wpsLastInjectError || "（没有，注入链是干净的）");

  // 按钮数量核对：少了就直接点名，不用再靠截图数
  const wantIds = WIDGET_BUTTONS.map((s) => s.id);
  const haveIds = (target.widgets || [])
    .filter((w) => w && w.__wpsControlButton)
    .map((w) => w.__wpsControlButton);
  const missingIds = wantIds.filter((id) => !haveIds.includes(id));
  say(`按钮数量: 应有 ${wantIds.length} 个，实际 ${haveIds.length} 个`);
  if (missingIds.length) {
    say(`  缺少: ${missingIds.join(", ")}`);
    say(`  节点上全部控件名: ${(target.widgets || []).map((w) => w?.name).join(" | ")}`);
  }

  say("布局自检告警:", layoutCheck(target));

  say("--- 控件列表 ---");
  for (const [i, w] of (target.widgets || []).entries()) {
    say(
      `  ${i}. ${String(w.name || "").slice(0, 26)} | id=${w.__wpsControlButton || "-"} | type=${w.type} | ` +
        `hidden=${!!w.hidden} | y=${w.y} | h=${w.computedHeight}`
    );
  }

  say("--- 面板几何 ---");
  try {
    const geom = panelGeomOf(target, 0);
    say("  宽:", geom.width, " 面板高:", geom.panelHeight, " baseY:", geom.baseY);
    say("  行矩形:", geom.rowRects);
    say("  圆形开关矩形:", geom.compactRect);
    say("  表头:", geom.header, " 底部条:", geom.toolbar);
    // 工具栏文字到底画在哪、画了什么 —— 实机上"文字糊成一团"的唯一铁证
    say("  工具栏文字实测:", target.__wpsLastToolbarText || "（这一段还没画过）");
  } catch (error) {
    say("  取几何失败:", String(error));
  }

  const problems = layoutCheck(target);

  /*
   * --- 上色通道探针 ---
   *
   * 结论（前端 1.53.6，已由 bundle 源码证实）：
   * 按钮的底色读 `this.background_color`、文字读 `this.text_color`、
   * 边框调 `this.getOutlineColor()` —— 而这三样在 BaseWidget 原型上
   * **全是只读取值器**，返回 `litegraph()` 里的常量（#222 / #DDD / #666）。
   * 写 `widget.color` / `bgcolor` / `fillStyle` 一点用都没有（没人读）。
   * 唯一有效的办法是在实例上盖同名取值器，见 paintWidget()。
   *
   * 这里保留探针，是因为"哪个字段才真正控制按钮外观"是**版本相关**的：
   * 升级 ComfyUI 之后跑一次 __wpsDiag，就能看出通道有没有变。
   */
  const recordWidget = (target.widgets || []).find((w) => w?.__wpsControlButton === "record");
  if (recordWidget) {
    const own = [];
    const keys = [
      "name", "label", "type", "value",
      "color", "bgcolor", "fillStyle",
      "background_color", "text_color", "outline_color", "getOutlineColor",
    ];
    for (const key of keys) {
      let owner = "(自身)";
      let shape = "(数据属性)";
      let writable = "-";
      let current;
      let cursor = recordWidget;
      let depth = 0;
      let found = false;
      while (cursor && depth < 8) {
        const descriptor = Object.getOwnPropertyDescriptor(cursor, key);
        if (descriptor) {
          owner = depth === 0 ? "(自身)" : `原型${depth}`;
          if (descriptor.get || descriptor.set) {
            shape = `getter=${!!descriptor.get} setter=${!!descriptor.set}`;
            writable = descriptor.set ? "可写" : "只读(getter-only)";
          } else {
            shape = "(数据属性)";
            writable = descriptor.writable ? "可写" : "只读(writable:false)";
          }
          try {
            current = cursor[key];
          } catch (error) {
            current = `(读取抛错 ${String(error).slice(0, 40)})`;
          }
          found = true;
          break;
        }
        cursor = Object.getPrototypeOf(cursor);
        depth += 1;
      }
      if (!found) {
        owner = "(不存在)";
        writable = "-";
        current = undefined;
      }
      own.push(`${key}: ${dump(current)} @ ${owner} ${shape} ${writable}`);
    }
    say("--- 上色通道探针（记录按钮）---");
    for (const line of own) say("  " + line);
    say("  我们自己盖上去的颜色(__wpsPaint):", recordWidget.__wpsPaint || "（没盖过）");
    say("  记录按钮当前文案:", recordWidget.name, " 状态:", recordWidget.__wpsState);
  }

  if (!Array.isArray(target.widgets) || target.widgets.length < 2) {
    problems.push(`控件数量异常：只有 ${target.widgets?.length ?? 0} 个（应为 8 个：面板 + 7 按钮）`);
  }
  const answer = problems.length ? `发现 ${problems.length} 个问题：${problems.join("；")}` : "布局自检通过";
  say(`[${EXTENSION_NAME}] ===== 体检结束：${answer} =====`);

  const report = lines.join("\n");
  console.log(report);
  globalThis.__wpsLastReport = report;
  return answer;
}

function applyCrudVisibility(node) {
  if (!Array.isArray(node?.widgets)) return;
  const hide = !!ensureStore()?.options?.hideCrudButtons;
  /*
   * DOM 浮层模式：底部那排带色按钮已经在 HTML 面板里画了一份，
   * 节点上再留一份就是屏幕上两份底栏 —— 所以 DOM 模式下**全部**收掉，
   * 连设置按钮也收（面板底栏自带设置入口，出口没丢）。节点只剩标题栏当锚点。
   */
  const domMode = domPanelActive(node);
  for (const widget of node.widgets) {
    if (!widget?.__wpsControlButton) continue;
    /* 清爽模式＝只留预设列表＋分页（2026-12-31 用户拍板，判据随需求改第 1 次）：
       自绘回落路径同样全收，出口是画布上的圆形开关 / DOM 底栏的整行按钮，不会没有退路。 */
    const keep = !domMode && !hide;
    if (widget.__wpsOriginalType === undefined) widget.__wpsOriginalType = widget.type;

    if (keep) {
      if (widget.type !== widget.__wpsOriginalType) widget.type = widget.__wpsOriginalType;
      // 隐藏期间清掉的可见性标记，恢复时必须一起还回来
      if (widget.__wpsHiddenSize) {
        widget.hidden = false;
        widget.computedDisabled = false;
        // 恢复时必须有原来的 computeSize，不能一律 delete ——
        // 万一这个控件原本自带 computeSize，删掉就等于把它的尺寸函数弄丢了。
        if (widget.__wpsSavedComputeSize) widget.computeSize = widget.__wpsSavedComputeSize;
        else delete widget.computeSize;
        delete widget.__wpsSavedComputeSize;
        // ComfyUI 的 _arrangeWidgets 会把高度缓存在 computedHeight 上，
        // 隐藏期间它是 0；不清掉的话恢复后仍然按 0 高布局（按钮叠在一起/看不见）。
        delete widget.computedHeight;
        widget.y = undefined;
        widget.last_y = undefined;
        widget.__wpsHiddenSize = false;
      }
    } else {
      // 只记一次，避免把"隐藏用的 computeSize"当成原始实现存下来
      if (!widget.__wpsHiddenSize) {
        widget.__wpsSavedComputeSize = widget.computeSize;
        widget.__wpsHiddenSize = true;
      }
      /*
       * 这里**不能**写 widget.type = "hidden"。
       *
       * 前端 1.53.6 的绘制链是：
       *   drawWidgets → isWidgetVisible(w)  → !(collapsed || w.hidden || ...)
       *              → toConcreteWidget(w, node, false)?.drawWidget(...)
       * 也就是说：真正的可见性判据是 **widget.hidden**，而不是 type。
       * 而 instantiateConcreteWidget 的 switch 没有 default 分支，未知 type
       * 返回 undefined —— 走 `?.` 短路确实不会报错，但一旦哪天它变成有
       * default 的实现，未知 type 就会被当成能画的东西画出来。
       *
       * 更糟的是 type 被改掉之后，控件再也回不到 "button"：
       * 原生按钮的多行文字排版、按下态都挂在那个 type 上。
       * 所以隐藏改用前端自己的开关，type 保持原样。
       */
      widget.hidden = true;
      widget.computedDisabled = true;
      // 高度压成负数：_arrangeWidgets 里每次 +4，净效果刚好是 0
      widget.computeSize = () => [0, -4];
    }
  }

  node.__wpsPresetPanelSignature = null;
  node.__wpsPanelRowsChanged = true;
}

/**
 * DOM 模式与原生按钮显隐的对账。
 *
 * 只在"模式相对上次应用真的变了"那一拍才调 applyCrudVisibility ——
 * 那个函数无条件把面板签名清空并置 __wpsPanelRowsChanged，进热路径会
 * 每拍触发一次重排（节点抖动）。这里一次比较换掉整条重排。
 */
function syncDomPanelButtons(node) {
  const domMode = domPanelActive(node);
  if (node.__wpsDomBtnState === domMode) return false;
  node.__wpsDomBtnState = domMode;
  applyCrudVisibility(node);
  /* preset_index 是原生 combo、没有 __wpsControlButton 标记，上面那个循环管不到它；
     DOM 模式不收掉它，节点上就顶着一整条巨大的下拉框（列表入口已在浮层里，它只是重复信息）。 */
  applyPresetIndexVisibility(node);
  // 控件高度变了，让既有的"按内容收高"通路把节点缩回锚块（只缩不涨，收敛不抖）
  try {
    fitNodeToContent(node);
  } catch (_) {}
  return true;
}

/**
 * DOM 浮层模式下把原生 preset_index 控件收成 0 高，退出该模式时原样还回去。
 *
 * 【为什么安全】走的是前端自己的可见性开关 `widget.hidden`（见 applyCrudVisibility
 * 里那段注释：1.53.6 的判据是 w.hidden，不是 type），**不碰 type、不碰 value、
 * 不碰 widgets_values 的顺序** —— 序列化里 preset_index 仍是第 0 位，老工作流照读；
 * 外部连线改它的值仍然会触发切换（值通路没断）。
 * 高度压成 [0,-4]：_arrangeWidgets 每次 +4，净效果 0，节点因此能缩到只剩标题栏。
 */
function applyPresetIndexVisibility(node) {
  const widget = (node?.widgets || []).find((w) => w && w.name === "preset_index");
  if (!widget) return;

  if (!domPanelActive(node)) {
    if (!widget.__wpsIdxHidden) return;
    widget.hidden = false;
    widget.computedDisabled = false;
    // 必须还原它原本的 computeSize，删掉会让 combo 退回默认宽度算法
    if (widget.__wpsIdxSavedComputeSize) widget.computeSize = widget.__wpsIdxSavedComputeSize;
    else delete widget.computeSize;
    delete widget.__wpsIdxSavedComputeSize;
    delete widget.computedHeight;
    widget.y = undefined;
    widget.last_y = undefined;
    widget.__wpsIdxHidden = false;
    return;
  }

  if (widget.__wpsIdxHidden) return;
  widget.__wpsIdxSavedComputeSize = widget.computeSize;
  widget.__wpsIdxHidden = true;
  widget.hidden = true;
  widget.computedDisabled = true;
  widget.computeSize = () => [0, -4];
}

/* ------------------------------------------------------------------ *
 *  面板挂载
 *
 *  节点上只保留一个自绘容器 widget：上半是预设列表，下半是工具栏区域。
 *  列表的行点击 / 拖拽由 canvas 处理；红点、清爽模式开关、工具栏按钮
 *  都是浮在画布上的 HTML 元素，避免坐标系与缩放带来的问题。
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 *  DOM 浮层面板（config.panelDomOverlay = true 时走这条）
 *
 *  【为什么整套换掉】面板原先画在 LiteGraph 画布里 ⇒ 它占的是"画布单位"，
 *  节点外框必须被撑高去容纳它，于是画布缩放时只能靠 scale(1/scale) 这类
 *  数值补偿去追，一追就出四个病：跳大跳小 / 底部按钮压住列表 / 按钮下面
 *  大片空白 / 行增减时高度乱跳。这一版彻底放弃补偿：面板改成挂在
 *  document.body 上的 fixed 浮层，尺寸一律用正常屏幕像素，内部三段纵向
 *  flex —— 顶栏固定、中间列表自己滚、底栏按普通文档流排在列表下方
 *  （不 absolute、不负 margin、不写死居中）。节点只当锚点，不再长高。
 *
 *  【不复用 .wps-layer 那条链】:903 的注释写明那套带 scale 补偿的浮动
 *  按钮在真实 ComfyUI 里整层失效，已停用。本浮层自己挂载、自己跟随。
 * ------------------------------------------------------------------ */

const DOM_PANEL_WIDTH = 420; // 面板宽（屏幕像素，恒定，不随画布缩放）

/** DOM 模式是否对这个节点生效（异常时 fail-open 回落画布自绘） */
function domPanelActive(node) {
  if (!config.panelDomOverlay) return false;
  if (!node || node.__wpsDomPanelBroken) return false;
  return true;
}

/**
 * 顶部拖动把手的事件绑定（2026-12-31）。
 *
 * 病根：红框那条 = LiteGraph 节点标题栏，屏幕高 = NODE_TITLE_HEIGHT×画布缩放，
 * 拉远后只剩几个像素，抓不到。把手是一块 body 上的 fixed 浮层，最低给到屏幕
 * 24px（勾选「保持大小」时按 30px），按住直接写 node.pos（位移÷scale），
 * pointerdown 即 preventDefault+stopPropagation ⇒ 不会连带拖动画布/框选。
 * 松手调 app.graph.change() 标脏 ⇒ 位置正常持久化、不跳回。
 * 只处理左键；其它按键放行。不拦 wheel，滚轮照常穿透缩放画布。
 */
function bindDomPanelGrab(node, grab) {
  grab.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const scale = canvasScale();
    // 实测新前端 node.pos 是 {0:x,1:y} 对象而非数组，禁 Array.isArray；
    // 起点用 .x/.y 兼容属性读（LiteGraph 两种形态都维护），写入走 [0]/[1]。
    const px0 = Number(node?.pos?.[0]);
    const py0 = Number(node?.pos?.[1]);
    if (!Number.isFinite(scale) || scale <= 0 ||
        !node?.pos || !Number.isFinite(px0) || !Number.isFinite(py0)) return;
    const sx = e.clientX;
    const sy = e.clientY;
    try { grab.setPointerCapture(e.pointerId); } catch (error) {}
    grab.classList.add("wpd-grabbing");
    const move = (ev) => {
      try { ev.preventDefault(); } catch (error) {}
      node.pos[0] = px0 + (ev.clientX - sx) / scale;
      node.pos[1] = py0 + (ev.clientY - sy) / scale;
      try { app.canvas.setDirty(true, true); } catch (error) {}
    };
    const up = () => {
      try { grab.releasePointerCapture(e.pointerId); } catch (error) {}
      grab.classList.remove("wpd-grabbing");
      grab.removeEventListener("pointermove", move);
      grab.removeEventListener("pointerup", up);
      grab.removeEventListener("pointercancel", up);
      // 标脏图：保存/重载后位置保持，不跳回
      try { app.graph?.change?.(); } catch (error) {}
    };
    grab.addEventListener("pointermove", move);
    grab.addEventListener("pointerup", up);
    grab.addEventListener("pointercancel", up);
  });
}

function installDomPanelStyle() {
  if (document.getElementById("wpd-style")) return;
  const style = document.createElement("style");
  style.id = "wpd-style";
  /* 字号 ≥12px、命中区 ≥32px、正文对比度 ≥4.5:1（尺子 02-界面质量） */
  style.textContent = `
    .wpd-panel {
      /* 层级：宿主前端弹层实测最高 = 2001（.comfyui-split-button-popup.hover），
         设置弹窗 comfy-modal=100 / comfy-menu=999 ⇒ 面板取 2001，不再全局置顶压住设置窗口。 */
      position: fixed; z-index: 2001; box-sizing: border-box;
      /* 取消勾选「拉远保持大小」时面板要写 transform: scale(z)（见 syncDomPanelPosition）。
         浏览器默认原点是中心 ⇒ 面板会往自己盒子里缩（左边缘右移、顶边下移），
         而节点外框按左上角画 ⇒ 用户看到的"分开/像锁了缩放"。原点必须钉左上角，
         与外框同一基准（旧按钮浮层 .wps-el @L481 早就是这么写的，DOM 面板漏了）。 */
      transform-origin: top left;
      display: flex; flex-direction: column;
      width: ${DOM_PANEL_WIDTH}px; max-width: calc(100vw - 24px);
      max-height: calc(100vh - 24px);
      background: #23262b; border: 1px solid #4a4f57; border-radius: 8px;
      font: 13px/1.45 "Segoe UI", "Microsoft YaHei", Arial, sans-serif;
      color: #e6e8ea; pointer-events: auto; overflow: hidden;
      box-shadow: 0 6px 22px rgba(0,0,0,.55);
    }
    /* 顶：preset_index / 标题 —— 固定，不参与伸缩 */
    .wpd-head {
      flex: 0 0 auto; padding: 8px 10px; background: #2a2e33;
      border-bottom: 1px solid #3a3f45; font-size: 14px; color: #ffd479;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    /* 中：列表 —— 唯一会伸缩的一段，展开折叠只在这里滚 */
    .wpd-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px; }
    .wpd-row {
      display: flex; align-items: center; gap: 6px; min-height: 32px;
      padding: 0 8px; border-radius: 6px; cursor: pointer; user-select: none;
      font-size: 14px; color: #dfe3e8;
    }
    .wpd-row:hover { background: #34393f; }
    .wpd-row.wpd-sel { background: #3f6f4a; color: #f2fbf4; font-weight: 600; }
    .wpd-row.wpd-child { padding-left: 24px; font-size: 13px; }
    .wpd-label { flex: 1 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .wpd-exp {
      flex: 0 0 auto; width: 18px; text-align: center; color: #aeb4bb; font-size: 12px;
    }
    /* 行首序号：等宽、比名字淡一档 —— 与画布自绘版 L7899-7903 同一套观感，
       值就是 row.key（父项 "0" / 子项 "0.1"），便于和 preset_index 对照 */
    .wpd-idx {
      flex: 0 0 auto; min-width: 26px;
      font: bold 13px Consolas, "Courier New", monospace; color: #a8aeb5;
    }
    .wpd-row.wpd-child .wpd-idx { color: #8f959c; font-weight: 400; }
    .wpd-row.wpd-sel .wpd-idx { color: #333333; }
    .wpd-dot {
      flex: 0 0 auto; width: 12px; height: 12px; border-radius: 50%;
      background: #ff3b3b; border: 1px solid #7a1f1f; cursor: pointer;
    }
    /* 行尾状态点：暗红=未记录 / 黄=待记录 / 绿=已记录（与画布自绘版 STATE_COLORS 同源） */
    .wpd-sdot {
      flex: 0 0 auto; width: 11px; height: 11px; border-radius: 50%;
      box-shadow: inset 0 0 0 1px rgba(0,0,0,.35);
    }
    .wpd-pager {
      display: flex; align-items: center; justify-content: center; gap: 10px;
      min-height: 32px; font-size: 13px; color: #aeb4bb;
    }
    .wpd-pager .wpd-btn { flex: 0 0 auto; min-width: 36px; }
    /* 底：带色按钮区 —— 普通文档流排在列表下方，绝不 absolute 覆盖列表 */
    .wpd-foot {
      flex: 0 0 auto; padding: 8px; background: #2a2e33;
      border-top: 1px solid #3a3f45;
      display: flex; flex-direction: column; align-items: stretch; gap: 6px;
    }
    /* 彩色全宽按钮栏：每个按钮独占一行（旧 Ultra 的观感），分页的 ◀▶ 不在此列 */
    .wpd-foot .wpd-btn { width: 100%; text-align: center; }
    .wpd-btn {
      box-sizing: border-box; min-height: 32px; padding: 4px 10px;
      border-radius: 6px; border: 1px solid #454a52; background: #2f3339;
      color: #d7dbe0; font: 13px/1.3 "Segoe UI", "Microsoft YaHei", Arial, sans-serif;
      cursor: pointer; white-space: nowrap;
    }
    .wpd-btn:hover { background: #3c424a; border-color: #6a707a; color: #ffffff; }
    .wpd-btn:active { background: #262a2f; }
    /* 按下反馈（2027-01-01 用户报「点的时候没有清晰的反馈」）：
       :active 撑不过重绘 —— spec.run() 之后立刻 refreshPresetWidgets 重建 DOM，
       浏览器那一下按下态当场消失，所以必须用 JS 打一个能活过重建的类。
       白边 + 内阴影：任何底色（亮黄/暗红/绿/灰）上都看得见。 */
    .wpd-press {
      outline: 2px solid #ffffff !important;
      outline-offset: -2px;
      box-shadow: inset 0 0 0 999px rgba(255, 255, 255, 0.28) !important;
      transform: scale(0.98);
    }
    /* 一次性回执：浮在光标旁，写清「我点到了哪颗」。与面板生命周期无关。 */
    .wpd-toast {
      position: fixed; z-index: 4000; pointer-events: none;
      padding: 4px 10px; border-radius: 6px;
      background: #14171a; border: 1px solid #ffffff; color: #ffffff;
      font: bold 13px/1.3 "Segoe UI", "Microsoft YaHei", Arial, sans-serif;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.6);
      max-width: 320px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .wpd-btn.wpd-danger { border-color: #6e3a3a; color: #e8b6b6; }
    .wpd-btn.wpd-danger:hover { background: #4a2a2a; border-color: #a05050; color: #ffd9d9; }
    .wpd-foot .wpd-status { flex: 1 1 100%; font-size: 12px; color: #9aa0a8; }
    /* 顶部拖动把手（2026-12-31）：钉在面板顶边上方的独立细浮层，覆盖节点标题条区域。
       它的高度按"屏幕像素"给最低值（见 syncDomPanelPosition），画布拉远也不会缩成抓不到的细线。
       右侧留 44px 不覆盖 —— LiteGraph 原生折叠/图钉图标仍可点。 */
    .wpd-grab { position: fixed; z-index: 2000; cursor: grab; display: flex; align-items: center; }
    .wpd-grab.wpd-grabbing { cursor: grabbing; }
    /* 把手上的标题文字（2026-12-31）：原来 LiteGraph 画在标题条里的 node.title，
       拉远后被浮层盖住/缩没，这里用 DOM 按屏幕像素原样显示，一字不改。 */
    .wpd-grab-label {
      min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
      padding: 0 10px; font: bold 13px/1.2 Arial, "Microsoft YaHei", sans-serif;
      color: #e8eaed; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
      pointer-events: none; user-select: none;
    }
  `;
  document.head.appendChild(style);
}

/** 节点左上角在屏幕上的位置（fixed 定位用；与 panelAnchor 同一套画布变换） */
function domPanelScreenPos(node) {
  const canvasEl = app?.canvas?.canvas;
  const rect = canvasEl?.getBoundingClientRect?.();
  const ds = app?.canvas?.ds;
  if (!rect || !ds) return null;
  const scale = canvasScale();
  const px = Number(node?.pos?.[0]);
  const py = Number(node?.pos?.[1]);
  const ox = Number(ds.offset?.[0]);
  const oy = Number(ds.offset?.[1]);
  if (![px, py, ox, oy].every(Number.isFinite)) return null;
  return {
    left: Math.round(rect.left + (px + ox) * scale),
    top: Math.round(rect.top + (py + oy) * scale),
  };
}

/**
 * 一次性回执（2027-01-01 用户报「点下去不知道有没有点上」）。
 * 挂在 body 上的单例小条，跟着光标位置显示被点元素的文字，约 1 秒消失。
 * 与面板/按钮的重建完全无关：refreshPresetWidgets 把面板子节点清空重建也影响不到它。
 */
let wpsToastEl = null;
let wpsToastTimer = 0;
function wpsToast(text, x, y) {
  try {
    installDomPanelStyle();
    if (!wpsToastEl || !wpsToastEl.isConnected) {
      wpsToastEl = document.createElement("div");
      wpsToastEl.className = "wpd-toast";
      document.body.appendChild(wpsToastEl);
    }
    wpsToastEl.textContent = text;
    wpsToastEl.style.left = `${Math.round(Math.min(x + 14, window.innerWidth - 330))}px`;
    wpsToastEl.style.top = `${Math.round(Math.max(y - 34, 4))}px`;
    wpsToastEl.style.display = "block";
    clearTimeout(wpsToastTimer);
    wpsToastTimer = setTimeout(() => {
      if (wpsToastEl) wpsToastEl.style.display = "none";
    }, 1000);
  } catch (error) {}
}

/**
 * 面板级按下反馈：委托监听挂在常驻的 panel 上（renderDomPanel 只清它的子节点，
 * 监听不会丢），所以底栏彩色按钮、分页 ◀▶、列表行、行尾圆点一次全覆盖。
 */
function bindDomPanelPressFeedback(panel) {
  if (!panel || panel.__wpdPressBound) return;
  panel.__wpdPressBound = true;
  panel.addEventListener("pointerdown", (e) => {
    const hit = e.target?.closest?.(".wpd-btn, .wpd-row, .wpd-dot, .wpd-sdot");
    if (!hit) return;
    hit.classList.add("wpd-press");
    setTimeout(() => { try { hit.classList.remove("wpd-press"); } catch (_) {} }, 220);
  });
  panel.addEventListener("click", (e) => {
    const hit = e.target?.closest?.(".wpd-btn, .wpd-row, .wpd-dot");
    if (!hit) return;
    const label = (String(hit.textContent || "").replace(/\s+/g, " ").trim() || "按钮").slice(0, 40);
    wpsToast(`已点击 · ${label}`, e.clientX || 0, e.clientY || 0);
  });
}

function ensureDomPanel(node) {
  if (!domPanelActive(node)) return null;
  try {
    installDomPanelStyle();
    let panel = node.__wpsDomPanel;
    // React/Vue 一重建界面就会把我们的节点整块清掉 ⇒ 每轮查 isConnected 补挂
    if (panel && panel.isConnected) return panel;
    panel = document.createElement("div");
    panel.className = "wpd-panel";
    panel.dataset.wpdNode = String(node.id ?? "");
    panel.addEventListener("pointerdown", (e) => e.stopPropagation());
    panel.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
    bindDomPanelPressFeedback(panel);
    document.body.appendChild(panel);
    node.__wpsDomPanel = panel;
    // 顶部拖动把手：与面板同生命周期，被 React 清掉时一并补挂
    let grab = node.__wpsDomGrab;
    if (!grab || !grab.isConnected) {
      grab = document.createElement("div");
      grab.className = "wpd-grab";
      grab.dataset.wpdGrabNode = String(node.id ?? "");
      grab.title = "按住这里拖动面板（整条都可抓，画布拉远也保持可抓取高度）";
      // 标题文字：与 LiteGraph 标题条同源（node.title || node.type），由 syncDomPanelPosition 刷新
      const grabLabel = document.createElement("span");
      grabLabel.className = "wpd-grab-label";
      grab.appendChild(grabLabel);
      node.__wpsGrabLabel = grabLabel;
      bindDomPanelGrab(node, grab);
      document.body.appendChild(grab);
      node.__wpsDomGrab = grab;
    }
    uiLogEvent("dompanel+", `#${numericNodeId(node)}`);
    return panel;
  } catch (error) {
    node.__wpsDomPanelBroken = true;
    console.warn(`[${EXTENSION_NAME}] DOM 面板挂载失败，已回落画布自绘`, error);
    return null;
  }
}

/**
 * DOM 浮层面板自身的视觉缩放比（写进 panel.style.transform）。
 *
 * 病根（2026-12-31 定位）：`.wpd-panel` 是挂在 body 上的 fixed 层、CSS 里是
 * 固定 420px 宽，全文没有任何代码给它施加过缩放 ⇒ DOM 模式下它**永远**保持
 * 屏幕尺寸，`panelFixedOnZoomOut` 勾或不勾都一样，用户看到的就是「这个开关
 * 一直没真正做好」。这里补上真正的执行体：
 *   · 勾选 = 保持正常大小：恒 1（画布拉多远都不缩，字始终清晰）。
 *   · 未勾选 = 老行为：z 直接等于画布缩放，面板屏幕宽 = 420×scale，
 *     与普通节点（size×scale）完全同步 —— 拉远变小、推近变大。
 * 【为什么不再夹 scaleMin/scaleMax】（判据随需求改，第 17 次；用户原话
 * 「取消勾选后，右侧预设面板大小仍然锁死/没随画布缩放同步变化……没有像左侧
 * 普通节点一样同步变小/变大」）：夹下限＝scale 一旦低于 scaleMin(默认 0.8)，
 * z 就恒等于 scaleMin ⇒ 面板屏幕尺寸一动不动＝用户报的"锁死"。下限这个设置
 * 项管的是画布自绘路径的补偿（zoomFixFactor），不该拿来钳 DOM 浮层。
 * 这里只留非法值/极端值兜底（防 0 和 NaN 把面板算没）。
 * 只读 config，不写任何状态；每帧由 syncDomPanelPosition 调用。
 */
function domPanelZoom() {
  if (config.panelFixedOnZoomOut) return 1;
  const s = clampNumber(canvasScale(), 0.05, 20, 1);
  return s;
}

/** 节点标题栏的画布单位高度（面板挂在它下面，标题栏留着当拖拽把手） */
function domPanelTitleUnits() {
  const th = Number.isFinite(globalThis?.LiteGraph?.NODE_TITLE_HEIGHT)
    ? globalThis.LiteGraph.NODE_TITLE_HEIGHT
    : 30;
  return th;
}

/*
 * 位置 + 尺寸同步（每帧一次）。
 *
 * 【为什么两边都要写】用户要求「节点框和预设面板是一个整体，面板贴在节点内部、
 * 随节点边界同步」。面板是挂在 body 上的 fixed 层（屏幕像素恒定＝画布拉远不缩小），
 * 节点是画布单位 —— 只写 left/top 的话，外框该多大没人管，一旦别的代码
 * （fitNodeToContent / 原生 preset_index 收掉）把框收窄，就变成框一条杠、面板悬外面。
 * 所以这里反过来：**以面板实测尺寸为唯一真源**，把节点外框写成罩住面板的屏幕盒
 * （宽/高都除以 scale 换算回画布单位）。这样移动节点、平移缩放画布时，
 * 框跟着面板一起走、一起保持大小，两者永不分离。
 */
function syncDomPanelPosition(node) {
  const panel = node?.__wpsDomPanel;
  if (!panel || !panel.isConnected) {
    try {
      const g = node?.__wpsDomGrab;
      if (g && g.style.display !== "none") g.style.display = "none";
    } catch (error) {}
    return;
  }
  const pos = domPanelScreenPos(node);
  if (!pos) return;
  const scale = canvasScale();
  // 缩放开关的执行点（每帧一次，勾选/拉画布都当场跟上）：
  // transform-origin 是 top left ⇒ 只改视觉大小，left/top 与命中区跟着盒子走，
  // 不会出现「看得见点不动」或坐标偏移。
  const z = domPanelZoom();
  if (panel.__wpdZoom !== z) {
    panel.style.transform = z === 1 ? "" : `scale(${z})`;
    panel.__wpdZoom = z;
  }
  const titleU = node?.collapsed ? 0 : domPanelTitleUnits();
  const top = pos.top + Math.round(titleU * scale);
  if (panel.__wpdLeft !== pos.left || panel.__wpdTop !== top) {
    panel.style.left = `${pos.left}px`;
    panel.style.top = `${top}px`;
    panel.__wpdLeft = pos.left;
    panel.__wpdTop = top;
  }
  // 顶部拖动把手：底边钉面板顶边，高 = max(标题条屏幕高, 最低可抓值)。
  // 不足的部分向上补到节点上方的空白区 —— 永远不盖住面板内部的列表/按钮。
  // 勾选「保持大小」→ 最低 30px（正常尺寸）；未勾选 → 最低 24px 屏幕像素兜底。
  try {
    const grab = node.__wpsDomGrab;
    if (grab && grab.isConnected) {
      // 注意：panel 是 position:fixed，offsetParent 恒为 null，不能用它判可见
      const cs = getComputedStyle(panel);
      const visible = cs.display !== "none" && cs.visibility !== "hidden";
      const wantDisp = visible ? "" : "none";
      if (grab.style.display !== wantDisp) grab.style.display = wantDisp;
      if (visible) {
        // 最小可抓高度 ×3（2026-12-31 用户要求：拉远后加厚方便拖动）
        const minH = (config.panelFixedOnZoomOut ? domPanelTitleUnits() : 24) * 3;
        const gh = Math.max(Math.round(titleU * scale), minH);
        const gw = Math.max(40, Math.round((Number(panel.offsetWidth) || DOM_PANEL_WIDTH) * z) - 44);
        const gt = top - gh;
        // 用户指定固定文案（2026-12-31）：不随节点改名变化
        const gtext = "comfyui-preset-switch-Ultra 预设状态切换";
        const sig = `${pos.left}|${gt}|${gw}|${gh}|${gtext}`;
        if (grab.__wpdGSig !== sig) {
          grab.style.left = `${pos.left}px`;
          grab.style.top = `${gt}px`;
          grab.style.width = `${gw}px`;
          grab.style.height = `${gh}px`;
          const label = node.__wpsGrabLabel && node.__wpsGrabLabel.isConnected
            ? node.__wpsGrabLabel : grab.querySelector(".wpd-grab-label");
          if (label) {
            label.textContent = gtext;
            node.__wpsGrabLabel = label;
          }
          grab.__wpdGSig = sig;
        }
      }
    }
  } catch (error) {
    // 把手定位失败只影响抓取区，不影响面板本身可用
  }
  try {
    // offsetWidth/Height 是**未变换**的布局盒 ⇒ 乘 z 才是屏幕上真占的像素，
    // 否则勾掉开关后外框会比面板大出一截（＝框与面板分离）。
    const pw = (Number(panel.offsetWidth) || DOM_PANEL_WIDTH) * z;
    const ph = (Number(panel.offsetHeight) || 0) * z;
    if (!(ph > 0)) return;
    const wantW = pw / scale;
    const wantH = titleU + ph / scale;
    const cur = node.size;
    const drift =
      !Array.isArray(cur) ||
      Math.abs(Number(cur[0]) - wantW) > 0.5 ||
      Math.abs(Number(cur[1]) - wantH) > 0.5;
    if (!drift) return;
    if (typeof node.setSize === "function") node.setSize([wantW, wantH]);
    else node.size = [wantW, wantH];
  } catch (error) {
    // 尺寸同步失败只影响外框贴合，不影响面板本身可用
  }
}

/**
 * 分页条（◀ 第 x / y 页 · 其他页待记录 n ▶）。
 *
 * 【翻页为什么要手动作废面板签名】renderDomPanel 有道「行模型没变就不重建」的
 * 早退门（panel.__wpdSig === sig）。签名算的是预设内容、不含页码，所以点了 ◀▶
 * 之后状态确实换了页、行模型也换了，但那道门认为「没变」，屏上还是上一页——
 * 用户看到的就是「翻页不能用」。这里只清**面板自己那份副本** __wpdSig 逼它重建
 * 一次；node.__wpsPresetPanelSignature 一个字都不动（两边同时为 null 反而命中门）。
 */
function buildDomPager(node, pageInfo) {
  const go = (delta) => {
    if (!setNodePage(node, (node.__wpsPage || 0) + delta)) return;
    if (node.__wpsDomPanel) node.__wpsDomPanel.__wpdSig = null;
    try {
      refreshPresetWidgets(node);
    } catch (error) {
      renderDomPanel(node);
    }
    app.graph?.setDirtyCanvas(true, true);
  };

  const pager = document.createElement("div");
  pager.className = "wpd-pager";
  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "wpd-btn";
  prev.textContent = "◀";
  prev.addEventListener("click", () => go(-1));
  const info = document.createElement("span");
  info.textContent = `第 ${pageInfo.page} / ${pageInfo.totalPages} 页` +
    /* 常驻容量读数：站在这一页就能看见「住了几条 / 能住几条」，满了直接标出来 */
    (pageInfo.cap
      ? ` · 本页 ${pageInfo.onPageCount || 0}/${pageInfo.cap}` +
        ((pageInfo.onPageCount || 0) >= pageInfo.cap ? " 已满" : "")
      : "") +
    (pageInfo.offDirty ? ` · 其他页待记录 ${pageInfo.offDirty}` : "");
  const next = document.createElement("button");
  next.type = "button";
  next.className = "wpd-btn";
  next.textContent = "▶";
  next.addEventListener("click", () => go(1));
  pager.append(prev, info, next);
  return pager;
}

/** 渲染：顶栏 / 列表 / 底栏三段。数据全部来自 buildPanelModel 与 WIDGET_BUTTONS。 */
function renderDomPanel(node) {
  if (!domPanelActive(node)) {
    disposeDomPanel(node);
    return;
  }
  try {
    const panel = ensureDomPanel(node);
    if (!panel) return;
    bindDomPanelPressFeedback(panel); // 面板可能被 React 清掉后重建，这里再补一次（有 __wpdPressBound 去重）

    const rows = node.__wpsPanelRows || [];
    const sig = node.__wpsPresetPanelSignature;
    if (panel.__wpdSig === sig && panel.firstChild) {
      syncDomPanelPosition(node);
      return; // 行模型没变就不重建 DOM，避免闪烁
    }
    panel.__wpdSig = sig;
    panel.textContent = "";

    /* ---- 顶：preset_index / 当前标题 ---- */
    const head = document.createElement("div");
    head.className = "wpd-head";
    const headerRow = rows.find((r) => r.kind === "header");
    head.textContent = headerRow
      ? `当前模式：${getPresetName(headerRow.activeKey)}`
      : "预设浏览器 / Preset Browser";
    panel.appendChild(head);

    /* ---- 中：列表（flex:1，只在内部滚） ---- */
    const list = document.createElement("div");
    list.className = "wpd-list";

    for (const row of rows) {
      if (row.kind === "divider" || row.kind === "header" || row.kind === "toolbar") continue;

      if (row.kind === "pager") {
        list.appendChild(buildDomPager(node, row));
        continue;
      }

      const line = document.createElement("div");
      line.className = `wpd-row${row.child ? " wpd-child" : ""}${row.selected ? " wpd-sel" : ""}`;
      line.title = row.label;

      const exp = document.createElement("span");
      exp.className = "wpd-exp";
      exp.textContent = row.hasChildren ? (row.expanded ? "▾" : "▸") : "";
      if (row.hasChildren) {
        exp.addEventListener("click", (e) => {
          e.stopPropagation();
          const root = rootKeyOf(row.key);
          node.__wpsExpanded = node.__wpsExpanded || {};
          node.__wpsExpanded[root] = !node.__wpsExpanded[root];
          refreshPresetWidgets(node);
          app.graph?.setDirtyCanvas(true, true);
        });
      }

      const label = document.createElement("span");
      label.className = "wpd-label";
      // 序号前缀：值就是 row.key（父 "0" / 子 "0.1"），与画布自绘版同源；
      // 子行名字前保留 "└ "，和旧界面 L7896 的观感一致。
      const idx = document.createElement("span");
      idx.className = "wpd-idx";
      idx.textContent = String(row.key ?? "");
      label.textContent = (row.child ? "\u2514 " : "") + row.label;

      line.appendChild(exp);
      line.appendChild(idx);
      line.appendChild(label);

      // 行尾状态点（每一行都有）：暗红=未记录 / 黄=待记录 / 绿=已记录
      const sc = STATE_COLORS[row.state] || STATE_COLORS[STATE_UNRECORDED];
      const sdot = document.createElement("span");
      sdot.className = "wpd-sdot";
      sdot.style.background = sc.dot;
      sdot.title = sc.label;
      line.appendChild(sdot);

      if (row.missing > 0) {
        const dot = document.createElement("span");
        dot.className = "wpd-dot";
        dot.title = `缺少 ${row.missing} 个节点，点击查看`;
        dot.addEventListener("click", (e) => {
          e.stopPropagation();
          showMissingNodesDialog(node, row.key);
        });
        line.appendChild(dot);
      }

      line.addEventListener("click", (mouseEvent) => {
        const now = Date.now();
        const lastAt = node.__wpsPanelLastClickAt || 0;
        const lastKey = node.__wpsPanelLastClickKey;
        node.__wpsPanelLastClickAt = now;
        node.__wpsPanelLastClickKey = row.key;
        if (lastKey === row.key && now - lastAt <= 320) {
          // 修复（2027-01-01）：原来传 null，前端 canvas.prompt 直接读 event.clientX
          // 会抛错、弹层停在默认 top:10 飞到屏幕顶上。这里把真实鼠标事件传下去。
          promptRenamePreset(node, row.key, mouseEvent);
          return;
        }
        // 点父模式：切过去并顺带展开子模式（与画布行点击同语义）
        if (!isChildKey(row.key) && listChildKeys(row.key).length) {
          node.__wpsExpanded = node.__wpsExpanded || {};
          node.__wpsExpanded[row.key] = true;
        }
        switchPreset(node, row.key);
      });

      list.appendChild(line);
    }

    /* 分页条只在多页时画（与画布自绘版同源：模型只在 totalPages>1 时 push pager 行）。
       之前这里无条件补画一条，导致只有一个预设也出现「第 1 / 1 页」+ 点了没反应的死按钮。 */
    panel.appendChild(list);

    /* ---- 底：带色按钮区（文档流排在列表下方） + 状态行 ---- */
    const foot = document.createElement("div");
    foot.className = "wpd-foot";
    const hideCrud = !!ensureStore()?.options?.hideCrudButtons;

    /* 「记录当前」按钮的三态色（暗红/黄/绿）一直在 RECORD_BUTTON_STATES 里，
       但 WIDGET_BUTTONS 那条没有 color 字段，下面统一写 spec.color || "" 就变成
       浏览器默认灰、文案也永远停在「记录当前」。这里单给它接上状态源（与画布自绘
       版 updateRecordButton 同一个取值函数），其它按钮走原逻辑不动。 */
    const recordState = headerRow
      ? headerRow.state || STATE_UNRECORDED
      : computePresetState(currentKeyOfNode(node));
    const recordSpec = RECORD_BUTTON_STATES[recordState] || RECORD_BUTTON_STATES[STATE_UNRECORDED];

    for (const spec of WIDGET_BUTTONS) {
      /* 清爽模式＝只留预设列表＋分页（2026-12-31 用户拍板）：整排带色按钮全收起，
         点底部「展开工具栏」才回来。 */
      if (hideCrud) continue;
      const isRecord = spec.id === "record";
      const fill = isRecord ? glowingRecordColor(recordState, recordSpec.color) : spec.color || "";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `wpd-btn${spec.id === "delete" ? " wpd-danger" : ""}`;
      btn.dataset.wpdBtn = spec.id;
      if (isRecord) btn.dataset.wpdState = recordState;
      btn.style.background = fill;
      btn.style.color = isRecord ? recordSpec.textColor : spec.textColor || "";
      btn.style.borderColor = fill;
      btn.title = spec.title || spec.name;
      btn.textContent = isRecord ? recordSpec.name : spec.name;
      btn.addEventListener("click", () => {
        try {
          spec.run(node);
        } catch (error) {
          console.error(`[${EXTENSION_NAME}] 按钮 ${spec.id} 执行失败`, error);
        }
        refreshPresetWidgets(node);
        app.graph?.setDirtyCanvas(true, true);
      });
      foot.appendChild(btn);
    }

    const status = document.createElement("span");
    status.className = "wpd-status";
    const hsc = headerRow ? STATE_COLORS[headerRow.state] || STATE_COLORS[STATE_UNRECORDED] : null;
    status.textContent = headerRow
      ? `状态：${hsc.label}` +
        `${headerRow.activeMissing ? ` · 缺 ${headerRow.activeMissing} 个节点` : ""}` +
        ` · 快捷键 ${config.hotkey || "关"}`
      : "";
    foot.appendChild(status);

    /* 清爽 / 完整模式收起入口（画布版画的是圆形开关，这里等价的整行按钮）。
       动作沿用既有 toggleCompactMode，不新造逻辑。 */
    const compactBtn = document.createElement("button");
    compactBtn.type = "button";
    compactBtn.className = "wpd-btn wpd-compact";
    compactBtn.textContent = hideCrud
      ? "清爽模式 · 点它展开工具栏"
      : "完整模式 · 点它收起工具栏";
    compactBtn.title = `${compactBtn.textContent}（快捷键 ${config.hotkey || "关"}）`;
    compactBtn.addEventListener("click", () => {
      try {
        toggleCompactMode(node);
      } catch (error) {
        console.error(`[${EXTENSION_NAME}] 切换清爽/完整模式失败`, error);
      }
    });
    foot.appendChild(compactBtn);

    panel.appendChild(foot);
    syncDomPanelPosition(node);
  } catch (error) {
    node.__wpsDomPanelBroken = true;
    console.warn(`[${EXTENSION_NAME}] DOM 面板渲染失败，已回落画布自绘`, error);
    disposeDomPanel(node);
  }
}

function disposeDomPanel(node) {
  const panel = node?.__wpsDomPanel;
  const grab = node?.__wpsDomGrab;
  if (!panel && !grab) return;
  try { panel.remove(); } catch (error) {}
  try { if (grab) grab.remove(); } catch (error) {}
  node.__wpsDomPanel = null;
  node.__wpsDomGrab = null;
}

/* 位置跟随：拖节点 / 平移缩放画布时，面板贴着节点左上角走。
   每帧只做一次 getBoundingClientRect + 写 left/top（尺寸不写 ⇒ 不重排）。 */
let domPanelSyncOn = 0;

function ensureDomPanelSync() {
  if (domPanelSyncOn) return;
  if (typeof globalThis.requestAnimationFrame !== "function") return;
  const tick = () => {
    domPanelSyncOn = globalThis.requestAnimationFrame(tick);
    try {
      if (!config.panelDomOverlay) return;
      for (const n of allPresetNodes()) syncDomPanelPosition(n);
    } catch (error) {
      // 跟随失败不影响画图，下一帧再来
    }
  };
  domPanelSyncOn = globalThis.requestAnimationFrame(tick);
}

function panelWidgetHeight(node, width) {
  // 被快捷键收起时，节点只剩标题栏
  if (node?.__wpsPanelHidden) return 0;

  // DOM 浮层模式：节点不再为面板长高（面板挂在 body 上）
  if (domPanelActive(node)) return 0;

  const rows = node.__wpsPanelRows || [];
  // 预留槽 = 实际画出的高：drawPanel 套了 scale(f,f)，槽不跟着放大，
  // 下一排控件就会被排进放大内容的中段（＝按钮盖住列表）。
  return panelHeightOf(rows) * panelContentFactor();
}

function ensurePresetPanelWidget(node) {
  if (node.__wpsPresetPanelWidget) return;

  node.__wpsPresetPanelWidget = node.addCustomWidget({
    type: "wps_preset_panel",
    name: "Preset Browser 预设浏览器",
    __wpsPresetPanel: true,
    options: { serialize: false },
    // 重要：ComfyUI 的 _arrangeWidgets 调用的是 computeSize()，**不传 width**。
    // 以前这里直接用 width - 20，拿到 undefined 会算出 NaN，进而让
    // computedHeight 变 NaN、控件 y 全变 NaN（按钮整排消失、节点留大片空白）。
    // 所以宽度必须自己从 node.size 兜底，返回值也必须是有限数。
    computeSize(width) {
      const w = Number.isFinite(width) ? width : (Number.isFinite(node?.size?.[0]) ? node.size[0] : 300);
      const finalWidth = Math.max(180, w - 20);
      if (node.__wpsPanelHidden) return [finalWidth, 0];
      const h = panelWidgetHeight(node, w);
      return [finalWidth, Number.isFinite(h) ? h : 0];
    },
    draw(ctx, _node, widgetWidth, y) {
      // 记录本控件自己的画布元素：浮层定位以它为原点，不能用节点坐标
      if (ctx && ctx.canvas) nodeWidgetCanvasEl = ctx.canvas;

      // DOM 浮层模式：面板主体不再画进画布（改由 body 上的 HTML 渲染）
      if (domPanelActive(node)) {
        node.__wpsPanelLayout = null;
        return;
      }

      // 收起状态下不绘制任何内容，节点只剩标题栏
      if (node.__wpsPanelHidden) {
        node.__wpsPanelLayout = null;
        return;
      }
      drawPanel(ctx, node, widgetWidth, y, node.__wpsPanelRows || []);
    },
    mouse(event, pos) {
      return handlePanelMouse(node, event, pos);
    },
  });
}

/**
 * 布局兜底（自愈）。
 *
 * 背景：ComfyUI 的 _arrangeWidgets 先算一遍控件高度，再按累加值决定节点尺寸。
 * 节点尺寸一变，下一帧可用高度就变了，需要重算一次才能自洽。正常情况两三帧内
 * 就稳定，但一旦某一帧控件的 y 落到非有限数、或控件被挤出节点高度之外，
 * 表现就是"面板正常、下面那排按钮全不见" —— 而且不会自己恢复。
 *
 * 这里每帧之后核对一次：只要发现按钮被挤出去（或 y 不是有限数），就强制重排一次，
 * 并且把"到底怎么坏的"记进 __wpsLastHeal，用 __wpsDiag() 能看到。
 */
function layoutNeedsHeal(node) {
  const panelIndex = (node.widgets || []).findIndex((w) => w && w.__wpsPresetPanel);
  if (panelIndex < 0) return null;

  const panel = node.widgets[panelIndex];
  // 还没被 ComfyUI 的 arrange 走过一遍时，computedHeight 本来就是空的。
  // 这时候别急着判断（否则开机第一帧必然误报），等下一轮再看。
  if (panel.computedHeight === undefined) return null;

  const nodeHeight = Number.isFinite(node.size?.[1]) ? node.size[1] : null;
  const panelHeight = Number.isFinite(panel.computedHeight) ? panel.computedHeight : null;

  /*
   * 判据：控件的**底边**（y + 高度）有没有超出节点总高度。
   *
   * 这里曾经写成 `widget.y >= bodyHeight - 4`，其中 bodyHeight 取的是
   * node.getMinHeight()（= 节点高 − 标题栏）。看着对，其实是错的：
   * `widget.y` 和 ComfyUI 自己命中测试用的 `last_y` 一样，都是**从节点头顶
   * 算起**（第一个控件 y≈30，正好是标题栏高度），而 node.getMinHeight() 是
   * 标题栏**以下**的净高。拿"从头顶算"的 y 去比"不含标题栏"的高度，等于
   * 把可用高度少算了整整一个标题栏 —— 最下面那个按钮永远"超出"。
   *
   * 实机代价（用户 v0.12.16 报告）：那条日志在 40 多秒里刷了 40 多次，
   * 而且每次数字都一模一样（`⚙ 设置 / Settings: y=439 已经超出可用高度 441`，
   * 节点高 471）。既然每次都一样，说明布局本来就是好的，是判据在误报。
   * 每误报一次就 clear 掉全部控件的 y / last_y 再强行重排 + setDirtyCanvas，
   * 于是：画面每 0.25 秒跳一下（"多出一块又回去了"）；而 ComfyUI 的
   * getWidgetOnPos() 第一句就是 `if (e.last_y !== void 0 && …)`，
   * last_y 刚被清掉的那一瞬**任何控件点击都会被丢掉** ——
   * 这就是用户说的"界面延迟点没有反应，忽然刷新又好了"。
   */
  const suspects = [];
  for (const widget of node.widgets.slice(panelIndex + 1)) {
    if (!widget || widget.type === "hidden" || widget.hidden) continue;
    if (!Number.isFinite(widget.y)) {
      suspects.push(`${widget.name || widget.type}: y 不是有限数（${widget.y}）`);
      continue;
    }
    if (nodeHeight === null) continue;

    const widgetHeight = widgetHeightOf(widget, node);
    const bottom = widget.y + widgetHeight;
    if (bottom > nodeHeight + LAYOUT_HEAL_SLACK) {
      suspects.push(
        `${widget.name || widget.type}: 底边 ${Math.round(bottom)} 已经超出节点高度 ${Math.round(nodeHeight)}`
      );
    }
  }

  // 面板高度算不出来，说明面板控件自己就坏了，优先报这个
  if (panelHeight === null && !node.__wpsPanelHidden) {
    suspects.unshift("面板控件的 computedHeight 不是有限数");
  }

  return suspects.length ? { suspects, nodeHeight, panelHeight } : null;
}

/** 一个控件当前有多高：优先用 arrange 写好的 computedHeight，其次问 computeSize。 */
function widgetHeightOf(widget, node) {
  if (Number.isFinite(widget?.computedHeight)) return widget.computedHeight;

  if (typeof widget?.computeSize === "function") {
    try {
      const size = widget.computeSize(Number.isFinite(node?.size?.[0]) ? node.size[0] : undefined);
      if (Array.isArray(size) && Number.isFinite(size[1])) return size[1];
    } catch (error) {
      /* 控件自己的 computeSize 崩了，退回默认高度 */
    }
  }
  return 26;
}

function healNodeLayout(node) {
  if (!node || node.__wpsPanelHidden) return;
  const problem = layoutNeedsHeal(node);
  if (!problem) return;

  /*
   * 保险丝：同一个节点 1 秒内最多自愈一次。
   *
   * 判据修好之后正常情况根本走不到这里；真坏了（控件真的被挤出节点）
   * 一次重排也够把它拉回来。这条限流是防止判据再被现实打脸时退化成
   * "每 250ms 无条件重排" —— 那正是把用户点击全吃掉的那个故障。
   */
  const lastAt = Number(node.__wpsLastHealAt) || 0;
  if (Date.now() - lastAt < HEAL_MIN_INTERVAL_MS) {
    node.__wpsLastHealSkipped = (Number(node.__wpsLastHealSkipped) || 0) + 1;
    return;
  }
  node.__wpsLastHealAt = Date.now();

  node.__wpsLastHeal = { ...problem, at: Date.now() };
  console.warn(
    `[${EXTENSION_NAME}] 检测到控件被挤出节点，已强制重排：`,
    problem.suspects.join("；"),
    `（节点高 ${problem.nodeHeight}，面板高 ${problem.panelHeight}）—— 详情见 __wpsLastHeal / __wpsDiag()`
  );

  // 清掉 ComfyUI 缓存的布局结果，再让节点按自己的 computeSize 重新定尺寸
  for (const widget of node.widgets || []) {
    delete widget.computedHeight;
    widget.y = undefined;
    widget.last_y = undefined;
  }
  relayoutNode(node);
}

function refreshPresetWidgets(node) {
  if (!node || !node.__wpsPresetPanelWidget) return;

  // DOM 模式与原生按钮显隐对账（只在模式切换那一拍干活）
  syncDomPanelButtons(node);

  // 先核对缺失节点，再建行模型 —— 否则行模型拿到的是上一轮的缺失信息，
  // 行尾的暗红点会晚一拍甚至不出现。
  const missingChanged = previewMissingNodes(node);

  const rows = buildPanelModel(node);
  const signature = buildPanelSignature(node, rows);

  // 行数/签名变化就是"面板突然多出一块又回去"的第一嫌疑人，钉下来
  watchPanelRows(node, rows, signature);

  // 行数 / 清爽模式变化都会影响容器高度，节点尺寸要跟着调整
  const previousSignature = node.__wpsPresetPanelSignature;
  if (previousSignature !== signature) {
    node.__wpsPresetPanelSignature = signature;
    node.__wpsPanelRows = rows;
    node.__wpsPanelRowsChanged = true;
    uiLogEvent("panel", `#${numericNodeId(node)} 行模型变了 ${rows.length} 行 ${sizeTag(node)}`);
    app.graph?.setDirtyCanvas(true, true);
  }

  if (node.__wpsPanelRowsChanged) {
    node.__wpsPanelRowsChanged = false;
    relayoutNode(node);
  }

  // 缺失集合刚发生变化时，行模型是在变化之前建的，需要再建一次
  if (missingChanged) {
    const nextRows = buildPanelModel(node);
    node.__wpsPanelRows = nextRows;
    node.__wpsPresetPanelSignature = buildPanelSignature(node, nextRows);
    app.graph?.setDirtyCanvas(true, true);
  }

  // 分组底色每轮都补一次：换成 defineProperty 之后必须幂等，
  // 否则节点被复制/粘贴（新控件对象）之后颜色就再也回不来了。
  paintControlButtons(node);
  updateRecordButton(node);
  // 兜底放在最后：此时控件高度和 y 都已经由这一帧的 arrange 写好，正好能核对
  healNodeLayout(node);
  // 再兜一层：把节点底部不该有的空白收掉（正在拖拽/固定的节点会自动跳过）
  fitNodeToContent(node);
  scheduleOverlaySync(node);

  // DOM 浮层模式：这一轮行模型/状态都定下来了，顺手重绘 HTML 面板
  renderDomPanel(node);
}

/**
 * 轻量核对：每个预设记录过的节点，现在还在不在画布里。
 *
 * 以前只在"套用预设"时检测，所以打开工作流后面板拿不到缺失信息，
 * 行尾的暗红点也不会出现。这里在每次刷新时顺带核对一次，
 * 只做 id 存在性判断，开销很小。
 */
function previewMissingNodes(node) {
  const store = ensureStore();
  if (!store) return false;

  let changed = false;

  /*
   * 【聚焦硬摘不是删除】（2026-12-31 修「待记录 · 缺 223 个节点」）
   *
   * 硬摘（wpsParkUntracked / syncFocusHard）是把节点 app.graph.remove() 出去、
   * 原样存进 graph.extra[PARK_KEY]。于是每轮刷新这里只看 getNodeById 的话，
   * 任何一条"当前没在用"的记录都会被写成缺 N 个节点 —— 用户报的现象：
   * 聚焦下切记录 → 底部"待记录 · 缺 223 个节点"；切"全部"再切回就正常，
   * 因为关掉硬摘会把停放节点全部装回，名单自然清空。
   * 所以：此刻停在 extra 里的节点＝还在，不算缺失（黄点侧早就用
   * parkedNodeDiffers 区分了这件事，唯独这里漏了）。
   */
  const parkedNodes = parkEnabled() ? (parkStore()?.nodes || {}) : {};

  for (const [key, preset] of Object.entries(store.presets || {})) {
    if (!preset?.updated_at || !preset.nodes) continue;

    const missing = [];
    const excludedIds = excludedIdSet();
    for (const nodeId of Object.keys(preset.nodes)) {
      // 被排除的节点不该冒红点：它不在记录范围内，缺了也不是"缺失节点"
      if (excludedIds.has(String(nodeId))) continue;
      if (app.graph?.getNodeById?.(Number(nodeId))) continue;
      // 正停放的节点照样不算缺失（数据在 extra 里，切回去会原样装回）
      if (parkedNodes[String(nodeId)]) continue;
      const rec = preset.nodes[nodeId] || {};
      // 存下"记录那一刻"的节点名：节点已经从画布上删掉，
      // 只有快照里的名字能告诉用户删的是哪一个
      missing.push({
        id: String(nodeId),
        type: String(rec.type || "?"),
        title: String(rec.title || rec.type || "?"),
      });
    }

    const prev = Array.isArray(preset.missing_nodes) ? preset.missing_nodes : [];
    const same = missingFingerprintOf(prev) === missingFingerprintOf(missing);
    if (same) {
      // 名单没变，但旧数据只有 "Type#id"、没名字，顺手升级
      if (prev.length && typeof prev[0] === "string" && missing.length) {
        preset.missing_nodes = missing;
        changed = true;
      }
      continue;
    }

    if (missing.length) {
      preset.missing_nodes = missing;
      store.child_ack[key] = "pending";
    } else {
      delete preset.missing_nodes;
      delete store.child_ack[key];
    }
    changed = true;
  }

  return changed;
}

/**
 * 往控件上写样式属性，**永不抛错**。
 *
 * 【为什么必须要这个】
 * ComfyUI 前端 1.53.6 的控件上，`text_color` 这类字段是**原型上的 getter-only 属性**。
 * ES module 天然是严格模式，所以 `widget.text_color = "x"` 不会静默失败，
 * 而是抛 `TypeError: setting getter-only property "text_color"`；
 * `refreshPresetWidgets()` 从 `updateRecordButton()` 那一行断掉，
 * 后面所有刷新（包括面板重绘）全部不执行 —— 每 250ms 抛一次，控制台刷屏。
 * 而且它断在"刷新"里，表现是"面板文字偶尔不更新"这种莫名其妙的现象，
 * 极难从截图或读码看出来。所以样式写入一律走这里。
 */
function safeSet(target, key, value) {
  if (!target) return false;
  try {
    if (target[key] === value) return true;
    target[key] = value;
    return true;
  } catch (error) {
    return false; // 只读 / getter-only：跳过，绝不让它中断调用方
  }
}

/**
 * 给节点原生按钮上色 —— 唯一的正确通道是「在实例上盖一个同名取值器」。
 *
 * 前端 1.53.6 画按钮用的是（settingStore-DDHzGrHr.js @114397）：
 *
 *   ButtonWidget.drawWidget(e,{width:t,showText:n=!0}){
 *     ...
 *     e.fillStyle = this.background_color,           // ← 底色
 *     ... e.strokeStyle = this.getOutlineColor(),    // ← 边框
 *     n && this.drawLabel(e, t*.5)                   // ← 文字用 this.text_color
 *   }
 *
 * 而 BaseWidget 原型上写的是：
 *
 *   get background_color(){ return litegraph().WIDGET_BGCOLOR }   // 常量 #222
 *   get text_color(){ return litegraph().WIDGET_TEXT_COLOR }      // 常量 #DDD
 *   getOutlineColor(){ return litegraph().WIDGET_OUTLINE_COLOR }  // 常量 #666
 *
 * 全是**只读取值器**；而且 BaseWidget 的构造函数还特意把 options 里的
 * `background_color` / `text_color` / `outline_color` 解构扔掉、根本不往实例上放。
 *
 * 所以以前写的 `widget.color` / `widget.bgcolor` / `widget.fillStyle` 是
 * **完全没有视觉效果**的 —— 那三个字段是我们自己造出来的，前端从来不读。
 * 这就是「记录改动的高亮一直没出现」的真因；也意味着分组配色从加上那天起
 * 就没显示过。之前排查时看到的 `TypeError: setting getter-only property`
 * 只是同一件事的另一面：写 `text_color` 会抛，写 `color` 不抛但没人看。
 *
 * 正确做法：在**实例自己身上** defineProperty 一个同名取值器盖住原型上的。
 * 取值器可以盖取值器，defineProperty 也不受「没有 setter」的限制；
 * 必须 configurable: true，否则第二次改色会被直接拒绝。
 *
 * 边框要注意：`outline_color` 是个属性取值器，但 drawWidget 直接调的是
 * **方法** `this.getOutlineColor()`，所以写属性没用，得把整个方法盖掉。
 * 不发光时要把这个覆盖删掉，让原型上的方法回来，否则边框色会一直留着。
 *
 * @param {{fill?:string|Function, text?:string, outline?:string}} paint
 *        fill 传函数的话就是实时取值：画布每次重绘都按当下这一帧算颜色。
 */
function paintWidget(widget, { fill, text, outline } = {}) {
  if (!widget) return false;
  let ok = false;

  const paint = (key, value) => {
    if (!value) return;
    const get = typeof value === "function" ? value : () => value;
    try {
      Object.defineProperty(widget, key, {
        get,
        configurable: true,
        enumerable: false,
      });
      ok = true;
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] 给按钮上色失败：${key}`, error);
    }
  };

  paint("background_color", fill);
  paint("text_color", text);

  if (outline) {
    try {
      Object.defineProperty(widget, "getOutlineColor", {
        value: () => (typeof outline === "function" ? outline() : outline),
        configurable: true,
        writable: true,
        enumerable: false,
      });
      ok = true;
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] 给按钮上边框色失败`, error);
    }
  } else if (Object.prototype.hasOwnProperty.call(widget, "getOutlineColor")) {
    try {
      delete widget.getOutlineColor; // 让原型上的方法回来
    } catch (error) {
      /* 删不掉也只是边框颜色留旧值，不影响功能 */
    }
  }

  if (ok) {
    const flat = (value) => (typeof value === "function" ? value() : value || null);
    widget.__wpsPaint = {
      fill: flat(fill),
      text: flat(text),
      outline: outline ? flat(outline) : null,
      at: Date.now(),
    };
  }
  return ok;
}

/**
 * 「记录当前」按钮随状态变文案与颜色：
 *   未记录 暗红 ● 记录当前 / Record
 *   待记录 黄   ● 记录改动 / Record Changes
 *   已记录 绿   ● 覆盖 / Overwrite
 */
function updateRecordButton(node) {
  if (!Array.isArray(node?.widgets)) return;

  const widget = node.widgets.find((w) => w.__wpsControlButton === "record");
  if (!widget) return;

  const state = computePresetState(currentKeyOfNode(node));
  const spec = RECORD_BUTTON_STATES[state] || RECORD_BUTTON_STATES[STATE_UNRECORDED];

  /*
   * 需要用户动手的状态（有改动 / 缺节点）让底色呼吸起来，提醒人来点。
   * 底色只在这里算一次，下面所有上色通道都用同一个值，免得通道之间颜色不一致。
   */
  const fill = glowingRecordColor(state, spec.color);

  /*
   * 上色一律走 paintWidget()。
   *
   * 直接写 widget.color / widget.bgcolor / fillStyle 在前端 1.53.6 上
   * 没有任何视觉效果（ButtonWidget 画底色读的是 this.background_color），
   * 详见 paintWidget 的注释。
   *
   * 呼吸色传的是**函数**而不是算好的常量：取值器在画布每次重绘时才求值，
   * 于是颜色永远对应"当下这一帧"，比每 250ms 换一次常量色平滑得多，
   * 而且不需要额外开动画循环。
   *
   * 边框也跟着变色（需要用户动手的状态才加），这是用户点名要的
   * 「变颜色 / 亮度 / 边框之类的提醒人点」里最醒目的那一条。
   */
  paintWidget(widget, {
    fill: () => glowingRecordColor(state, spec.color),
    text: spec.textColor,
    outline: RECORD_GLOW[state] ? () => glowingRecordColor(state, spec.color) : null,
  });

  if (widget.name !== spec.name) safeSet(widget, "name", spec.name);
  safeSet(widget, "label", spec.name);

  // 这些是我们自己的字段，永远可写
  widget.__wpsState = state;
  widget.__wpsFill = fill;

  /*
   * 呼吸效果需要持续重绘：只在颜色真的变了的时候弄脏画布，
   * 否则每 250ms 的轮询会变成无脑重绘，大工作流上白白吃 CPU。
   */
  if (widget.__wpsPulsedFill !== fill) {
    widget.__wpsPulsedFill = fill;
    if (RECORD_GLOW[state]) app.graph?.setDirtyCanvas?.(true, false);
  }
}

function activeParentKey(node) {
  const all = listAllKeys();
  const active = currentKeyOfNode(node);
  const root = rootKeyOf(active);

  if (active !== root && all.includes(active)) return root;
  if (all.includes(root)) return root;
  return all.length ? all[0] : null;
}

/**
 * 把一个"多余的" Preset Switch 节点停用。
 *
 * 【为什么只能有一个】
 * 预设数据本来就全工作流共用一份（存在 `graph.extra[STORE_KEY]`），多个开关节点
 * 只是同一份数据的多个视图，没有"各自独立"这回事；而两套面板同时改同一份数据
 * 就得靠同步去兜，同步一旦慢一拍，用户看到的就是"两个节点动作不一致"。
 * 用户实测后拍板：「改为强制只有一个」（m05646 第 4 条）。
 *
 * 【为什么是"停用"而不是"删掉"】
 * 自动删除会静默改掉用户载入的工作流 —— 打开一个旧文件就少一个节点，
 * 这比"多一个不工作的节点"可怕得多。所以只摘掉我们自己注入的东西，
 * 节点原样留着，用户自己决定删不删。
 *
 * 【为什么保留 preset_index】
 * 它是 `widgets_values[0]`，位置被后面的按钮引用着；连它一起摘会改变
 * 序列化位置，把用户存下来的工作流搅乱。它留着也不会有任何副作用：
 * 停用节点的值没人读。
 */
function retireExtraPresetNode(node, primary) {
  if (!node || node.type !== TARGET_NODE_NAME) return false;

  const primaryId = numericNodeId(primary);
  const primaryLabel = primaryId === null ? "另一个节点" : `#${primaryId}`;

  // 已经按同一个"主节点"停用过了，不必每 250ms 重做一遍
  if (node.__wpsRetired === true && node.__wpsRetiredFor === primaryLabel) return false;

  // 摘掉我们自己注入的面板与按钮（只可能在它曾经当过主节点时存在）
  let removed = 0;
  if (Array.isArray(node.widgets)) {
    node.widgets = node.widgets.filter((w) => {
      if (w && (w.__wpsPresetPanel || w.__wpsControlButton)) {
        removed += 1;
        return false;
      }
      return true;
    });
  }

  node.__wpsButtonsInjected = false;
  node.__wpsRetired = true;
  node.__wpsRetiredFor = primaryLabel;
  node.__wpsPresetPanelSignature = null;

  console.warn(
    `[${EXTENSION_NAME}] 一个工作流只允许有一个预设开关：节点 #${node.id} 已停用` +
      `（在用的是 ${primaryLabel}${removed ? `，已摘掉它身上 ${removed} 个我们注入的控件` : ""}）。` +
      `它现在只是个普通节点，删掉即可。`
  );
  return true;
}

/** 停用过的节点又变回主节点（比如原来是主节点的那个被删了）→ 复活它 */
function revivePresetNode(node) {
  if (!node) return false;
  if (node.__wpsRetired !== true) return false;
  delete node.__wpsRetired;
  delete node.__wpsRetiredFor;
  console.log(`[${EXTENSION_NAME}] 节点 #${node.id} 重新成为唯一的预设开关，正在恢复面板与按钮`);
  return true;
}

/**
 * 按钮一律用节点自带的控件按钮（addWidget）。
 *
 * 这是刻意的选择：HTML 浮层按钮在真实 ComfyUI 里的定位依赖 DOM 测量，
 * 一旦失配就整排消失、连出口都没有。控件按钮由 ComfyUI 自己布局绘制，
 * 不依赖任何坐标换算，永远显示、永远可点。
 *
 * 全部追加在末尾，保证 preset_index 仍是 widgets_values[0]，不影响老工作流。
 */
function injectNodeButtons(node) {
  if (!node || node.__wpsButtonsInjected) return;

  /*
   * 先判"这个节点有没有资格当那个唯一的开关"。
   *
   * 必须把 node 自己传进候选池：ComfyUI 建节点的顺序是
   * `onNodeCreated()` → `graph.add(node)`，在这一刻 graph 里还没有它。
   */
  const winner = primaryPresetNode(node);
  if (winner && winner !== node) {
    retireExtraPresetNode(node, winner);
    return;
  }
  revivePresetNode(node);

  node.__wpsLastAppliedIndex = null;
  node.__wpsPresetPanelSignature = null;

  // 先把节点宽度撑到可读宽度，再建面板。
  // 宽度按"最长的双语按钮名"算，否则两行渲染的中英标签会互相挤压。
  const needWidth = WIDGET_BUTTONS.reduce((w, s) => Math.max(w, labelMinWidth(s.name)), 0);
  const targetWidth = Math.max(NODE_WIDTH, needWidth);
  if (Array.isArray(node.size) && node.size[0] < targetWidth) {
    node.size[0] = targetWidth;
  }

  ensurePresetPanelWidget(node);

  // 注意顺序：先建面板再打标记，否则面板会被快照过滤掉
  node.__wpsButtonsInjected = true;

  /*
   * 这一步以前是裸调用，实机上报"只加上了第一个按钮"就是这么来的：
   * addWidget → addCustomWidget → expandToFitContent → node.computeSize()
   * 这条链会把**每一个**控件（包括自绘面板）的 computeSize 都跑一遍，
   * 其中任意一环抛错，整个函数就在这里中断，后面的 applyCrudVisibility /
   * refreshPresetWidgets 全都不会执行。
   *
   * 现在把整段包住并把错误记进 __wpsLastInjectError：
   * 实机再出问题，体检报告里能直接看到异常，不用再靠猜。
   */
  try {
    addMissingControlButtons(node);
    applyCrudVisibility(node);
    refreshPresetWidgets(node);
    node.__wpsLastInjectError = null;
  } catch (error) {
    node.__wpsLastInjectError = {
      message: (error && error.message) || String(error),
      stack: (error && error.stack) || null,
      at: new Date().toISOString(),
    };
    console.warn(`[${EXTENSION_NAME}] 注入按钮/刷新面板时出错（已记录到 __wpsLastInjectError）`, error);
  }
}

/**
 * 补齐缺失的控件按钮。
 *
 * 这里以前是"for 循环一口气加七个"，实机上出现过只加上第一个就没了的情况
 * （体检报告显示节点上只剩 preset_index + 面板 + 新增预设），
 * 而循环里任何一次 addWidget 抛错都会让后面的一起丢 —— 因为
 * addWidget → addCustomWidget → expandToFitContent → node.computeSize()
 * 这条链上任何一环出错都会中断整个 for。
 *
 * 所以改成：逐个加、逐个 try，哪一个失败就单独记下来，剩下的继续加。
 * 并且每次调用都按 id 补齐缺的那些，坏掉了下一帧自己就会修回来。
 */
function addMissingControlButtons(node) {
  if (!Array.isArray(node?.widgets)) return [];

  const wanted = WIDGET_BUTTONS.map((spec) => spec.id);
  const have = new Set(
    node.widgets.filter((w) => w && w.__wpsControlButton).map((w) => w.__wpsControlButton)
  );

  // 已经按 id 全都在了，不用动
  if (wanted.every((id) => have.has(id))) {
    node.__wpsLastInjectReport = { wanted: wanted.length, added: 0, failed: [] };
    return [];
  }

  const failed = [];
  let added = 0;

  for (const spec of WIDGET_BUTTONS) {
    if (have.has(spec.id)) continue;

    let widget = null;
    try {
      widget = node.addWidget("button", spec.name, null, () => {
        try {
          spec.run(node);
        } catch (error) {
          console.error(`[${EXTENSION_NAME}] 按钮「${spec.name}」执行失败`, error);
        }
      });
    } catch (error) {
      failed.push(`${spec.id}: ${(error && error.message) || String(error)}`);
      console.error(`[${EXTENSION_NAME}] 添加按钮「${spec.name}」失败`, error);
      continue; // 关键：不让一个按钮拖垮后面全部
    }

    if (!widget) {
      failed.push(`${spec.id}: addWidget 返回空`);
      continue;
    }

    widget.__wpsControlButton = spec.id;
    if (spec.group) widget.__wpsGroup = spec.group;

    /*
     * 分组底色 —— 必须走 paintWidget()。
     *
     * 以前这里是 `widget.color = spec.color` 那一套，实测**完全没有视觉效果**：
     * ButtonWidget.drawWidget 的底色读的是 `this.background_color`，
     * 而那是原型上一个返回常量 `litegraph().WIDGET_BGCOLOR` 的只读取值器。
     * 写 `text_color` 更糟：严格模式下直接抛
     *   TypeError: setting getter-only property "text_color"
     * 而这句在 `injectNodeButtons()` 中间，一抛就把整条注入链打断：
     * 按钮加上去了、颜色没上成，自动轮询每 250ms 再抛一次。
     * 详见 paintWidget 的注释。
     */
    paintWidget(widget, { fill: spec.color, text: spec.textColor, outline: null });
    safeSet(widget, "label", spec.name);

    added += 1;
  }

  node.__wpsLastInjectReport = { wanted: wanted.length, added, failed };
  if (failed.length) {
    console.warn(
      `[${EXTENSION_NAME}] 有 ${failed.length} 个按钮没能加上：${failed.join("；")}`
    );
  }
  return failed;
}

/**
 * 分组底色的**幂等补齐**。
 *
 * 为什么不能只在 addMissingControlButtons() 里上一次色：
 * 那个函数只在按钮"还缺着"的时候才动手，七个按钮齐了之后它直接 return。
 * 而底色的实现是"在控件实例上盖一个取值器"，**属性是挂在实例上的** ——
 * 节点被复制粘贴、控件对象被重建之后颜色就没了，而且再也不会回来。
 * 放进 refreshPresetWidgets()（每 250ms 一次）就自愈了。
 *
 * `record` 按钮跳过：它的颜色归 updateRecordButton() 管（随状态变，还会呼吸），
 * 这里插一脚会把它按回静态分组色。
 */
function paintControlButtons(node) {
  if (!Array.isArray(node?.widgets)) return 0;
  let painted = 0;
  for (const widget of node.widgets) {
    const id = widget?.__wpsControlButton;
    if (!id || id === "record") continue;
    const spec = WIDGET_BUTTONS.find((item) => item.id === id);
    if (!spec) continue;

    // 已经上过同样的色就别再 defineProperty 一遍（省掉每 250ms 的重复分配）
    const done = widget.__wpsPaint;
    if (done && done.fill === (spec.color || null) && done.text === (spec.textColor || null)) continue;

    paintWidget(widget, { fill: spec.color, text: spec.textColor, outline: null });
    safeSet(widget, "label", spec.name);
    painted += 1;
  }
  return painted;
}

/* ------------------------------------------------------------------ *
 *  定时同步
 * ------------------------------------------------------------------ */

function autoApplyByIndexChange(opts) {
  /*
   * 每轮先定出"唯一在用的那个节点"，再让其余的全部退休。
   *
   * 这件事必须在这里做，不能只在 onNodeCreated 里做：载入一个旧工作流时
   * 节点是被反序列化出来的，而且"谁主谁次"会因为删节点而改变，只有
   * 每拍重算一次才能自愈。
   */
  const primary = primaryPresetNode();

  for (const node of getAllNodes()) {
    if (!node || node.type !== TARGET_NODE_NAME) continue;

    // 尺寸监视放在最前面：退休/注入都可能改尺寸，先记下改之前的值
    if (node === primary) watchNodeSize(node);

    if (node !== primary) {
      retireExtraPresetNode(node, primary);
      continue;
    }

    if (!node.__wpsButtonsInjected) {
      injectNodeButtons(node);
    } else {
      // 已经注入过也要每轮核对一次：按钮如果因为任何原因掉了，这里补回来。
      // 实机上出现过"只剩新增预设"的情况，靠的就是这条兜底。
      addMissingControlButtons(node);
    }

    const rootIndex = getPresetIndexFromNode(node);
    const activeKey = currentKeyOfNode(node);
    const storedIndex = normalizeIndex(rootKeyOf(activeKey));

    // 外部改了 preset_index（或从连线传入），切到对应父模式
    if (node.__wpsLastAppliedIndex !== rootIndex && storedIndex !== rootIndex) {
      const rootKey = String(rootIndex);
      if (ensureStore()?.presets?.[rootKey]) {
        const { missing } = applyPresetState(rootKey);
        syncActiveKey(node, rootKey, rootIndex);
        if (missing.length) {
          console.warn(
            `[${EXTENSION_NAME}] preset ${rootKey} is missing ${missing.length} node(s):`,
            missing
          );
        }
      }
      node.__wpsLastAppliedIndex = rootIndex;
    }

    if (opts?.panel !== false) refreshPresetWidgets(node);
  }
}

/* ------------------------------------------------------------------ *
 *  定时节拍降频（v0.12.36）—— 正面打实测抓到的那条主线程占用。
 *
 *  实测证据：Console 报
 *      [Violation] 'setInterval' handler took 163ms  preset_switch.js:6909
 *  = 我们每 250ms 一拍的那次自愈扫描，单拍占主线程 163ms（约合 4 拍里有 1 拍在干活）。
 *  贵的不是遍历节点，而是每拍都跑的 refreshPresetWidgets()：它要先跑
 *  previewMissingNodes()（7 个预设 × ~181 个记录 id ≈ 1200 次 getNodeById，
 *  而且 excludedIdSet() 在预设循环里被重建 7 次），再 buildPanelModel + 签名比对。
 *
 *  这一版把"每拍都要做的"和"兜底用的"拆开：
 *    快拍（250ms）：定主节点、退休多余节点、核对按钮、preset_index 变了就套用 ——
 *                   就是**不**刷面板。
 *    满拍（默认 2000ms）：原样跑整套（含面板刷新）。自愈能力一条没少，
 *                   只是兜底周期从 250ms 变 2s；而真实交互路径上本来就有
 *                   19 处直接调 refreshPresetWidgets()，点一下立刻变，不用等节拍。
 *    标签页在后台（document.hidden）时整拍跳过 = 后台不再空转。
 *
 *  config.tickThrottle = false 立刻回到老行为（每拍全跑），__wpsTick.stats() 自证。
 * ------------------------------------------------------------------ */

const TICK_FAST_MS = 250;
const TICK_FULL_MS = 2000;

let tickNextFullAt = 0;
let tickFastCount = 0;
let tickFullCount = 0;
let tickSkippedHidden = 0;
let tickLastFullMs = null;

function wpsTickFast() {
  // 与 autoApplyByIndexChange 同一套逻辑，只把最贵的那一步（刷面板）摘掉
  autoApplyByIndexChange({ panel: false });
  imgSyncVisibility();
}

function wpsTickFull() {
  const t0 = performance.now();
  autoApplyByIndexChange();
  tickLastFullMs = +(performance.now() - t0).toFixed(1);
  tickFullCount += 1;
}

function wpsStartTicker() {
  setInterval(() => {
    try {
      // 阶段B自愈（v0.14.0）：setup 时画布没就绪、或前端后来重建了 LGraphCanvas
      // 原型，都会让「排除记录清单」右键菜单丢挂载。每拍检查一次标记，丢了就
      // 幂等重挂（installExclusionContextMenu 自带 patched 守卫，成本≈一次属性读）。
      if (!app?.canvas?.constructor?.prototype?.__wpsExcludeMenuPatched) {
        installExclusionContextMenu();
      }
      if (typeof document !== "undefined" && document.hidden) {
        tickSkippedHidden += 1;
        return;
      }
      if (!config.tickThrottle) {
        wpsTickFull();
        return;
      }
      const now = Date.now();
      if (now >= tickNextFullAt) {
        tickNextFullAt = now + TICK_FULL_MS;
        wpsTickFull();
      } else {
        tickFastCount += 1;
        wpsTickFast();
      }
    } catch (error) {
      // 节拍出任何事都不许把定时器弄死：喊出来，下一拍继续
      console.warn(`[${EXTENSION_NAME}] 定时节拍跳过本次`, error);
    }
  }, TICK_FAST_MS);
}

globalThis.__wpsTick = {
  get enabled() {
    return config.tickThrottle === true;
  },
  on() {
    config.tickThrottle = true;
    saveConfig();
    console.log(`[${EXTENSION_NAME}] 定时节拍降频已开启（快拍 ${TICK_FAST_MS}ms / 满拍 ${TICK_FULL_MS}ms）`);
  },
  off() {
    config.tickThrottle = false;
    saveConfig();
    console.log(`[${EXTENSION_NAME}] 定时节拍降频已关闭（回到每拍全跑）`);
  },
  stats() {
    return {
      开关: config.tickThrottle === true,
      快拍: tickFastCount,
      满拍: tickFullCount,
      后台跳过: tickSkippedHidden,
      最近满拍ms: tickLastFullMs,
    };
  },
};

/*
 * ------------------------------------------------------------------ *
 *  多节点同步：**已整体删除**（v0.12.14）
 *
 *  这里原来有 `sharedPresetKey` + `syncPresetNodes()` 一整套单向收敛机制，
 *  用来让多个 Preset Switch 节点的选择保持一致。现在删掉了，原因按重要性排：
 *
 *  1. 它服务的前提没了。用户实测后拍板「改为强制只有一个」（m05646 第 4 条），
 *     一个工作流只留一个在用的节点，同步没有对象可同步。
 *  2. 它从来就没有真正生效过。判据是"谁的 `__wpsActiveKey` 和记号对不上，
 *     谁就是刚被切过的那个"，而轮询里恰好有一句无条件把记号抹平 —— 于是它
 *     每一拍看到的都是一个"没人变过"的画布。这条是照真实时序写测试才抓出来的，
 *     在此之前所有同步测试都是"手工造出差异再调它"，只证明了"给差异它能收敛"。
 *  3. 它自身很难证明是对的。收敛不了时的补救（重新 find 一遍改记号）是为了绕开
 *     "两个节点互指"的死循环，那种代码只能靠跑时序验证，而时序里混着浏览器的
 *     250ms 定时器和用户操作，回归测试测到的一直是"谁跑赢了竞速"。
 *
 *  删掉它同时带走了 `__wpsLastSyncKey` 这个字段。留这一段注释是因为
 *  "为什么不要同步"本身就是个决定，以后别有人又把它加回来。
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 *  控制台 / 测试用的自省入口
 *
 *  【为什么必须放在文件最末尾】
 *  这一段以前在文件 260 行附近，而它读取的 `WIDGET_BUTTONS` 是文件 872 行的
 *  `const`。const 绑定有 TDZ：在同一模块里只要"执行到读取那一句"的时刻早于
 *  "声明那一句求值"的时刻，就会抛
 *      ReferenceError: Cannot access 'WIDGET_BUTTONS' before initialization
 *
 *  以前这里整体套在 try/catch 里、catch 又是空的，于是这个错误被静默吞掉：
 *  `__wpsLib` 整个对象挂不上，实机上 `__wpsOverlay` / `__wpsDiag` 看着有、
 *  一用 `__wpsLib` 就说没有 —— 排查"按钮去哪了"时被这件事误导了很久。
 *
 *  现在的规矩：
 *    1. 这段代码放在所有 const / function 声明之后，TDZ 不可能再发生；
 *    2. catch 不再静默，出错必须 console.warn 出来。
 * ------------------------------------------------------------------ */
try {
  globalThis.__wpsOverlay = overlay;
  globalThis.__wpsOverlay.info = () => {
    const node = getAllNodes().find((n) => n?.type === TARGET_NODE_NAME);
    const anchor = panelAnchor();
    const layer = overlay.layer;
    const layerRect = layer?.getBoundingClientRect?.();
    const el = nodeWidgetCanvasEl;
    const widgetRect = el?.getBoundingClientRect?.();

    const report = {
      version: PLUGIN_VERSION,
      scale: canvasScale(),
      anchor,
      rejectedWidgetRect: overlay.lastReject || null,
      layerOffsetInViewport: layerRect ? { left: Math.round(layerRect.left), top: Math.round(layerRect.top) } : null,
      widgetCanvasEl: el
        ? {
            width: el.width,
            height: el.height,
            rect: widgetRect
              ? { left: Math.round(widgetRect.left), top: Math.round(widgetRect.top), w: Math.round(widgetRect.width), h: Math.round(widgetRect.height) }
              : null,
          }
        : null,
      nodePos: node?.pos ? { x: Math.round(node.pos[0]), y: Math.round(node.pos[1]) } : null,
      panelLayout: node?.__wpsPanelLayout || null,
      buttons: [...overlay.buttons.entries()].map(([k, b]) => ({
        key: k,
        left: b.style.left,
        top: b.style.top,
        display: b.style.display,
      })),
    };
    console.log(`[${EXTENSION_NAME}] 浮层自检 v${PLUGIN_VERSION}`, report);
    return report;
  };

  // 内省入口：面板几何现在是"唯一来源"，命中判定与绘制都从它取。
  // 测试脚本 import() 之后拿不到模块内的函数声明，所以显式挂出来。
  globalThis.__wpsGeom = panelGeomOf;
  /*
   * 界面事件日志（排障用，见 uiLogEvent 的注释）。
   *
   * 用户看到"突然多出一块又回去了"时，让他在这里敲 `__wpsUILogDump()`：
   * 如果那几秒里一条记录都没有，那就不是这个插件干的 —— 这份日志的价值
   * 有一半在于能证明清白。
   */
  globalThis.__wpsUILog = () => uiLog.map((e) => ({ ...e }));
  globalThis.__wpsUILogDump = () => {
    if (!uiLog.length) {
      console.log(`[${EXTENSION_NAME}] 界面事件日志是空的（这段时间插件没动过界面）`);
      return [];
    }
    const rows = uiLog.map((e) => ({ 时间: e.t, 事件: e.kind, 说明: e.detail }));
    try {
      console.table(rows);
    } catch (_) {
      for (const r of rows) console.log(`${r.时间}  ${r.事件}  ${r.说明}`);
    }
    return rows;
  };
  globalThis.__wpsPlan = buildPanelModel;
  globalThis.__wpsHeight = panelHeightOf;
  globalThis.__wpsHit = hitTest;
  globalThis.__wpsLayoutCheck = layoutCheck;
  globalThis.__wpsDiag = diagnose;
  globalThis.__wpsLib = {
    listRootKeys,
    computePresetState,
    snapshotPresetGraph,
    nodeInfoOf,
    missingLabelOf,
    buildMissingDialogBody,
    panelRowHeight,
    panelGeomOf,
    uiLogEvent,
    watchPanelRows,
    watchNodeSize,
    buildPanelModel,
    hitTest,
    layoutCheck,
    layoutNeedsHeal,
    widgetHeightOf,
    healNodeLayout,
    ensureStore,
    poolPresetWidgets,
    pruneWidgetPool,
    stateWidgets,
    hashWidgetJson,
    recordPreset,
    deletePreset,
    applyStateToNode,
    nodeMatchesSnapshot,
    fitNodeToContent,
    diagnose,
    applyCrudVisibility,
    addMissingControlButtons,
    paintControlButtons,
    updateRecordButton,
    refreshPresetWidgets,
    currentKeyOfNode,
    switchPreset,
    injectNodeButtons,
    autoApplyByIndexChange,
    applyUntrackedNodePolicy,
    captureNodeState,
    // 排除记录：名单管理 + 右键菜单 + 清单窗口
    excludedMap,
    exclusionKeyOf,
    isNodeExcluded,
    excludedIdSet,
    setNodeExcluded,
    clearExclusions,
    excludedNodeList,
    // Ultra 需求2：排除面板的分类切换器（纯函数 + 只读/切换读数）
    filterExclusionNodes,
    getExclusionCategory,
    setExclusionCategory,
    // Ultra 需求3：设置面板排版顺序回归闸（自定义跳页键必须紧跟每页数量）
    buildSettingsBody,
    // 聚焦排除（Ultra 需求6）
    focusExcludedMap,
    isNodeFocusExcluded,
    setNodeFocusExcluded,
    applyFocusVisibility,
    syncFocusHard,
    setFocusModeLocal,
    // 聚焦核心重构（2027-01-01 v0.19.0）测试入口：活跃集/居中/陈旧缺失自愈
    collectActiveNodeIds,
    focusCenterView,
    wpsHealMissingNodes,
    dbg,
    // 功能3「一键清红点」回归入口（v0.14.1）：原先只能靠界面按钮手点，没法自动化验证
    forgetMissingNodes,
    forgetAllMissingNodes,
    STATE_UNRECORDED,
    STATE_DIRTY,
    STATE_SYNCED,
    STATE_MISSING,
    STATE_COLORS,
    // 功能4/5 测试入口（v0.13.9）
    config,
    loadConfig,
    overlayScale,
    installPagerHotkeys,
    pagerTotalPages,
    // 每页独立（v0.20.8）：页归属判定的测试/探针入口
    pagerSliceRoots,
    pageOfKey,
    explicitRootPage,
    ensureRootPages,
    // 功能5「拉远保持大小」测试入口（v0.14.1）
    canvasScale,
    zoomFixFactor,
    panelContentFactor,
    panelHeightOf,
    panelWidgetHeight,
    zoomFixSize,
    rememberBaseSize,
    applyZoomCompensation,
    applyZoomCompensationAll,
    relayoutNode,
    setNodePage,
    listRootKeys,
    exclusionMenuTargets,
    installExclusionContextMenu,
    showExclusionDialog,
    closeExclusionDialog,
    buildModalShell,
    showHelpDialog,
    closeHelpDialog,
    helpDocUrl,
    helpLangIsEnglish,
    HELP_LANG_KEY,
    jumpToPresetNode,
    jumpHighlightAlpha,
    allPresetNodes,
    primaryPresetNode,
    numericNodeId,
    retireExtraPresetNode,
    revivePresetNode,
    viewportCenter,
    viewportRect,
    moveNodeToPointer,
    trackCanvasPointer,
    installJumpHotkey,
    RECORD_BUTTON_STATES,
    RECORD_GLOW,
    glowingRecordColor,
    mixHex,
    WIDGET_BUTTONS,
    // DOM 浮层面板（放弃 scale 补偿那一版）测试入口
    domPanelActive,
    installDomPanelStyle,
    ensureDomPanel,
    renderDomPanel,
    disposeDomPanel,
    syncDomPanelButtons,
    applyPresetIndexVisibility,
    domPanelScreenPos,
    syncDomPanelPosition,
    /*
     * 我们用 getter 暴露对话框类，而不是当时那个值。
     *
     * `ComfyDialogClass` 是在模块顶层异步 import 之后才赋值的，而且
     * installDialogDedup() 还会把它替换成包了一层的版本。测试如果直接
     * `import(".../scripts/ui.js")` 拿原始类，得到的是**另一个模块实例**上的
     * 类对象（Node 的模块缓存会保留第一次加载的那份），测出来的东西和插件
     * 真正在用的那个根本不是同一个 —— 这个坑我踩过一次，别再踩第二次。
     */
    get ComfyDialogClass() {
      return ComfyDialogClass;
    },
    get installDialogDedup() {
      return installDialogDedup;
    },
    get closeSettingsDialog() {
      return closeSettingsDialog;
    },
    get showSettingsDialog() {
      return showSettingsDialog;
    },
    /*
     * 也把"当前那个窗口"本身暴露出去。
     *
     * 设置窗口已经不走 ComfyDialog 了，测试再也拿不到 `__lastDialog` 那种
     * 旁路证据；"同一时刻只有一个"这件事只能靠这个变量来查。用 getter
     * 是因为它在开关窗口时会被替换成别的对象，导出当时那个值只会永远停在
     * 第一个窗口上（而且那个窗口早被 remove 掉了，测出来是假绿）。
     */
    get settingsWindow() {
      return settingsWindow;
    },
    // 同理：这两个窗口也是开一次换一个对象，导出值会永远停在第一个
    get exclusionWindow() {
      return exclusionWindow;
    },
    get helpWindow() {
      return helpWindow;
    },
  };
  console.log(
    `[${EXTENSION_NAME}] 内省入口已挂上 v${PLUGIN_VERSION}:`,
    Object.keys(globalThis.__wpsLib).join(", ")
  );
} catch (error) {
  // 静默吞错是上一版最大的教训：挂不上就必须喊出来
  console.warn(`[${EXTENSION_NAME}] 内省入口挂载失败`, error);
}

/* ------------------------------------------------------------------ *
 *  图像引用清空（v0.12.41）
 *
 *  为什么要这个：分享工作流时，图像载入控件里存的不是图片本身，
 *  而是 input 目录下的**文件名**。删掉节点也清不干净 —— 预设快照
 *  （extra.comfyui_workflow_state_presets_plus）里还留着一份；
 *  而且文件在本机不存在时，LiteGraph 会退回列表第一项，看起来就像
 *  「自动加载了某个文件」。
 *
 *  怎么判定哪些控件算「图像载入」：注册表里带 `image_upload: true`
 *  的输入（实测本机 31 个节点类型命中：LoadImage / LoadImageMask /
 *  LoadImageOutput / Painter / Crystools / Inspire / AILab_* /
 *  ToggleLoadImage / LoadImageWithSwitch …）。不写死节点名单，
 *  新插件的图像节点自动支持。
 *
 *  硬保证：**只改工作流里的值，一个硬盘文件都不碰。**
 *  不动 input/、output/、temp/，也不删任何文件。
 * ------------------------------------------------------------------ */

const IMG_UNDO_KEY_SEP = ":";

/** 撤销表：`${nodeId}:${widgetName}` -> 旧值（只在内存，不进文件）。 */
const imgUndo = new Map();

/** 每个节点类型缓存它的图像控件名，避免每次遍历 nodeData。 */
const imgDefs = new Map();

let imgWarned = false;

function imgClearEnabled() {
  return config.imageClear !== false;
}

/** 设置里勾了「不弹提示」→ 清完不再弹那个框，撤销全靠官方 Ctrl+Z。 */
function imgQuiet() {
  return config.imageClearNoAsk === true;
}

/** 从注册表定义里读出这个类型有哪些「可上传图片」控件名。 */
function imgUploadNames(nodeData) {
  const names = [];
  for (const sect of ["required", "optional"]) {
    const inputs = nodeData?.input?.[sect];
    if (!inputs || typeof inputs !== "object") continue;
    for (const [name, spec] of Object.entries(inputs)) {
      const opts = Array.isArray(spec) ? spec[1] : null;
      if (opts && opts.image_upload === true) names.push(name);
    }
  }
  return names;
}

function imgNamesOf(node) {
  if (!node?.type) return [];
  const cached = imgDefs.get(node.type);
  if (cached) return cached;
  const def = node.constructor?.nodeData ?? null;
  const names = def ? imgUploadNames(def) : [];
  imgDefs.set(node.type, names);
  return names;
}

/** 新版前端的画布预览控件（值也要一起清，不然预览还挂着旧图）。 */
function imgPreviewWidgets(node) {
  return (node.widgets || []).filter((w) => String(w.name).startsWith("$canvas-image-preview"));
}

function imgFilledWidgets(node, names) {
  return (node.widgets || []).filter(
    (w) =>
      names.includes(w.name) &&
      w.value !== "" &&
      w.value !== IMG_CLEARED_VALUE &&
      w.value !== null &&
      w.value !== undefined,
  );
}

function imgMarkChanged() {
  try {
    app?.graph?.change?.();
  } catch {}
  try {
    app?.graph?.setDirtyCanvas?.(true, true);
  } catch {}
  // 让官方知道"图变了"（自动保存 / 脏标记），探不到就跳过。
  try {
    app?.workflow?.activeWorkflow?.changeTracker?.captureCanvasState?.();
  } catch {}
}

/**
 * 工具条按钮被点时到底选中了谁（返回节点数组，支持多选）。
 *
 * v0.12.54 的写法在这版前端拿不到节点：Vue 节点模式下
 * `app.canvas.selected_item` 是 null，而 `graph.selection` 是 **Set**
 * （数组下标取不到 → 长度判等失败）。实证：控制台打出
 * 「清空图片：没找到选中节点」= 命令执行了，节点取不到。
 * 所以按多个来源依次试，Set / 数组 / 单值都吃。
 */
function imgClickedNodes() {
  const out = [];
  const push = (x) => {
    if (!x) return;
    if (x instanceof Set) {
      for (const i of x) out.push(i);
    } else if (Array.isArray(x)) {
      out.push(...x);
    } else {
      out.push(x);
    }
  };
  try {
    push(app?.canvas?.getSelectedItems?.());
  } catch {}
  if (!out.length) {
    try {
      push(app?.graph?.selection);
    } catch {}
  }
  if (!out.length) {
    try {
      push(app?.store?.state?.selectedItems);
    } catch {}
  }
  if (!out.length && app?.canvas?.selected_item) out.push(app.canvas.selected_item);
  /*
   * 上面那些 API 在这版前端实测全取不到 → 兜底吃工具条构建时的缓存，
   * 见 imgNoteToolboxNode（官方源码保证每次构建都逐个选中项调用我们）。
   */
  for (const n of imgToolboxNodes()) out.push(n);
  // 只留真节点（组 / 连线不算），Vue 包装过的取内层 .node，并按对象去重
  const nodes = [];
  for (const raw of out) {
    const n = raw?.node ?? raw;
    if (!n) continue;
    /*
     * 放宽：工具条递来的可能是 Vue 包装（isNode / widgets 都取不到），
     * 只要能定位到图里的 id 就认（imgClearNode 里再按 widgets 实际清空）。
     */
    if (n.isNode !== true && n.widgets === undefined && typeof n.id !== "number") continue;
    if (!nodes.includes(n)) nodes.push(n);
  }
  return nodes;
}

/*
 * 「谁是选中节点」的工具条缓存。
 *
 * 官方源码 GraphView-C7jM5DM_.js 里那一排是这么来的：
 *   selectedItems.map(e => invokeExtensions('getSelectionToolboxCommands', e))
 * ⇒ 我们的 getSelectionToolboxCommands(node) **每次构建工具条都会被逐个选中项调用**，
 * 参数就是那个选中项 —— 这是唯一保证带着节点的入口。
 *
 * 实测（v0.12.55）：canvas.getSelectedItems() / graph.selection /
 * store.state.selectedItems / canvas.selected_item 在这版前端**全取不到**
 * （点击只打出「没找到选中节点」）。所以点击时改吃这份带时间戳的缓存。
 */
const imgToolboxSeen = [];

let imgToolboxShape = null;

/** 官方递来的到底是什么形状（Vue 包装 / LiteGraph 节点 / 组）——探针用。 */
function imgToolboxLastShape() {
  return imgToolboxShape;
}

/**
 * 记下「刚才给这个节点出过按钮」。
 *
 * v0.12.57 之前这里用 isNode === true 卡关，实测图标能出现（说明官方
 * 确实逐个选中项调用了我们）却一条都没记进缓存 ⇒ 那层判据把 Vue 包装
 * 对象挡掉了。现在照单全收，安全性交给消费端的「还在图里吗」过滤。
 */
function imgNoteToolboxNode(raw) {
  const n = raw?.node ?? raw;
  try {
    imgToolboxShape = {
      ctor: (n && n.constructor && n.constructor.name) || "?",
      外层isNode: raw ? raw.isNode : "无raw",
      内层isNode: n ? n.isNode : "无内层",
      有node包装: !!(raw && raw.node),
      id: n ? n.id : "-",
      type: n ? n.type : "-",
      控件数: Array.isArray(n && n.widgets) ? n.widgets.length : "无widgets",
    };
  } catch {}
  if (!n) return;
  const t = Date.now();
  const hit = imgToolboxSeen.find((e) => e.node === n);
  if (hit) {
    hit.t = t;
  } else {
    imgToolboxSeen.push({ node: n, t });
  }
  if (imgToolboxSeen.length > 32) imgToolboxSeen.splice(0, imgToolboxSeen.length - 32);
}

/**
 * 点击时可用的节点：最近 120 秒内被工具条引用过、且现在还在图里的。
 *
 * 窗口为什么宽：选中节点后工具条就构建了（时间戳落定），但用户可能
 * 停十几秒才去点那一下 —— 2 秒窗口会把这种正常操作判成「没找到节点」。
 * 宽窗口的风险是清到刚取消选中的旧节点，所以再加两道：① 必须还在 graph 里；
 * ② 只取时间最新的那批（同一次构建的时间戳相同）。
 */
const IMG_TOOLBOX_WINDOW_MS = 120000;

function imgToolboxNodes() {
  const t = Date.now();
  const alive = imgToolboxSeen.filter((e) => {
    if (t - e.t > IMG_TOOLBOX_WINDOW_MS) return false;
    try {
      return app?.graph?._nodes?.includes(e.node) ?? true;
    } catch {
      return true;
    }
  });
  if (!alive.length) return [];
  const newest = Math.max(...alive.map((e) => e.t));
  return alive.filter((e) => e.t === newest).map((e) => e.node);
}

/** 没东西可清时也要给个中英双语回音，别让点击"没反应"。 */
function imgToastNothing(node) {
  const old = document.getElementById("wps-img-toast");
  if (old) old.remove();
  const box = document.createElement("div");
  box.id = "wps-img-toast";
  box.style.cssText =
    "position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:100000;" +
    "padding:8px 14px;border-radius:10px;background:#1f2a24;border:1px solid #3d6b57;" +
    "color:#e8f1ec;font-size:13px;box-shadow:0 6px 24px rgba(0,0,0,.45);";
  box.textContent = `#${node.id} ${node.title || node.type}：现在没有图片引用可清空 / Nothing to clear`;
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 4000);
}

/**
 * 中英双语提示 + 撤销按钮（纯 DOM，不进工作流文件）。
 * all = 这次清掉的全部节点，撤销时一次全恢复；不传就只撤 node。
 */
function imgToast(node, saved, all) {
  const list = Array.isArray(all) && all.length ? all : [node];
  const old = document.getElementById("wps-img-toast");
  if (old) old.remove();
  const box = document.createElement("div");
  box.id = "wps-img-toast";
  box.style.cssText = [
    "position:fixed",
    "left:50%",
    "top:14px",
    "transform:translateX(-50%)",
    "z-index:100000",
    "max-width:min(720px,92vw)",
    "padding:10px 14px",
    "border-radius:10px",
    "background:#1f2a24",
    "border:1px solid #3d6b57",
    "color:#e8f1ec",
    "font-size:13px",
    "line-height:1.55",
    "box-shadow:0 6px 24px rgba(0,0,0,.45)",
  ].join(";");
  const who = `#${node.id} ${node.title || node.type}`;
  const cn = `已清空 ${saved.length} 处图片引用（${who}）。只改了本工作流里的值，没有删除硬盘上任何文件，input 文件夹原样未动。`;
  const en = `Cleared ${saved.length} image reference(s) on ${who}. Only values inside this workflow changed — no file on disk was deleted; your input folder is untouched.`;
  const line1 = document.createElement("div");
  line1.textContent = cn;
  const line2 = document.createElement("div");
  line2.textContent = en;
  line2.style.cssText = "color:#9fb7ab;font-size:12px;margin-top:4px;";
  const row = document.createElement("div");
  row.style.cssText = "margin-top:8px;display:flex;gap:8px;";
  const undo = document.createElement("button");
  undo.textContent = "撤销清空 / Undo";
  undo.style.cssText =
    "padding:4px 10px;border-radius:6px;border:1px solid #3d6b57;background:#2a3b32;color:#e8f1ec;cursor:pointer;font-size:12px;";
  undo.addEventListener("click", () => {
    const back = imgRestoreNodes(list);
    box.remove();
    if (!back.length) {
      console.log(`[${EXTENSION_NAME}] 撤销清空：没有可恢复的旧值（已撤过 / 手动改过值）`);
    }
  });
  const close = document.createElement("button");
  close.textContent = "关闭 / Close";
  close.style.cssText =
    "padding:4px 10px;border-radius:6px;border:1px solid #45544c;background:transparent;color:#b9c9c1;cursor:pointer;font-size:12px;";
  close.addEventListener("click", () => box.remove());
  row.append(undo, close);
  box.append(line1, line2, row);
  document.body.append(box);
  setTimeout(() => {
    if (box.isConnected) box.remove();
  }, 12000);
}

/** 工具条递来的可能是 Vue 包装，按 id 找回图里的真节点来操作。 */
function imgRealNode(node) {
  const id = node?.id;
  if (typeof id === "number") {
    const hit = (app?.graph?._nodes || []).find((n) => n.id === id);
    if (hit) return hit;
  }
  return node;
}

/**
 * 把值装回控件。**必须走官方 setValue(v)**：Vue 渲染的小部件是从自己的
 * 响应式状态读值的，直接 w.value = x 只改了模型、画面不刷新（实测点
 * 「撤销清空」没反应就是这个）。setValue 会同时触发回调 + 重绘。
 */
function imgApplyValue(w, v) {
  try {
    if (typeof w.setValue === "function") {
      w.setValue(v);
      return;
    }
  } catch {}
  w.value = v;
}

/**
 * 新版前端把 app.store 整个删了（盘上证据 settingStore-DZ2-HL-F.js:199，
 * ComfyApp 类里没有 store 字段），预览真身住在这里：pinia 的 nodeOutput
 * store。官方 webcam 扩展也是走 setNodePreviewsByNodeId 这条路写预览。
 */
function imgPiniaStore() {
  try {
    const el = document.getElementById("vue-app");
    const p = el?.__vue_app__?.config?.globalProperties?.$pinia;
    return p?._s?.get("nodeOutput") ?? null;
  } catch {
    return null;
  }
}

/**
 * 自己按文件名把预览取回来。
 *
 * 为什么不调官方控件回调（实测 m03489）：那个回调里带着「上传」流程 ——
 * 一喊就弹 Windows 系统文件选择框，清一次图就被迫看到一个打开文件的窗口。
 * 所以这里只做预览那一半：/view 取图 → node.imgs + pinia 预览。
 * 新版控件值可能带 " [input]" 尾巴和子目录，先拆开再请求，不然 404。
 */
function imgLoadPreview(node, filename) {
  const f0 = String(filename ?? "");
  if (!f0 || f0 === IMG_CLEARED_VALUE) return false;
  let name = f0;
  let first = "input";
  const m = f0.match(/^(.*?)\s*\[(input|temp|output)\]\s*$/);
  if (m) { name = m[1].trim(); first = m[2]; }
  let sub = "";
  const slash = name.lastIndexOf("/");
  if (slash >= 0) { sub = name.slice(0, slash); name = name.slice(slash + 1); }
  const types = [first, "input", "output", "temp"].filter((x, i, a) => a.indexOf(x) === i);
  const url = (t) => `/view?filename=${encodeURIComponent(name)}&type=${t}&subfolder=${encodeURIComponent(sub)}`;
  const load = (i) => {
    if (i >= types.length) return;
    const t = types[i];
    const img = new Image();
    img.onload = () => {
      try {
        node.imgs = [img];
        node.__previews = null;
        node.natural_size = { w: img.naturalWidth, h: img.naturalHeight };
      } catch {}
      try {
        imgPiniaStore()?.setNodePreviewsByNodeId?.(node.id, [url(t)]);
      } catch {}
      try {
        app?.graph?.setDirtyCanvas?.(true, true);
      } catch {}
    };
    img.onerror = () => load(i + 1);
    img.src = url(t);
  };
  load(0);
  return true;
}

/** 停用：官方回调带上传流程，喊了会弹系统文件框（m03489）。留着只为兼容旧引用。 */
function imgFireCallback() {}

/**
 * 把节点的预览缓存彻底清掉。缩略图不是从控件值画的：画布节点读 node.imgs / __previews，
 * Vue 节点读 store.nodePreviewImages[locatorId] —— 两条都清，画面才会真的空。
 */
function imgBustPreviews(node) {
  try {
    node.imgs = void 0;
  } catch {}
  try {
    node.__previews = null;
  } catch {}
  try {
    delete node.natural_size;
  } catch {}
  for (const w of (node.widgets || []).filter((x) => String(x.name).toLowerCase().includes("preview"))) {
    try {
      w.value = "";
    } catch {}
  }
  const id = String(node.id);
  const st = imgPiniaStore();
  try {
    const map = st?.$state?.nodePreviewImages ?? st?.nodePreviewImages;
    if (map && typeof map === "object") {
      for (const k of Object.keys(map)) {
        if (k === id || k.endsWith(":" + id) || k.endsWith("-" + id)) {
          try {
            delete map[k];
          } catch {}
        }
      }
    }
  } catch {}
  try {
    st?.setNodePreviewsByNodeId?.(node.id, []);
  } catch {}
  /*
   * 只清预览键不够：画布每帧都从 store输出（nodeOutputs）现读图回灌节点
   * （实测 m00309：onDrawBackground → updatePreviews → getNodeOutputs 满屏刷）。
   * 官方动作 removeNodeOutputsForNode 实测摘不掉键（传数字、传字符串都空转，m00304），
   * 所以直删响应式 state 上的输出键 —— 官方没得读，才不会再变回来。
   */
  const bustOutputsBag = (bag) => {
    if (!bag || typeof bag !== "object") return;
    for (const k of Object.keys(bag)) {
      if (k === id || k.endsWith(":" + id) || k.endsWith("-" + id)) {
        try {
          delete bag[k];
        } catch {}
      }
    }
  };
  try {
    bustOutputsBag(st?.nodeOutputs);
  } catch {}
  try {
    const raw = st?.$state && typeof st.$state === "object" ? (st.$state.value ?? st.$state) : null;
    bustOutputsBag(raw?.nodeOutputs ?? raw);
  } catch {}
}

/** 撤销一组节点（支持多选时一次全恢复）。 */
function imgRestoreNodes(list) {
  const back = [];
  for (const raw of list || []) {
    const node = imgRealNode(raw);
    if (!node) continue;
    // 先把旧预览清干净，再装回值，然后自己按原文件名把图取回来
    // （不能喊官方回调：它带上传流程，会弹系统文件选择框）
    imgBustPreviews(node);
    const names = [];
    for (const w of node.widgets || []) {
      const key = `${node.id}${IMG_UNDO_KEY_SEP}${w.name}`;
      if (!imgUndo.has(key)) continue;
      const old = imgUndo.get(key);
      imgUndo.delete(key);
      imgApplyValue(w, old);
      names.push(old);
      back.push(`#${node.id}:${w.name}`);
    }
    for (const f of names) imgLoadPreview(node, f);
    try {
      node.refresh?.();
    } catch {}
  }
  if (back.length) {
    imgMarkChanged();
    try {
      app?.graph?.setDirtyCanvas?.(true, true);
    } catch {}
    console.log(`[${EXTENSION_NAME}] 已撤销清空：${back.join(", ")}`);
  }
  return back;
}

/** 单节点撤销（老调用点用）。 */
function imgRestoreNode(node) {
  return imgRestoreNodes([node]);
}

/** 清空一个节点上所有图片引用，返回清掉的控件名。 */
function imgClearNode(node) {
  const names = imgNamesOf(node);
  if (!names.length) return [];
  const hit = imgFilledWidgets(node, names);
  const saved = [];
  // 清空只要把缓存和值都清掉就行：预览不再取回来，画面自然空。
  // （不喊官方回调 —— 它带上传流程，会弹系统文件框）
  // 记一笔进画布历史：勾了「不弹提示」后，撤销全靠官方 Ctrl+Z
  try {
    app?.graph?.beforeChange?.();
  } catch {}
  imgBustPreviews(node);
  for (const w of hit) {
    imgUndo.set(`${node.id}${IMG_UNDO_KEY_SEP}${w.name}`, w.value);
    imgApplyValue(w, IMG_CLEARED_VALUE);
    saved.push(w.name);
  }
  try {
    app?.graph?.afterChange?.();
  } catch {}
  try {
    app?.graph?.setDirtyCanvas?.(true, true);
  } catch {}
  if (saved.length) imgMarkChanged();
  return saved;
}

const IMG_BTN_ON = "🧹";

/**
 * 清空后写进控件的哨兵值。
 *
 * 不能写空串：LiteGraph 的下拉控件（Combo）拿到空值会回落到选项表第一项，
 * 用户看到的就是「清空了又自动填回第一张图」= 点了没作用。
 * 给一个不在选项表里的字符串，画布上就老老实实显示它自己。
 */
const IMG_CLEARED_VALUE = "(cleared)";

/** 标题栏按钮：只在有图时出现，避免占掉标题宽度。 */
function imgAddButton(node) {
  // v0.12.54：这条路默认关掉。官方工具条（ExtensionCommandButton）才是正路，
  // 标题栏按钮挂在每帧绘制里，字段名一错就整屏刷异常（v0.12.52/53 的教训）。
  if (!imgClearEnabled() || !node) return;
  if (config.imageTitleButton !== true) return;
  if (node.__wpsImgBtn) return;
  const names = imgNamesOf(node);
  if (!names.length) return;
  node.__wpsImgBtn = true;
  try {
    node.addTitleButton({
      name: "wps_clear_image",
      /*
       * v0.12.52 崩在这里：官方 LGraphButton 继承 LGraphBadge，字段名是
       * text / fgColor / bgColor / onClick（不是 LiteGraph 老版的 title / fgcolor / callback），
       * 而且 visible 是取值器 `this.text.length > 0` —— 不给非空 text，
       * 每帧画标题都抛「Cannot read properties of undefined (reading 'length')」。
       */
      text: imgFilledWidgets(node, names).length > 0 ? IMG_BTN_ON : "",
      fgColor: "#eaf3ee",
      bgColor: "#3d6b57",
      onClick: () => imgHandleClear(node),
    });
  } catch (error) {
    if (!imgWarned) {
      imgWarned = true;
      console.warn(`[${EXTENSION_NAME}] 这个前端不支持标题栏按钮，清空图片不可用`, error);
    }
    node.__wpsImgBtn = false;
  }
}

/**
 * 点一下徽标要做的事。两条通路都可能触发（LiteGraph 的 badge.onClick、
 * 官方前端派发的 litegraph:node-title-button-clicked），用时间戳去重，
 * 保证连点一次只清一次。
 */
function imgHandleClear(node) {
  if (!node) return [];
  if (Date.now() - (node.__wpsImgLast || 0) < 250) return [];
  node.__wpsImgLast = Date.now();
  const saved = imgClearNode(node);
  if (saved.length && !imgQuiet()) imgToast(node, saved, [node]);
  try {
    app?.graph?.setDirtyCanvas?.(true, true);
  } catch {}
  return saved;
}

/** 绑定官方标题栏按钮事件（画布是 EventTarget），只绑一次。 */
function imgBindClick() {
  const canvas = app?.canvas;
  if (!canvas || typeof canvas.addEventListener !== "function") return;
  if (canvas.__wpsImgListener) return;
  canvas.__wpsImgListener = true;
  canvas.addEventListener("litegraph:node-title-button-clicked", (event) => {
    const button = event?.detail?.button;
    if (button?.name !== "wps_clear_image") return;
    imgHandleClear(event?.detail?.node);
  });
}

/** 打开工作流时给已存在的节点补挂按钮。 */
function imgScanAll() {
  const nodes = app?.graph?._nodes || [];
  for (const n of nodes) imgAddButton(n);
  return nodes.length;
}

/** 快拍里刷新可见性：有图才显示按钮（几微秒级，不遍历 nodeData）。 */
function imgSyncVisibility() {
  if (!imgClearEnabled() || config.imageTitleButton !== true) return 0;
  let shown = 0;
  for (const n of app?.graph?._nodes || []) {
    /*
     * 一个节点出状况不许拖死整轮：v0.12.52 就是第一个节点抛异常，
     * 后面所有节点都没轮到挂载（表现 = 按钮「没挂上」+ 控制台刷屏）。
     */
    try {
      if (!n.__wpsImgBtn) imgAddButton(n);
      const btn = (n.title_buttons || []).find((b) => b?.name === "wps_clear_image");
      if (!btn) continue;
      const want = imgFilledWidgets(n, imgNamesOf(n)).length > 0 ? IMG_BTN_ON : "";
      // visible 是官方取值器（无 setter）：换 text 就是它的开关
      if (btn.text !== want) btn.text = want;
      if (want) shown++;
    } catch {}
  }
  return shown;
}

/** 全图清扫（分享前用）：返回每个节点清掉了什么。 */
function imgClearEverywhere() {
  const report = [];
  for (const n of app?.graph?._nodes || []) {
    const saved = imgClearNode(n);
    /*
     * 用户 m03431：「全部清除时好像视图没有到的没有被清除」。缩略图是执行结果的
     * 预览缓存，不在控件值里 —— 所以每个节点都要清一遍（画布 + Vue store 两条路）。
     */
    imgBustPreviews(n);
    if (saved.length) report.push({ id: n.id, type: n.type, widgets: saved });
  }
  try {
    app?.graph?.setDirtyCanvas?.(true, true);
  } catch {}
  if (report.length) imgMarkChanged();
  return report;
}

/**
 * v0.12.60：分享前清理（全部清除图片引用）+ 工具条按钮的悬浮说明。
 *
 * 用户 m03346：「还有全部清除在设置里面没有加入」+「鼠标放上去没有说明」。
 *
 * 清理覆盖四个藏图片引用的地方（都不碰硬盘文件，只改本工作流里的字符串）：
 *   ① 画布节点的 image_upload 控件（含预览缓存）
 *   ② 预设池里存的控件值快照（删掉节点也还在，1.6 MB 那块肥肉的成员）
 *   ③ rgthree 对比器 widget 里的 images 列表
 *   ④ 任何角落里的临时图引用（ImgSender_temp / rgthree.compare._temp）
 */

/** 悬浮说明注册状态（给 __wpsImgClear.tip() 读数用）。 */
let imgTipState = "未注册";

/** 看起来像图片文件名的字符串（不含 URL）。 */
function imgLooksLikeImage(s) {
  if (typeof s !== "string") return false;
  const t = s.trim();
  if (!t || t.length > 512 || t.startsWith("http") || t.startsWith("data:")) return false;
  if (/^(ImgSender_temp|rgthree\.compare\._temp)/i.test(t)) return true;
  return /\.(png|jpe?g|webp|bmp|gif|tiff?)$/i.test(t);
}

/** 迭代式深度走查：把对象树里所有「像图片文件名」的字符串交给 cb，返回替换个数。 */
function imgWalkStrings(root, cb) {
  let hits = 0;
  const stack = [{ box: root, key: null }];
  const seen = new WeakSet();
  while (stack.length) {
    const { box, key } = stack.pop();
    if (!box || typeof box !== "object") continue;
    if (seen.has(box)) continue;
    seen.add(box);
    for (const k of Object.keys(box)) {
      const v = box[k];
      if (typeof v === "string") {
        if (imgLooksLikeImage(v)) {
          const next = cb(v, k);
          if (next !== v) {
            box[k] = next;
            hits++;
          }
        }
      } else if (v && typeof v === "object") {
        stack.push({ box: v, key: k });
      }
    }
  }
  void key;
  return hits;
}

/** 预设池里的值是 JSON 字符串 → 解析后走查，再写回。 */
function imgCleanPool(replaceTo) {
  const store = ensureStore();
  if (!store?.pool) return 0;
  let hits = 0;
  for (const key of Object.keys(store.pool)) {
    const raw = store.pool[key];
    if (typeof raw !== "string" || raw.startsWith(POOL_GZ_MARK)) continue;
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      continue;
    }
    const n = imgWalkStrings(data, (v) => (replaceTo ? replaceTo : v));
    if (n) {
      store.pool[key] = JSON.stringify(data);
      wpsPoolCache.set(key, store.pool[key]);
      hits += n;
    }
  }
  return hits;
}

/** rgthree 对比器：images 列表清空（它自己会显示「无图片」）。 */
function imgCleanComparer(dryRun) {
  const hit = [];
  for (const n of app?.graph?._nodes || []) {
    for (const w of n.widgets || []) {
      const v = w?.value;
      if (v && typeof v === "object" && Array.isArray(v.images) && v.images.length) {
        hit.push({ id: n.id, type: n.type, name: w.name, count: v.images.length });
        if (!dryRun) imgApplyValue(w, { ...v, images: [] });
      }
    }
  }
  return hit;
}

/** 扫一遍：分享前会清掉什么（只读，不动任何东西）。 */
function imgScanShare() {
  const canvas = [];
  for (const n of app?.graph?._nodes || []) {
    const filled = imgFilledWidgets(n, imgNamesOf(n));
    if (filled.length) canvas.push({ id: n.id, type: n.type || "?", widgets: filled.map((w) => w.name) });
  }
  const comparer = imgCleanComparer(true);
  let poolHits = 0;
  const store = ensureStore();
  if (store?.pool) {
    for (const key of Object.keys(store.pool)) {
      const raw = store.pool[key];
      if (typeof raw !== "string" || raw.startsWith(POOL_GZ_MARK)) continue;
      try {
        poolHits += imgWalkStrings(JSON.parse(raw), (v) => v);
      } catch {}
    }
  }
  return { canvas, comparer, poolHits };
}

/** 真清：四处一起，返回汇总。 */
function imgApplyShare() {
  const canvas = imgClearEverywhere();
  const comparer = imgCleanComparer(false);
  const poolHits = imgCleanPool(IMG_CLEARED_VALUE);
  if (canvas.length || comparer.length || poolHits) imgMarkChanged();
  console.log(
    `[${EXTENSION_NAME}] 分享前清理：画布 ${canvas.length} 个节点 / 对比器 ${comparer.length} 处 / 预设快照 ${poolHits} 条`,
  );
  return { canvas, comparer, poolHits };
}

/**
 * 工具条按钮的悬浮说明：官方那一格读的是 i18n 键
 * `commands.<camelCase(命令id)>.label`（实测源码 ExtensionCommandButton），
 * 自定义命令没这个键 → 鼠标放上去什么都没有。这里把词条并进官方 i18n。
 * 拿实例走 Vue 挂载点，不依赖任何哈希文件名，前端升级也不受影响。
 */
async function imgRegisterTooltip() {
  try {
    const host = document.getElementById("vue-app") ?? document.querySelector("[data-v-app]");
    const vueApp = host?.__vue_app__;
    const i18n = vueApp?.config?.globalProperties?.$i18n ?? vueApp?.config?.globalProperties?.$i18n?.global;
    const g = i18n?.global ?? i18n;
    if (!g?.mergeLocaleMessage) {
      imgTipState = "没有 i18n 实例（不影响功能）";
      return false;
    }
    const label = "清空图片 / Clear Image";
    for (const loc of ["zh", "zh_CN", "zh-TW", "en"]) {
      g.mergeLocaleMessage(loc, {
        commands: {
          xwideClearImage: { label },
          XWIDE_ClearImage: { label },
          xwide_clear_image: { label },
        },
      });
    }
    imgTipState = "已注册";
    return true;
  } catch (error) {
    imgTipState = `失败：${error?.message || error}`;
    return false;
  }
}

globalThis.__wpsImgClear = {
  /** 只读扫描：分享前会清掉什么 */
  shareScan: () => imgScanShare(),
  /** 四处一起清（不动硬盘） */
  shareApply: () => imgApplyShare(),
  /** 悬浮说明注册状态 */
  tip() {
    imgRegisterTooltip();
    return imgTipState;
  },
  get enabled() {
    return imgClearEnabled();
  },
  on() {
    config.imageClear = true;
    saveConfig();
    imgScanAll();
    console.log(`[${EXTENSION_NAME}] 清空图片已开启`);
  },
  off() {
    config.imageClear = false;
    saveConfig();
    console.log(`[${EXTENSION_NAME}] 清空图片已关闭（刷新后标题栏按钮消失）`);
  },
  stats() {
    let btns = 0;
    let filled = 0;
    for (const n of app?.graph?._nodes || []) {
      if ((n.title_buttons || []).some((b) => b?.name === "wps_clear_image")) btns++;
      if (imgFilledWidgets(n, imgNamesOf(n)).length) filled++;
    }
    return {
      开关: imgClearEnabled(),
      图像节点: btns,
      有图引用: filled,
      可撤销: imgUndo.size,
      类型缓存: imgDefs.size,
    };
  },
  /**
   * 自证读数：把「这个节点为什么没有按钮」一次说清。
   * 选中节点后跑 __wpsImgClear.probe()。
   */
  probe() {
    let gsi = "无函数";
    try {
      const s = app?.canvas?.getSelectedItems?.();
      if (s) gsi = s instanceof Set ? s.size : s.length;
    } catch {
      gsi = "抛异常";
    }
    const gs = app?.graph?.selection;
    const st = imgPiniaStore();
    const nodes = imgClickedNodes();
    const n = nodes[0] ?? null;
    const reg = LiteGraph?.registered_node_types?.[n?.type] ?? null;
    return {
      来源_getSelectedItems: gsi,
      来源_graphSelection: !gs ? "无" : gs instanceof Set ? gs.size : gs.length,
      预览pinia存储: st ? "有" : "无",
      来源_canvasSelected: app?.canvas?.selected_item ? "有" : "无",
      来源_工具条缓存: imgToolboxSeen.length,
      工具条最近形状: imgToolboxLastShape(),
      取到节点数: nodes.length,
      类型: n ? n.type : "-",
      图像控件: n ? imgNamesOf(n) : [],
      注册表图像控件: imgUploadNames(reg?.nodeData ?? null),
      有图引用: n ? imgFilledWidgets(n, imgNamesOf(n)).map((w) => w.name) : [],
      预览store键: (() => {
        const map = st?.$state?.nodePreviewImages ?? st?.nodePreviewImages;
        return map ? Object.keys(map).length : "无";
      })(),
      setNodePreviewsByNodeId: typeof st?.setNodePreviewsByNodeId,
      控件回调数: n ? (n.widgets || []).filter((w) => typeof w.callback === "function").length : 0,
      开关: imgClearEnabled(),
    };
  },
  /** 只清当前选中的那个图像节点。 */
  clearSelected() {
    const nodes = imgClickedNodes();
    if (!nodes.length) return "先选中一个图像节点";
    const saved = [];
    for (const n of nodes) {
      for (const name of imgClearNode(n)) saved.push(`#${n.id}:${name}`);
    }
    if (saved.length && !imgQuiet()) imgToast(nodes[0], saved);
    return saved;
  },
  /** 清掉全图所有图像引用（分享前一键）。 */
  clearAll: imgClearEverywhere,
};

app.registerExtension({
  name: EXTENSION_NAME,

  // 图像节点：标题栏挂「清空图片」按钮（只对注册表里带 image_upload 的类型生效）
  nodeCreated(node) {
    try {
      imgAddButton(node);
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] 清空图片挂载失败`, error);
    }
  },

  async configure() {
    wpsParkSelfCheckOnLoad();
    wpsPoolKickUnpack();
    slimRestore();
    imgBindClick();
    imgScanAll();
    imgRegisterTooltip();
  },

  /*
   * 官方「选中节点上方那一排工具条」（SelectionToolbox）的注册口。
   *
   * 实测源码 GraphView-C7jM5DM_.js：那一排的内容 =
   *   invokeExtensions(`getSelectionToolboxCommands`, node) → commandService.getCommand(id)
   * 而命令本身由 loadExtensionCommands 从 extension.commands 自动注册
   * （registerCommand({...t, source: e.name})）。
   * 所以这里给带 image_upload 的节点交出一条命令，按钮就长在那一排里。
   */
  commands: [
    {
      id: "xwideClearImage",
      label: "清空图片 / Clear Image",
      /*
       * 图标必须用「CSS 里编译过的类」：官方 Tailwind 只把源码里出现过的
       * 类名打进样式表，插件运行时新写的类名（如 lucide--eraser）没有样式，
       * 那一格就渲染成空白。实测 CSS 里有 image-off，语义也正好。
       */
      icon: "icon-[lucide--image-off]",
      tooltip: "清空这个节点上的图片引用 / Clear this node's image reference",
      function: () => {
        const nodes = imgClickedNodes();
        if (!nodes.length) {
          console.log(`[${EXTENSION_NAME}] 清空图片：没找到选中节点`);
          imgToastNothing({ id: "?", title: "未选中" });
          return;
        }
        let primary = null;
        const savedAll = [];
        const clearedNodes = [];
        for (const n of nodes) {
          const s = imgClearNode(n);
          if (s.length) {
            if (!primary) primary = n;
            clearedNodes.push(n);
            for (const name of s) savedAll.push(`#${n.id}:${name}`);
          }
        }
        if (primary) {
          if (!imgQuiet()) imgToast(primary, savedAll, clearedNodes);
        } else {
          imgToastNothing(nodes[0]);
        }
        try {
          app?.graph?.setDirtyCanvas?.(true, true);
        } catch {}
      },
    },
  ],

  getSelectionToolboxCommands(node) {
    try {
      // 顺手记下「这次工具条是为哪个节点建的」→ 点击时就知道清谁
      imgNoteToolboxNode(node);
      return imgClearEnabled() && imgNamesOf(node).length ? ["xwideClearImage"] : [];
    } catch {
      return [];
    }
  },

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== TARGET_NODE_NAME) return;

    // 右键菜单：设置 + 打开作者主页（ComfyUI 原生机制，一定可点）
    const getExtraMenuOptions = nodeType.prototype.getExtraMenuOptions;
    nodeType.prototype.getExtraMenuOptions = function getExtraMenuOptionsPatched(...args) {
      const result = getExtraMenuOptions?.apply(this, args);
      const options = args?.[1];
      if (Array.isArray(options)) {
        /*
         * 停用的节点只给一条"删掉我"。
         *
         * 不这么做的话，右键菜单里那个「⚙ 设置」会把用户带进一个
         * 改了也不会生效的设置窗口 —— 比没有这个菜单更糟。
         */
        if (this.__wpsRetired === true) {
          const primary = primaryPresetNode();
          const primaryId = numericNodeId(primary);
          options.push(
            {
              content: `⚠ 已被停用：在用的是 ${primaryId === null ? "另一个节点" : `#${primaryId}`}`,
              callback: () => jumpToPresetNode(),
            },
            {
              content: "🗑 删掉这个多余的开关 / Delete this",
              callback: () => {
                try {
                  app?.graph?.remove?.(this);
                } catch (error) {
                  console.warn(`[${EXTENSION_NAME}] 删除节点失败`, error);
                }
              },
            }
          );
          return result;
        }

        /*
         * 缺失节点的保底入口。
         *
         * 画布上那个红点（!）理论上点一下就能看缺了什么，但用户 m06099
         * 报过"小感叹号点不上" —— 画布缩放、节点被挪到屏幕外、手抖，
         * 都会让那几十像素落空。右键菜单是 ComfyUI 自己的 DOM 菜单，
         * 不受画布缩放和命中测试影响，一定点得中，所以这里留一条退路。
         *
         * 只列真正缺节点的预设，最多 5 条 —— 菜单长了反而找不到。
         */
        const missStore = ensureStore();
        const missKeys = Object.keys(missStore?.presets || {}).filter((k) => {
          const list = missStore.presets[k]?.missing_nodes;
          return Array.isArray(list) && list.length > 0;
        });
        for (const k of missKeys.slice(0, 5)) {
          const count = missStore.presets[k].missing_nodes.length;
          options.push({
            content: `⚠ 预设「${getPresetName(k)}」缺 ${count} 个节点 / Missing`,
            callback: () => showMissingNodesDialog(this, k),
          });
        }

        options.push(
          { content: "⚙ 设置 / Settings", callback: () => showSettingsDialog(this) },
          {
            content: "ℹ 打开作者主页 / Author Page",
            callback: () => openExternalLink(config.brandUrl),
          },
          {
            content: "ℹ 开源项目首页 / GitHub",
            callback: () => openExternalLink(config.repoUrl || PROJECT_REPO_URL),
          },
          {
            content: `ℹ 关于 / About  v${PLUGIN_VERSION}`,
            callback: () => showSettingsDialog(this),
          }
        );
      }
      return result;
    };

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onNodeCreatedPatched(...args) {
      const result = onNodeCreated?.apply(this, args);
      try {
        injectNodeButtons(this);
      } catch (error) {
        console.error(`[${EXTENSION_NAME}] inject widgets failed`, error);
      }
      return result;
    };

    const onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function onRemovedPatched(...args) {
      try {
        disposeOverlayButtons(this);
        disposeDomPanel(this);
      } catch (error) {
        console.warn(`[${EXTENSION_NAME}] overlay cleanup failed`, error);
      }
      return onRemoved?.apply(this, args);
    };

    /*
     * 跳转之后闪一下边框。
     *
     * 为什么要有这个：`centerOnNode()` 只是把画面移过去，如果画布上节点很密，
     * 移过去之后仍然要自己找是哪一个。闪一下就是明确回答"在这儿"。
     *
     * 画在 onDrawForeground 里而不是改节点颜色：改 color/bgcolor 会跟着
     * 工作流一起被序列化（那两个字段在 litegraph 的序列化白名单里），
     * 等于为了一个 900ms 的视觉效果污染用户存下来的工作流。
     */
    const onDrawForeground = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function onDrawForegroundPatched(ctx, ...rest) {
      const result = onDrawForeground?.apply(this, [ctx, ...rest]);

      /*
       * 停用节点上的警示横幅。
       *
       * 同样画在这里而不是改节点颜色：`color` / `bgcolor` / `boxcolor` 三个
       * 字段都在 litegraph 的节点序列化白名单里，为了让一个警告"看起来红一点"
       * 就往用户的工作流里写颜色，是不划算的。
       *
       * 而且这里画的字是**临时的**：用户把多余的节点删掉，
       * 画布上就一点痕迹都不留。
       */
      try {
        if (this.__wpsRetired === true && ctx) {
          const w = Array.isArray(this.size) ? this.size[0] : 0;
          const h = Array.isArray(this.size) ? this.size[1] : 0;
          if (w > 0 && h > 0) {
            const lines = [
              "⚠ 一个工作流只允许有一个预设开关",
              `这个已经被停用，在用的是 ${this.__wpsRetiredFor || "另一个节点"}`,
              "选中我按 Delete 删掉即可",
            ];
            ctx.save();
            // 压一层暗红底，让"这个不作数"一眼可辨
            ctx.fillStyle = "rgba(74, 32, 32, 0.78)";
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = "#ffd0cc";
            ctx.font = "bold 14px Arial";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            const step = 22;
            let ty = h / 2 - ((lines.length - 1) * step) / 2;
            for (const line of lines) {
              ctx.fillText(line, w / 2, ty);
              ty += step;
            }
            ctx.restore();
          }
        }
      } catch (error) {
        /* 警示画失败绝不能影响节点本身的绘制 */
      }

      try {
        const alpha = jumpHighlightAlpha(this);
        if (alpha > 0 && ctx) {
          const w = Array.isArray(this.size) ? this.size[0] : 0;
          const h = Array.isArray(this.size) ? this.size[1] : 0;
          if (w > 0 && h > 0) {
            ctx.save();
            ctx.globalAlpha = Math.min(1, alpha);
            ctx.strokeStyle = "#ffd479";
            ctx.lineWidth = 3;
            ctx.strokeRect(-2, -2, w + 4, h + 4);
            ctx.restore();
          }
          // 淡出期间让 ComfyUI 继续出帧，否则只有开头那一帧边框，看着像闪了下噪点
          setTimeout(() => {
            try {
              app?.graph?.setDirtyCanvas?.(true, false);
            } catch (error) {
              /* 拿不到画布就算了，不值得为一次高亮抛错 */
            }
          }, 60);
        }
      } catch (error) {
        /* 高亮画失败绝不能影响节点本身的绘制 */
      }
      return result;
    };
  },

  async setup() {
    loadConfig();
    saveConfig(); // 把默认值落盘，便于排查与迁移
    ensureStore();

    try {
      installSettingsStyle();
      installOverlayStyle();
      ensureOverlayLayer();
      installDomPanelStyle();
      ensureDomPanelSync();
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] overlay init failed`, error);
    }

    try {
      installHotkey();
      installJumpHotkey();
      installFocusHotkey();
      installClearRedsHotkey();
      installPagerHotkeys();
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] hotkey install failed`, error);
    }

    // 给画布上**任意**节点挂「排除记录」右键菜单（用户 m06692 要的入口）
    try {
      installExclusionContextMenu();
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] 排除菜单安装失败`, error);
    }

    wpsStartTicker();

    // 开机后自检：控件链一旦有 NaN，整排按钮会集体消失，肉眼只能看到"按钮不见了"。
    // 这里主动把真实布局打一份报告出来，省得每次都靠猜。
    // 打两次：3 秒时布局刚稳定，8 秒时节点已经过一轮 arrange，两份对比能看出是不是布局在抖。
    for (const delay of [3000, 8000]) {
      setTimeout(() => {
        try {
          const target = (getAllNodes() || []).find((n) => n && n.type === TARGET_NODE_NAME);
          if (!target) return;
          const answer = diagnose(target);
          if (String(answer).startsWith("发现")) {
            console.warn(`[${EXTENSION_NAME}] 布局自检：${answer}`);
          }
          console.log(
            `[${EXTENSION_NAME}] 布局体检报告已存到 __wpsLastReport（复制粘贴即可），` +
              `也可以再执行 __wpsDiag() 重跑`
          );
        } catch (error) {
          console.warn(`[${EXTENSION_NAME}] 布局自检失败`, error);
        }
      }, delay);
    }

    console.log(
      `[${EXTENSION_NAME}] loaded${config.hotkey ? ` — 快捷键 ${hotkeyLabel(config.hotkey)}` : " — 快捷键未启用"}`
    );
  },
});
