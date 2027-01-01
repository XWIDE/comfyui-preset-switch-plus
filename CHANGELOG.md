# Changelog

## [0.20.9] —— 修：拖设置窗右下角把手时，窗口不再自己关闭

报障（2027-01-02 凌晨）：拖设置窗**右下角把手**调整窗口大小时，松手窗口**自己就关闭了**。补充需求原话：「**这里要更新**（GitHub Releases 栏还停在 v0.20.8），**并用这个图做说明**」。

![拖右下角把手窗口自关（红框＝把手位置）](https://raw.githubusercontent.com/XWIDE/comfyui-preset-switch-plus/main/docs/resize-close-fix-v0.20.9.png)

**根因**：设置/帮助窗是 `resize:both` 元素，半透明遮罩（backdrop）是它的祖先；浏览器在**拖完把手松手的同时也派发一次 click**，冒泡到遮罩上那条「点空白处关闭」的 `onclick` ⇒ 改完尺寸＝"点了遮罩"＝窗口自关。

- **改了哪里**（1 文件 1 处 · `web/preset_switch.js` @L6996–7015 · 13 insertions / 2 deletions）：
  - 新增 `let downOnBackdrop = false;` 与 backdrop 上的 `pointerdown` 监听：只有**按下那一刻 `event.target === backdrop`**（起点真落在空白遮罩）才置真。
  - 原 `onclick` 改为 `if (event?.target !== backdrop || !downOnBackdrop) return;`——拖把手派发的 click 其 target 是窗体不是遮罩，且之前没有「从遮罩按下」，双闸都拦得住；正常「点空白遮罩→关闭」行为不变。
- **判定器**（`_ultra_tests/_resize_close_probe.py`，playwright 无头在真实 ComfyUI 8188 页面实测）：新代码组拖把手**不关**（newClosed=0）；对照旧行为组复现自关（oldClosed=1）。DOM GATE 唯一 FAIL 为页面既有噪声（Crystools/Easy-Use vendor 404 → `pageerror 'Event'` 共 17 条），指向本插件的失败请求 **0** 条。
- **没动的**：「点遮罩空白关闭」本体、`wpsToast`、聚焦模式、分页/页归属、状态记录、快捷键——全没动。
- **备份／回滚**：改动前状态＝同目录 `preset_switch.js.bak-20270102-0032-0208-pageown-good`（519,677 B / SHA1 `57476768D9651C7F06E133480749E719EDB1B26E` / 12,810 行）。回滚：`git revert HEAD` ＋ 浏览器 Ctrl+F5，或 `Copy-Item "…\web\preset_switch.js.bak-20270102-0032-0208-pageown-good" "…\web\preset_switch.js" -Force`。
- **版本号三处同步 → `0.20.9`**：`pyproject.toml` L3 ／ `__init__.py` L10 ／ `web/preset_switch.js` @L25（`RELEASE_DATE` 仍为 2027-1-2）。面板标题与设置窗顶行都读这一个常量，Ctrl+R 后即显示 v0.20.9。

## [0.20.8] —— 每页独立＝**页归属制**（你说的「你可以在1里面建一个，你可以在2里面建两个，你可以在3里面第三页里面建4个……每个页面的数量是固定的」）

原话（2027-01-01 深夜，两次强调）：「**你可以在1里面建一个，你可以在2里面建两个，你可以在3里面第三页里面建4个……每个页面的数量是固定的**」＋「**不破坏也做好的功能**」。

**先说结论：分页语义从「按顺序往下装填」（0.20.7）改成「每条预设自己记住住哪一页」。你在第几页点「＋ 新增预设」，这条就住那一页，页号 `page` 跟着预设存进 workflow；翻页只按归属显示，永不按容量截断；页与页之间不自动挪人、面板也不自动翻页。** 这是你本人这次提的需求变更，**推翻了上一版 [0.20.7] 的判据**（那版是「第 page 页 = `[page*size, page*size+size)`，最后一页兜住尾部」——按位置算，所以你在第 3 页新增会被塞回第 2 页），**判据随需求改，第 2 次**；`config.pageRoots`（设置里的「每页数量」）现在只在**新增那一刻**当容量闸门用，不再决定谁显示在哪页。代码注释里已写明新判据＋你的原话。

- **改了哪里**（1 文件 6 处 · 519,677 B / SHA1 `57476768D965…` / 12,810 行）：
  - **@L1871–1895 `addPreset.run`**：先 `ensureRootPages()`；取 `size=config.pageRoots||0` 与 `page=clamp(floor(node.__wpsPage))`；这一页已住满 `size` 条 ⇒ `console.warn` + toast 说清原因 + **直接 return**（不往别的页塞、不翻页）；否则新建对象带 `page` 字段 @L1903。
    - 补刀（探针实测出来的坑，@L1884–1890）：toast 是 body 上的**单例**元素，面板「已点击 · ＋ 新增预设」那条委托监听挂在 panel 上、冒泡阶段比这里**更晚**写同一行字 ⇒ 直接喊会被覆盖成「已点击」，你看不见"为什么没建出来"。现在延后 140ms 再喊，让原因活满它自己那一秒。**`wpsToast` 本体与 v0.20.6 的「已点击」反馈一个字没改，两个功能都在**（判定器 D 组双时刻实测）。
  - **@L3713–3723 「记录当前」**：这里是整条重建对象 ⇒ 必须带回 `page: explicitRootPage(k) ?? pageIndexAt(...)`，否则点一次「记录当前」就把预设从它那一页甩回第 1 页。
  - **@L8146–8220 分页函数区**：注释改写为「页归属制」＋你的原话＋判据变更记录；新增 `explicitRootPage(rootKey)`（非整数/越界一律判 `null`）、`ensureRootPages()`（老数据里缺 `page` 的按 `pageIndexAt(i,size)` 补齐，**幂等**，重复调用不改变已有归属）；`pagerSliceRoots(allRoots, page)` **改成两参＝只认归属 `filter`**；`pageOfKey` 优先读归属、没有才回落到位置式。
  - **@L8247 / @L8324–8331 / @L8371 `buildPanelModel`**：进模型先 `ensureRootPages()`；分页 row 加 `onPageCount`（本页实住）与 `cap`（本页固定容量）；面板签名追加 `|n/cap`，容量读数变了会重建（不会被早退门挡住）。
  - **@L10186–10192 分页条文案**：`第 X / Y 页 · 本页 n/cap[ 已满]`——站在这一页就能看见住了几条、能住几条。（后面那句「其他页待记录 k」是 2026-12-30 就有的红点保命读数，**统计的是别的页上"待记录"的预设＋子预设条数**，不是条目总数，本轮未动。）
  - **@L11494–11497 导出**：`pagerSliceRoots / pageOfKey / explicitRootPage / ensureRootPages` 挂进 `__wpsLib` 供探针自查。**@L25–26 版本号 → `0.20.8` / `2027-1-2`。**
- **没动的东西**（应你「不破坏也做好的功能」）：`PAGER_PAGE_SLOTS=9`、总页数恒 9（`pageRoots=0` 时恒 1）、`setNodePage` 钳位、Alt+1..9 与自定义跳页键、状态记录／红点／聚焦／过滤／排除菜单／清爽模式／设置弹窗／`wpsToast` 本体／「已点击」反馈——**一个字符没改**。@L8251【不再自动跳页】那条明令仍在，所以**没有加任何自动翻页**：在第 3 页新增后你仍站在第 3 页，回第 1 页也不会冒出这条。删根预设走 `reindexAfterRemoval` 的 `{...preset}` 展开 ⇒ `page` 随对象保留，不会因删除而丢归属。
- **判定器原文**（三层全绿）：
  - **层1 语法闸**：`vm.SourceTextModule` 装载本文件 **`esmSyntaxOK=true` RC=0**（519,677 B）。回归自查 grep `\.presets\[[^\]]*\]\s*=` 只有 L1898/L3713/L5336 三处赋值，前两处都已带 `page`；第三处 @L5336 是**子项删除后兄弟补位的改键**（整条对象搬走 ⇒ 归属随对象走，不会被抹掉）。
  - **层2 语义单测** `_pager_semantic.cjs`（跑盘上原文 chunk，不是复述）→ **`SEMANTIC GATE PASS (31 cases)`**：迁移零丢失且幂等；按 1/2/4 归属正确；`page=4` 的只在第 5 页出现；非法值判 `null`；**超容量全显示不截断**；R∈{0,1,89,90,91,200} 逐例 `lost=0`；`size=0` 单页全量；闸门式判断（满则拒、不满则放）。
  - **层3 DOM 渲染证据** `_page_own_probe2.py`（msedge 无头＋真图 246 节点，截图 `_own2_A_baseline/B_page1/B_page3/C_before_add/C_after_add_p3/C_back_p1/D_full_toast.png`）→ **`DOM GATE PASS`**：面板 rect 706×420 真看得见；**逐页 DOM 行数 `[1,2,4,0,0,0,0,0,2]` == 归属分布，合计 9 == 总数 R=9（零丢失）**；分页条实测 `'◀ 第 9 / 9 页 · 本页 10/10 已满 ▶'`；**站第 3 页点新增 ⇒ R 9→10、第 3 页 4→5、新条目 `'9'` 的 `explicitRootPage===2`、回第 1 页仍 1 行**；满页点新增总数不变（10→10）；**toast 双时刻**：t≈60ms = `已点击 · ＋ 新增预设 / Add Preset`（h27 opacity1 可见），t≈400ms = `第 9 页已住满 10/10 · 翻到没满的页再新增`（h27 opacity1 可见，落在面板右下 1350,1155）⇒ 原反馈没坏、原因提示随后独占那一秒；插件相关 console error **0**。
- **备份／回滚**：本轮开工前的状态（0.20.7 那份）＝同目录 `preset_switch.js-20270101-2318-before-page2-addrow-bug`（514,866 B / SHA1 `671B1F50…`）；本轮改完的好状态另存了一份 `preset_switch.js.bak-20270102-0032-0208-pageown-good`（519,677 B / SHA1 `57476768…`）。退回上一版：`Copy-Item "…\web\preset_switch.js-20270101-2318-before-page2-addrow-bug" "…\web\preset_switch.js" -Force` ＋ 浏览器 Ctrl+F5。
- **未通过（不当完成）**：① **你屏幕上的肉眼观感**——显示类判据只认你的截图，无头环境验不了渲染；② **老数据里"本来就该分家"的历史归属无法追问**：升级前不存在 `page` 字段，`ensureRootPages()` 只能按当时顺序补齐一次；你之后手动挪页的需求（把某条从第 2 页搬到第 5 页）本轮**没有做入口**，因为原话只说了"在哪页建就住哪页"。
- **没验到**：真人在 GUI 里连点若干次新增/记录当前后各页分布是否始终符合预期（探针只跑了 1 次新增 + 1 次满页点击）；以及关掉 DOM 面板的**画布自绘版**分页条，本轮未动也未测。

## [0.20.7] —— 分页改成每页独立（你说的「每一页是独立的，然后…是每一页数量的限制」）

你要的：截图 `pic-0101-2319-84d87ca5.png`（面板第 **1 / 9** 页，列表 0…9 共 10 条根模式）＋ `pic-0101-2321-4fa263c7.png`（设置弹窗红框圈住 **「每页数量 10」**）＋原话「我明白了…他在上一页，这里逻辑要改一下，每一页是独立的，然后…是每一页 数量的限制。」

**先说结论：分页语义从「溢出全倒进第 2 页、3~9 空白备用」改成「每一页各自独立、各装 config.pageRoots 条，按顺序往下排；只有最后一页接住剩下的全部，不丢条目」。** 这是你本人这次提的需求变更，推翻了 2026-12-31 那版「溢出全归第 2 页／3~9 空白备用」的判据（**判据随需求改，第 1 次**），代码注释里已写明新判据＋你的原话。

- **改了哪里**（1 文件 3 个函数 @L8114–8145，+451 B）：
  - `pageIndexAt(index,size)`：`Math.floor(index / size)`，超出前 8 页的一律归第 9 页。原来 size=10 时 index≥10 全被塞进第 2 页。
  - `pagerSliceRoots(allRoots,page,size)`：第 page 页＝ `[page*size, page*size+size)`；最后一页 `slice(start)` 兜住尾部 ⇒ `lost=0`。
  - 注释同步改写为「每页独立」＋判据变更记录。
- **没动的东西**（应你「注意不要改其它以做好的功能」）：`PAGER_PAGE_SLOTS=9`、总页数恒 9（pageRoots=0 时恒 1）、`setNodePage` 钳位 @L8157、Alt+1..9（@L7488/@L7751）与自定义跳页键、`pageOfKey` @L8148（自动跟随新 `pageIndexAt`，无需改）、`buildPanelModel` 的调用式 @L8191-8193、以及状态记录／红点／聚焦／过滤／排除菜单／设置弹窗／反馈层——**一个字符没改**。全仓 grep 确认只有本文件与其 `.bak` 吃这套分页语义，没有盘上脚本钉旧行为。
- **判定器原文**：
  - 语法闸 `--check` **SYNTAX_RC=0**（改后 515,317 B / SHA1 `9B51CC3FE83F…`）。
  - 语义单测 `_pager_semantic.cjs`（从**盘上原文**切出 chunk 后 `new Function` 执行，不是复述）→ **`SEMANTIC GATE PASS (27 cases)`**：size=10 R=10 → `[10,0,…]`、新条目 index10 落**第 2 页**；R=25 → `10,10,5`；R=95 → 第 9 页 15 条 `lost=0`；R=200 → 第 9 页 120 条 `lost=0`；size=0 → 单页全量；逐例 `slice==pageOfKey:true`。
  - 无头 DOM `_page2_probe.py`／`_page2_probe2.py`（playwright msedge ＋ 真图 246 节点）：现场 R=9、首页 rows=9、分页条「◀ 第 1 / 9 页 ▶」；连点「+ 新增预设」到 **R=10 时首页 rows=10**（末行「9 Preset 9 预设」在屏）；**R=11/12 时首页仍 10 行**（溢出不再塞首页）；翻到第 2 页 **rows=2** ＝「10 Preset 10 预设」「11 Preset 11 预设」。全程未调 save，不落你盘。
- 备份：`web/preset_switch.js-20270101-2318-before-page2-addrow-bug`（514,866 B / SHA1 `671B1F5054EC…`）。回滚：`Copy-Item "F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web\preset_switch.js-20270101-2318-before-page2-addrow-bug" "F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web\preset_switch.js" -Force` ＋ Ctrl+F5。
- **未通过（不当完成）**：
  1. **你现在 R=10、每页 10 ⇒ 第 2 页仍然是空的**——本来就没有第 11 条，不是没修好；加出第 11 条后它会出现在**第 2 页**。
  2. **面板不会跟到新条目所在页**：按你 2026-12-31 原话「做任何操作总会切回第一页这不对」（@L8183 明令【不再自动跳页】），站在首页新增完看不见新条目这一种情况仍在。我没自行加自动翻页（与那条明令冲突）。破法两条等你拍板：**A** 新增后只跳到它所在页（需你点头撤销老规矩）／**B** 不跳页，在分页条补一句「刚新增的 X 在第 N 页」（≈10 分钟）。
  3. `previewMissingNodes`(≈@L10384) 仍写 missing_nodes＋saveConfigDebounced（在册项④，本轮没动）。
  4. 显示类肉眼效果无头验不了，请 Ctrl+F5 自查。

## [0.20.6] —— 所有按钮按下都有清晰反馈（你说的「点下去了不知道有没有点上」）

你要的：「你这个点击是要有清晰的反馈……所有的按钮，你都检查一遍」＋截图 `pic-0101-2252-813e50d1.png`（红框＝亮黄的「● 记录改动 / Record Changes」）。

**先说结论：逻辑没动，只补反馈层。** 查到的病根是浏览器那条 `.wpd-btn:active { background:#262a2f }` 撑不过重绘——按钮 click 里 `spec.run(node)` 之后紧跟 `refreshPresetWidgets(node)`，整块面板 DOM 当场重建，`:active` 那一下随旧节点一起消失；而 `#262a2f` 对那颗本来就深底（DIRTY 亮黄 `rgb(221,172,57)` → 实测底色）的按钮几乎看不出差别。于是"按下去"在屏幕上等于什么都没发生。

- **一刀全覆盖**（1 文件 ≈45 行，含注释）：反馈挂在**常驻的 `.wpd-panel` 容器**上做事件委托（`renderDomPanel` 每次只清它的子节点、容器不重建，所以监听不丢），因此底栏 7 颗带色按钮、分页 ◀▶、预设列表行、行尾状态圆点、清爽模式那一整条——全部一次生效，没有逐颗改。
  - 按下瞬间：JS 给命中的元素打 `.wpd-press`（白描边＋内白罩＋轻微缩放），220ms 后自摘。**用 JS 而不是 `:active`，就是为了活过那次 DOM 重建。**
  - 点击回执：光标旁弹一条黑色白边小条「已点击 · <按下的文字>」，约 1 秒自动收；它是 `body` 上的单例，面板重建影响不到它。
- **没碰的东西**：`computePresetState` / `recordPreset` / 记录判据 / 状态色表 / 分页 / 快捷键 / 红点清除 / 过滤菜单 / 设置弹窗，一个字没改（你说"逻辑上是没有错的"）。
- **判定器原文**：语法闸 `--check` **SYNTAX_RC=0**（514,866 B）；`_pressfb_probe.py`（无头载真图 246 节点）→ panel=OK、`__wpdPressBound=true`、btnCount=7（addPreset/addSub/record/delete/prev/next/settings）、**真 record 按钮 pointerdown → `wpd-press`=true**、250ms 后=false（不赖着）、`styleHasPressRule=true`（规则真进样式表）；`_pressfb_probe2.py` → toast 渲染出 `h=27 w=145`、`z=4000`、白边深底，**1.4 s 后 display:none、h=0**（自动收干净）。
- 备份：`.bak-20270101-2253-user-confirmed-good-0205`（511,632 B / SHA1 `483CC6DAE765…`＝你点头"基本没什么大问题"那份）。回滚：`Copy-Item "…preset_switch.js.bak-20270101-2253-user-confirmed-good-0205" "…preset_switch.js" -Force` ＋ Ctrl+F5。
- **未通过（不当完成）**：① 你屏幕上的肉眼观感——显示类判据只认截图，无头验不了渲染；② **画布自绘版**（关掉 DOM 面板时那颗节点上的按钮）本轮没动，它另有 `isDown` 按下态（@≈8972），若那套也觉得反馈不清，是新病例；③ 设置弹窗里的按钮走宿主前端样式，本轮同样没动。

## [0.20.5] —— 插件自己的开关节点不再给空组框保命（你说的"前面插件界面不要被计算"）

你要的：「现在还有一个问题就 插件 界面 这样挡到了后面组 会不隐藏，算法上要优化，视角上 前面插件界面不要被计算」。

**先说清一件事（读数推翻了一半归因，但结论站你这边）**：判据 `focusGroupHasVisibleMember` 只拿图内节点的矩形跟组框做相交，**从不读 DOM、也不读那块悬浮面板的位置**——所以"面板盖住 ⇒ 组不隐藏"这条链在代码里不存在，面板怎么盖都不影响算法。真凶是画布上**插件自己的那颗 `PresetSwitch` 控制器节点**（本图 id 5785）：它常年摆在画布中间，压在哪个大组框上，那个已经摘空的废分支就靠它一个擦边节点永远摘不掉。这正是你要的"前面插件界面不要被计算"，只是它在画布里而不是在浮层里。

- **决定性读数**（`_grouphit_probe.py` · 改前）：开聚焦后留下的 10 个组里，9 个组的「相交节点数 == 中心点在框内的节点数」（真有成员，该留）；只有「图像编缉，加入人物 或是 局部修改」(2809×2218) = **inter 1 / cen 0**，那唯一 1 个就是 `5785:PresetSwitch`。全图靠擦边活着的组只有这一个。
- **修法**（1 文件 1 函数 ≈11 行）：`focusGroupHasVisibleMember` 循环里加一行 `if (String(node.type) === TARGET_NODE_NAME) continue;`——控制器节点不是任何预设分支的成员，不参与"这组还有没有人"的判断。**没有**改成中心点口径：那会改动全部 44 个组的判据，而读数显示其余 9 组两种口径结果相同，没必要冒这个风险。
- **判定器原文**：语法闸 `--check` **SYNTAX_RC=0**；`_grouphit_probe.py`：BEFORE groups=44/nodesVisible=246 → ON **groups=9** nodesVisible=59，留下的 9 组全部 `inter == cen`，**`kept_only_by_overlap = 0 []`**（改前＝1）；`_parkres_probe.py`：load total=246 park=5 → ON total=59 park=189 → **OFF total=246 park=0**（还原没被弄坏）。
- 备份 `web\preset_switch.js.bak-20270101-2228-before-selfnode-exempt`（510,840 B / SHA1 `5025BFB70235…`＝你确认好的 0.20.4 定格件）。回滚：`Copy-Item "…preset_switch.js.bak-20270101-2228-before-selfnode-exempt" "…preset_switch.js" -Force` ＋ Ctrl+F5。
- **未验到**：你屏幕上的肉眼效果（无头验不了渲染）——请 Ctrl+F5 后按 Ctrl+F 看那个大框是否连标题一起消失。

## [0.20.4] —— 聚焦"真隐藏"真正落地（硬摘生效）＋ 关聚焦 100% 还原：少 2 个节点查清修好

你要的：「Ctrl+F5刷新后 还是这样」（200+ 节点全在、360环境/VOSR2 两片仍在）。

- **真死因（读数钉死）**：`applyFocusVisibility()` 的 return 只把 `{ ids, coreIds }` 交给 `syncFocusHard`，**`deadIds` 没传出去** ⇒ 硬摘那边拿到的 precomputed 里 deadIds 恒为 undefined，上一刀的失效安全阀一步没走，屏幕上自然一个都不藏。修法：@L4911 return 补 `deadIds`；`syncFocusHard`(@L5130 区) 解构补 `deadIds`（else 分支同补 null），摘装前把失效节点从保留集剔掉得到 `live`（剔空退回原 ids），改走 `wpsRestoreFor("focus", live)` / `wpsParkUntracked("focus", live)`。
- **效果（硬摘真的搬了）**：开聚焦 图上 **246→59**、停放区 **5→189**、组框 **44→10**；关聚焦回到 **246 / park=0**。
- **新增关聚焦收尾清扫**（@else 分支 `wpsRestoreForQ` 之后）：扫 `extra[PARK_KEY].nodes` 里 `owner==="focus"` 的条目——节点已回图上的直接销账（实测一轮里 12 条残留有 10 条是"人回来了账没销"的假残留），没回来的重试一次；只碰 focus 的记录，`parkUntracked` 的一律不动。实测日志「销账 10 条假残留」。
- **少 2 个节点的真因与修法（通用，非针对这张图）**：`_guidshape_probe.out` 读数＝id **5615 / 5693** 的 type 是 GUID（`ae6b6fa6-…` / `4f0e449f-…`），`LiteGraph.registered_node_types`（7014 项）查不到 ⇒ `createNode()` 必返空，但它们在图里活着（宿主 loadGraphData 对未注册类型就是直接 `new LGraphNode()`，实测 ctor.name==="LGraphNode"）。修法：`restoreOne()`(@L3874 区) createNode 返空时按同一姿势裸建 `LiteGraph.LGraphNode`、自补 `type`，configure/add/接线照旧走。
- **判定器原文**：语法闸 `--check` SYNTAX_RC=0；`_parkres_probe.py` ＝ `load total=246 park=5` → `ON total=59 park=189` → `OFF total=246 park=0`、`STILL_PARKED_after_off = 0 []`；`_modefocus_probe.py` ＝ `ON shown=59 groupsOnCanvas=10 park=189` / `OFF shown=246 groupsOnCanvas=44 park=0` / **`restore_ok = True`**。
- **未通过项（不得写完成）**：① 「图像编缉，加入人物 或是 局部修改」成员 13 个已全藏但框仍在（走既有"重叠即留"判据，改成只按组成员算要点头才动）——**未通过**；② `previewMissingNodes`(约@L10384) 聚焦开着仍写 missing_nodes＋saveConfigDebounced，违反要求⑤——**未通过**；③ 摘装过程中宿主仍冒 `Attempted to access LGraph reference that was null or undefined.` ×10（不影响以上读数与还原，未定位）——**未通过**。
- **备份/回滚**（同目录，倒序回退）：`.bak-20270101-2152-before-bare-restore`（509,911 B / SHA1 `73D6F8DEBD8AFD294B3E642D2002B4F543DC7450`）、`.bak-20270101-2145-before-off-sweep`（508,334 B / `D52D94FD12F88876DF3109339A1E63E159002517`）、`.bak-20270101-2150-before-active-deadids`（508,008 B / `BF22D2394D1697EBED32746E481E631C47A55C79`）；回滚 `Copy-Item "<文件>.bak-XXX" "<文件>" -Force`。
- **这次没验到的**：你浏览器上的肉眼效果（无头验不了渲染，以上全是图内数据读数；请 Ctrl+F5 硬刷新后再看）。

## [0.20.3] —— 聚焦"真隐藏"改按后台 mode 真值（禁用/旁路）：节点＋组框连标题一起摘

你要的：「你哪 节点 ，组 ，文字被 禁用 旁路 忽略，看后台是哪 些数据就做真的 隐藏就可以了」。

- **读数钉死判据来源**（真图 246 节点 / 44 组，`_keepsel_probe.out.json`、`_recmode_probe.out.json`）：保留集三口径 A(在记录里)=223、**B(只看 mode 启用)=59**、C(B且 bypass!==true)=2；预设 `"0"` 记录内 mode 分布 `0:57 / 2:12 / 4:154` 与装载后图上实时 `0:59 / 2:12 / 4:175` 几乎一致 ⇒ **mode 干净、bypass 脏**（记录里 mode=0 正常态的 57 个也被写了 `bypass:true`）。所以判据只认 mode：`NEVER(2)`＝禁用/静音、`4`＝旁路算失效；本前端 `LiteGraph.BYPASS === undefined`，故旁路值必须显式补进失效集。
- **修法（1 文件·双口径，硬摘不动）**：① `deadModeSet()`(@L4815) 补 `dead.add(Number.isFinite(LG.BYPASS) ? LG.BYPASS : 4)`，仍每次现读、禁顶层快照；② `collectActiveNodeIdsLegacy()` 把当前记录里 mode∈失效集的 id 另记进新增 `deadIds`(@L4670 区)，**照常留在 ids/coreIds**——硬摘不许搬它们，否则复现历史"保留集掏空→停放 244"；③ 空保留兜底的 `contentKept` 排除 `deadIds`（全失效不误触发 fail-open）；④ 可见性判据(@L4895) `want = ids.has(id) && !deadIds.has(id)`；组框按原几何口径(有可见成员才留)自动连标题一起摘。
- **判定器原文（`_modefocus_probe.py`，走插件统一开关 `__wpsLib.setFocusModeLocal(true)`，不再靠按键）**：语法闸 `--check` RC=0；`before 246/246 shown` → `ON shown=59 hidden=164 groupsOnCanvas 44→10 park 5→28` → `OFF shown=246 hidden=0 groupsOnCanvas=44 restore_ok=True`；逐组：官方优化提示词 16/16 留、图像-提示词 12/12 留、生图 10/10 留、分变率调节 5/5 留，360环境/SeedVR2/vosr2/修复接缝/image03-08/姿态图 等 34 个组连框带标题消失；pageerror 仅 1 条无关 `Event`。照做闸 `dsh_xwide_thought_chain_obey` GATE PASS(3/3)。
- **未通过项（不得写完成）**：① 「图像编缉，加入人物 或是 局部修改」成员 13 个已全藏但框仍在（该组范围上有别处可见节点压着，走的是既有"重叠即留"通用判据）——**未通过**；② 停放区残留 park=5 与历史 `restore_ok=False` 场景仍未查清——**未通过**；③ `previewMissingNodes`(约@L10384) 在 focusHideUnused 开着时仍写 missing_nodes＋saveConfigDebounced，违反要求⑤——**未通过**。
- **备份/回滚**：`preset_switch.js.bak-20270101-2045-before-focus-mode-criteria`（504,757 B / SHA1 `CDBCF5A34D69CA8887D398FE7F548AD318AAC01D`）；回滚 `Copy-Item "<文件>.bak-20270101-2045-before-focus-mode-criteria" "<文件>" -Force`。
- **这次没验到的**：你浏览器上的肉眼效果（无头验不了渲染，以上全是 DOM 内读数；请 Ctrl+F5 硬刷新后再看）。

## [0.20.2] —— 聚焦可见性判据去掉「bypass 二次否决」（通用修法，非针对某张图）

你要的：「这是插件不只是这个，聚焦算法得改，是通用的」＋「还是是真的算法问题」。

- **真因（有读数）**：`applyUntrackedNodePolicy`(@L4422) 切预设时正是用 `node.mode=BYPASS + node.bypass=true` 关掉未记录节点；而聚焦可见性判据旧写法 `ids.has(id) && !isNodeDead(node)`(@旧L4847) 又把 `bypass===true` 当"失效内容"——**插件刚认下来的节点转头被自己判死藏掉**。实测（真图 246 节点，`_deadwhy_probe.out.json`）：进聚焦前全图 `bypass=true` **0 个**，进聚焦后 221 个 hidden **全部 bypass=true**（其中 mode0＝正常运行态 57 个也被藏），而保留集明明覆盖图上全部 223 个；手动重算 `applyFocusVisibility()` 返回 `{hidden:0,shown:0}`＝它照这个自相矛盾判据算出来确实"该藏"。
- **修法（1 文件 1 处判据）**：可见性只认「当前预设记没记我」——`const want = hideMode ? ids.has(String(node.id)) : true;`(@L4859)。"失效内容"本来就由「不在本预设记录里」表达，不再用 bypass/mode 二次否决；`isNodeDead()` 保留给组框判定（`syncFocusGroups`）使用，未改其语义。
- **判定器原文（2027-01-01）**：ESM 语法闸 `--check` EXIT=0；行为 `_wf_focus_repro.py`＝开聚焦 `on_graph=223 / visible=223`（改前 visible=**2**）、关聚焦 `246/246` 全还原、pageerror 仅 1 条无关 `Event`。
- **未通过项（不得写完成）**：① 关聚焦后停放区残留 5 条且 `restore_ok=False`（`wpsRestoreFor` 字段差/缺，节点赖在 `extra.comfyui_preset_switch_plus_parked` 不删）——**未通过**；② `previewMissingNodes`(@约L10384) 在 focusHideUnused 开着时仍写 missing_nodes＋saveConfigDebounced，违反要求⑤——**未通过**。
- **备份/回滚**：`preset_switch.js.bak-20270101-2005-before-focus-dead-bypass-conflict`（SHA1 `0F576E52705C9174A00F13CF2DB67E99BD86F5AC`）；回滚 `Copy-Item "<文件>.bak-20270101-2005-before-focus-dead-bypass-conflict" "<文件>" -Force`。
- **这次没验到的**：你浏览器肉眼确认（需 Ctrl+F5 硬刷新）；无头环境验不了渲染，以上全是 DOM 内读数。

## [0.20.1] —— 撤回 FOCUS_V2 反向可达算法（按用户指令恢复简单聚焦口径）＋修组框装回丢失（id=-1 误判）

你要的：「把那个从输出节点反向找执行链的复杂算法撤了，回到最简单那条规则」——当前预设/子模式下启用/记录中的节点保留，禁用/关闭/旁路隐藏或摘走，组内全藏则组藏，记录节点与开关自身永远保留；兜底＝保留集合为空但图里有节点 ⇒ 禁止隐藏、恢复全显、报错，**绝不允许全隐藏**。

- **撤回**：`v2ActiveSets()` 整体删除零残留；`collectActiveNodeIds()`＝Legacy 唯一口径（启用∪记录∪控制器∪排除名单∪开关自身），签名/返回形状未变；兜底加严——判据含 `contentKept===0` 时返回 `{ids:null, unresolved:true}`＋console.error「聚焦兜底触发…」，`applyFocusVisibility`/`syncFocusHard` 双双恢复全显（S7 实测：兜底触发＋3 节点全可见＋错误日志在场）。旧 `_focus_v2_probe.py` 作废。
- **组框装回丢失修复**（`syncFocusGroups` @约L4907–4960）：根因＝`new LiteGraph.LGraphGroup()` 不挂图时 id 恒 **-1**，装回分支用 `liveIds.has(restored.id)` 判重 ⇒ G1 占 "-1"、G2 的 stash 条目被误删＝永久丢。修法＝判重改用 title+取整bounds（`groupKey`），stash 条目带 `k` 字段，旧条目兜底读 `data.bounds || data.bounding`（序列化实测键名 `bounding`）。
- **判定器原文（2027-01-01，全绿）**：主探针 `_focus_simple_probe.py` **9/9（SIMPLE_EXIT=0）**：S1_keep/S1_hide/S2_groups/S3_self/never_all_hidden_hard/S1_soft_keep/S1_soft_hide/S4_restore/S5_loop(3轮零漂移)/S6_center(dx≈1e-13)/S7 兜底；组探针 `_focus_group_probe.py` t3/t5 关聚焦后 live=[G1,G2] stash=[] 两轮稳定；回归三件 `_focus_unbounce_probe.py` GATE PASS、`_focus_toggle_loop.py` 五轮零漂移、`_focus_misskey_probe.py` A/B/C 正常；语法闸 SYNTAX_EXIT=0。
- **判式修正两处（只改探针不改代码）**：①S6 居中改用宿主官方 `ds.convertOffsetToCanvas()`（实测语义 `(world+offset)*scale`）；②S4 完整性比对排除 PresetSwitch 自身 w/h——隔离实验 `_ctrlsize_isolation.py` 实测（全程不开聚焦）开关 size 建图后自变 [467,494]→[467,530]，且 grep 证实聚焦段代码零写 `node.size`（setSize 全在缩放监视 L707–1155 与开关自算渲染 L9879/10727）。
- **坏消息（如实报）**：pageerror `Event` 仍在——`_evt_probe2.py` hook 实锤＝页面某 Promise 用裸 Event 对象 reject（无栈/无文件名/msg 空），宿主前端资源/连接类拒绝，插件代码路径干净；历史探针同样存在，非本次引入。
- **这次没验到的**：你浏览器 GUI 肉眼确认（需 Ctrl+F5 硬刷新）；真实用户大图多组嵌套场景。
- **备份／回滚**：`web\preset_switch.js.bak-20270101-1715-pre-groupfix`（502,340 B＝本轮组修复前）；总回滚口 `.bak-20270101-1540-pre-focus-v2`（498,204 B＝v0.19 态）。回滚＝`Copy-Item "…preset_switch.js.bak-20270101-1540-pre-focus-v2" "…preset_switch.js" -Force`。
- **版本戳**：保守不 bump，三处仍 0.20.0；本条与代码注释说明撤回＋组修复。

## [0.20.0] —— FOCUS_V2：活动判定改真实连线反向可达（Mute/Bypass 下游必藏、死亡不传导）＋聚焦硬摘单轨＋切/存 suspend 壳防误报

你要的：开聚焦只剩「真在用」的节点——静音/旁路节点的下游同样没用，也得藏；判定不看记录本翻旧账，顺**真实连线**反向追；关聚焦完整回来；之前做好的功能（停放区、假红点自愈、居中、切记录）一样不许坏。

- **V2 核心**（`web\preset_switch.js` L4738–L4812）：`v2ActiveSets()` @L4739＝以记录集∪控制器为种子，沿各节点输入端口按**有效连线**向上游 BFS：可达活节点进 keep；mode=2(Mute)/4(Bypass) 的死节点不进 keep 且**不向下游传导**（只喂死目标的节点一并藏，本场景 upDead 经 KSampler slot3=latent_image 被连带摘走）；未记录节点（Note 等）按 keep 处理但不进 core（不误伤、不带偏居中包围盒）；V2 任何算不出（null）⇒ **fail-open 退回 Legacy 旧口径**（`collectActiveNodeIdsLegacy`），绝不空屏。
- **单轨硬摘**：`collectActiveNodeIds()` V2 优先、null 退 Legacy，聚焦摘走统一 owner="focus"，关闭逐集合恢复（消除双轨残留）。
- **切/存防误报**：`focusSuspendForOperation(label, fn)` 深度计数挂起壳——切记录/存预设期间暂停聚焦同步，防止操作中途误弹「缺 N 个」；嵌套安全（计数进出配对）。
- **判定器原文（2027-01-01，全绿）**：
  | 探针 | 结果 |
  |---|---|
  | `_ultra_tests/_focus_v2_probe.py`（本轮新增） | **GATE=PASS V2_EXIT=0** 8/8：keep={ctrl,clip,ta,tb,free}；hide={kdead(muted)、upDead(只喂muted)、orph} 且 owner=focus；graphToPrompt 不含隐藏节点；core 包围盒 dx=8.7/dy=33px(<90)；幂等 stable_ok=true；关聚焦逐集合恢复 restore_ok=true |
  | `_focus_unbounce_probe.py` 回归 | GATE PASS UNBOUNCE_EXIT=0：FAKE_GONE／REAL_KEPT(99001)／TB_RESTORED_TO_GRAPH 全 true |
  | `_focus_toggle_loop.py` 回归 | LOOP_RC=0：5 轮 on/off 零漂移（ON n=3 tb=PARKED parked=['4'] links=1 ↔ OFF n=4 全shown parked=[] links=2） |
  | `_focus_misskey_probe.py` 回归 | MISS_RC=0：A 正常 key0 摘可还原／B 悬空 key2 fail-open 不摘任何节点／C 记录指已删节点只摘真死的 ta 且 off_again 装回 |
  | 语法闸 `--check`（`.mjs` 姿势） | EXIT=0 |
- **截图取证**（headless msedge 1400×900，`F:\dsh-workspace\default-workspace\_ultra_tests\`）：`_shot_focus_off.png`＝N:8 八节点全在；`_shot_focus_on.png`＝N:5 只剩 ctrl/clip/ta/tb/free，kdead/upDead/orph 消失；onState JSON `{n:5, ids:["1","2","3","4","8"]}` 与判定器一致。
- **坏消息（如实报）**：多枚探针 pageerror 各抓到一条 `Event`（历史探针也常见、非阻断，但如实记）。
- **这次没验到的**：真实用户大图（多组/嵌套子图/大量节点）表现；Bypass(mode=4) 单独场景（只测了 Mute mode=2）；你浏览器 GUI 上的肉眼确认（截图是无头 msedge 所截，非你的屏幕）。
- **备份／回滚**：`web\preset_switch.js.bak-20270101-1540-pre-focus-v2`（498,204 B SHA1 verified＝v0.19.0 改前态）。回滚＝`Copy-Item "F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web\preset_switch.js.bak-20270101-1540-pre-focus-v2" "F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web\preset_switch.js" -Force`。**前端需硬刷新（Ctrl+F5）。**
- **版本戳**：**v0.20.0 · 2027-1-1** 三处同步：`web\preset_switch.js:25`、`__init__.py:10`、`pyproject.toml:3`。

## [0.19.0] —— 聚焦核心重做：居中只框用得到的节点（不再被散落无主节点带偏）＋「缺 N 个」假红点自愈（含关聚焦弹回）

你要的：①聚焦＝激活链路可达且未禁用/旁路，记录节点永不摘走、面板自身不误伤、隐藏可逆；②居中只抓核心集∩显示，不被散落无主节点带偏，只改 `ds.offset/scale` 不碰 `node.pos`；③切换安全，**绝不允许假红点**；④性能 Set/Map＋同轮透传。文案改为「聚焦时居中显示使用节点」（checkbox label+hint，@id=wps-focus-center），`config.focusCenter` 默认 false 未动。

- **病B·居中偏移根因**：旧口径包围盒把图上所有可见节点算进去 ⇒ 被无主散点拖远。新口径 `coreIds`（控制器∪当前记录）→ `focusCenterView(coreIds)` @~L4883。接线在 `setFocusModeLocal` ~L7388：`syncFocusHard(r?.active)` 同轮透传 ＋ `focusCenterView(r?.active?.coreIds)`。
- **病A·「缺 N 个」假红点根因**：`missing_nodes` 是陈旧字段——节点被撤销/手动加回/从停放区装回后没人把它摘掉 ⇒ 永久红点。新增 `wpsHealMissingNodes()` @L4591：条目 id 若已在图上（getNodeById）或在停放区（`parkEnabled()?parkStore().nodes:{}`，与 :4490/:10311 同口径）就摘该条目，**不动 nodes/node_ids**；调用口＝`applyFocusVisibility()` 开头（幂等）。
- **本轮补刀·关聚焦「缺3弹回」**：MCP 截图 step6 实锤现象——聚焦 ON 时状态行「缺 1」，关掉弹回「缺 3」。根因＝还原风暴里面板异步刷新（`refreshPresetWidgets`→`previewMissingNodes` 全量重算）与装回时序不齐，把"其实已回来"的节点重新写成缺失。修法＝`syncFocusHard()` 关闭分支收尾补一次同步 `wpsHealMissingNodes()` ＋ 600ms 延时兜底各一次。**不碰 `previewMissingNodes` 本体**（红点触发动机）。语义：节点真回来→假条目摘掉；真没了→原样保留（诚实红点），两种根因都封死、无假红点。
- **判定器原文（2027-01-01 复跑，全绿）**：
  | 探针 | 结果 |
  |---|---|
  | `_ultra_tests/_focus_unbounce_probe.py`（本轮新增，专治弹回） | **GATE PASS / UNBOUNCE_EXIT=0**：FAKE 条目（指向已装回节点）关聚焦后消失=true；REAL 条目（指向真删节点 99001）保留=true；tb 回图=true |
  | `_focus_toggle_loop.py` 回归 | LOOP_EXIT=0：5 轮 on/off 零漂移（n=4↔3、parked=['4']↔[]、links 2↔1、activeKey 恒 0） |
  | `_focus_misskey_probe.py` 回归 | MISS_EXIT=0：A 正常摘可还原／B 错序号 fail-open 全可见／C 指向已删节点不误伤 |
  | `_focus_core_bbox_probe.py`（此前） | PROBE_EXIT=0 4/4：**否定证据**＝旧口径 ds.scale=.206 offset=[1770,2998] vs 新口径 .942/[146,57] |
  | `_focus_orphan_probe.py`（此前） | EXIT=0 |
  | 语法闸 `--check`（.mjs 姿势） | SYNTAX_EXIT=0 |
- **MCP 屏幕证据**（`F:\dsh-workspace\default-workspace\_ultra_tests\`）：`mcp_step4d_focus_section_zoom.png`（勾选框+hint 原文渲染=GATE PASS）、`mcp_step5_focus_on_centered.png`（只剩记录群、zoom 10%→13%、状态行当场「缺3」→「缺1」=heal 实锤）、`mcp_step6_focus_off_restored.png`（全部还原；当时暴露的弹回现象即本轮补刀对象）。
- **坏消息（如实报）**：step6 的弹回发生在你的真实生产图上，合成场景判定器全绿＝代码级封死两种根因，**真图上是否治好＝待你 Ctrl+F5 后实测**。
- **这次没验到的**：真实生产图上的记录切换一步（headless 看不到 graph.extra 里的真实账目），由 MISS_EXIT=0 的合成覆盖声明代替。
- **备份／回滚**：`web\preset_switch.js.bak-20270101-focus-refactor`（v0.18.0 · 492,609 B）。回滚＝`Copy-Item "F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web\preset_switch.js.bak-20270101-focus-refactor" "F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web\preset_switch.js" -Force`。**前端需硬刷新（Ctrl+F5）。**
- **版本戳**：**v0.19.0 · 2027-1-1** 三处同步：`web\preset_switch.js:25`、`__init__.py:10`、`pyproject.toml:3`。

## [0.18.0] —— 新功能「聚焦时自动居中到用得到的内容」（只动视角，绝不动节点坐标）

你要的：开聚焦（勾选框或快捷键都算）之后，把**当前还显示在图上的东西**整体框进视野正中，别每次都得自己拖半天；关掉这个开关时行为跟以前一模一样。

- **实现位置**（一处开关覆盖两条路）：`web\preset_switch.js`
  - `CONFIG_DEFAULTS` 新增 `focusCenter: false`（默认关，老用户零变化），紧跟 `clearRedsHotkey` 之后。
  - 新函数 `focusCenterView()` @L4826：遍历**可见**节点 + 组框算包围盒（外扩 pad=60），调 `ds.fitToBounds([minX,minY,w,h])`；结果若非有限数则退回自算 `scale/offset`（同样只用 `ds.getViewportSize()` 的真实读数）。**只写 `canvas.ds.offset` / `ds.scale`**——不碰 `node.pos`、不加缩放锁、不禁拖拽。
  - 设置页 Focus 区块新增勾「开启聚焦时自动居中到用得到的内容」（`id="wps-focus-center"`），插在「彻底摘走…」与「快捷键…」两行之间；handler @L5949 区读写 `config.focusCenter` + `saveConfig()`。
  - 接线在 `setFocusModeLocal()` 内 `syncFocusHard()` **之后**：`if (config.focusHideUnused && config.focusCenter === true) focusCenterView();` ⇒ 勾选框与快捷键共用这一个函数，一路覆盖两路。
- **踩到的坑（根因，已修）**：第一版按 `fitToBounds(x,y,w,h)` 四个标量调用 ⇒ 视角被写成 `NaN`。读了源码才钉死真签名：`fitToBounds(e,{zoom=.75,viewport})`，**第一参是数组 `[x,y,w,h]`**（内部取 `e[0]/e[2]/e[3]`）；`canvas.fitToNodes` 不存在；`computeVisibleArea()` 返回不可迭代对象。探针 `_ultra_tests/_fitbounds_probe.py` → `.out.json` 留了源码原文与视口读数（`getViewportSize()`=[1500, 886.15625]）。
- **判定器原文（全绿才算做完）**：新增 `_ultra_tests/_focus_center_probe.py` → `.out.json`：造带散布坐标的图（控制器＋clip＋记录A的 ta＋记录B的 tb）→
  | 场景 | 读数 | 判据 |
  |---|---|---|
  | 居中开 + 进聚焦 | `beforeOffset=[416,110] beforeScale=0.9` → `afterOffset=[296.67,245.57] afterScale=0.5569` | 视角变了且全是有限数 ⇒ PASS |
  | 同上 | `posUnchanged=true` | **节点坐标一字未动**（核心否定证据）⇒ PASS |
  | 居中关 + 进聚焦 | `viewChanged=false` | 与 v0.17.0 行为一致 ⇒ PASS |
  | 全程 | `errs=[]` | 无新 pageerror ⇒ PASS |
  回归三件套 exit=0 且读数与 v0.17.0 基线逐字一致：`_focus_orphan_probe`（GATE 6/6：orphanNew 全程 shown、失效节点仍 PARKED、关聚焦 `parked=[]`、links 3↠2）、`_focus_toggle_loop`（5 轮 `n=4↔3` / links 2↠1 / parked 干净）、`_focus_misskey_probe`（A 正常 key 摘走 tb=GONE／B 缺失记录 fail-open 保持可见／C 记录指向已删节点不误伤）。语法闸 `node --check`（`.mjs` 姿势）**EXIT=0**。
- **坏消息（否定证据）**：① 居中用的是 `fitToBounds` 的默认 `zoom=.75`，所以内容不会铺满全屏、四周留一圈白——这是宿主默认口径，本轮没另设缩放档；② 包围盒只算**当前可见**的节点与组，若你在聚焦状态下又新建了节点，得再切一次开关才会重新框正（没有做"新增即重居中"）；③ 探针页常驻一条与本次无关的旧有 `pageerror: Event`。
- **这次没验到的**：真机屏幕上的观感（显示类判据要靠你的截图或 DOM 实测；本轮自动判定器读的是 `ds.offset/scale` 数值，不是像素），以及组框 bounds 与你实际分组习惯的组合场景。
- **备份／回滚**：改动前基线 `web\preset_switch.js.bak-20270101-1220-before-focus-center`（488,121 B · MD5 `9842BD8B0FB2F3865964492123E95B07`）。回滚＝`$u=F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web` → `Copy-Item "$u\preset_switch.js.bak-20270101-1220-before-focus-center" "$u\preset_switch.js" -Force`。**前端需硬刷新（Ctrl+F5）才加载新 JS。**
- **版本戳**：升到 **v0.18.0 · 2027-1-1**，三处同步：`web\preset_switch.js:25`、`__init__.py:10`、`pyproject.toml:3`。


## [0.17.0] —— 「聚焦图有的对有的错、错的六成以上」根因修复（任何记录都没记过的节点＝不归聚焦管，保持可见）

你的原话：「现在我已经重新印刷新过了，然后**聚焦图模式是不在空的**，但是有问题就是**有的它是正确的，有的它是错误的，而且大概比例是60%以上吧，就是错误的**」。

- **先排除的假设（用盘上真图量的，不是猜）**：怀疑过"记录里存的是已删节点（陈旧 id）"。离线审计 `_ultra_tests/_realgraph_focus_audit.py` → `_audit_out.txt` 扫你盘上 8 张带记录本的真图 ⇒ 陈旧率只有 **0–2%**，够不上六成，这条路否掉。另两张（`qwen-image-2.1_环境 360.json` 93 节点、`VOSR2+SEEDVR2…json` 26 节点）**记录本是空的、图上也没有控制器**，与病无关。
- **真因（覆盖不全，不是 id 过期）**：`snapshotPresetGraph():2373` 每次"记录预设"拍的是**当时的整张图**（只跳过"排除记录"的节点）。所以**记录之后新增／复制进来的节点，不会出现在任何一条 preset 里**；而 `collectActiveNodeIds()` 的活动集合＝控制器 ＋ 当前那条记录的 nodes/node_ids ⇒ 这些"无主节点"在**每一条模式下都被判'没用到'**一律藏掉。分刀读数 `_realgraph_orphan_split.py` → `_orphan_out.txt`：
  | 你的真图 | 图上 | 无主节点 | 当前序号会藏 | 其中误伤 |
  |---|---|---|---|---|
  | …_高清放大.json(10-24) | 246 | **0** | 0 | 0 ⇒ 这张聚焦本该对 |
  | …整合工作流.json(11-14) | 250 | 2 | 29 | 2 (6.9%) ⇒ 基本对 |
  | …分镜头生成.json(10-18) | 223 | **26** | key0/0.1/1 藏 26 | **100%** |
  | X_WIDE_Qwen分镜头生成_CLEAN.json | 223 | **26** | key0/0.1/1 藏 26 | **100%** |
  ⇒ "有的对有的错"＝取决于那张图的记录是不是在图长齐之后重录过，与图本身无关。
- **修法（延续既有 fail-open 口径，只追加一条放行）**：`collectActiveNodeIds()` 先遍历 `ensureStore().presets` 算出**记录并集** `recordedIds`，再补第二遍扫描图上节点：**任何一条记录都没记过的 ⇒ 直接进活动集合＝保持可见**（与"排除记录的节点永远可见"同一方向：宁可多显示，不许把用户新加的节点藏掉）。软隐藏 `applyFocusVisibility()` 与硬摘 `syncFocusHard()` 都吃这个集合，一处改动两处生效。**失效(never/bypass)节点仍照旧藏**——那由 `isNodeDead()` 判，优先级未动。
- **判定器原文（三条全绿才算修好）**：① 新增场景 D `_focus_orphan_probe.py`（图上 6 个：控制器＋clip＋ta＋tb＋**无主新增**＋**无主且 bypass**；RecA=clip+ta、RecB=clip+tb）⇒ **GATE PASS 6/6**：key0 `orphanNew=True`（旧版会被藏）、`tb=PARKED`（属别模式本该藏）、`orphanBypass=PARKED`（失效仍藏）、`orphanLinks=1`（无主自己的连线没被摘）；切 key1 `orphanNew` 仍 `True`；关聚焦 `n=6 parked=[] links=3` 全还原。② 回归 `_focus_misskey_probe.py` 三场景读数与上一版基线**逐字一致**（A `n=3 parked=['4']`／B `n=4 parked=[]`／C `n=2`）。③ 回归 `_focus_toggle_loop.py` 5×(ON→OFF) 每轮 `n=4↔3 / ta=PARKED↔True / parked=['3']↔[] / links 2↔1` 未变。语法闸 `node --check`（`.mjs` 姿势）**EXIT=0**。
- **坏消息（否定证据）**：① 场景 D 是**合成图**，你那张真图（分镜头生成 223 节点／26 无主）我只在盘上离线量过形状、没在浏览器里真装过一遍；② 这刀只让"无主节点"不再被藏，**没有补录**——那 26 个节点依然不在任何记录里，所以你切模式时它们的参数不会被切换（要切得重录一次预设）；③ 探针页常驻一条与本次无关的旧有 `pageerror: Event`；④ 判定器 D4 我第一版写成"全图 links 不许掉"，实测掉 1 条正是"属别模式被停放"的既有语义（toggle 基线本就 2↠1），判据随需求改成"无主自己的连线不许掉"（第 1 次）。
- **这次没验到的**：你屏幕上的真机观感（Computer Use 本会话 OFF，显示判据只能靠 playwright 读数＋你的截图）；以及"无主节点该不该顺手补进当前记录"——那是另一个决定，本轮没做。
- **备份／回滚**：改动前基线 `web\preset_switch.js.bak-20270101-1305-before-orphan-visible`（486,584 B · MD5 前8 `BF3602AF`，当场读回与线上一致）；更早基线 `.bak-20270101-1105-before-focus-empty-guard`（485,293 B · `6B2290C1`）仍在。回滚＝`$u=F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web` → `Copy-Item "$u\preset_switch.js.bak-20270101-1305-before-orphan-visible" "$u\preset_switch.js" -Force`。**前端需硬刷新（Ctrl+F5）才加载新 JS。**
- **版本戳**：升到 **v0.17.0 · 2027-1-1**，三处同步：`web\preset_switch.js:25`、`__init__.py:10`、`pyproject.toml:3`。


## [0.16.9] —— 「聚焦一开整张图空掉」根因修复（查无记录时一律不摘）

你的原话：「他现在之前在上一版是**第一轮必须失败**……你再打开然后再聚焦它是**对的**，然后这一轮是**不管你怎么做它都错了，就是连你关了再打开，它都不再聚焦成功**」。

- **真因（合成图探针读数钉死，不是猜）**：`collectActiveNodeIds()` 算"当前状态用到哪些节点"＝控制器自己 ＋ **控制器当前序号在记录本里那条记录**的节点。序号指不到记录（`ensureStore().presets[key]` 为空）时走 `if (!preset) continue;` ⇒ 活动集合**只剩控制器**，于是下游两处把"除控制器外全部"当成"没用到"：软隐藏 `applyFocusVisibility()` 全图 `visible=false`，硬摘 `syncFocusHard()` 更狠——`wpsParkUntracked()` 把它们**真搬进停放区**（＝你看到的整张图空掉）。探针 `_ultra_tests/_focus_misskey_probe.py` 三场景实测：A 正常（widget=0、store 有 "0"）→ `n=3/4 tb=GONE parked=['4']`；**B widget=2、store 只有 ["0","1"] → `n=1/4 clip=GONE ta=GONE tb=GONE parked=['2','3','4']`**；C 记录指向已删节点 → `n=2/4`（可接受）。永久性来源＝序号不改则每次开聚焦都重算成同一批"该藏"，这正是「关了再打开都不再成功」；上一版"第一次必错、第二次对"＝首次序号未对齐、点过一行后才对上。
- **修法（纯 fail-open，只追加判据，没改任何既有隐藏口径）**：`collectActiveNodeIds()` 新增 `unresolved` 标记（`:4618` 声明、`:4625-4628` 无记录分支置位、`:4634` 随返回值带出），两个消费方各自挡下——`applyFocusVisibility()` `:4654-4659` 判据改成 `hideMode = on && hasController && unresolved !== true`；`syncFocusHard()` `:4808-4815` 把 collect 提到分支外，进硬摘需 `hardOn && hasController && unresolved !== true`，**不满足则走下面的"装回"分支**（一个都不摘，还把之前聚焦摘走的放回来，不留半摘状态）。口径＝**宁可多显示，也绝不把图画空**。
- **判定器原文（两条都必须绿才算修好）**：① `_focus_misskey_probe.py` 复跑 ⇒ **B 场景由 `n=1 parked=['2','3','4']` 变成 `n=4 parked=[] clip/ta/tb 全 shown`**，A/C 语义原样未变（A 仍 `n=3 parked=['4']`、C 仍 `n=2`）；② 回归 `_focus_toggle_loop.py` 5×(ON→OFF) 每轮一致 `n=4↔3 / ta=PARKED↔True / parked=['3']↔[] / links 2↔1`，控制台「聚焦硬摘：同步完成…图里有 3 个节点」「聚焦模式 关：隐藏 0，恢复 0」交替正常 ⇒ 老语义（摘该摘的、装回干净）没被弄坏。语法闸 `node --check`（`.mjs` 姿势）**EXIT=0**，文件 486,584 B · MD5 前8 `BF3602AF`。
- **坏消息（否定证据）**：① 全部判据跑在**合成图**上（Note＋控制器＋两个文本编码＋一个下游），你那张真图盘上至今不存在（画布从未 Ctrl+S），所以"B 场景＝你遇到的那个"是形状同构推定，不是同一份数据；② 探针页常驻一条与本次无关的旧有 `pageerror: Event`；③ 修的是"不许画空"，**没有去纠正序号为什么会指不到记录**——那条路（为何 widget 与记录本失配）本轮未追，你现在若仍看到序号对不上，聚焦会退化成"什么都不藏"而不是报错。
- **这次没验到的**：你屏幕上的真机观感（Computer Use 本会话为 OFF，桌面通道被调度层拒绝，显示判据只能靠 playwright DOM/截图读数）；C 场景「记录指向已删节点」是否该弹缺失提示，本轮按现状放过。
- **备份／回滚**：改动前基线 `web\preset_switch.js.bak-20270101-1105-before-focus-empty-guard`（485,293 B · MD5 前8 `6B2290C1`）；版本戳另存 `web\preset_switch.js.bak-20270101-1105-before-0169-focus-empty-guard` ＋ `__init__.py` / `pyproject.toml` 同名后缀（三处 `.bak` 均当场读回校验同 hash）。回滚＝`$u=F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web` → `Copy-Item "$u\preset_switch.js.bak-20270101-1105-before-focus-empty-guard" "$u\preset_switch.js" -Force`。**前端需硬刷新（Ctrl+F5）才加载新 JS。**
- **版本戳**：升到 **v0.16.9 · 2027-1-1**，三处同步回读已核：`web\preset_switch.js:25`、`__init__.py:10`、`pyproject.toml:3`。

## [0.14.3-hotfix] —— 聚焦下点记录＝安全切换 ＋ 重命名输入框被面板压住（点不动）

你的原话：「聚焦模式下切预设要安全，别把节点弄丢、别卡住」＋截图 pic-0101-0218 ——「那个输入框看得见但点不动」。

- **刀①（聚焦安全切换）** `:8756-8772` + `focusSwitchBlockToast(toastText?)` `:8729`：原来聚焦下点另一条记录是**直接拦截 return**（只弹一句提示）。现在改成 wrapper——先 `setFocusModeLocal(false)` 退出聚焦，用 `switchPreset.__forcePass=true` 放行走完整切换链（try/finally 复位），切完复核目标记录的节点是否都在图上：**齐则重开聚焦并让它按新记录重算；不齐则保持退出状态**，`console.warn` ＋ toast「已退出聚焦模式并切换记录，请按需重新开启聚焦」。未动停放／硬摘／排除记录任何逻辑。判定器 `_ultra_tests/_focus_safe_switch_verify.py` **GATE PASS 12/12**。
- **刀②（弹层被压半截）** `promptRenamePreset()` 末尾 `:8713-8722`：探针 `_ultra_tests/_prompt_zorder_probe.py` 读数钉死真因——宿主给 `.graphdialog rounded` 的是 `z-index:1500`，而本插件面板 `.wpd-panel` 是 `position:fixed; z-index:2001` ⇒ 弹层被面板压在下面，中心命中测试打到的是面板按钮（`centerHit:"BUTTON.wpd-btn"`、`hitInsidePrompt:false`）。修法＝取最后一个 `.graphdialog` 设 `z-index:2100 !important`。**只提弹层自己那一层，没改宿主样式、没动面板层级、没动 [0.14.2-hotfix] 的三处飞顶修复**（同一入口的两个症状，非回退）。判定器 `_ultra_tests/_graphdialog_zorder_verify.py` **GATE PASS 6/6**。
- **阶段2 端到端（真事件走你实际那条路）**：`_ultra_tests/_stage2_ui_focus_switch.py` **GATE PASS 14/14** —— 真按 `Alt+f` 开聚焦（RecB 的 txtB 被停放 `parked:["4"]`，txtA/clip 可见）→ `page.mouse.click` 点 DOM 面板 `1RecB` 行中心 → `currentKeyOfNode=1`、无节点真丢（图上或停放表内）、无新报错、聚焦自动重开且 tb 显示 → JS 关聚焦后连线集合与节点集合＝基线、无残留被藏、停放表清空 → 连点两下行名开重命名框：z=`2100`、rect `[690,290,1172,331]` 完整在视口内、中心命中自己的 INPUT。截图 `_stage2_ui_focus_switch_{1_baseline,2_focus_on,3_after_switch,4_rename_dlg}.png`。
- **判据修正记录（第一次跑红 3 条不是代码坏）**：硬聚焦语义是「不在聚焦链上的节点被**停放**（移出图）」而不是标记隐藏；活动记录的真值字段是 `currentKeyOfNode()`，探针姿势下 `node.preset_index` 不更新（读数 `legacyIndex:"0"` vs `activeKey:"1"`）。A2/B2/B3 已按实测语义改写。
- **坏消息（否定证据）**：① Edge 桌面授权请求 `APP_ACCESS_TIMED_OUT` 无人批 ⇒ 阶段2 是用无头浏览器真鼠标／真键盘事件替代的，**不是你屏幕上那一眼**；② 「不齐则保持退出＋提示」这条分支我这次**没能构造出触发场景**（探针里目标记录节点都在图上就走了重开聚焦那条），只有代码路径与第一刀判定器的 12/12 撑着；③ 页面仍有一条与本次无关的旧有 `pageerror: Event`。
- **这次没验到的**：你屏幕上的真机手感；阶段3 只读回归 B1–B9（分页／每页数量、缩放开关、设置置顶＋拖角不关闭、红点与记录按钮、列表编号与完整模式入口、过滤分类与排除菜单、Alt+1..9、数据隔离）本轮按要求未跑。
- **备份／回滚**：刀①前 `web\preset_switch.js.bak-20270101-0245-before-focus-safe-switch`（483,873 B · SHA1 `3B8284E3CE5E8FA91A1761EDFA00D519B4DB85F8`）；刀②前 `web\preset_switch.js.bak-20270101-0300-before-graphdialog-zorder`（484,743 B · SHA1 `E24C1702D306D710EBE901FA7E2F3BF5677FF86E`）。`$u=F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web` → `Copy-Item "$u\preset_switch.js.bak-20270101-0300-before-graphdialog-zorder" "$u\preset_switch.js" -Force`（只撤刀②）／`Copy-Item "$u\preset_switch.js.bak-20270101-0245-before-focus-safe-switch" "$u\preset_switch.js" -Force`（撤刀①＋刀②）。**前端需硬刷新（Ctrl+F5）才加载新 JS。** 文件现 485,293 B，语法闸 `--check` exit=0 stderr 空。
- **版本戳（2027-01-01 用户指令）**：可见版本升到 **v0.16.8 · 2027-1-1**（标题模板 `:5713` = `X-WIDE Preset Switch Ultra &nbsp;<b>v${PLUGIN_VERSION} · ${RELEASE_DATE}</b>`，只改常量即拼出该字样）。三处同步：`web\preset_switch.js:25` `PLUGIN_VERSION="0.16.8"`、`:26` `RELEASE_DATE="2027-1-1"`、`__init__.py:10` `__version__="0.16.8"`、`pyproject.toml:3` `version="0.16.8"`（回读四行已核）。本条之前的 `0.14.x-hotfix` 是内部记录号，与界面显示的 0.16.x 序列并行；本次未动任何行为代码。备份 `.bak-20270101-0330-before-version-0168` ×3（js 485,295 B / `__init__.py` 343 B / `pyproject.toml` 856 B）。

## [0.14.2-hotfix] —— 「重命名预设」输入框飞到屏幕最顶上

你的原话／截图：pic-0101-0035 ——「Rename Preset 那个输入框和 OK 跑到屏幕最上面了，看不见点不动」。

- **真因（探针读数钉死）**：前端 1.59.15 的 `app.canvas.prompt` 第 4 参是个事件对象，内部直接读 `event.clientX / clientY` 来给弹层定位。我们 DOM 面板那条路（列表行双击）**传的是 `null`** ⇒ 当场抛 `Cannot read properties of null (reading 'clientX')`，而 `.graphdialog rounded`（`position:fixed`）**已经 append 到 body、只是没来得及定位** ⇒ 停在默认 **top:10 / left:10 w:482 h:41**，就是你看到的"飞顶"。探针 `_ultra_tests/_rename_prompt_probe.py`：传 `null` → `callNoEvent: ERR …clientX` ＋ 弹层 top:10；传带坐标对象 → top:304 / left:300 正常。
- **三处改动**（只动重命名弹层的定位，未碰切换／聚焦／排除任何逻辑）：
  - 刀①`:9670-9677`（DOM 面板行点击）：回调签名 `() =>` → `(mouseEvent) =>`，双击分支由 `promptRenamePreset(node, row.key, null)` 改为把真实鼠标事件传下去。**这是必炸的那条路。**
  - 刀②`:8695-8710`（`promptRenamePreset` 内）：调用前加 `const anchorEvent = normalizePromptAnchor(canvas, triggerEvent);`，第 4 参改传 `anchorEvent`。
  - 刀③`:8646-8675`（新增函数 `normalizePromptAnchor`）：有有限数值的 `clientX/clientY` 就用它；缺则退到画布元素中心，最差退到窗口中心；返回带 `stopPropagation/preventDefault` 的空实现对象，保证前端永远读得到数字。
- **判定器原文**（playwright 无头连真实 ComfyUI，`_ultra_tests/_rename_prompt_anchor_verify.py`）：**GATE PASS 7/7** —— 真实路径＝DOM 面板 `.wpd-row` 双击 ⇒ `.graphdialog` 读数 **top=452 left=942 w=458 h=58 pos=fixed**（旧 bug 恒为 top:10），在 1400×900 视口内；`A4` 无 `clientX` 报错；**改名功能本身没坏**：填值回车后 store `presets.T1.name = "RENAMED_OK"`；`C6` 直接给前端传 `null` 仍抛错 ⇒ 反证归一化是必需的。回归 `_nofocus_switch_regression.py` 全绿（控件装回 `A1/B1/C1`、`miss=0`、`parkedNoFocus=0`）⇒ 刀①没弄坏行点击切换语义。语法闸 `--check` `code=0`（文件 483,873 B）。
- **坏消息（否定证据）**：① 画布内那条老的路径（`:8626` 传 litegraph 面板事件）我**没有单独构造出它不带坐标的情形**，只是靠刀②的兜底把它一并罩住——真实点画布行时若 litegraph 给的事件缺坐标，弹层会落在画布中心而不是鼠标处（能用，但不是鼠标位）；② 判定器跑在探针图（Note＋一个控制器＋一个预设）上，不是你那张真实工作流截图；③ 页面有一条与本次无关的 `pageerror: Event`（旧有，未追）。
- **这次没验到的**：你屏幕上的真机手感（判据全是 DOM 矩形读数，不是你那张图）、右键菜单等其它入口是否还有第三处调用 `canvas.prompt` 传非事件值（本插件内只有上面两处调用点，已全查）。
- **备份／回滚**：`web\preset_switch.js.bak-20270101-0200-before-rename-prompt-anchor`（481,885 B · SHA1 `D07DBC5D706326FE3EF5B0A7BF035DBAF2352B39`）→ `Copy-Item "$u\preset_switch.js.bak-20270101-0200-before-rename-prompt-anchor" "$u\preset_switch.js" -Force`（`$u=F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web`）。**前端需硬刷新（Ctrl+F5）才加载新 JS。**版本戳 `PLUGIN_VERSION` 仍 `0.14.0`，未动。

## [0.14.1-hotfix] —— 聚焦模式「多切几轮后找不对位置」：装回时清不掉 bypass 残留

你的原话：「多切几轮之后，它就会找不到那个状态聚焦的位置……只显示几个，跟隐藏的东西都不对了」。

- **真因（探针读数钉死）**：录制预设那一刻，正常节点根本没有 `bypass` 属性 ⇒ `captureNodeState()`（`:2368`）存进去的恒是 `null`；而切走时「未记录节点策略」（`:4404-4405`）会写 `node.mode=MODE_BYPASS` **＋ `node.bypass=true`**。装回入口 `applyStateToNode()` 原来只在快照是布尔时才写 bypass（旧 `:4330`），`null` 走空 ⇒ `mode` 还原成 0、**`bypass=true` 永久残留** ⇒ `isNodeDead()` 第一判 `bypass===true` 恒真 ⇒ `collectActiveNodeIds()` 收到的当前预设节点全被判"死" ⇒ 聚焦该显示集合算空、整图全藏。第一轮"切走再切回"就坏，与你说的"多切几轮之后"吻合。
- **一刀**：`applyStateToNode()` 里给 bypass 还原加 else 分支——快照没记 bypass 时按 mode 归一（`node.bypass = state.mode === MODE_BYPASS`），保证装回干净（`:4330-4340`）。只这一处，未动停放／硬摘／排除记录任何逻辑。
- **判定器原文**（playwright 无头连真实 ComfyUI，`_ultra_tests/_focus_drift_probe3.py`）：修复前 8 轮读数 `dead=8 want=0`（除第 1 轮首切）、开聚焦后 `visible=[]` 全藏；**修复后 8 轮全部 `want=4 / dead=4`**（死的是另一组，正常），开聚焦 `activeKey="1"` → `P3-B0..B3 mode=0 vis=true` 四个真在屏上可见。语法闸 `node --check` `code=0`。
- **回归（否定证据链）**：无聚焦连切 `_nofocus_switch_regression.py` 全绿——控件值原样装回 `A1/B1/C1`、缺失 `miss=0`、不误停放 `parkedNoFocus=0`；此前被否定的假设也留了档：id 引用失效不成立（`_focus_drift_repro.py` 连切 6 轮 `alive=4`、id 段恒定）。
- **坏消息（否定证据）**：① 探针图上只有 Note＋控制器，**真实工作流里那些被旁路是用户自己意图的节点，现在装回会被按 mode 归一**——若你确实想让某节点长期 bypass，请把它"排除记录"或录进预设时保持 mode=BYPASS，这条不再无条件保留残留；② 修复前那种已把 `bypass=true` 写进图存档的老工作流，本次不会去清盘上数据，需切一次对应预设才归位。
- **这次没验到的**：真机屏幕上的手感（判据来自 DOM/对象读数，不是你那张截图）、246 节点级大图连切后的耗时、以及命名预设弹窗飞顶那条 BUG（独立一条链，尚未动）。
- **备份／回滚**：`web\preset_switch.js.bak-20270101-0150-before-bypass-restore`（481,394 B · SHA1 `D2A60D6D924E578100715D169C160D521827BCF4`）→ `Copy-Item "$u\preset_switch.js.bak-20270101-0150-before-bypass-restore" "$u\preset_switch.js" -Force`（`$u=F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web`）。**前端需硬刷新（Ctrl+F5）才加载新 JS。**

## [0.14.0] —— 面板缩放与点击命中同源 ＋ 排除清单分类切换器 ＋ 设置页「自定义跳页键」上移 ＋ 聚焦可逆性自动化闸

对应你四条反馈／四张截图（pic-1230-1240 / -1242 / -1245 / -1246）。

- **图1＋图4「缩放出现了问题」「聚焦回不去BUG」**（同一症状：面板中间几行压成彩色细横条）：根因＝画面板 `drawPanel` 用 `ctx.scale(f,f)` 把内容放大画，但点击命中 `hitTest` 还按未放大的旧几何算 ⇒ 眼睛看到的行和鼠标认的行对不上，点「退出聚焦」点不到。新增 `panelContentFactor()`（`:649`）作为唯一缩放源，`drawPanel`（`:7605`；其内 `:7612` 取 f、`:7686` 取 geom）内 `node.__wpsPanelLayout` 写实际值，新增 **`panelGeomOf(node, baseY)`（`:8037`）与 drawPanel 用同一换算式**（`f=panelContentFactor(); widgetWidth=size[0]/f; x=10; width=max(180,(widgetWidth-20*f)/f)`），命中链保持设计坐标、各自 `/f` 逆变换对齐。**禁把 f 乘进 `panelWidgetHeight()`**（会 f²）。
- **需求二「过滤还是只有一个」**：排除清单弹窗 head 最前面加分段切换器 **全部 / 聚焦锁定 / 已排除**（`#wps-ex-cats`）。核心是纯函数 **`filterExclusionNodes(nodes,{category,needle,onlyExcluded})`（`:6509`）**——不改入参、不写任何全局集合；配 `getExclusionCategory()` / `setExclusionCategory(cat)`（非法值归一为 `all`），切换器容器建在 `:6705`。`refreshExclusionList` 的 shown 改走它，统计行改为 `全部：显示 N ｜ 已排除 X ｜ 聚焦锁定 Y ｜ 共 Z`。切分类**只换视图不动数据**。
- **需求三「放到红线这里」**（图3 红线）：设置页「自定义跳页键」整块从区块最底下（面板缩放勾选之后）**上移到紧跟「每页数量」、在「强制使用本插件快捷键」之前**；旧位置已删净，无重复 id 残骸。控件 id 与绑定逻辑一字未动。
- **需求4可逆闸（补的自动化证据，不是新功能）**：`focus.test.mjs` 新增两条——`snapshot(g)` 抓 ids／groups／fields（pos·size·mode·widgets 值·properties），断言「开→关逐字段一致」＋「连开关 10 次不累积丢失、不重复 id」。首轮 FAIL 的真因是测试桩缺 `LiteGraph.createNode` / `node.configure`（restoreOne 抛错），补齐 mock 后全绿 ⇒ **插件数据层确实可逆**；图4 那个「退不出去」属命中错位（上面第一刀已修），不是丢节点。
- **版本戳** → `0.14.0`（`web/preset_switch.js:25 PLUGIN_VERSION` ＋ `__init__.py __version__`，其余读同一常量）。
- **判定器原文**：语法闸 stderr 字节数 `SYNTAX-ERR-SIZE=0`；全量回归 **TOTAL=47 FAILED=0**（原 37 ＋需求二 7 ＋需求三 3）。新增测试文件 `_ultra_tests/exclusion_cat.test.mjs`、`_ultra_tests/settings_layout.test.mjs`（后者直接对 `buildSettingsBody()` 产出的 HTML 断言顺序：每页数量 < 自定义跳页键 < 强制快捷键，且中间不夹勾选框、不跨区块、无重复 id）。
- **坏消息（否定证据）**：① 分段按钮和设置页排版都是 DOM 拼装，本机 harness 里 `document.querySelector` 恒 null ⇒ **按钮是否真出现在弹窗里、跳页键是否真挪到位，我没验到**，只能看你硬刷新后的截图；② 缩放那一刀只证明了「画与点用同一个公式」，没有屏上像素证据；③ 需求4那两条可逆闸跑在 mock 图上，不等于真实工作流（246 节点级）零丢失。
- **这次没验到的**：真 ComfyUI 里的聚焦退出手感、出图链路是否受旁路节点影响、设置页新排版的实际观感。
- **备份／回滚**：`web\preset_switch.js.bak-20261230-before-ultra30`（SHA1 `AAB548BEB6D8D3DB3A997095AF4C9201E90FF1C9`）→ `Copy-Item "$u\preset_switch.js.bak-20261230-before-ultra30" "$u\preset_switch.js" -Force`（`$u=F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\comfyui-preset-switch-Ultra\web`）。**前端需硬刷新（Ctrl+F5）才加载新 JS，右下角应显示 v0.14.0。**


## [0.13.9] —— 分页快捷键可关可强制 ＋ 拉远面板不再缩小 ＋ 聚焦排除（🔒 聚焦时总显示）

- **需求4（快捷键设置）**：新增三个开关，默认全开——`pagerHotkeysEnabled`（Alt+1..4 切页总开关）、`forceHotkeys`（开=输入框里也抢键、直接掐掉别人对组合键的响应；关=输入框打字不拦截）、`panelFixedOnZoomOut`。旧 config 缺这三键自动迁移为 true（normalizeConfig boolean 守卫）。
- **需求5（拉远看不清）**：`overlayScale()` 下限随 `panelFixedOnZoomOut` 走——开=最小 1（画布拉到多小面板字号都不缩），关=沿用 `scaleMin`。截图对照见会话记录（pic-1230-0108 两张）。
- **需求6（聚焦排除）**：新名单 `store.focusExcluded`（与排除记录同住工作流 store，序列化往返已测）。名单里的节点聚焦模式**永不藏、永不摘走**，哪怕当前预设没用到、甚至已旁路。入口两个：画布右键「🔒 聚焦时总显示 / 🔓 聚焦时不再总显示」（支持多选）；排除清单对话框每行第二个开关 🔓/🔒。设置页「排除记录」块内加了说明（与排除记录放一起，用户原话「可以把他放到一起」）。
- **杂项**：新增调试日志开关 `config.debugLog`（默认关）＋ `dbg()` 帮助函数；一处残留旧前缀 `[comfyui.preset_switch_plus]` 归一为 `[comfyui.preset_switch_ultra]`（存储键与后端路由里的 `_plus` 是数据键/接口路径，**不动**）。
- **判定器原文**：语法闸 `SYNTAX OK`（vm.Script 全文件）；harness 功能测试（node:test，mock 图真跑函数体）`_ultra_tests/focus.test.mjs` **pass 4 fail 0**——数据层增删返回值／序列化往返／聚焦时锁定必可见且不被硬摘／解锁后可被藏。
- **坏消息**：① 需求5/6 的屏上观感没有你的截图，显示类判据未验；② 分页快捷键三开关只过了代码路径，未跑 harness 断言。
- **没验到的**：真 ComfyUI 里右键菜单两项的实际渲染；输入框打字与 forceHotkeys 的真实互抢行为。

## [0.13.8] —— 修「节点没和组一样一起隐藏」：聚焦硬摘与软隐藏统一判据（失效节点真摘走）

- **用户原话**：「和这样状态下的节点没有被和组一样一起隐藏」（截图里组框都没了，但巨型`风格提示词选择器`、`#5801 LATENT`、`Set_角色卡正提示词`、`Set` 还杵在图上）。
- **真因（运行时读数抓的，不是猜）**：聚焦有两条路径，判据不一致。软隐藏 `applyFocusVisibility()` 用 `ids.has(id) && !isNodeDead(node)`；硬摘 `syncFocusHard()` 只用 `collectActiveNodeIds()` 的 `ids.has(id)`，**漏掉 `!isNodeDead()`**。当前生效预设记着整张图（实测 `cur="8" presetNodes=246`）⇒ 硬摘认为"没有用不到的节点"，一个都不摘；而软隐藏标了 201 颗 `visible=false`——这版前端无视 `node.visible`（见 `focusHardRemove` 注释），屏幕上照画；组那边却拿这 201 个标记判空、真删进 stash ⇒ **组藏了、节点没藏**。
- **改动一刀**（[web/preset_switch.js](web/preset_switch.js) `syncFocusHard()`，8 行）：摘之前把 `isNodeDead()`（mode=NEVER 静音 / mode=BYPASS 旁路 / bypass 标记）的节点从 `ids` 里剔掉 ⇒ 两条路径同一口径，失效内容走 PARK 真摘出图。
- **判定器原文**（playwright＋msedge 无头，载入 WF 后按 Ctrl+F）：
  - 改前 `BEFORE {"total":246,"groups":44,"parked":0}` → `AFTER {"total":246,"invisible":201,"groups":10,"stash":34,"parked":0}` ＋日志 `聚焦硬摘：同步完成（9 ms），图里有 246 个节点`（跑了但零摘＝铁证）。
  - 改后 `AFTER {"total":45,"groups":10,"stash":34,"parked":201,"parkByOwner":{"focus":201}}` ＋日志 `聚焦硬摘：同步完成（1075 ms），图里有 45 个节点`。
  - 回归（再按一次 Ctrl+F 关聚焦）：`OFF {"total":246,"groups":44,"stash":0,"parked":6}` ⇒ 节点与组全数装回。
  - 语法闸 `node --check` ExitCode=0，文件 393311 B（改前 392121 B）。
- **坏消息**：① 关掉聚焦后停放表里残留 6 条 `owner="focus"` 的空记录（节点本身已装回，不影响显示，但表不干净）；② 摘走 201 颗时 Console 出现两条 `Attempted to access LGraph reference that was null or undefined.`，未定性；③ 硬摘耗时 9 ms → **1075 ms**，Ctrl+F 会有约一秒的停顿。
- **没验到的**：没有你真人手按的截图，屏上观感待你看；`Alt+F` 旧快捷键未回归；被摘走的静音/旁路节点是否影响出图链路未跑真图验证。
- **备份／回滚**：`preset_switch.js.bak-20261230-0050-before-focus-hard-dead`（392121 B）→ `Copy-Item "…bak-…" "…preset_switch.js" -Force`。**前端需刷新页面才加载新 JS。**

## [0.13.7] —— 修「记录的红点看不见了」：默认不再分页（照开源老版行为）＋聚焦硬摘走的节点也算待记录

- **用户原话**：「那个记录的红点还没有给改回来，你去我的开源网站看一下之前他是怎么写的」。
- **查到的真因**（对照开源仓 `XWIDE/comfyui-preset-switch-plus` 最后一个公开 tag `v0.12.66`，导出件 344766 B）：那一版全文 **零命中** `pageRoots|pager|__wpsPage` ⇒ 老版一次列全所有预设，每条行尾的黄点都在屏上；画点代码两版逐字一致（`ctx.arc(statusDotX, rowY + h/2, 4, …)`）。后来我加了分页（默认每页 8 条根模式），而面板又会自动翻到**当前生效预设所在那页**（`buildPanelModel`），其余预设连同红点被折到别的页 ⇒ 看着就是"红点改没了"。**病在分页，不在画法**。
- **刀1（preset_switch.js `parkedNodeDiffers()`，`computePresetState` 前）**：聚焦硬摘（`focusHardRemove`）把节点整个摘出图后，`computePresetState` 原来在 `if (!node)` 处直接跳过 ⇒ 这些节点的改动永远不算脏。现在改用停放区 json 造幽灵节点继续比对，摘走的节点也会点亮黄点。
- **刀2（翻页行聚合点）**：开着分页时，只要**别的页**里还有带"待记录"的预设，当前页翻页行右端就亮一颗黄点并写「另有 N 条待记录」（`row.offDirty`，已进 `buildPanelSignature`）。分页关掉时这刀自然空转（`totalPages=1` 不画 pager）。
- **刀3（真修复）**：`CONFIG_DEFAULTS.pageRoots` **8 → 0**（不分页＝回到老版行为）；并在 `loadConfig()` 里加一次性迁移——没有标记键 `${CONFIG_KEY}:nopaging` 时把已存的 `pageRoots>0` 归零并写标记，之后他在设置页主动填的分页值不再被动。要分页：设置页把每页条数填 >0 即可。
- **判定器实测**（无头 msedge + 真实工作流 246 节点／13 预设）：`ROWS count=12 kinds=preset:0..8 全 dirty、page=0`（9 条根预设一次列全）；把视图对准控制器节点后 `yellowClusters=32 yellowTotal=6668`（判据＝簇数 ≥ 屏上 dirty 行数 9 ⇒ **PASS**），状态点几何 9 条齐（`statusDotRects` keys 0..8，x=260 w=20）。语法闸 `ExitCode=0`，文件 392121 B。
- **取证坑（记下来防重犯）**：本工作流的控制器节点（id 5785）在世界坐标 (2802, 3600)，默认视口看不到 ⇒ LiteGraph 不画它，像素探针必然报 0，**这不是代码坏**。探针必须先 `app.canvas.centerOnNode(node)` 再取色。另外 PowerShell `>` 重定向会把导出件写成 UTF-16（变 binary），取 git 原文要用 `cmd /c "git show … > 文件"`。
- **否定证据（坏消息照贴）**：①载入未操作时 13 条预设 state **全是 dirty**（连当前生效那条也是，`liveBad:["5602","5785"]`）——这是既存现象、不是本次改动造成的，但意味着"满盘黄点"观感仍在；②关掉分页后节点高度从 367 撑到 549，预设很多时面板会顶得很长；③每轮仍有 `PAGEERRORS ['Event']` 一条未定性。
- **这次没验到的**：没有真人手按的截图（显示类最终观感仍待用户看屏确认）；Alt+F 不再切聚焦未回归验证；「满收录预设⇒不藏」界面无提示。
- **版本戳三处对齐** = 0.13.7（pyproject.toml / `__init__.py` / `PLUGIN_VERSION`）。回滚：`Copy-Item "…web\preset_switch.js.bak-20261229-2352-before-dirty-dot" "…web\preset_switch.js" -Force`（该备份为刀1之前）。

## [0.13.6] —— 聚焦快捷键默认值改为 Ctrl + F

- **用户原话**：「默认 改为Ctrl + F」（指着面板上那颗「恢复默认 (Alt + F)」按钮）。
- **改动**：`CONFIG_DEFAULTS.focusHotkey` `"alt+f"` → `"ctrl+f"`（preset_switch.js:1017）。这颗常量同时喂给三处：新页面的初始绑定、「恢复默认」按钮写入的值、以及那颗按钮括号里的文案——所以按钮自己会变成「恢复默认 (Ctrl + F)」，无需另改文案。冲突表里 `alt+f` 的提示保留（历史脉络），`ctrl+f` 不在危险表内、无冲突告警。
- **不会被浏览器抢走**：监听器是 `addEventListener("keydown", …, true)` 捕获阶段 + `preventDefault()` + `stopPropagation()`（preset_switch.js:6306 一带），所以按 Ctrl+F 弹不出浏览器自带的「查找」条。输入框里也照拦（拦截条件只放行「不含 alt 且焦点在输入框」的裸键打字——Ctrl+F 属于组合键，仍生效）。
- **默认值的迁移边界（如实说明）**：只改默认，不动已存偏好。已经在页面里手录过快捷键的人（localStorage 里有 `focusHotkey`）不会自动变成 Ctrl+F，需要点一次「恢复默认」；旧默认 `alt+g` 的一次性迁移逻辑仍在，会把那批人挪到新的默认值。
- **判定器实测**（无头全新浏览器＝localStorage 空＝吃默认值，加载真实工作流 250 节点）：`PRE_LS lsFocusHotkey="ctrl+f"` → BASE 250 → **按 Ctrl+F 掉到 221／停放 29／分组 44→8** → **再按回 250／停放 0／分组回到 44** → 之后按 Alt+F 读数不变（`altFNoLongerToggles=true`，证明旧键确实让位了）；丢 id `[]`、多 id `[]`。语法闸 CHECK_EXIT=0。
- **版本戳三处对齐** = 0.13.6（pyproject.toml / `__init__.py` / `PLUGIN_VERSION`）。

## [0.13.5] —— 修「关掉聚焦还有 2 条停放记录装不回来」：暂存清单归零，不再留僵尸记录／重复节点

- **症状**：Alt+F 开聚焦摘走 29 个节点，再按一次关聚焦，画布看着回到 250 个节点，但工作流里的**暂存清单还剩 2 条**——这 2 个节点既不在画布上、也还挂在清单里，下次打开同一张图就变成重复节点／僵尸暂存（残留量实测从 11 条 → 2 条 → 本版 0 条）。
- **根因**：不是没装回，是**自证尺子把不该判死的差异判成了致命**。装回后插件会拿「摘走前的快照」和「LiteGraph 重新序列化出来的节点」逐键比对，任一致命差异就把该节点记成失败、留在暂存清单里。实测致命项全是 LiteGraph `configure()` 天生不认的**空值字段**：`widgets_values: [""] → undefined`、GH 自定义节点私有键 `widgets_values_named: {"gh_image_video_comparer":""} → undefined`。内容级探针证明这些字段在整轮跑完后自己会长回来（语义差异 0），只是当时量得太早——数据一个都没丢。
- **改法**：① 加递归空值等价判据 `allEmpty()`：`undefined / null / ""` 算真空，数组与对象看叶子（同时盖住 `[""]` 和 `{"gh_image_video_comparer":""}`），**`0` 和 `false` 不算空**；必须 A、B **两边同时为空**才放行，非空字段照旧逐字节死判。豁免要同时挂在语义字段循环和通用遍历两处——只挂一处会被后面的通用遍历再抓一遍。② 摘走时给节点预打基准序号 `__wpsBaseIdx`，装回按它 splice 回原位，顺序不再靠现算下标塌缩。③ 装回失败的节点收进失败清单，全部装完后再扫一遍缺线记录，两端都在就把连线接上并销账（补线轮）。④ 失败汇总从 `console.warn` 提到 `console.error`（逃过静音器，以前失败被吞掉看不见）。
- **判定器实测**（无头加载真实工作流 `X_WIDE_Qwen+image+2.1整合工作流.json`，250 节点／232 连线）：管道级 250 → 开聚焦 221 → 关聚焦 **250**，暂存清单 **0**，丢 id `[]`、多 id `[]`、数组顺序一致 `true`。内容级连开关键 **3 轮全 PASS**：每轮 221／250／停放 0／顺序一致，连线丢失 `[]`、多出 `[]`、错位 0，语义差异 **0**，空值丢失 `[]`。
- **版本戳三处对齐** = 0.13.5（pyproject.toml / `__init__.py` / `PLUGIN_VERSION`）。

## [0.13.4] —— 修「只有部分被隐藏」：静音／旁路的失效节点不再把组框撑在视图里

- **聚焦口径加一层「失效」**：勾「视图中隐藏当前状态下没被使用的节点」后，**静音(NEVER)／旁路(BYPASS)的节点也算没被使用**——它们自己藏掉，压着它们的分组框也一起摘走。之前只按「这份预设记没记录它」判，静音/旁路的节点照样算「组里还有内容」，所以红框里一堆空框留着不动（用户原话：判断就是红框内，失效的内容，要隐藏……相关组也要一起不显示在视图里）。控制器节点和「排除记录」的节点仍然永远可见，不受这条影响；只读节点的 mode/bypass，一概不改。
- **mode 取值按前端实测钉死**（不再照猜的对照表判）：ALWAYS=0（真在跑）、ON_EVENT=1、NEVER=2（界面里的"静音"）、ON_TRIGGER=3、BYPASS=4（"旁路"）；静音值优先从运行时 `LiteGraph.NEVER` 取。
- **修：面板版本戳停在旧号**（`PLUGIN_VERSION` 写着 0.13.0，看着像插件没更新）；现在与 pyproject.toml / __init__.py 三处一致 = 0.13.4。
- **探针实测**（无头加载真实工作流，聚焦开、preset_index=0，样本 250 节点／44 组）：mode=0 的 20 个节点**一个没碰**；mode=2 静音 17 个藏掉 13 个；mode=4 旁路 186 个藏掉 175 个；组框 44→8、隐藏节点 29→208；「组里已无可见成员却还留在视图」= 0/8。
- **可逆性复测（红线）**：盘上 4 份含控制器的工作流，各连按两轮 Alt+F 开→关——组 id 集合、数组顺序、每组标题与坐标逐项一致，暂存记录归零，隐藏节点归零。取消勾选／再按快捷键一切原样回来。

## [0.13.3] —— 快捷键重排（清红点 Alt+D / 聚焦 Alt+F）＋组框跟着一起隐藏

- **快捷键重排**：一键清红点从 **Alt+F 挪到 Alt+D**，**Alt+F 还给聚焦模式**。设置里两个键都能自己录（方框点一下按新组合，旁边有清除／恢复默认），四个快捷键（主键／跳转／清红点／聚焦）撞键时自动提示并让位。旧设置里存过 `alt+g` 的，加载时自动改回 `alt+f` 并在 Console 提示一句。
- **组框跟随（新增）**：勾「视图中隐藏当前状态下没被使用的节点」后，**压在隐藏节点上的分组框也一起不显示**——判定＝组框范围里有活着的节点就留着，一个都不剩就把整块组框摘掉；取消勾选整块装回原位（bounds／标题不变）。硬摘模式下也一样生效。
  - 为什么以前做不到：LiteGraph 的分组框是 `graph.groups` 里的 LGraphGroup 对象，**它不是节点、也没有 visible 属性**，逐节点的隐藏管不到它（硬盘上 10/15 那份旧版就是卡在这里，全文一行都没碰 groups）。本版改成把整组从 `graph.groups` 摘进工作流 extra（`wpsHiddenFocusGroups`）再原位装回，随文件保存不丢。
  - 探针实测 11 条断言全绿：软隐藏组摘／装回、硬摘组摘／装回（bounds 与 title 逐项一致）、Alt+F 切聚焦、Alt+D 清红点、默认值与旧值迁移。

## [0.13.2] —— 聚焦硬摘：勾上后没被使用的节点真正从图里摘走（切断下游数据流），取消勾选逐字节装回

- **设置新增勾选「硬摘：把没用到的节点从图里摘走（切断数据流）」**（在「视图中隐藏当前状态下没被使用的节点」下面，默认关）。勾上后，当前状态下没用到的节点不再只是隐藏，而是**整个从图里摘走**——下游拿不到它们的数据，也不参与出图，画布节点少、交互快。取消勾选原样装回：连线、位置、属性逐字节还原（探针实测 serialize 逐字段一致、park 记录清空）。摘走的数据存在工作流 extra 里，随文件保存不丢。
- **修：停放(PARK)路径在新前端下装回后连线全丢**。这版前端运行时 `graph.links` 存的是 LLink 对象（字段 origin_id/target_id），而停放代码按老版数组下标 `l[1]/l[3]` 读——结果摘的时候一条线都没存下、装回时没人接线，全图连线清空（连一直没下过图的节点的 link 字段也被摘除动作清掉）。现在三个入口统一抹平：读取处转成数组形状、写回处构造 LLink 实例（实测往新版 Map 塞普通数组会被静默吞掉）、下游判断处同样抹平。此 bug 是 PARK 既有路径的，不只影响聚焦硬摘。
- **装回自证放宽一项**：`order` 是 LiteGraph computeExecutionOrder 算出的全图执行序号，装回必然打乱它（依赖关系不变、执行结果不变），逐字节自证时剔除后再比；其余字段仍逐字节严格比，比不过就保留 extra 里的记录不删（保守兜底原样保留）。

## [0.13.1] —— 聚焦快捷键挪家：Alt+F → Alt+G（Alt+F 被外部「清红点」类命令抢走）

- **聚焦快捷键默认值改为 Alt+G**：用户实测按 Alt+F 触发的是别的「清红点」类命令、不是本插件的聚焦开关（盘上扫过 custom_nodes 与官方前端 bundle 各 0 命中 ⇒ 占用在浏览器自己的键位表里，量不到，只能让开）。Alt+G 实测官方 bundle 1020 个 js 里 0 命中。
- **旧设置自动迁移**：之前版本把 alt+f 写进了 localStorage 的，加载时自动改成 alt+g 并在 Console 提示一句；设置面板里随时可再改回任意键。
- **Alt+F 登记进冲突表**：设置里录键位时会提示「risky：疑被外部命令抢走」。
- **修：焦点在输入框时快捷键被整个放行**。现在带 Alt 的组合键（如 Alt+G）在输入框里照样拦截生效；裸键或不含 Alt 的组合仍在输入框放行，不打扰打字。

## [0.13.0] —— Ultra：改名 Preset Switch Ultra ＋ 聚焦模式 / 一键清红点 / Alt+1..9 分页 / 风格记录加固

插件更名为 **Preset Switch Ultra**（目录 comfyui-preset-switch-Ultra）。已有预设、设置、红点记录全部保留——内部数据键一概没动，升级后打开就是原来的数据。

- **需求1 · 风格节点选择记录加固**：修「风格节点的选择有时记不上」。三个洞一起补：控件按 `widget#index` 兜底认键（改名/重名不再丢）、快照比对与套用兼容新键、记录时漏掉的动态项不再静默跳过。
- **需求2 · 聚焦模式（新增，默认关）**：⚙ 设置勾「视图中隐藏当前状态下没被使用的节点」后，切预设时只留下当前预设用得到的节点，其余不显示；取消勾选全部还原。只动显示层（node.visible），记录数据、模式、连线一概不碰；控制器节点和「排除记录」的节点永远可见。
  - 说明：本版是纯隐藏，**没有**切断被隐藏节点的下游数据（它们仍照常参与出图）；要「连数据一起断」属于下一版范围。
  - **聚焦模式快捷键（新增，默认 Alt+F）**：按一下直接开/关聚焦模式，不用进设置；可在 ⚙ 设置「聚焦模式」区里点方框录新组合键、清除或恢复默认。与主快捷键、跳转快捷键撞键时自动让位并提示。
- **需求3 · 一键清除所有红点**：缺节点提示弹框里加「清除所有红点」按钮，一次把所有记录上的缺失提示摘掉，走的是单条摘除同一套逻辑。
- **需求4 · 分页面记录（Alt+1..9）**：预设列表分成多页（每页根节点数在设置 `pageRoots` 调，默认 8），**Alt+1..9** 直接跳页，页码行也有 ◀ ▶ 按钮；每个开关节点各自记住自己翻到哪页。

## [0.12.66] —— 合并发布 0.12.52~0.12.66：图像清空全家桶（🧹 按钮 / 全部清除 / 撤销 / 悬浮说明 / 不弹提示勾选）

- **🧹 清空图片**：LoadImage 这类带图的节点，控件旁多一个 🧹，点一下把图从节点上清掉（值变 `(cleared)`、缓存和缩略图一起清）。标题栏也放 🧹 的开关在设置里。
- **全部清除**：命令「清空图片 (X-WIDE)」一次清掉画布上所有带图节点；配合设置里的「分享前清理」用。
- **清完弹框**：弹一个 12 秒的小框，上面有「撤销清空 / 关闭」，撤销是把图和值原样放回去。
- **新增勾选「清空图片不弹提示」**（设置 → 分享前清理小节底部）：勾上 = 不弹框直接清掉，反悔按官方 **Ctrl+Z**（清空已记进画布历史）；不勾 = 保持原样弹框。
- **修：清完图旧缩略图自己变回来**。这版前端的画布每帧从 nodeOutput store 现读图回灌，官方动作 `removeNodeOutputsForNode` 摘不掉键（实测传数字/字符串都无效），改成直删响应式 state 里的 `nodeOutputs` / `nodePreviewImages` 键。
- **修：清图不再弹系统「打开文件」面板**（不再走官方带上传流程的控件回调）。
- **悬浮说明**：🧹 和「全部清除」都有悬停说明，跟着界面语言走。

## [0.12.51] —— TailMeta 扫描补修：一键只扫「当前在出图的文件夹」，修复历史问题图（扫完自动取消勾选）

## [0.12.50] —— TailMeta：PNG 元数据后置，修好 XnView 类看图软件浏览 ComfyUI 出图卡顿

- **TailMeta（新增，默认开）**：保存 PNG 后把 workflow/prompt 等元数据块重排到像素数据（IDAT）之后。
  内容一字不改、不压缩，PNG 规范允许；看图器解完像素即出图、不再解析大段 JSON。
  本机实测：7.4 MB 的 workflow 文本占文件 72%，正是 XnView 浏览出图卡顿的直接原因，重排后不卡。
  拖回 ComfyUI 照常完整恢复工作流。开关：⚙ 设置 → PresetSwitchPlus →「保存时元数据后置」，取消勾选 = 回原生存法。
  实现见 `tailmeta.py`（钩 SaveImage，预览图 temp 不动）；开关状态存 `tailmeta_config.json`。

## [0.12.40] —— 视图流畅性 + 「保存工作流草稿失败」根治（合并发布 0.12.36–0.12.40）

### 视图速度 / View speed

- **定时巡检降压（`tickThrottle`，默认开）**：快拍 250 ms 只做必要检查，每 2 s 才跑一次满拍
  （面板刷新、缺节点体检、布局自愈）；浏览器标签页在后台时整拍跳过。实测那条 163 ms 的定时器违规降到
  **满拍 17.6 ms**（读数 `__wpsTick.stats()`：快拍 / 满拍 / 后台跳过 / 最近满拍ms）。
- **预设池载入迁移修复**：展开改成一次性 kick + 幂等，切预设时不再刷屏（同一键本会话最多一句警告），
  展开完成后自动补套用控件值。
- **预设池 gzip 压缩默认关闭**（`compressPool: false`）：实测对高熵姿态 JSON 只省 37 KB，代价是每次记录
  pack+unpack 1.4 MB，净亏。已压缩的历史条目仍可读。
- 前几版已在的批量重绘（dirty 调用 ~224 → 1）、节点停放（`__wpsPark`）、bypass 死子图停放继续保留。

### 「保存工作流草稿失败」红框 / Draft quota

- **根因（官方源码定位）**：
  `handleQuotaExceeded` 末尾会执行 `markStorageUnavailable()` 把全局闸门永久关掉，之后
  `saveDraft` 第一行 `if(!isStorageAvailable())return!1;` 直接返回失败 ——
  于是每次图变化都弹一条红框（挂在 graphChanged + 512 ms 防抖上，连刷）。
- **现在三道防线**：① 空闲时探测本机 localStorage **真实单条上限**（阶梯最高 2 MB，预算取实测 85%，
  不再写死猜测值）；② 不够就把除本次外的旧草稿全清掉再重试；③ 还写不进就**吞掉这次异常** ——
  官方以为写成功，**不弹红框、不关闸门**。小工作流的崩溃自动恢复完全照旧；超大工作流本来就有
  Ctrl+S / 预设池 / 文件快照三层保底。
- **草稿瘦身加限流**：镜像去重解析 4 MB 草稿要 100 ms 级，现每 5 s 最多一次，连续编辑时零成本
  （读数 `__wpsDraftSlim.突发跳过`）。
- 新增自证读数：`__wpsDraft.stats()`（预算KB / 实测单条上限KB / 用量KB / 草稿条数 / 累计驱逐 / 吞掉次数 / 最近写入）。

### 兼容 / Compatibility

- 想退回 v0.12.20：先 Console 跑 `__wpsSlim.off()` 与 `await __wpsStore.unpack()`，再 **Ctrl+S** 存成明文，
  然后从本仓库 Releases 下载 
  `Source code (zip)`（详见下方 0.12.35 节的回退说明）。

## [0.12.35] —— 修掉 v0.12.34 的载入时序缺陷

- **修复：刷新后巨型控件数据没展开回来。** v0.12.34 把镜像展开挂在扩展 `configure()` 上，
  实测那份 Qwen 大工作流 Ctrl+S + 硬刷新后 **#726 / #744 两个节点身上残留 `{__wpsIdx:{…}}`**
  （那时它们的镜像属性还没落地，展开扑空）→ 任何读 `widgets_values_named.scene_json` 的插件拿到 undefined。
  现在改包一层 `LiteGraph.LGraph.prototype.configure`（草稿恢复 / Ctrl+O / 模板都走这个唯一入口），
  载入完成后展开，并在下一帧再补一轮（幂等）。
- 验收读数（浏览器 Console 往返探针）：`残留下标表: 0`；`异常` 只剩 `#580 / #732 Image Comparer (rgthree)
  键=rgthree_comparer` 两条 —— 这两条在改动前的快照里就是 `object@arr-1`（值不在数组里），先天如此。
- `__wpsSlim.stats()` 增加 `序列化钩子 / 载入钩子 / 展开节点` 三个自证读数。

### 视图卡顿时的回退选项 / Rollback

- **觉得视图比 v0.12.20 卡的话，可以退回 v0.12.20**（作者实测经验：那版问题更少）。这一串性能改动是逐步加的，
  个别机器上净收益可能是负的，回退是合法选项，不是故障。
- **退回前必做两步**（否则旧版读不回新格式，控件值会显示为空）：浏览器 Console 跑
  ```js
  __wpsSlim.off()
  await __wpsStore.unpack()
  ```
  然后 **Ctrl+S 保存一次** —— 把 `__wpsIdx` 下标表和 `~gz:` 压缩条目写回明文，再换旧版文件。
- 回退做法：**Comfy Registry / Manager 现在装不到旧版**（官方只保留最新版压缩包，`0.12.20/node.zip` 已 404）。
  请到本仓库 [Releases 页面的 v0.12.20](https://github.com/XWIDE/comfyui-preset-switch-plus/releases/tag/v0.12.20) 下载
  `Assets → Source code (zip)`，解压替换 `custom_nodes\comfyui-preset-switch-plus` 后重启 ComfyUI。
  本机装了 git 的话也可以直接检出标签：`git -C custom_nodes/comfyui-preset-switch-plus checkout v0.12.20`。
- 数据无损：停放记录、预设池、镜像都在工作流文件里，明文状态下任何版本都读得懂。
  回退后想回来，Console 跑 `__wpsSlim.on()` 即可重新开启镜像去重。

## [0.12.34] —— 镜像去重：打通「保存工作流草稿失败」

现象：界面反复弹红色「保存工作流草稿失败」，机器重启后照旧。这一版把它从源头解决，
并且**保留自动恢复**（用户点名要「既弹窗消失、又保留自动恢复」）。

### 修复 / Fixed

- **根因（浏览器探针实测）**：localStorage 用量 9,071 KB / 配额 ≈10 MB，最大一键
  `Comfy.Workflow.Draft.v2:…` 独占 **8,635 KB**；连 1 MB 的单条写入都 QuotaExceededError。
  官方前端每次图变化都要写这条草稿（整张图 `serialize()` + `JSON.stringify`），写完把配额顶满，
  之后每次写入都失败 → 弹窗风暴。
- **体积从哪来（全树扫描）**：4,177 KB 里 8 条大字符串占 3,562 KB(83%)。其中派生镜像
  `widgets_values_named` 与 `widgets_values` 数组**逐字相同**（183/223 节点带镜像，每个键都能在
  数组里找到同值），光两条大的就重复存了 842 KB + 235 KB —— 同样的巨型控件数据每次序列化写两遍。
  gzip 与砍小数位都实测无效（姿态 JSON 熵太高：gzip 0.73、base64 涨回 0.97；长小数只省 4 KB），
  所以**不压缩，只去重**。
- **做法（通用判据，不写死任何节点 id / 类型名）**：只改「刚序列化出来的那份新 JSON」——
  画布上的活节点一个字节都不动，运行期插件读镜像照旧拿全量；只删「值能在 `widgets_values`
  里按下标逐字找到」的条目，用一张极小的下标表 `{键: 下标}` 顶替，载入时按 `widgets_values[下标]`
  原样展开回来；单节点镜像总量 < 64 KB 完全不动手 → **小工作流零改动**。
- **实测数字**：一次序列化省 **1,007 KB**（负载 4,177 KB → 3,218 KB，**−23%**）；清掉旧草稿后
  localStorage 总计 9,071 KB → **3,532 KB**，红色弹窗消失，自动恢复还在（草稿键 2 / 草稿KB 3,313）。
  Console：`__wpsSlim.stats() / on() / off() / preview()`。

### 兼容性注意 / Compatibility

- 精简后的文件带 `__wpsIdx` 下标表，**只有 v0.12.34 及以后认得**。要退回旧版本，先在浏览器
  Console 跑 `__wpsSlim.off()` 再 Ctrl+S 存一次（写回全量镜像），否则旧版读不回这些控件值。

### 说明 / Notes

- v0.12.33 的预设池压缩按实测**收益远小于当时的估计**：gzip+base64 对高熵姿态 JSON 净收益接近零，
  整池只省约 **37 KB**（当时估的 1.4 MB 是重复计算了镜像去重那部分）。开关保留、行为安全
  （压完立刻逐字节比对，对不上就不替换），但它不是这版变小的原因，真正的肥肉是上面的镜像去重。

## [0.12.33] —— 视图速度优化：一次重绘、节点停放、预设池压缩

用户从 v0.12.20 起反馈「视图刷新快不起来」「在看到很多节点时很卡，单独节点微卡」，
并且点名「先解决视图卡顿的问题，其他功能都不加」。这一版**只做性能**，四项，都拿实测数字说话。

### 新增 / Added

- **批量重绘**（`WPS_BATCH_DIRTY`）：旧路径套用一份预设时每个节点各自
  `setDirtyCanvas(true, true)`，181 个跟踪节点 = 切一次两百多次全量重绘；现在整批只在
  结束时标脏一次（`app.canvas.setDirty(true, true)` + `graph.setDirtyCanvas(true, false)`）。
  dirty 调用 **~224 次 → 1 次**。开关关掉走完全一样的旧路径。
- **节点停放（PARK）**，默认关：把当前预设没记录的节点整个从图里摘走，数据以 JSON 文本
  存进 `graph.extra["comfyui_preset_switch_plus_parked"]`，切回来时 `createNode + configure`
  原样装回并补连线；装回后逐字节比对，**只有完全一致且连线齐全才删记录**，绝不丢数据。
  Console：`__wpsPark.on() / off() / list() / restoreAll() / stats()`。
- **停放加狠（bypass 死子图）**，默认关：当前预设里被 bypass 的节点本来不参与计算，一并摘走。
  安全网是**不动点扫描** —— 只摘「顺着连线下游够不到任何活节点」的那些，因为 LiteGraph 的
  bypass 会把输入透传给下游，乱摘会切断活链路。Console：`__wpsPark.bypassOn() / bypassOff()`。
- **预设池压缩**，默认开：预设池里 >128 KB 的条目 gzip + base64 存起来，载入时展开回明文，
  运行期读取路径保持同步（内存里留一份明文缓存，刚压完立刻切预设也不读空）；压完立刻解回来
  逐字节比对，**对不上就不替换**。实测用户那份 Qwen 大工作流：预设 store = 1593 KB，其中池
  147 条 = 1453 KB，**前 4 条占 97%**（`scene_json` 843 KB @#726、`pose_json` 235 KB @#744、
  `pose_json` 164 KB ×2）→ 一次省约 **1.4 MB**，工作流 4.30 MB → 约 2.9 MB。
  Console：`__wpsStore.stats() / pack() / unpack()`。

### 修复 / Fixed

- **「保存工作流草稿失败」反复弹窗**：官方前端把草稿写进 localStorage，报错原文
  `storage_quota_exhausted Error: localStorage quota exhausted after full draft eviction`
  （@ `Proxy.saveDraft` ← `ComfyApi.persistCurrentWorkflow`）。单条 4.3 MB 的写入撞上限，
  前端驱逐全部草稿后重试仍失败 —— 上面省下的这 1.4 MB 正好把它拉回可写区间。

### 兼容性注意 / Compatibility

- 压缩条目带 `~gz:` 前缀，**只有 v0.12.33 及以后认得**。要把插件退回旧版本的话，先在浏览器
  Console 跑 `await __wpsStore.unpack()` 再保存工作流，否则旧版读不回这些控件值。
- 停放两项默认关闭，关掉时行为与 v0.12.20 逐字节一致；开关存在浏览器本地设置里
  （`parkUntracked` / `parkBypass`），不进工作流文件。
## [0.12.20] —— 说明书出中英双语，选过哪份就记住哪份

用户看到原作者仓库首页那个「🌐 Language / 语言」的双语文档，问
「是不是应该有一个英文的 markdown 文件的那种帮助文档」；
我说明这活儿主要是翻译量、仓库不用另外更新（仓库目录就是插件目录，`web/` 是同一份文件），
用户答「做，中英两份 + 互相切换」。

### 新增 / Added

- **插件里的帮助文档现在有英文版**：`web/help.en.html`，与中文版 `web/help.html`
  一一对应 —— 同样 10 章、同样的目录锚点、同样的界面截图、同样的深色样式。
  页面顶部新增一行 `🌐 简体中文 · English`，两边互为**相对链接**，
  点一下直接换页，**不依赖任何脚本**，所以设置窗口的 iframe 里、新标签页里都一样能用。
- **语言选择会被记住**：存在浏览器 `localStorage` 的
  `xwide_preset_switch_help_lang`（`"en"` = 英文，其它值或没设过 = 中文）。
  下次打开说明书直接是你选的那份；设置窗口底栏的「在新标签页打开」也会跟着
  指向同一份，不会出现窗口里是英文、新标签页开出来是中文的情况。

### 修复 / Fixed

- **帮助文档里两处按钮名写错了**：状态标签写成了「已同步」，实际是「已记录」；
  另有 3 处写「记录当前」，而插件里根本没有这个按钮，真名是
  「● 记录改动 / Record Changes」。中英两份都已改正。

> 顺带：中文版 README 新增「帮助文档（中英双语）」一节，说明怎么切换、选过之后记在哪；
> 英文版 README 同步加了对应的 “Help Document (Chinese + English)” 一节。
> 两个 README 的章节数保持一致，测试里钉了一条断言，英文版掉队会红。

## [0.12.19] —— 仓库地址填实：`你的用户名` 全部换成真实地址

用户确认：「全填成 `https://github.com/XWIDE/comfyui-preset-switch-plus`」。

### 修复 / Fixed

- **README 安装说明里的两个占位符**（原来的 `https://github.com/你的用户名/…`）。
  这是别人照着 README 复制粘贴的 git 地址 —— 留着占位符，他们一粘就是 404。
  已全部换成真实仓库地址。
- **插件里的「开源项目首页」链接**：`config.repoUrl` 与 `PROJECT_REPO_URL`
  两处都从主页 `https://github.com/XWIDE` 改成仓库地址。
  用主页的话，用户点进去看到的是一片空 profile，找不到安装入口。
- **`pyproject.toml`** 的 `Repository` / `Bug Tracker` / `Documentation`
  三条也一并指向具体页面（原来是同一个主页地址）。
- **`docs/发布指南.md`** 第一节「发布前必改的 3 个占位符」已标记为**已填好**，
  并把里面的示例值换成真实值，免得以后照着它再改一遍。
  里面唯一没做的是**把仓库推到 GitHub** —— 推上去之前，这些地址都还打不开。

> 顺带说明：v0.12.18 里 `pyproject.toml` 的 `PublisherId` 我填的是 `xwide`（猜的）。
> 真去 `comfy node publish` 时如果命令行说 ID 不对，按提示改成实际 ID 即可。

## [0.12.18] —— 「排除记录」：不想让预设插手的节点，现在可以点名放过

用户说：「因为现在所有的节点都会改，我刚才试了一下，包括模型都会换，应该加一个排除功能。
就是比如说，我选择这几个节点不参与记录……比如，我的编辑模型里面载入了 6 张图，
然后我切过去到文生图的时候，他之前可能只是载入了一张图，这会顶掉我之前在编辑模型下
载入的多张图，然后当他切换回编辑图的时候，他在上一回的时候没有点击记录，
他就可能会退回之前编辑模式在记录的某个保存版本，比如只有 2 张图的状态」。

### 新增 / Added

- **排除记录（Exclude from recording）**：选一个或多个节点 → 右键 →
  `🚫 排除记录 / Exclude from recording`。被排除的节点从此完全交给你手动管。

  两个入口：节点右键菜单，以及画布空白处右键 →
  `📋 排除记录清单`。清单窗口里每个节点一行，左边一个开关：
  亮着（`● 记录`）= 参与记录；点一下变暗（`○ 排除`）= 不参与。
  带搜索框（按名字 / 类型 / 编号）和「只看被排除的」筛选，还有「全部恢复记录」。

- **帮助文档**：`web/help.html`，自带深色样式、目录和 FAQ。
  设置窗口里新增「📖 打开帮助文档」按钮，在一个独立窗口（iframe 隔离样式）里打开，
  底栏还有「在新标签页打开」。设置窗口里「排除记录」和「帮助文档」两节
  都放在两位作者那一块**后面**（用户原话：「不行就放在两个作者的后面」）。

### 行为 / Behaviour

被排除的节点，七条通路全部让开：

| 通路 | 行为 |
| --- | --- |
| `snapshotPresetGraph` 记录快照 | 根本不进快照 |
| `recordPreset` 落盘 | 预设里没有它，`node_ids` 里也没有 |
| `applyStateToNode` 套用预设 | 控件值、`mode`、`bypass` 一概不写 |
| `applyUntrackedNodePolicy` 未记录节点策略 | 豁免，不会被旁路掉 |
| `computePresetState` 待记录判定 | 不参与 —— 它变了不会让预设变黄 |
| `previewMissingNodes` 缺失节点红点 | 不参与 |
| 排除清单 | 预设开关自己不出现（它本来就不参与记录） |

- **名单范围**：整个工作流共用一份，对该工作流里**所有预设**生效；
  存在工作流自己的 store（`graph.extra.comfyui_workflow_state_presets_plus.excluded`）里，
  跟着 `.json` 一起走。节点编号跨工作流没有意义，所以不跨工作流生效。
- **老预设不受影响**：排除时**不会**去删老预设里已有的记录，只是套用时跳过它们。
  取消排除，那些记录立刻又能用。
- 上面第四条是"图被顶掉"的隐蔽那一半：默认策略 `bypass` 会把"这份预设没记录过的节点"
  整个跳过，所以光是不记录还不够，必须同时豁免这条策略。

### 为什么"6 张图被顶掉"是两件事叠在一起

1. 切到「文生图模式」时，它按自己那份记录把 LoadImage 的图片写回成 1 张 —— **覆盖**；
2. 如果 LoadImage 在目标预设里压根没被记录过，默认策略还会把它整个**旁路**掉。

两条都堵上，图才真正安全。

### 测试 / Tests

- `_smoke_v7.mjs` 新增整段「排除记录（不参与记录 / 切预设时不被改写）」，
  约 75 条断言，每条都配"没被排除时确实会动"的正对照。
  覆盖名单读写与幂等、快照/落盘/套用三条不碰、未记录策略豁免、
  待记录判定、右键菜单（含多选、幂等、原生项一条不丢、空画布菜单入口）、
  清单窗口（行数、开关翻转、搜索、筛选、清空、开关窗口计数复原）、
  帮助文档（地址、文件存在、关键词、iframe、底栏入口）以及设置窗口两个入口的位置。
- **9 处变异全部确认有载荷**：M1 快照跳过 4 红 / M2 套用跳过 1 红 /
  M3 未记录策略豁免 1 红 / M4 待记录判定 1 红 / M5 幂等 1 红 /
  M6 菜单回调 9 红 + FATAL / M7 菜单目标排除开关自己 1 红 /
  M8 帮助地址 1 红 / M9 清单排除开关自己 1 红。
- **测试桩本身修了 4 处**（不改产品代码）：`makeEl` 补 `firstChild` /
  `removeChild` / `insertBefore` / `setAttribute` / `getAttribute`；
  `classList` 改成真正读写 `className`（老实现只动内部 Set，
  所以 `classList.add("wps-help-host")` 之后断言其实什么都没验到 —— 假绿）；
  `document.createTextNode`；顶部 `existsSync` / `readFileSync` 与 `HELP_FILE`。
- `_smoke_v5.mjs` 与 `_smoke_v7.mjs` 全部 ALL PASS。

### 其它 / Misc

- `pyproject.toml`：版本号、`requires-python = ">=3.10"`、
  作者与仓库地址（`https://github.com/XWIDE`）。
  **顺手修掉了一处中文乱码** —— 文件里 `https://github.com/你的用户�?…`
  这种 `U+FFFD` 是之前某次用 PowerShell 默认编码写盘时写坏的，
  发布到 Comfy Registry 会带着乱码上去。
- `__wpsLib` 补导出 `snapshotPresetGraph`（原先忘了导出），
  并给 `exclusionWindow` / `helpWindow` 加了 **getter** ——
  这两个窗口每开一次换一个对象，直接导出变量值会永远停在 `null`。

## [0.12.17] —— 找到"旁边弹的一堆框"的真凶了：我们把 localStorage 撑爆了

用户说：「目前测了一下，所有功能是正常的，除了旁边会弹的一堆框以外，
前面界面延迟点没有反应，忽然刷新又好了，你再看一看，因为这个东西是要发出去
给大家共享的，嗯，尽量做到没有什么问题，流畅运行」。

两条现象各有一个根因，都量到了实数。

### 修复 / Fixed

- **每 250ms 一次"控件被挤出节点"的误报（"界面延迟点没有反应"的元凶）。**

  自愈判据写的是 `widget.y >= bodyHeight - 4`，而 `bodyHeight` 取的是
  `node.getMinHeight()` —— 那是**不含标题栏**的净高。可 `widget.y` 和 ComfyUI
  自己命中测试用的 `last_y` 一样，都是**从节点头顶算起**的。拿"从头顶算"的 y
  去比"不含标题栏"的高度，等于把可用高度少算整整一个标题栏，
  最下面那个按钮永远"超出"。

  用户日志里那条

  ```
  ⚙ 设置 / Settings: y=439 已经超出可用高度 441（节点高 471，面板高 245）
  ```

  在 40 多秒里刷了 40 多次，而且**每次数字都一模一样** —— 既然状态没变过却
  被判坏了 40 次，那就是判据错，不是布局错（439 + 32 = 471 = 节点高，正好贴底）。

  代价是连锁的：每误报一次就把**所有**控件的 `computedHeight` / `y` / `last_y`
  清掉再强行重排 + `setDirtyCanvas`。于是

  1. 画面每 0.25 秒跳一下（这就是"多出来一块又回去了"）；
  2. ComfyUI 的 `getWidgetOnPos()` 第一句是 `if (e.last_y !== void 0 && …)` ——
     `last_y` 刚被清掉的那一瞬**任何控件点击都会被丢掉**，
     正对应用户说的"界面延迟点没有反应，忽然刷新又好了"。

  现在判据改成**底边 `y + 控件高度 > 节点总高度`**（带 4px 容差吸收圆整误差），
  并且加了两道保险丝：底边容差 `LAYOUT_HEAL_SLACK = 4`、
  同一节点 1 秒内最多自愈一次（`HEAL_MIN_INTERVAL_MS = 1000`）。
  以后判据再被现实打脸，最坏也只是"每秒跳一下"，不会退化成"每 250ms 重排"。

- **控件值池化：同一段控件值在多份预设里只存一份。**（实测省 **1113 KB**）

  真凶其实是这个。ComfyUI 的工作流草稿是存进**浏览器 localStorage** 的
  （前端 bundle 里 `draftPayload` / `isQuotaExceeded` / `failedToSaveDraft`
  都在 `comfyui_frontend_package` 的 assets 里），配额约 **5MB**。

  用户那份 Qwen 工作流实测：

  | | |
  | --- | --- |
  | 整个工作流（压紧） | 4398 KB |
  | 其中我们的预设数据 | **2195 KB（49.9%）** |
  | 不含预设数据 | 2203 KB |

  也就是说：**这个插件一个人就把工作流从 2.2MB 撑到了 4.4MB**，正好顶爆 5MB。
  草稿保存失败 → 右边一摞"保存工作流草稿失败"红框，也就是用户说的"旁边弹的一堆框"。

  预设数据里 2156 KB 是控件值，而其中真正不同的只有 1043 KB —— 剩下全是重复：

  | 重复份数 | 每份 | 白存 | 是什么 |
  | --- | --- | --- | --- |
  | 2 份 | 843 KB | 843 KB | 节点 `#726`（FisherQwenPose）的 `scene_json` |
  | 2 份 | 164 KB | 164 KB | 节点 `#744`（FisherQwenFreePose）的 `pose_json` |
  | 4 份 | 18 KB | 54 KB | `#517` 的提示词模板 |

  现在改成内容寻址池 `store.pool = { "<指纹>": "<JSON 文本>" }`，
  节点条目上只留 `state.__w = 指纹`。

  - 内存里 `state.widgets` 仍然是**真对象**，只是用 `Object.defineProperty`
    改成**不可枚举** —— 这样 `JSON.stringify` 自然只写 `__w`，
    所有既有读取方（套用预设、状态判定、缺失弹窗）都不用改；
  - 读取统一走 `stateWidgets(state)`：先看明文，没有就按 `__w` 从池里解析并回填；
  - 老工作流（明文格式）**不用迁移也不会丢数据**，打开后第一次 `ensureStore()`
    就地池化一遍，下次保存体积立刻降下来；
  - 删预设会顺手回收池条目，否则删了预设体积一点不降；
  - 哈希碰撞有兜底：指纹撞了但 JSON 不同就往后顺延，**绝不覆盖**。

  效果：预设数据 **2195 KB → 1082 KB**，工作流总 **4398 KB → 3285 KB**，
  离 5MB 配额又空出约 1.8MB。

- **`ensureStore()` 改成幂等，不再每轮轮询换掉一整套对象。**

  老写法每调一次就 `graph.extra[STORE_KEY] = { ...新建... }`，而它在 250ms
  那一轮里要被调好几次。引用被反复换掉会让 ComfyUI 的改动追踪反复判定
  "工作流被修改了"，从而反复触发自动保存 —— 草稿写爆了之后，
  这就变成"每保存一次弹一个红框"。现在原地返回同一个对象，
  `options` 也不再重建；一次性迁移做完会在 store 上钉一个
  **不可枚举**的 `__wpsReady` 记号，之后每次调用都是 O(1)。

### 升级 / Changed

- `STORE_VERSION` 3 → 4（控件值池化格式）。读的时候两种形态都认。

### 验证 / Verified

- 冒烟测试 v5 73 条 / v7 **275 条**全部通过（v7 从 244 条增加）。
- 新增 25 条断言：贴底不误报、2px 噪声不触发、真超出仍抓住、
  没有 `computedHeight` 时按 `computeSize` 估高、1 秒保险丝、
  池化后体积减半、明文只出现一次、存盘再读回来一模一样、
  套用预设能写回池里的值、老格式仍可读、池条目丢失返回 null 不抛异常、
  删预设回收池、`ensureStore` 三次返回同一对象且 `options` 不被换掉。
- 6 处变异测试确认这些断言都有载荷（判据退回老写法 → 2 红；
  去掉保险丝 → 3 红；回填改成可枚举 → 4 红；关掉池化 → 10 红；
  `ensureStore` 重建对象 → 1 红）。

## [0.12.16] —— 界面事件日志：给"闪一下就没了"的问题留证据

用户说：「图1多出来了一块又回去了。我不知道是不是你代码上的问题，还是 comfyUI 有 bug」；
「那个框突然又图一，那个菜单又生出一大块来，就忽然间，我不确认是什么问题造成的弹出来了，
就是又多出来了，图1那个效果又出来了，节点在执行过程中发生错误」。

### 新增 / Added

- **界面事件日志 `__wpsUILog()` / `__wpsUILogDump()`。**
  这种"多出来一块又回去了"的现象，截图截不到、读代码读不出来 —— 继续靠猜
  只会越改越糟。所以凡是**我们这边动了界面**就留一条记录，环形缓冲 200 条，
  全程开着（一次 push 加一次字符串拼接，开销可以忽略）。
  记录的事件类型：

  | 事件 | 什么时候记 |
  | --- | --- |
  | `settings+` / `settings-` | 设置窗口挂上 / 摘掉 |
  | `missing-dialog` / `missing-overlay+` | 缺失节点弹窗 / 兜底弹层 |
  | `rename+` | 重命名输入框 |
  | `overlay+` | 浮层按钮被创建 |
  | `panel` | 面板行模型变了（行数 + 当时尺寸） |
  | `rows` | 行数或签名变了（**"多出一大块"的头号嫌疑人**） |
  | `size` | 节点尺寸变了 |
  | `grow` / `shrink` | `relayoutNode` 撑高 / `fitNodeToContent` 收掉空白 |

- **这份日志有一半价值在于能证明清白**：用户看到多出一块时敲 `__wpsUILogDump()`，
  如果那几秒里一条记录都没有，那就不是这个插件干的，可以直接去查 ComfyUI 自己。

### 复核过、没有可疑代码的地方

- `web/preset_group_editor.js`（分组面板）**一行 DOM 都不建** —— 没有
  `createElement` / `appendChild` / `document.body` / 任何 `position: fixed` 元素，
  它只往画布上画。所以"突然生出一大块"不可能是它弹出来的。
- 分组面板的节点类型名与原版一致（`nodes.py` 的 docstring 写明），
  是本项目从原作者 CarlMarkswx 那里继承来的第二个节点，不是这次新写的。

## [0.12.15] —— 缺失节点那个感叹号点不中；补上开源项目首页

用户说：「现在这个小感叹号，点不上」；
「图二应该加上我的那个，开源的那个首页 https://github.com/XWIDE」。

### 修复 / Fixed

- **行尾那个 `!`（缺失节点标记）太小，点不中。**
  - 半径 `DOT_RADIUS` 6 → 8，里面的字号 `bold 9px` → `bold 11px`。
  - 点击区 `DOT_HIT` 20 → **40**（**是正方形的边长，比画出来的圆大一大圈是
    故意的** —— 画出来直径只有 16px）。这块区域老版本是 20×20，画布一缩小
    或手一抖就落空。
  - **踩到的坑**：一开始想"不动点击区、只把 `hitTestLenient` 放宽"，
    结果 v7 新加的那条断言直接打红（`框外 8px 由宽松命中接住 -> dialogCount=0`）。
    原因是 `hitTestLocal` 里的 `rowRects` 横跨整行，只要 x 落在行里就一定
    先返回 `"row"`，**宽松命中那条路实际上永远走不到**。要真放宽，就得放宽
    `missingRects` 这个框本身。注释已经写进代码里，免得下次再绕一圈。
  - 顺带修了个副作用：文字右边界原来按**点击区**算
    （`missingX - DOT_HIT / 2`）。点击区一放大，名字就会被白白截短一截。
    现在改成只看**画出来**的圆（`missingX - DOT_RADIUS - 4`）。
  - 行尾状态点的命中框固定在 20px，不跟着 `DOT_HIT` 一起变大，
    免得和缺失红点的命中区叠在一起（`hitTestLocal` 里 missing 优先，
    不会抢错，但两个框重叠本身就不该发生）。
  - 顺便查了整条点击链路（`hitTest` → `hitTestLocal` → `handlePanelMouse`
    → `showMissingNodesDialog`），并对着 ComfyUI 前端的
    `processWidgetClick` / `getWidgetOnPos` / `drawWidgets` 核对了坐标约定：
    **绘制和命中用的是同一个宽度、同一套节点相对坐标，链路本身是自洽的**，
    所以这次只能按"点太小"来处理，而不是去改几何。
  - v7 新增 15 条断言，其中包含反向对照：
    「框外 6px 不再属于红点（是点行）」「行中间不会误开清单」
    「行首不会误开清单」—— 防止放宽变成整行都是。

### 新增 / Added

- **右键菜单里加了缺失节点的保底入口。** 画布上的 `!` 受缩放和命中测试影响，
  而右键菜单是 ComfyUI 自己的 DOM 菜单，一定点得中。菜单里会直接列出
  「⚠ 预设「生图模式」缺 3 个节点 / Missing」，最多 5 条，点开就是原来那个清单窗口。
- **关于卡片补上开源项目首页** `https://github.com/XWIDE`
  （新增配置项 `repoUrl`，默认就是它；即使被清空，卡片里也还有一条
  `PROJECT_REPO_URL` 常量兜底）。右键菜单里也加了「ℹ 开源项目首页 / GitHub」。

## [0.12.14] —— 一个工作流只允许一个预设开关；设置窗口改成自建窗口

用户说：「设置窗口能打开看到，但是又出现了上面那个弹开的问题，这个问题你难道不能分开写吗，
重新建过以后，好像这个问题又消失了，它又正常了。但是有个问题，它不可能拖宽拖窄，
如果名字取得比较长的话，是不是会有影响」；
「改为强制只有一个」；
以及两张图：「图2。两个留一个就行吧」、「图3 新建之后有个小bug，
就是它会把自己给屏蔽掉，应该要排除自己吧」。

### 修复 / Fixed

- **预设开关会把自己旁路掉，控制器自锁。**（用户图3）
  预设开关节点本身也是画布上的一个节点。只要它不在当前预设记录的 `node_ids` 里
  —— 新放一个开关、或者某个预设是在"还没有这个开关"的时候录的 —— 它就会被
  "未记录节点策略"（默认 `bypass`）当成普通节点处理：整个节点变紫、面板全带 `!`。
  **控制器把自己关了，用户连切回去的地方都没有**，这是最恶性的一种自锁。

  修法是在 `applyUntrackedNodePolicy()` 里直接 `if (node.type === TARGET_NODE_NAME) return;`
  —— 放在函数里而不是调用点上，是为了覆盖所有调用方。

- **记录时开关永远是"启用态"。** 用户可以先把开关手动旁路、再点「记录当前」，
  那份预设会永久记住"把开关也旁路掉"，下次应用当场自锁。
  `captureNodeState()` 现在把开关的 `mode` / `bypass` 归一成启用，从源头堵死
  —— 这比在应用时补救可靠得多。

- **设置窗口"又叠了"。** 根因是我们之前在给别人的东西打补丁：ComfyUI 的
  `ComfyDialog` 构造函数每 `new` 一次就往 `document.body` 追加一个全新的
  `div.comfy-modal`，自身完全不去重；我们靠"包装它的构造函数"来清场，
  只要有一条路绕过包装，叠窗就回来了（用户说的"重启之后又正常了"就是这种偶发）。

  现在设置窗口完全是我们自己的 DOM（`buildSettingsWindow()`），
  **同一时刻世界上只可能有那一个窗口** —— 唯一性变成结构保证，不是补丁。

- **设置窗口下半截被裁掉、还关不了。** 原生 `.comfy-modal { max-height: 80vh;
  overflow: hidden }` 会把比 80vh 高的内容连关闭按钮一起裁掉。自建窗口后
  高度、滚动、层级全由我们的 CSS 说了算：标题和底栏固定，只有正文那一层滚。

- **设置窗口底下有两个关闭按钮**（用户图2）。删掉了我们自己加的那条
  `wps-closebar` 与「关闭」按钮，只留底栏里那一个。缺失节点弹窗的按钮条
  也一并去掉了重复的「关闭 / Close」。

- **窗口不能拖宽拖窄**（用户："它不可能拖宽拖窄"）。自建窗口加了
  `resize: both`，可以像普通窗口一样拖。长文本也不会撑破：
  正文层加了 `overflow-wrap: anywhere`。

- **节点被拖窄之后会被顶回去。** `relayoutNode()` 里是
  `node.setSize([Math.max(当前宽, computeSize()[0]), …])`，而 `computeSize()[0]`
  是"所有按钮标签都不截断"所需的宽度 —— 于是用户每拖窄一点，250ms 之后
  就被顶回去，看起来完全不能拖窄。现在宽度只在低于 `NODE_MIN_WIDTH`（300）时
  才被撑开，其余时候完全听用户的。

### 变更 / Changed

- **一个工作流只允许一个预设开关**（用户："改为强制只有一个"）。
  界面上仍然可能出现第二个（用户自己加，或者载入别人给的工作流），所以：
  - 认 **id 最小**的那个当主节点。**不能认"列表里第一个"** ——
    `graph._nodes` 的顺序会被 litegraph 的"置顶"改掉，用户点一下另一个节点，
    主节点就换人了，面板和按钮会跟着搬家，看起来像随机失灵。
  - 多余的节点被**停用**：摘掉面板与按钮（**保留原生 `preset_index`**，
    它是 `widgets_values[0]`，连它一起摘会改变序列化位置、搅乱用户的工作流），
    节点上画一条警示横幅，右键菜单只剩"跳过去"和"删掉我"。
  - **绝不自动删除** —— 那等于静默改掉用户载入的工作流。
  - 主节点被删掉之后，原来那个多余的节点会自动复活并接管。

- **多节点同步机制整体删除。** 用户原话：「同步模式其实没有什么意义，
  这一块程序你可以取消它」。前提没了之后它就是死代码；而且在此之前
  所有同步测试都是"手工造出差异再调它"，只证明了"给差异它能收敛"，
  从没证明过"现实里差异真的会出现"（v0.12.13 才刚发现它一次都没跑起来过）。
  删掉的东西：`syncPresetNodes()`、`sharedPresetKey`、`__wpsLastSyncKey`。

### 测试 / Tests

- v5：73 条全过；v7：**215 条**全过（原 184 条）。
- v7 的「多节点同步」整段换成「强制只有一个」：主节点认 id 最小、
  把主节点挪到 `graph._nodes` 末尾模拟"置顶"后主节点不许换人、
  多余节点被停用且控件被摘、原生 `preset_index` 必须留着、
  停用与接管都不许把节点旁路、警示横幅真的画出来了。
- 新增针对自锁 bug 的断言：`applyUntrackedNodePolicy(开关节点, "bypass")` 不许改
  它的 `mode`，同时用普通节点做正对照；`captureNodeState()` 在开关被旁路时
  也必须记成启用。
- 设置窗口段全部改成针对自建窗口：唯一性（反复开关 5 轮峰值恒为 1）、
  底栏只有一个关闭按钮、点遮罩空白处能关、`resize: both` 与
  `overflow-wrap` 真的写进了 CSS。
- 新增「长预设名：行里必须截断」：给名字尾巴挂一个独有记号 `ZZZ_END`，
  断言画出来的串里绝不含它、且以 `…` 结尾；再用短名字做正对照，
  防止"所有名字都被砍"蒙混过关。（回答用户"名字取得比较长是不是会有影响"）
- 七处变异测试确认新断言有载荷：解除自锁排除、主节点改用"列表第一个"、
  不认主节点、关窗时不摘 DOM、CSS 去掉 `resize: both`、去掉 `overflow-wrap`、
  关掉行文字截断 —— 每一处都有断言变红。

## [0.12.13] —— 多节点同步其实一次都没跑起来过；Alt+Z 改成把节点搬到鼠标处

用户说：「同步模式其实没有什么意义，这一块程序你可以取消它，因为你现在是不同步的，
就是你放两个节点，它两个动作是不同步的」，
以及「ALT+Z 的意思理解错了，不是快速对齐到这个节点，而是在你鼠标放的位置上打开这个页面，
或者说把它挪到这个地方直接用」。

### 修复 / Fixed

- **多节点同步是"写了但从来没生效"，真因是一行代码。**
  同步的判据是 `__wpsLastSyncKey !== __wpsActiveKey` —— 靠这个发现"谁刚被切过"。
  而 250ms 轮询里有一句**无条件**的 `node.__wpsLastSyncKey = node.__wpsActiveKey`，
  它正好在 `syncPresetNodes()` **之前**执行：于是每一拍画布上的差异都被抹平，
  同步永远看不到"有人切了"，一次都没真正跑起来过。

  改成只在 `__wpsLastSyncKey === undefined`（第一次看到这个节点）时对齐一次。
  那句无条件对齐本来要挡的是"节点刚创建时两个字段一个是 undefined、一个是 `"0"`，
  被误判成刚切过、平白把第一个节点的选择广播出去"—— 只需要挡一次。

  **这条是补上了缺失的那个测试才发现的**：原来的同步测试全是"手工造出差异再调
  `syncPresetNodes()`"，只证明了"给一个差异它能收敛"，从没验过"现实里差异真的会出现"。
  现在多了一条照真实时序写的断言：用户切 A → 跑一拍 250ms 轮询 → B 必须跟上。

### 变更 / Changed

- **`Alt + Z` 从"把画面移到节点上"改成"把节点搬到鼠标底下"。**
  用户要的是「在你鼠标放的位置上打开这个页面，或者说把它挪到这个地方直接用」。
  两条路里选后者，因为前者（在鼠标处开一个 HTML 浮层面板）在 v0.10.0 之前
  试过并且**整体失败**：`addCustomWidget` 的绘制原点在那个控件自己的画布元素上，
  而 `mouse(event, pos)` 的 `pos` 来自 `offsetX/offsetY`，两者坐标系不同源 ——
  实机表现是偏移约 104px、跑到画面左上角、整层不可见。
  搬节点只是往 `node.pos` 写两个数，不碰绘制链路。
  - 坐标用 litegraph 自己的 `convertEventToCanvasOffset()` 换算，不手算 `ds.offset/scale`。
  - **夹进可视范围**：鼠标贴边时不会有一半节点留在屏幕外。
  - **鼠标记号会过期**（4 秒）：`canvas.graph_mouse` 在构造时就是 `[0, 0]`，
    鼠标从没进过画布时它也是"有限数"，照着搬会把节点扔到图的原点去。
    鼠标不在画布上时退回原来的"居中"。
  - 鼠标跟踪在装快捷键时就挂上，不是等到第一次按键 ——
    否则第一次按永远是居中，用户会以为这个功能没做。

## [0.12.12] —— 上色通道一直找错了，设置窗口被原生 CSS 裁掉

用户贴图说：「记录改动这个功能高亮没有加上」，又说「图1 无法看全。还关不了」。

### 修复 / Fixed

- **按钮配色、呼吸高亮：从 v0.10.0 加上那天起就没显示过。**
  真因在前端 `ButtonWidget.drawWidget` 里 ——
  - 底色读的是 `this.background_color`
  - 文字读的是 `this.text_color`
  - 边框调的是 `this.getOutlineColor()`

  这三者全在 `BaseWidget` 的**原型上、且只有取值器**。我们以前写的
  `widget.color` / `widget.bgcolor` / `widget.fillStyle` **前端从来不读**（那三个字段是我们自己
  写出来的数据属性，写完没有任何人看）；而 `widget.text_color = "…"` 在 ES module 的严格模式下
  **直接抛 `TypeError: setting getter-only property "text_color"`**，抛在刷新链中间 ——
  这也是之前控制台每 250ms 刷一屏红字的来源。

  修法是新增 `paintWidget()`：在控件**实例**上用
  `Object.defineProperty(widget, "background_color", { get, configurable: true })`
  盖一个同名取值器，把原型上的只读属性遮住；边框则是盖 `getOutlineColor` 这个**方法**。
  `configurable: true` 是必须的，否则第二次改色会被拒。

- **呼吸高亮改由画布每次重绘现算。** 取值器里传的是**函数**而不是颜色值：
  `fill: () => glowingRecordColor(state, spec.color)`，
  所以每一帧的颜色就是那一帧的时刻算出来的 —— 不需要开动画循环、也不会因为没人调刷新而卡住。

- **分组底色改成每轮补一次（`paintControlButtons`）。** `addMissingControlButtons` 只在
  "按钮还缺着"的时候动手，七个齐了就直接返回；而颜色是挂在控件**实例**上的东西，
  节点被复制/粘贴之后控件对象会重建，颜色就再也回不来了。放进 `refreshPresetWidgets` 里
  每轮补一次（幂等），复制粘贴后能自愈。

- **设置窗口能看全、也能关掉了。** 真因是 ComfyUI 原生的
  `.comfy-modal{max-height:80vh; overflow:hidden}` ——
  我们把字号放大、加了两张作者卡片和「跳转快捷键」一整节之后，内容高出 80vh，
  被 `overflow:hidden` **直接裁掉且没有滚动条**，连「关闭 / Close」都点不到。
  修法：给窗口挂 `.wps-settings-modal`，由插件自己的 CSS 接管高度
  （`max-height:92vh`、`overflow:visible`），把正文那一栏 `<p>` 改成
  `flex:1 1 auto; overflow-y:auto` 让它自己滚，原生 Close 按钮因为与 `<p>` 是兄弟节点，
  永远留在底部；插件自己的关闭按钮条再加一层 `position:sticky`。

- **自检报告的上色探针升级。** 键列表扩到 11 个（含 `getOutlineColor`），并新增一行
  「我们自己盖上去的颜色(__wpsPaint)」，方便 ComfyUI 升级后一眼看出通道有没有再变。

### 测试 / Tests

- 「样式写入不许抛错」段改成在原型链**中间插一层**做 getter-only（不再把链条砍断），
  并新增断言：底色/文字通道确实被我们自己的取值器盖住、盖上去的是合法 hex。
- 新增整段「按钮分组底色：必须盖在真正被读的通道上」，断言七个按钮各自都盖了取值器、
  分组底色互不相同、删除按钮走暖色系、记录按钮的上色不被分组底色盖掉。
- 「设置窗口」段新增 4 条：窗口类名、关闭按钮条类名、CSS 里有高度接管规则、正文可滚动。
- 载荷性已验证：把 `paint("background_color", fill)` 退回成空操作、`paintControlButtons`
  直接返回 0，v7 立刻 7 条红（`RESULT: 7 FAILURE(S)`）。

## [0.12.11] —— 跳转快捷键，与多节点同步

用户说：「我想让它在任何一个地方按一个快捷键，它这个框就会跳到那个地方」，
以及「场景中如果有多个的时候，就多个这个节点的时候，他们应该是同步的」。

### 新增 / Added

- **跳转快捷键（默认 `Alt + Z`）：不管画布拖到多远，按一下就把画面移回节点上。**
  - 和主快捷键**分开成两个键**，而不是塞进"这个键做什么"里当第三个选项。
    这两个是不同频率的动作：切清爽模式是高频操作，跳转是"找不着它了"时候
    用的低频操作；挤在一个键上，想用另一个就得先改设置。
  - **多个节点时跳"离视线中心最近"的那一个**。按这个键的动机就是找不着它了，
    跳最近的符合直觉；一个都没有时才退到第一个。
  - 走 litegraph 自带的 `centerOnNode()`，不自己算 `ds.offset` ——
    手算在缩放不是 1 或者高分屏上必然错位（它内部按 `devicePixelRatio` 换算）。
  - 顺手把节点选中，并**闪一下边框**（900ms 淡出）。只移动画面的话，
    节点密的时候移过去仍然要自己找是哪一个。
  - 边框画在 `onDrawForeground` 里，**不改 `color`/`bgcolor`** ——
    那两个字段在 litegraph 的序列化白名单里，为了一个 900ms 的视觉效果
    污染用户存下来的工作流不值得。
  - 键可以清空（不想要就不占键位）；和主快捷键撞了会自动让位并给出提示，
    因为撞键时先跑的那个会 `preventDefault`，第二个永远收不到。

- **画布上多个节点时，"切预设"同步。**
  - 预设数据本来就全工作流共用一份，画布也只有一张：A 节点切到"图像编辑"，
    画布就已经是图像编辑的状态了，这时候 B 还高亮着"生图模式"是在骗人。
  - **面板开合不同步** —— 那是每个节点各自的临时视图状态，B 收起了就让它收着，
    强行弹开会平白抢走画布空间。
  - 接了连线的 `preset_index` 只同步面板显示，**不改控件的值**：
    那个值由上游决定，改它等于跟连线打架。

### 修复 / Fixed

- **`syncPresetNodes` 的收敛判据改成"统一在收尾处重新判定"。**
  第一版是在遍历里直接认出"刚被切过的节点"，结果当被写的是列表里的**最后
  一个**时，轮到它时前面的节点已经被改过 `__wpsActiveKey`，于是记号又被指回
  前面那个节点 —— 两个节点互指，永远收敛不了。

### 测试 / Tests

- `_smoke_v7.mjs` 新增三段，共 31 条断言：
  - 「跳转快捷键」：`centerOnNode` 真的被调用、跳的是正确的节点、节点被选中、
    留下时间戳、高亮会亮也会灭、时钟回拨时不亮、多节点时跳最近的（并反过来
    把视线挪到远处验证"最近"这个词是有意义的）、没有节点时不抛错且返回 false。
  - 「跳转高亮」：没跳转时不画边框、跳转时画且包住整个节点、过期后不再画、
    **画高亮抛错不许打断节点自己的绘制**。
  - 「多节点同步」：摆好两个节点停在不同的预设上（三件套一起摆：
    `__wpsActiveKey` + `__wpsActiveRoot` + 控件值）、只调 `syncPresetNodes`
    就能收敛、同步真的跑到了刷新（两个节点的记录按钮文案一致）、
    跑完主循环仍然一致、面板开合不同步。
- **载荷性已验证**：把 `syncPresetNodes` 变成空操作 → 3 条断言红
  （`只调 syncPresetNodes 就能把节点收敛到一起 -> 0 vs 1` 等）；
  去掉高亮绘制 → `FAIL 刚跳转时会画出高亮边框 -> []`。
- **测试自身的两个坑（都踩了，记在这里）**：
  1. **这一段测试全程不能 `await`**：插件在 setup 里挂了
     `setInterval(autoApplyByIndexChange, 250)`，只要让出一次事件循环，
     辛苦造出来的"两个节点不一致"就会被下一拍轮询抹平，断言还没跑就收敛了。
  2. **摆状态必须三件套一起摆**：`currentKeyOfNode()` 会拿控件里的序号和
     `__wpsActiveRoot` 对一遍，只改 `__wpsActiveKey` 会被判为过期而退回按控件值算。
  3. **"底色不等于静态黄"这条断言必须重试**：呼吸的相位跟着时钟走，
     恰好在周期起点时混出来的颜色就等于静态黄，单次采样会偶发假失败 ——
     那不是 bug，是断言写错了。
- v5 73 条、v7 156 条，全绿（v7 连跑三次结果一致）。

## [0.12.10] —— 「记录改动」时按钮要亮起来

用户说：「这里在变成记录改动的时候，字体能不能变颜色，或者说是亮度，边框之类的提醒人点」。

### 新增 / Added

- **需要你动手的状态，按钮底色会呼吸。**
  「有改动」（待记录）和「缺节点」时，记录按钮的底色在两个黄色调之间
  平滑来回（`#8a6a1f` ⇄ `#e8b53c`，周期 1.6 秒）。静态的高饱和色在一列
  同色按钮里一眼扫不到，亮度周期变化才容易被余光抓到。
  - 相位跟着**时钟**走，不跟刷新次数走 —— 刷新快慢不改变节奏，
    节点重绘也不会把呼吸重置。
  - 只动底色，不动文字配色：绿/黄底配浅色文字是对比度已经验证过的组合，
    改文字颜色就得重新验一遍可读性。
  - 「已记录」「未记录」不呼吸 —— 不需要你动手的状态不许跟着闪。

### 修复 / Fixed

- **上色通道补上 `fillStyle`。**
  控件到底认哪个字段上色是版本相关的。实机 1.53.6 上
  `text_color` / `background_color` 是原型 getter-only（写了抛错，靠 `safeSet` 挡掉），
  `color` 与 `bgcolor` 可写。现在再加一条 `fillStyle`，四个通道一起写，
  无论前端读哪个都能拿到我们要的颜色。
- **呼吸只在颜色真的变了的时候重绘画布。**
  自愈轮询是 250ms 一次，无条件 `setDirtyCanvas` 会变成无脑重绘，
  大工作流上白白吃 CPU。

### 测试 / Tests

- `_smoke_v7.mjs` 新增「需要动手时按钮要亮起来」段 14 条断言：
  暴露了 `glowingRecordColor` / `RECORD_GLOW`；记录改动有底色；配了呼吸色；
  混合出的中间色都是合法 hex；`mixHex(0)` / `mixHex(1)` 精确落在两端；
  越界会被夹住；已记录与未记录**不**呼吸；**采样 700ms 确认底色真的在变**；
  有改动时按钮 `color` 是合法 hex 且不再等于静态黄；`fillStyle` 与 `color` 一致。
- **载荷性已验证**：把 `const fill = glowingRecordColor(state, spec.color);`
  退回成 `const fill = spec.color;` → `FAIL 有改动时按钮底色不再等于静态黄 -> #8a6a1f`，
  `RESULT: 1 FAILURE(S)`。
  （这条断言第一版写成"底色 != #8a6a1f"，会在呼吸过零点附近**偶发假失败** ——
  时间相关的东西不能用单点采样来断言，改成了 700ms 内采 7 个点。）
- v5 73 条、v7 120 条，全绿。

## [0.12.9] —— 节点底部那一块死空白，收掉

用户指出：「这里总容易多出来一块」。

### 修复 / Fixed

- **节点底部多余的高度现在会自动收掉。**
  为什么它会一直在：`relayoutNode()` 是**只许变大不许变小**的（这是刻意的 ——
  见上一版的说明，缩小会和前端的 `_arrangeWidgets` 打架，形成两帧来回抖）。
  代价是一旦 `size[1]` 被别的东西撑大过 —— 拖拽过节点、前端按 DOM 内容尺寸给的
  渲染尺寸、或者旧版本留下的尺寸 —— 那个高度**就再也回不去了**，
  底部于是长期挂着一块死空白。
  新增的 `fitNodeToContent()` 专门负责收回：算出控件真正需要的高度，
  比当前小就缩回去。它同样会与前端的重排收敛（同样的输入得到同样的输出），
  所以不会抖。以下情况自动跳过，不抢用户的手：
  正在拖拽（`node.resizing`）、节点被固定（`node.flags.pinned`）、
  节点被折叠、面板处于收起状态。

- **收拢的高度按前端的算法算，不用 `computeSize()` 的裸值。**
  这是个必须踩过的坑：`computeSize()` 给的是"控件净高度"，**不含每个控件那 4px 间距**；
  而 `_arrangeWidgets` 是 `computeSize()[1] + 4` 逐个累加，再按 bodyHeight 补上标题栏。
  如果按裸值收，就会收得比前端算出来的还小 —— 下一帧前端又撑回来，
  正好变成我们要避免的那种抖动。所以这里自己按前端的算法再累一遍，
  取两者较大的那个。

### 新增 / Added

- 测试 `_smoke_v7.mjs` 新增「节点底部多余空白：要能收掉」段 9 条断言：
  高度被收回、宽度不被顺手改掉、留下收拢记录可供体检、
  **收拢高度不小于前端的累加值（否则会来回抖）**、零头不足一行时不折腾、
  高度正好时不改尺寸、正在拖拽/被固定/被折叠时不改尺寸、`computeSize` 抛错时保持原样。
- `__wpsLib.fitNodeToContent(node)` 可从控制台手动调用（自动收拢也在每次刷新时跑）。

### 说明 / Notes

- 没有改任何逻辑与存储格式（`STORE_VERSION` 仍为 3）。

## [0.12.8] —— 作者卡片不再横向铺满

用户指出设置窗口里那一块"太宽"：卡片本身横向占满整个窗口，
logo 在左、人名和链接被甩到右，中间空出一大片。

### 修复 / Fixed

- **作者卡片收窄到 470px**（原来跟着窗口一起撑满）。顺手把内部也收紧：
  内外边距 13/15px → 12/14px、logo 116px → 96px、间距 16px → 14px。
- **给文字列加了 `min-width: 0; flex: 1 1 auto;`** —— 这是 flex 布局的经典坑：
  flex 项默认 `min-width: auto` 不允许收缩到内容宽度以下，
  于是文字列会把 logo 顶到最左、自己顶到最右。加上这一条它才会安分地待在 logo 右边。
- **窗口本身也收窄一档**：`min-width` 520 → 460px、`max-width` 700 → 620px。

### 说明 / Notes

- 这一版只动样式，**没有改任何逻辑、也没有改存储格式**（`STORE_VERSION` 仍为 3）。
- 卡片宽度是收敛过的：470px 卡片 + 12/14px 内边距 + 30px 窗口内边距 ≈ 570px 内容宽度，
  落在窗口 460–620px 的区间里，窗口放大缩小时卡片都不会再横向铺开。

## [0.12.7] —— 设置窗口的字距，和"点 N 次开 N 个"

用户报了两件事：设置窗口标题下面空出一大块、以及连点「⚙ 设置」会叠出 N 个窗口。
两件都不是我们的 CSS 写错，而是**没有对 ComfyUI 原生的行为设防**。

### 修复 / Fixed

- **设置窗口标题下面那一大块空白** ——
  `ComfyDialog` 把内容塞进一个 `<p>` 里，而 ComfyUI 的原生样式表里写着
  `.comfy-modal p{white-space:pre-line; margin-bottom:20px; overflow:auto}`。
  `pre-line` 会把**模板字符串里的每一个换行都当成真换行**，
  于是 `buildSettingsBody()` 里所有的缩进都渲染成了标题下面的一大片空行。
  现在用一条更具体的规则把这两条原生样式顶掉（`white-space: normal` + `margin-bottom: 0`）。
  - 顺带把作者那一段的内联样式收进 CSS 类 `.sec.first`。
- **连点设置按钮会开 N 个窗口** ——
  根因在 ComfyUI 前端，不在我们的代码里。`ComfyDialog` 的构造函数是
  `this.element = $el("div.comfy-modal", { parent: document.body }, …)` ——
  **每 new 一次就往 body 追加一个全新的弹窗，自身完全不去重**；
  而 `close()` 只是 `element.style.display = "none"`，节点永远留在文档里。
  于是点 N 次 = N 个窗口叠着，关掉最上面那个，底下的还在。
  - 在**构造函数外面**包了一层：开新窗口前先摘掉场上所有遗留的 `.comfy-modal`。
    放在这一层是因为设置窗口和缺失节点弹窗都走 ComfyUI 的对话框，
    改一处就全治好了，不必逐个调用点去补。
  - 我们自己的关闭按钮改成 `closeSettingsDialog()`：既 `close()` 也 `remove()`，
    不留隐藏节点（ComfyUI 判断"有没有弹窗挡着画布"用的 `hasVisibleLegacyModal()`
    正是遍历这些节点，堆多了迟早出怪事）。
- **顺手修掉一个真实的竞态**：`ComfyDialogClass` 是模块顶层 `await import()` 之后
  才赋值的，而用户点「⚙ 设置」或点缺失红点完全可能比它快。以前那时会静默退回到
  自建的简易遮罩（画面上凭空多一个不属于任何人的 `.comfy-modal`）。
  现在留了一个 `comfyDialogReady` promise，打开对话框前先等它。

### 新增 / Added

- 测试 `_smoke_v7.mjs` 新增「设置窗口：不许开 N 个」6 条断言：
  点第一次只有一个、连点 4 次仍然只有一个、从右键菜单再开一次仍然只有一个、
  点关闭后被摘出 DOM、关掉之后还能重新打开，以及**插件用的那个类确实装了去重包装**。
  最后一条特别重要 —— 测试自己 `import()` 的那份 `ui.js` 里的 `ComfyDialog`
  **不是插件在用的那个**（Node 的模块缓存保留的是第一次加载的实例），
  所以断言必须从 `__wpsLib.ComfyDialogClass` 取插件真实的对象。

### 说明 / Notes

- 这一版**没有改任何存储格式**，老工作流直接可用（`STORE_VERSION` 仍为 3）。
- 又一条教训：**测试桩缺一个方法，会让修好的代码看起来没修好**。
  这次的去重逻辑一开始"测不过"，是因为桩里的 `document` 没有 `querySelectorAll`，
  清理那一步抛错并被自己的 catch 吞掉。桩要和真货一样有脾气，才能当裁判。

## [0.12.6] —— 圆形开关那一行"多出来一块、字叠在一起"

用户从 v0.12.0 起就在报同一件事：「页面会出来一块，圆形开关和第四行重在一起，
两个字叠在一起了」。我一直在截图上量像素、放大到 7 倍找字号和对齐问题 ——
**方向从头到尾都是错的**。真相是代码把一个不该画的行走到了画预设行的分支里。

### 修复 / Fixed

- **`divider` 行漏进"普通预设行"分支（真正的元凶）** ——
  `drawPanel()` 的行循环里 `header` / `toolbar` 各自 `continue` 了，
  但**分隔行没有挡**。分隔行没有 `key` 也没有 `label`，于是：
  - `const indexLabel = String(row.key)` 得到**字符串 `"undefined"`**；
  - 序号段和名字段各画一次，一共 8 个字母，正好落在底部圆形开关上面一行。
  实机看到的"多出来一块、字叠在一起"就是这两个 `undefined`。
  现在显式 `if (row.kind !== "preset") continue;` 挡住。
- **`relayoutNode()` 不再缩小节点** ——
  原来它按 `computeSize()` 把节点设为 249 高，而前端 `_arrangeWidgets()`
  下一帧又按控件实际占位 `setSize` 撑回 337，**两帧来回抖**，
  视觉上就是"面板底下多出一块"。现在只许变大不许变小。
- **`layoutNeedsHeal()` 的判据用错了基准** ——
  它拿控件 `y` 和**整节点高度**比较，而 `widget.y` 是从**节点体顶部**起算的
  （不含标题栏），于是最后一个按钮永远"超出"，每轮刷新都误触发一次强制重排。
  现在改用 `bodyHeight`（`node.size[1] - NODE_TITLE_HEIGHT`，有 `getMinHeight` 时优先用它）。
- **底部条说明文字加硬裁剪** ——
  以前只靠 `measureText()` 量出来的宽度决定放不放得下；只要有一环量错
  （字体没生效、画布变换不是 1:1、系统缺字导致回退字形变宽），文字就会盖到圆上。
  现在每一笔文字都关在自己的裁剪矩形里，作为最后一道保险。

### 新增 / Added

- **`drawPanel()` 变换探针**：记录当帧 `ctx.getTransform()` 的 `a/d/e/f`、
  画布尺寸、以及面板顶边对应的真实画布像素 y。
  排查"画的位置和想的不一样"这类问题时，这份记录比截图可靠。
- 测试 `_smoke_v7.mjs` 新增「底部圆形开关：文字不许越界」7 条断言，
  其中**"同一段文字没有被画两遍"**这条直接把上面那个 `undefined` 当场抓了出来
  （`_texts` 里出现两个 `"undefined"`）。另外还钉住了：
  说明文字的裁剪区必须整体在圆的右边、裁剪矩形不许超出面板右边界、
  不许高于底部条本身。

### 说明 / Notes

- 这一版**没有改任何存储格式**，老工作流直接可用（`STORE_VERSION` 仍为 3）。
- 教训写在这里：**截图分不清"字号错了 / 变换不对 / 画了两遍"**。
  这个 bug 我靠截图量了三个版本都没量出来，最后是
  「前端 bundle 源码 + 运行时记录 + 一条载荷性断言」三件套定案的。

## [0.12.5] —— 控制台里那行 `setting getter-only property "text_color"`

这一版修的是用户实机控制台抓到的一个**每 250ms 抛一次的异常**，它一直在偷偷打断刷新链。

### 修复 / Fixed

- **`Uncaught TypeError: setting getter-only property "text_color"`** ——
  ComfyUI 前端 1.53.6 把 `text_color` 这类字段做成了**原型上的 getter-only 属性**。
  ES module 天然是严格模式，所以 `widget.text_color = "x"` 不会静默失败，而是抛错；
  而它抛在 `refreshPresetWidgets()` → `updateRecordButton()` 里面，
  **后面所有刷新（包括面板重绘）全部不执行**，而且每 250ms 抛一次。
  表现是"面板文字偶尔不更新"这种莫名其妙的现象，从截图完全看不出来。
  - 新增 `safeSet(target, key, value)`：所有样式写入都走它，只读属性直接跳过，
    **绝不让一个只读字段中断调用方**。
  - `updateRecordButton()` 调整写入顺序：**先写颜色再改 `name`** ——
    一旦改过 `name`，原型链就暴露出来，之后再写 `text_color` 必然撞上只读属性。
- 顺带修好了体检报告的可用性：报告里所有对象原来都打成 `[object Object]`
  （用户贴回来时关键信息全丢），现在统一走容错的 JSON 序列化。

### 新增 / Added

- **上色通道探针**：体检报告新增一段，沿原型链列出记录按钮每个样式字段的
  **归属（自身/原型第几层）、形状（数据属性/getter/setter）、可写性、当前值**。
  "哪个字段才真正控制按钮底色"是版本相关的，只能问活的对象 —— 这段就是问的结果。
- 设置窗口按用户要求调整：**「作者 / Authors」移到最前面**（原来在最后），
  整窗字号放大一档（基准 13px → 15px，标题 19 → 22px，正文全部改 em 便于整档缩放）。

### 测试 / Tests

- `_smoke_v7.mjs` 新增「样式写入不许抛错（getter-only text_color）」段：
  把 `text_color` 搬到原型上做成 getter-only（和真实前端一致），
  断言 `refreshPresetWidgets` 不抛错、且**刷新链真的跑到了最后**（记录按钮文案已按状态更新）、
  可写字段没被误跳过。
- 该段经验证是**载荷性**的：退回成不设防写法后，v7 立刻出现
  `FAIL 已记录时按钮文案是覆盖 -> ● 记录当前 / Record` ——
  正是"刷新链断在中间、按钮文案停在旧状态"这个真实故障。
- v5 另加断言的 `自省入口 __wpsLib 已挂上`（防 TDZ 那类问题再次静默复发）。

## [0.12.4] —— 空预设不再吃掉整个画布

用户实测反馈：点「＋ 新增预设」的瞬间，画布上**所有其它节点被全部旁路**，
只剩新建的那一条空记录。这是严重错误，用户要的是"新建的时候是当下的状态，然后我再去更改"。

### 修复 / Fixed

- **新建空预设会把整个工作流关掉** —— `applyPresetState()` 末尾有一段"未记录节点策略"
  （`store.options.onUntrackedNode`，默认 `"bypass"`），会把**没被当前预设记录过的节点全部旁路**。
  新建的预设 `nodes` 是空的，对它来说"没被记录的节点"就是画布上的**全部节点**，
  于是新建瞬间整个工作流被关掉。
  现在加了守卫：**没有任何被记录节点的预设，直接返回，绝不触碰画布** ——
  新建预设的语义就是"画布原样不动，等用户自己点『记录当前』"。
  （「新增子模式」走的是 `recordPreset()` 记录路径，会把状态存下来，所以一直是正常的。）
- 守卫只对**空预设**生效，已有记录的预设行为完全不变：切换到它们时，
  未记录的新节点仍然会按策略被旁路（这条有回归测试钉着）。

### 测试 / Tests

- `_smoke_v7.mjs` 新增「空预设绝不动画布（回归）」段 6 条断言：
  新建确实产生一条空记录 / 新建后所有节点的 `mode` 与 `bypass` 一律不变 /
  画布上没有节点被**新**旁路 / 点记录后能记住节点 /
  切回已记录的预设时未记录的新节点**仍然**会被旁路（反向对照，防止改过头）。
- 该段经验证是**载荷性**的：去掉守卫后立刻报
  `FAIL 新建预设后所有节点的 mode/bypass 一律不变 -> 前 ... / 后 ...`。

## [0.12.3] —— 修掉 TDZ：`__wpsLib` 从来没挂上过 / 隐藏改用前端自己的开关

这一版修两个**一直在暗处**的毛病，都不是猜的，是用日志抓到的。

### 修复 / Fixed

- **`__wpsLib` 自 0.12.0 起就从来没挂上过** —— 文件 260 行附近的控制台排查入口读了
  872 行的 `const WIDGET_BUTTONS`。`const` 有 TDZ（暂时性死区），执行到读取那一句时
  声明还没求值，于是抛
  `ReferenceError: Cannot access 'WIDGET_BUTTONS' before initialization`；
  而这段整体套在 `try/catch` 里、**catch 又是空的**，错误被静默吞掉，
  `__wpsLib` 整个对象挂不上。表现就是：`__wpsOverlay`、`__wpsDiag` 看着都有，
  一用 `__wpsLib.xxx` 就说没有 —— 排查"按钮去哪了"时被它误导了很久。
  现在整段挪到文件末尾（所有 `const` / `function` 之后），且 catch 改为
  `console.warn`，再出错一定会喊出来。
- **隐藏按钮不再改 `widget.type`**。前端 1.53.6 真正的可见性判据是
  `widget.hidden`（`isWidgetVisible` / `getLayoutWidgets` 都只看这个字段），
  外加 `drawNodeWidgets` 里的 `computedDisabled`；`type` 并不参与判断。
  以前把 `type` 改成 `"hidden"` 只是"恰好不报错"（未知 type 走 `?.` 短路），
  却让控件再也回不到 `"button"`、丢掉原生按钮的排版与按下态。
  现在 `type` 保持原样，隐藏改用 `hidden` + `computedDisabled`，
  恢复时一并还原。

### 变更 / Changed

- 体检报告新增 **工具栏文字实测**：把底部圆形开关那一段真正调用的
  `fillText(文字, 字体, 对齐, x, y)` 全部记进 `node.__wpsLastToolbarText`。
  实机上"文字糊成一团"时，截图分不清是字号、对齐还是画了两遍，这份记录是铁证。
- 工具栏文字的绘制统一走内部 `tintDraw()`，每一笔都显式设置
  `font` / `textAlign` / `textBaseline`，不再依赖外部 ctx 的残留状态。

### 测试 / Tests

- 两套冒烟测试新增 `isHidden()` / `describeHidden()` 辅助：可见性现在有
  `type==="hidden"`、`hidden`、`computedDisabled` 三条判据，**只认 `type`
  会在插件改用 `hidden` 之后假失败**（本轮就踩了这个坑）。
  断言失败信息里会打印三个字段的实际值，方便一眼看出是哪条不满足。

## [0.12.2] —— 让插件自己诊断"按钮去哪了"

0.12.1 修掉了 `computeSize()` 拿到 `NaN` 那条路，但实机上按钮仍然不显示，
说明还有别的坏法，而**光看代码和截图都判不出来**。这一版不再猜，改成让插件
把"真实布局是什么样"打出来。

### 新增 / Added

- **运行时体检 `__wpsDiag()`**：把节点尺寸、清爽模式状态、面板行模型、每个行的高度、
  面板控件 `computeSize()` 的返回值、每个控件按钮的 `{序号, 名称, 按钮id, 类型, hidden, y,
  computedHeight}`、面板几何（行矩形 / 圆形开关矩形 / 表头 / 底部条）汇成**一份纯文本报告**。
  加载后自动在 3 秒和 8 秒各跑一次（对比两份能看出布局是不是在抖），
  报告同时存进 `globalThis.__wpsLastReport`，控制台复制粘贴即可。
- **记录真实绘制事实**：`drawPanel` 每次绘制都把 `{widgetWidth, panelWidth, drawY,
  panelHeight, nodeSize, widgetCount}` 写进 `node.__wpsLastDrawFacts`。
  "面板到底有没有被画过、拿到多宽"这种问题，只有真机数据能回答。
- **布局自愈兜底**：每次刷新后核对一遍控件布局，一旦发现有按钮的 `y` 不是有限数、
  或被挤到节点高度之外，就清掉 ComfyUI 缓存的布局结果（`computedHeight` / `y` / `last_y`）
  并强制重排一次，同时把原因记进 `node.__wpsLastHeal`。
  即使坏法还没找到，界面也能自己恢复；而"坏在哪一步"会被完整记录下来。
  开机第一帧（`computedHeight` 还没被 arrange 写过）不参与判断，避免误报。
- 底部条的文字绘制前显式重设 `ctx.textAlign` / `ctx.font` / `ctx.textBaseline`，
  画完再恢复 —— 以前是复用外部传进来的 `ctx` 却假设了对齐状态，
  圆形开关的说明文字因此画成一团重叠的字。

### 测试 / Tests

- `_smoke_v7.mjs` 增加「布局自愈兜底」段：未 arrange 过时不误报、布局正常时不误报、
  按钮被挤出节点时能发现、`y` 变成 `NaN` 时能发现、隐藏按钮不计入异常、
  真实节点布局自洽。


## [0.12.1] —— 修复"按钮整排消失"的真凶：computeSize 拿到 NaN

### 修复 / Fixed

- **「新增预设」以下所有按钮统统看不见（真凶找到了）**：
  ComfyUI 布局控件时调用的是 **`computeSize()`，不传宽度参数**：

  ```js
  // settingStore-*.js 里的 _arrangeWidgets
  for (let e of o) if (e.computeSize) { let t = e.computeSize()[1] + 4; e.computedHeight = t; i += t }
  let l = n; for (let e of o) e.y = l, l += e.computedHeight ?? 0;
  ```

  而面板控件的 `computeSize(width)` 里写的是 `width - 20`，`width` 是 `undefined`，
  于是宽度那一项算出 **NaN**，整个返回数组作废 → `computedHeight` 变 NaN →
  `e.y = l` 一路累加成 NaN → **它后面每个控件的 y 全是 NaN，画不出来**，
  节点还按 `l` 去 `setSize`，于是留一大片空白。
  这解释了全部现象：为什么最上面的 `新增预设` 在（它排在 NaN 之前）、
  为什么"从来没见过完整的一排"、为什么节点下面空一大块。

  修法是给宽度兜底，绝不让它变成 NaN：

  ```js
  computeSize(width) {
    const w = Number.isFinite(width) ? width : (Number.isFinite(node?.size?.[0]) ? node.size[0] : 300);
    ...
  }
  ```

- **隐藏按钮恢复时留下"0 高"残影**：`applyCrudVisibility` 的恢复分支原来只
  `delete widget.computeSize`，而隐藏期间算出来的 `computedHeight = 0` 还挂在控件上，
  ComfyUI 会继续按 0 高布局。现在会先存下**原始** `computeSize` 再原样还原，
  同时清掉 `computedHeight`、`y`、`last_y` 这几个缓存字段。
- **圆形开关旁的说明文字压到圆上**：文字画到一半才发现超宽，直接盖住了圆。
  现在改成先量宽度、给文字留出预算，放不下就退到短文案「清爽模式」/「完整模式」，
  再放不下就只留圆本身。

### 新增 / Added

- **`__wpsLayoutCheck(node)`**：照着 `_arrangeWidgets` 走一遍，按**真实调用方式**
  （`computeSize()` 不带参数）检查每个控件的宽高和累加 y 是不是有限数，返回问题清单。
- **`__wpsDiag()`**：运行时体检。在浏览器控制台执行即可，会打印节点尺寸、清爽模式状态、
  行模型、面板的 `computeSize()`、**每个控件按钮的完整布局表格**（类型 / 隐藏 / y / last_y /
  `computedHeight`）以及面板几何，最后给出结论。以后"按钮看不见"这类问题直接看它。
- 插件加载 3 秒后自动做一次布局自检，有问题就在控制台点名，不用等肉眼发现。

### 测试 / Tests

- **补上了"测试全绿但实机全废"的盲区**：两套测试新增「控件布局链路（真实调用方式）」段，
  改为按 ComfyUI 的方式调 `computeSize()`（不传参数）再断言宽高有限。
  已验证是**载荷性**断言 —— 把修复退回成 `const w = width;` 会立刻报
  `FAIL 面板控件按真实方式取宽高都是有限值 -> [null,85]` 与 `RESULT: 2 FAILURE(S)`。

## [0.12.0] —— 几何唯一来源 / 缺失节点带名字 / 面板底部圆形开关

### 修复 / Fixed

- **画布上的红点"时灵时不灵"**：命中区原本是绘制时顺手写在 `node.__wpsMissingRects` 上的，
  而判定发生在下一次点击 —— 只要中间重绘过、或坐标系换了基准，命中区就是过期的。
  现在新增 **`panelGeomOf(node)` 作为面板几何的唯一来源**，绘制和命中都从它实时算，
  不再有任何绘制期缓存。
- **缺失节点弹窗只显示编号**：以前存的是 `"KSampler#4"` 这样的字符串，编号对不上任何东西。
  现在记录改成 `{ id, type, title }`，弹窗列出**当初记录时的节点名字**，
  即使节点已被删掉也认得出来。旧数据读取时自动升级。
- **「忽略这条记录」点不掉红点**：这条路径还在按字符串切 `#` 取编号，
  对象条目一个都摘不掉。已改用 `nodeInfoOf()` 统一取值。
- **新增预设后其它预设的子模式整片消失**：展开状态原来只认"当前生效的那条"，
  一新建预设，之前展开的全被收起，看着像"全被关掉了"。
  现在**每条预设各自记展开状态**，新建后原来的依旧展开着。

### 变更 / Changed

- **清爽 / 完整模式开关改成圆形按钮**，画在预设列表下方、原生按钮上方：
  清爽模式是实心绿圆（`▣`），完整模式是空心灰圆（`⤢`），
  圆右边写着当前模式和一个快捷键提示。表头那条不再放它，腾出的空间留给了状态文字。
- 快捷键动作从三选一改为**二选一**（清爽模式 / 整个面板收起）。
  想彻底不用快捷键，把键清空即可 —— "关闭快捷键"这个选项是多余的。
- 移除了「在面板上显示清爽切换按钮」这个开关：按钮现在固定在面板里。
- **按钮按用途配上分组底色**，让几块功能一眼分得开：
  新增（蓝灰）/ 记录·删除（琥珀·暗红）/ 上一个·下一个（中性深灰）/ 设置（更暗）。
  原生控件无法做出真正的两列或额外间距 —— ComfyUI 按 `last_y` 逐个向下堆叠，
  改 `y` 会被重新布局覆盖，所以"并成一排"没有实现，改为用颜色分块。
- 按钮名收紧：`🗑 删除所选 / Delete Selected` → `🗑 删除 / Delete`。
- **设置面板排版再放大**：标题 16px → 19px，小节标题 14px → 16px 并提亮，
  间距进一步收紧（区块外边距 18px → 12px，选项间距 9px → 6px）。
- 节点宽度改为按**最长的双语按钮名**计算，保证中英两行都不会被挤压。

## [0.11.1] —— 修复画布点击命中 / 状态文案与配色 / 设置面板排版

### 修复 / Fixed

- **画布上的按钮点不动（本次最大问题）**：缺失节点红点、清爽模式开关都点不开。
  根因是坐标基准——`drawPanel` 用的是"面板局部坐标"（从 0 起算），
  而 `mouse()` 回调在不同 ComfyUI 版本里给的是"画布内部坐标"（多了控件在节点内的纵向偏移）。
  现在两种解释各自算一遍，**谁落在面板实际高度内就信谁**，不再靠猜。
  测试也补上了带偏移的用例（原先一直喂偏移 0，等于漏测）。
- 缺节点弹窗可能静默失败：`ComfyDialog` 构造或填充内容出错时什么都不弹。
  现在任何异常都回退到内置遮罩，保证点了一定有反应。
- **选中行的状态点变成灰色**，看着像"没有状态"。现在保持本色（暗红 / 黄 / 绿）。
- **新建预设后其它预设集体变黄**：原先"记录了之后又新增节点"也算改动，
  于是一新建，所有已记录节点都成了"新节点"。该规则已移除。
- 缺节点状态的按钮颜色（绿）与表头文字（黄）不一致，已统一为琥珀色。

### 变更 / Changed

- 状态文案"有改动"改为**"待记录"**（表头、说明、注释同步）。
- **设置面板重排**：字号从 11px 提到 13px，标题 14/16px，压缩间距与留白，
  logo 卡片、单选/复选、按钮组改成统一样式（原先内联样式又小又散）。
- 方形 logo 重切：自动识别 X 图形边界后按正方形裁切，不再出现大片空白。
- 快捷键动作里"收起 / 展开整个面板"补了说明，标明是高级用法。

## [0.11.0] —— 三态记录按钮 / 清爽切换按钮 / 作者信息 / 全画布绘制

### 新增 / New

- **「记录当前」按钮三态**，一眼看出该不该记：
  | 状态 | 表头 | 按钮 | 颜色 |
  |---|---|---|---|
  | 未记录（新建即此态） | `● 未记录 · 当前 2` | `● 记录当前 / Record` | 暗红 |
  | 有改动 | `● 有改动 · 当前 2` | `● 记录改动 / Record Changes` | 黄 |
  | 已记录 | `● 已记录 · 当前 2` | `● 覆盖 / Overwrite` | 绿 |
  | 缺节点 | `● 有改动(缺节点) · 当前 2` | `● 覆盖 / Overwrite` | 红 |

  判断方式：把当前画布逐节点（mode / bypass / 参数值 / 节点增删）与该预设的快照比对。

- **清爽 ↔ 完整模式切换按钮**（表头右侧，画布绘制 + 行级命中），文案随状态变化：
  完整模式时显示 `清爽模式 / Compact`，清爽模式时显示 `完整模式 / Full`。
  快捷键 `Alt+X` 做同一件事。设置里可取消勾选把它隐藏，只留快捷键。

- **设置窗口**按你的要求重排：
  ① 快捷键（动作三选一：清爽切换 / 收起面板 / 关闭）+ 清爽按钮显示开关
  ② 作者：**X-WIDE（本版本）** 与 **CarlMarkswx（原作者）**，各带可点链接，
     并写明「本版本是在原作者作品基础上的升级版本，遵循 GPL-3.0 继续开源」
  ③ 署名与 logo
  ④ 最下面一行版本号 + 当前快捷键 + GPL 说明

- **右键菜单**：`⚙ 设置 / Settings`、`ℹ 打开作者主页 / Author Page`、
  `ℹ 关于 / About v0.11.0`。

- 7 个控件按钮**中英同写**。

### 变更 / Changed

- **「＋ 新增预设」不再自动记录**：新建后是"未记录"（暗红），
  由你摆好画布后自己点「记录当前」。
- **浮层彻底退出关键路径**：行尾状态点、缺失节点标记、清爽切换按钮全部改为
  **画布直接绘制 + 行级命中**。浮层这一层在真实 ComfyUI 里会整层失效，
  之前几版的"看得见点不着"都源于此。
- 缺失节点改为**每次刷新轻量核对**（只判断 id 是否存在），
  所以打开工作流后行尾的暗红点就会正常出现，不必先套用一次预设。

### 修复 / Fixed

- **打开设置窗口会把作者主页链接清空**：`commitBrand` 在初始化时无条件用
  输入框的值覆盖配置，取不到元素时就写成了空字符串。
  现在只在元素存在时更新，并保证空值回退默认值。
- 缺失节点信息在行模型之后才计算，导致行尾暗红点晚一拍甚至不出现。现在先核对再建模型。

## [0.10.0] —— 功能按钮改回节点原生控件（放弃浮层方案）

### 修复 / Fixed

- **按钮、红点、开关整排不显示**（严重回归，已根治）：
  从 0.5.0 起，功能按钮改成了"浮在画布上的 HTML 按钮"。
  这套方案依赖 DOM 测量值定位，在真实 ComfyUI 里一旦失配，整排按钮就会消失，
  而且连"设置"入口也一起消失，用户没有任何办法把界面调回来。
  本地测试装置无法复现真实环境的差异，导致连续几版反复出问题。

  **现在把功能按钮全部改回节点自带按钮控件**（`addWidget("button", …)`）：
  由 ComfyUI 自己布局与绘制，不依赖任何坐标换算，永远显示、永远可点。
  设置按钮同样如此，因此**不可能再出现"进得去出不来"**。

- 快捷键默认动作改为 **收起 / 展开整个面板**，不再去改按钮显隐 ——
  "按一下就找不到按钮"是个糟糕的默认行为。

### 变更 / Changed

- 7 个控件按钮（追加在末尾，不影响 `preset_index` 的序列化位置）：
  `＋ 新增预设` `＋ 新增子模式` `● 记录当前` `🗑 删除所选` `◀ 上一个` `▶ 下一个` `⚙ 设置`
- 清爽模式仍可用（`Alt+X` 或面板开关），但**设置按钮永不隐藏**。
- 浮层只保留三类**非关键**元素：行尾缺失节点红点、清爽模式开关、署名徽章。
  即使浮层异常，核心功能与所有按钮都不受影响。

## [0.9.0] —— 设置按钮移到表头常驻 + 宽度基准统一

### 修复 / Fixed

- **清爽模式下设置按钮看不到**：上一版把它放在面板底部的"迷你底栏"里，
  但那块区域在真实环境里没能正确落位，结果底栏一片空白、也没有任何出口。
  现在 **设置按钮固定在表头行**（版本号左边），和"清爽模式"开关同一行 ——
  这一行任何时候都画得出来，不受工具栏布局影响，清爽模式下也一定可见。
- 底栏简化为**只有两种情况**：正常模式整条工具栏、清爽模式完全没有（高度归零）。
  去掉了"迷你底栏"这个中间态，**不可能再出现空白底栏占位**。
- **工具栏宽度基准不一致**：换行计算用了 `widgetWidth - 20`，
  而高度计算又在此基础上再减一次，两处算出的行数可能不同，
  导致工具栏被裁掉或留出大片空白。现在统一由 `panelContentWidth(node)`
  提供唯一宽度来源，换行、高度、面板高度三处共用。

### 变更 / Changed

- 设置按钮从工具栏第四组移出，独立为表头常驻按钮（图标 `⚙`，悬停有完整说明）。
- 工具栏恢复为三组：新增 / 记录 / 切换。

## [0.8.0] —— 行首序号回归 + 设置按钮常驻

### 修复 / Fixed

- **进入清爽模式后没有任何出口**（我上一版的设计失误）：
  设置按钮原本在工具栏里，被清爽模式一起隐藏了，于是用户按下快捷键后
  既看不到按钮、也没法把工具栏调回来。
  现在 **`⚙ 设置` 常驻**——清爽模式下改为固定在面板底部的迷你底栏里，
  永远能点开设置把工具栏恢复。
- **行首序号丢失**：上一版把每行开头的编号去掉了，列表变得不好认。
  现在恢复为「序号 + 名字」两段显示：

  ```
  ▶ 0    _生图模式
    0.1  官方提示词优化 开
    1    图像编辑模式
    2    Preset 2 预设
  ```

  序号用等宽粗体、颜色比名字淡一档，方便和 `preset_index` 对照；
  面板被拉得很窄时自动退回只显示名字。

### 变更 / Changed

- 面板底部区域统一为"底栏"：正常模式放整条工具栏，
  清爽模式只放设置按钮（迷你底栏），两种情况下面板高度都自动贴合。

## [0.7.0] —— 浮层定位改用画布变换 + 版本号显示

### 修复 / Fixed

- **浮层跑到画面左上角**（关键，已根治）：
  之前把"自绘控件画布元素的 `getBoundingClientRect()`"当作定位基准。
  但 ComfyUI 在重建 DOM widget 时，这个元素会短暂返回 `(0, 0)`，
  于是所有按钮被定位到画面左上角，和面板彻底分家。
  现在改为用 **ComfyUI 自己拖节点时用的那套画布变换**（`ds.offset` / `ds.scale`）计算基准，
  不再依赖任何 DOM 测量值。
- 控件的实测值只在**与画布变换吻合**时才被采信（容差随缩放自适应）；
  不吻合就记录原因并回退到画布变换。判断依据可在控制台用 `__wpsOverlay.lastReject` 查看。
- 新增 `__wpsOverlay.info()` 自检：一行输出基准点、缩放、被拒绝的测量值、各按钮坐标，
  出问题时一眼能定位。

### 新增 / New

- **版本号显示**：面板表头右侧显示 `v0.7.0`，设置界面标题旁也显示，
  方便确认浏览器里跑的到底是哪一版。
- `PLUGIN_VERSION` 常量与 `pyproject.toml` / `__init__.py` 的版本号保持一致（三处同步）。

## [0.6.0] —— Logo 署名徽章

### 变更 / Changed

- **快捷键默认动作改为「切清爽模式」**：按 <kbd>Alt</kbd>+<kbd>X</kbd> 现在是收起 / 展开
  整条工具栏（只留预设列表），而不是把整个面板收掉——这才是日常最常用的动作。
- 设置里新增 **「快捷键做什么」** 二选一：
  - `进入 / 退出清爽模式`（默认，推荐）
  - `收起 / 展开整个面板`（节点只剩标题栏，保留给需要完全腾出画布的场景）
- 面板上的「清爽模式」开关与快捷键共用同一套逻辑（`toggleCompactMode`），行为完全一致。

### 新增 / New

- **可点的署名徽章**：面板表头左侧出现一个白色小徽章，显示 **X-WIDE logo**，
  点一下打开作者主页（默认 B 站 `space.bilibili.com/374064919`）。
  白色底板是因为 logo 原图是白底不透明 PNG，做成徽章样式既贴合又清晰。
- 设置里可改三项：**署名文字**、**跳转网址**、**logo 图片路径**。
  - logo 路径留空 → 自动回退成文字徽章。
  - 支持插件内相对路径（如 `./logo_xwide.png`）或完整网址。
  - 设置里会实时提示当前用的是图片还是文字、网址是否合法。
- 随插件附带两个切好的 logo 资源：
  - `web/logo_xwide.png`（600×300，X 图形 + X-WIDE 字）
  - `web/logo_xwide_icon.png`（128×128，只有 X 图形，想更小可以填这个）

### 关于 B 站地址 / About the URL

`space.bilibili.com/374064919` 里的数字是**账号 UID，永久不变**（改昵称也不影响），
所以这个地址可以长期使用。原来链接里的 `?spm_id_from=…` 只是流量来源追踪参数，
去掉更干净，已改用不带参数的地址。

### 修复 / Fixed

- **浮层整体错位、盖住预设列表**（关键）：
  `addCustomWidget` 的绘制坐标系原点是**这个自绘控件自己的画布元素**，不是节点左上角。
  上一版却在浮层定位里又加了一次 `node.pos`，等于把节点位置算了两遍，
  结果工具栏和红点整体偏移一百多像素、压在列表和表头上。
  现在改为以控件画布的 `getBoundingClientRect()` 为基准换算，
  浮层与画布上的槽位严格对齐（已加回归断言锁住）。
- 顺带修掉"清爽模式看起来有两个"：画布上的深色槽与 HTML 按钮错位后就看成两个了，对齐即恢复正常。
- 署名从图片切回文字时，徽章会变成空白（清理图片后没把文字补回去）。

### 安全 / Security

- 跳转地址**只放行 `http` / `https`**，`javascript:` 之类的伪协议会被拒绝并提示。
- 点击处理里**实时读取配置**而不是闭包捕获，避免"改完设置到下次重绘之间"点它时
  用旧地址绕过校验。

## [0.5.0] —— 快捷键 + 设置面板 + 缩放上限

### 新增 / New

- **快捷键开关面板**：默认 <kbd>Alt</kbd>+<kbd>X</kbd>，在 ComfyUI 页面里任何工作流中都能
  一键**收起 / 展开**面板（收起后节点只剩标题栏）。在输入框里打字时不会抢键。
- **设置面板**（工具栏最右侧 `⚙ 设置`）：
  - **自定义快捷键**：点输入框直接按组合键录制，实时显示冲突提示；
    可一键「清除快捷键」或「恢复默认」。
  - **冲突提示分三类**：
    - `系统/浏览器保留` —— 例如 <kbd>Alt</kbd>+<kbd>Space</kbd>（Windows 窗口菜单）、
      <kbd>F5</kbd>、<kbd>Ctrl</kbd>+<kbd>W</kbd>，按了根本到不了页面；
    - `与 ComfyUI 冲突` —— 例如 <kbd>Ctrl</kbd>+<kbd>Enter</kbd>（执行队列）、
      <kbd>Ctrl</kbd>+<kbd>S</kbd>（保存）；
    - `容易误触` —— 例如 <kbd>Delete</kbd>、空格、无修饰键的组合。
  - **浮层缩放范围**：上下限可调，默认 `0.8 ~ 1.4`。
- 设置存在浏览器 `localStorage`，**所有工作流共用**（偏好属于人，不属于某个工作流）；
  预设内容仍然各自跟着自己的工作流走。

### 修复 / Fixed

- **浮层在画布放大时变成巨块挡住面板**：上一版让浮层完全跟随画布缩放，
  画布放到 3x 时按钮跟着放大 3 倍，把节点整个遮住。现在反向缩放被夹在
  `scaleMin ~ scaleMax` 之间，放大到很大时保持固定屏幕尺寸，缩得很小时也不会小到点不中。

### 变更 / Changed

- 工具栏新增第四组 `⚙ 设置`。节点较窄时按钮会在组间自动折行。

## [0.4.0] —— 缩放跟随 + 工具栏重设计 + X-WIDE 署名

### 新增 / New

- **节点搜索别名**：两个节点都加了 `SEARCH_ALIASES`，在节点搜索框里输入
  `xwide` / `x-wide` / `x wied` / `X-WIED` / `预设` / `子模式` 都能直接搜到。
- **署名**：显示名改为 `X-WIDE Preset Switch 预设开关` 与
  `X-WIDE Preset Group Editor 分组面板`，分类移到 `X-WIDE/Preset`。
  节点**类型名不变**（`PresetSwitch` / `PresetGroupEditor`），老工作流照旧可用。

### 变更 / Changed

- **工具栏重新设计**：原来六条等宽大按钮改成一组紧凑的小按钮，按用途分成三组、
  组间留空隙，一眼能看出归类：
  - `＋ 预设` `＋ 子模式` —— 新增类
  - `● 记录当前` `🗑 删除` —— 记录类，其中**「记录当前」用琥珀色高亮**，因为最常用
  - `◀` `▶` —— 前后切换，收成两个小箭头，不再占一整行

  每个按钮都有悬停说明。工具栏比原来矮了约 60%，面板整体更紧凑。
  若节点被拉得很窄，按钮会在**组与组之间**自动折行，不会被节点边界裁掉。
- 面板行高 22 → 26，红点直径 8 → 12（点击区 20），行间交替底色保留。
- 新增节点时默认宽度撑到 480，保证工具栏一行放得下。

### 修复 / Fixed

- **浮层不跟随画布缩放**：红点、清爽模式开关、工具栏此前按屏幕坐标定位但没做缩放补偿，
  放大画布时它们会显得又小又错位。现在位置与尺寸都按 `ds.scale` 同步缩放，
  视觉大小和点击区域在任何缩放下都与节点一致。
- 工具栏布局里变量名覆盖导致的换行判断错误（按钮会全部叠在同一行并被裁掉）。
- 工具栏同步时把字符串当成对象取 `.id`，导致按钮根本创建不出来。

### 兼容性提示 / Compatibility

- 老工作流可直接用；预设记录格式未变（`STORE_VERSION` 仍为 3）。
- 分类与显示名变了，所以节点在菜单里的**位置**会移到 `X-WIDE/Preset`，
  但已保存工作流里的节点不受影响。

## [0.3.0] —— 子模式 + 缺失节点提示 + 清爽模式

### 新增 / New

- **子模式（Sub-mode）**：每个顶层模式下面可以挂若干子状态，编号形如 `0` / `0.1` / `0.2`。
  适合"生图模式 → 官方提示词优化开 / 关"这类需求：
  - 点父模式行：恢复父模式记录的状态，并展开它的子模式。
  - 点子模式行：**先恢复父模式，再叠加该子模式记录的差异**，所以子模式是一种"增量覆盖"。
  - 面板上的三角只负责展开 / 收起，不会改变当前生效的模式，避免误触。
  - 新增 `Add Sub-mode 新增子模式` 按钮，把当前画布状态存成当前模式的子模式。
- **缺失节点红点提示**：记录预设时会记住每一行快照来自哪个节点（`node_ids`）。
  套用预设时，如果某个被记录的节点已经从画布里删掉：
  - 该预设行末尾出现**红点**，多个缺失时旁边标数量。
  - **鼠标悬停**红点：提示"缺少 N 个节点：类型A、类型B…"。
  - **点击**红点：弹窗列出缺失节点的类型与 ID，可复制清单去把节点加回来。
  - 弹窗内一键 **「忽略这条记录（去掉红点）」**：确认这些节点不再需要后，把它们从该预设
    的记录里摘掉，红点消失，之后不再提示。若再次记录该预设，提示状态自动重置。
- **清爽模式**：面板右上角的小开关，一键隐藏
  `Add Preset` / `Add Sub-mode` / `Record Current` / `Delete Selected` / `Prev` / `Next`
  六个按钮，只留下预设浏览器面板，界面更干净。开关状态随工作流保存。

### 变更 / Changed

- 面板改为「文件夹式」两栏布局：左边展开三角，中间预设名，右边红点状态位；行与行之间加浅色
  交替底色，选中行仍为灰底黑字。
- 预设标识由纯数字扩展为数字 / 数字.数字（`0`、`0.1`），`preset_index` 仍只保存顶层序号，
  因此**老的连线和已保存工作流继续有效**。
- 删除父模式会连同其子模式一起删除，其余顶层模式序号自动前移；删除子模式后同级的序号自动补位。
- 拖拽排序改为同层内重排（父模式和父模式换、子模式和同父的兄弟换），跨层拖拽会被拒绝。
- `Prev` / `Next` 按钮现在按"父模式 → 它的子模式 → 下个父模式"的顺序遍历。
- 存档结构版本号 `STORE_VERSION` 由 2 升到 3。

### 修复 / Fixed

- **致命**：修复 `console.warn([${EXTENSION_NAME}] ...)` 这处语法错误——它写成数组字面量而非
  模板字符串，导致整个脚本解析失败、`registerExtension` 从未执行，节点上不出现任何按钮与面板，
  控制台也不会打印 `loaded`。这是"按钮全都不见了"的真正原因。
- 修复自建面板被误当作节点参数写入预设快照的问题（面板 widget 现在标了 `__wpsPresetPanel`，
  快照时跳过）。
- 修复面板行命中区在重绘前被清空、导致点击落空的问题：命中区改为按面板模型即时计算。
- 修复 `__wpsActiveKey` 记账过期，导致点父模式行无法从子模式切回去的问题。
- **红点与清爽模式开关点不动**：`addCustomWidget` 收到的鼠标坐标是 DOM 元素的
  `offsetX/offsetY`，与画布坐标不在同一坐标系，靠 canvas 做精确区域命中不可靠。
  现改为**真正的 HTML 浮层按钮**（绝对定位覆盖在画布上，每帧跟随平移缩放），
  点击、悬停提示、弹窗全部交给浏览器原生处理，不再依赖画布坐标系。
  同时红点由 4px 加大到 **6px 直径 / 20px 点击区**，更容易点中。
- 清爽模式改为**真正从 `widgets` 数组移除**那六个按钮（不再依赖 LiteGraph 是否尊重
  `type:"hidden"`），节点尺寸跟着面板高度重算，面板真正变紧凑。
- 节点被删除时，其浮层按钮一并清理（`onRemoved`）。
- 新增调试入口 `window.__wpsOverlay`，可在浏览器控制台查看浮层按钮状态。

### 兼容性提示 / Compatibility

- **老工作流可直接用**：0.2.0 的预设记录会在下次载入时自动补出 `node_ids`，
  无需重新记录；缺失节点检测对老记录同样生效。
- 从 0.1.0 升级仍需重新 `Record Current`（旧预设没有 widget 数据）。
- **不要和原版同时安装**：两者注册的节点类型名相同，同时安装会出现注册冲突。

## [0.2.0] —— Preset Switch Plus

这是 `comfyui-preset-switch-plus` 的首个版本，基于
[CarlMarkswx/comfyui_workflow_preset_switch](https://github.com/CarlMarkswx/comfyui_workflow_preset_switch) 0.1.0 修改而来。

### 新增 / New

- **记录并还原 widget 参数值**：预设快照里新增 `widgets` 字段，保存预设时把每个节点上的
  widget 参数值一起存下来，切换预设时一并恢复。
  这样"开关状态 + 参数值"可以一次切换，不用再手动改好几个开关。
- 自动跳过不该记录的 widget：
  - `preset_index` 自身
  - 前端动态生成的预设按钮（`__wpsDynamicPresetItem`）
  - 值为函数的 widget
- 容错处理：单个 widget 还原失败只打警告，不影响其他节点。
- 存档结构版本号 `STORE_VERSION` 由 1 升到 2。

### 保持 / Kept

- 节点类型名不变（`PresetSwitch` / `PresetGroupEditor`），原版工作流可直接迁移。
- `Preset Group Editor` 全部功能原样保留。

### 兼容性提示 / Compatibility

- **升级后需要重新 `Record Current`**：0.1.0 保存的旧预设里没有 widget 数据，
  只有 bypass 状态，所以请对每个预设重新记录一次。
- **不要和原版同时安装**：两者注册的节点类型名相同，同时安装会出现注册冲突。
