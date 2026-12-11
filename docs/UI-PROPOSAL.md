# 会话同步插件 UI 方案（仿归档插件 / 插入设置页）

## 目标
把当前「输入框下控制条」的交互，改为在 **DSH 设置页中增加一个「会话同步」分区**，视觉与交互仿照已安装的 `@michengai/dsh-archive-manager`（归档插件）。原型图见 [ui-prototype.html](./ui-prototype.html)（浏览器直接打开）。

> 说明：本模型无法读取用户提供的截图（无图像输入能力），因此设计依据是本机安装的归档插件**真实源码**：`C:\Users\Administrator\.dsh\profiles\desktop\node_modules\@michengai\dsh-archive-manager\lib\client.js` 与 `sidebar-entry.js`。其分区注册方式、CSS 类名、设计变量、字号行高一并沿用。
>
> 原型文件：`docs/ui-prototype.html`（设置页分区）、`docs/ui-sidebar-prototype.html`（侧边栏展示）。两者均为自包含 HTML，可在侧边栏直接预览。

## 一、插入设置页的机制（已验证）

归档插件用 `slots` 注入设置分区，会话同步插件照做：

```js
// client.js —— 注册设置分区
const NS = 'session-sync.ui';
return {
  inject: ['slots', 'locale', 'remote', 'remote.commands'],
  apply(ctx) {
    // 1) 注册文案
    ctx.effect(() => ctx.locale.register(NS, dict), 'session-sync: locale');
    // 2) 注入设置分区（owner 声明后回调触发）
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: 'session-sync',
          order: 46,                      // 归档插件 order:45，紧随其后
          label: () => ctx.locale.bind(NS)('section.title'),  // "会话同步"
          icon: 'sync',                   // 或复用 'archive' 风格的内置图标
          locale: NS,
          inject: (/* sessionId 不适用：设置分区无会话上下文 */) => ({
            run: (line) => ctx.remote.commands.execute(activeSessionId, line, []),
          }),
        },
        SyncSection                       // React 组件
      )
    );
  },
};
```

关键点：
- `settings.section` 是 DSH 设置页的**列表槽**（归档、成本统计等插件都注入这里）；`order` 决定排序。
- 分区图标走 `settings.section.icon`（可选，和归档插件一样）。
- 插件自身配置页可再注入 `plugins.bundle.config`，放一个「入口位置」开关（设置页 / 侧边栏 / 两者）——归档插件已有此模式，见其 `sidebar-entry.js` 的 `ArchiveBundleConfigCard`。
- **Host↔UI 桥接不变**：设置页执行的动作仍通过 `ctx.remote.commands.execute(sessionId, '/session-sync ...', [])` 调用宿主斜杠命令，宿主与 Agent 工具共用同一个 `runAction()`。设置分区没有 current session，按钮需在一个已打开的交互会话里执行；无会话时给出明确提示（沿用归档插件 `errorMessage` 行的样式）。

## 二、UI 结构（对齐归档插件的 DOM/CSS 词汇）

原型图按归档插件的 `.dsham_settings*` 结构重做。**设置页原型（`ui-prototype.html`）经多次收敛，现仅保留「连接配置」一张卡片**：拉取 / 推送面板、自动化与入口面板均已移除，会话的拉取 / 推送操作全部放在侧边栏面板（`ui-sidebar-prototype.html`）。下表与下文描述的是**侧边栏面板**中的拉取 / 推送组件结构（历史上设置页曾有 4 组卡片）：

| 分组 | 内容 | 对应归档插件元素 |
| --- | --- | --- |
| ① 连接配置 | 媒介（Git / Gitee）分段控件、中转目录、仓库地址、分支、本机标识 | `settingsGroup` + `settingsRow` + `SegmentedControl` |
| ② 拉取（原名「可拉取的会话」，置于「推送」之前） | **选项前置**：「拉取附件」**勾选框（Checkbox，默认勾选，勾选框在文字前）**（**已去掉「随会话一并恢复附件」说明文字**）；头部显示**已选 N / 总数**（同推送方式）；**工具栏**：搜索框 + 刷新 / 拉取所选 / **批量删除**（**已去掉时间排序选项，默认按时间降序**）；**平铺会话列表（不再按工作区分组，HTML 已按时间降序排列）**：每行显示会话标题 + 时间 + UUID（等宽小字，**时间与 UUID 在列宽不足时自动换成两行**）+「拉取」按钮 + 行末勾选框（**行上不放删除按钮**）；**必须严格点击标题文字本身才弹详情弹窗（用 Range 测量文字宽度排除文字右侧空白区），点击行其他位置＝切换勾选**；批量删除带**二次确认弹窗**（说明「仅从同步索引移除，不删除本机原始会话文件」） | `settingsRow.optRow`、`.ckLabel` 勾选框、`settingsToolbar`、`settingsSearch`、平铺 `.prow` 列表、模态框（详情 + 删除确认） |
| ⓪ 推送（合并原「同步操作」+「推送配置」） | **「同时同步附件」勾选框（Checkbox，默认不勾选，勾选框在文字前）+「附件最大上限」（默认 50 MB/文件）显示在同一行（列宽不足时自动换成两行）**（**已去掉「附件设置」与「是否同步 / 单文件大小上限」说明文字**）；**搜索框**（标题/uuid/工作区）+ **「推送所选」按钮** + 「状态」按钮；**按工作区（cwd）分组勾选会话**（勾选工作区即全选其下会话，工作区可折叠/展开，实时显示已选 N/总数；**默认所有工作区收起且全部未勾选，初始为「已选 0 / 总数」**）；**数据行行高与拉取一致（设置页 52px / 侧边栏 44px），点击行任意位置（除勾选框外）＝切换勾选**；底部结果回显区 | `settingsRow`、`.ckLabel` 勾选框、`inlineUnit`、`settingsToolbar`、`settingsSearch`、`wsGroup`/`wsHead`/`wsSessions` 分组树 |
| ③ 自动化与入口 | 自动推送周期（分钟，0=关闭）、自动提交开关、入口位置（设置/侧边栏/两者） | `settingsRow`、`SegmentedControl` |

> 会话的拉取 / 推送操作全部移到侧边栏面板（`ui-sidebar-prototype.html`）。以下卡片说明描述的是侧边栏面板中的拉取 / 推送组件结构。两个原卡片「同步操作」与「推送配置」已**合并为单一「推送」卡片**：「附件设置」（同时同步附件开关，默认关 + 附件最大上限输入框）置于**同一行**（数据列表配置恢复上一版本），其后是搜索 + 操作按钮 + 工作区树，结果区置底。「可拉取的会话」已改名为「拉取」并前移到「推送」之前，列表改为**平铺条目**（去掉工作区分类），新增**时间展示**（默认按时间降序，**已去掉时间排序选项**）、**批量删除及二次确认弹窗**。「拉取附件」「同时同步附件」均由 Radio → 下拉 → 开关（Switch）→ 最终改为**文本前勾选框（Checkbox，拉取默认勾选 / 推送默认不勾选）**；交互上**仅点击标题文字弹详情，点击行其他位置切换勾选**。推送数据行**行高收紧并新增点击行切换勾选**。侧边栏原型保持一致（侧边栏仅有拉取与推送两张卡片）。

**列表面板滚动**：拉取列表面板（`.flatlist`，设置页 max-height 320px / 侧边栏 300px）与推送工作区树（`.wsTree`/`.tree`，设置页 360px / 侧边栏 340px）均在内容超出时显示**侧边垂直滚动条**（`overflow-y:auto` + `overscroll-behavior:contain`），采用细滚动条样式（WebKit `::-webkit-scrollbar` 8px + Firefox `scrollbar-width:thin`），主题色随 `--dsw-alias-border-l3`。

**行布局细节**：推送工作区树的**勾选框统一放在行末**（工作区头的勾选框在最右，会话行勾选框也在最右）。**工作区分组以工作区名作为分组标题**（取 cwd 的最后一段，如 `deepseek-harness-workspace`、`LC-HCM`、`Administrator`），**完整路径放在标题下方另起一行**（小字灰色，可省略显示）；▼ 折叠箭头与图标在标题左侧，会话数在中部。会话展示区相对工作区头有缩进，**去掉边框与背景色**，仅靠缩进体现层级，不再用左侧竖线或色块。**推送数据行的背景色、字体风格与行高均与拉取 `.prow` 保持一致（13px/600 标题 + 11px 灰色 UUID、行分隔线、设置页 52px / 侧边栏 44px 行高、padding 8px/6px），点击行任意位置（除勾选框外）＝切换勾选，鼠标悬停不变色**——数据行**显式设置灰底 `background:var(--dsw-alias-bg-layer-2)`**抵消外层工作区卡片的白底（否则显示白底且 hover 露白＝变色），并令 `.srow:hover,.srow:focus{background:var(--dsw-alias-bg-layer-2)}` 保持悬停前后同色；UUID 显式声明等宽字体。「拉取」卡片为**平铺列表**（无工作区分类），每行自左至右为：会话标题 + 时间 + UUID（第二行小字）、「拉取」按钮、勾选框（最末，**不再有行内删除按钮**）；删除统一走工具栏「批量删除」+ 二次确认弹窗。**只有严格点击标题文字本身（Range 精确测量文字宽度，排除标题元素右侧空白）才弹详情弹窗；鼠标移到行内与标题并列的空白区不触发弹窗，点击行其他位置（除按钮/勾选框外）切换勾选**。「拉取附件」与「同时同步附件」均由 Radio → 下拉 → 开关 → 最终改为**文本前勾选框（Checkbox，勾选框在文字前；拉取默认勾选、推送默认不勾选）**，「拉取附件」已去掉「随会话一并恢复附件」说明文字；**已去掉拉取卡片的时间排序选项，默认按时间降序**；推送侧**已去掉「附件设置」「是否同步 / 单文件大小上限」两段说明文字**，仅保留「同时同步附件」勾选框 + 「附件最大上限」输入同一行。

**会话展示标题来源（已核实）**：DSH 会话有人类可读标题，存于投影缓存 `C:\Users\Administrator\.dsh\storages\session_projcache\sessions\session-<uuid>.json` 的 `record.rows.title.val`（例如「升级 dsh 至最新版本」「跨机器应用dsh会话 (2)」），`titleInput.val.first.text` 为首次输入原文可作回退。**推送树与拉取列表均以该会话标题作为展示标题**（不再是 commit 描述）；UUID 置于标题下方（等宽小字、灰色）。commit 描述、cwd、来源机器、时间等信息默认收起，点击整行弹出模态框键值表（会话标题、UUID、commit 描述、cwd、来源机器、时间、同步媒介），弹窗内提供「拉取此会话」。勾选框与「拉取」按钮需 `stopPropagation` 避免触发弹窗。

> 实现影响：宿主 `listSessions()` 解析 git commit 索引后，需补充读取每个会话的投影缓存（`session_projcache/sessions/session-<uuid>.json`）取 `record.rows.title.val` 作为 `title` 一并返回给 UI；镜像中同步的 `storages/session_projcache/sessions` 已含该文件，跨机器拉取标题可用。若标题缺失（旧会话/无 title 行），回退到 commit 描述。

## 三、视觉规范（取自归档插件源码）

- 设计变量：`--dsw-alias-border-l2`、`--dsw-alias-bg-layer-2`、`--dsw-alias-label-primary/secondary/tertiary`、`--dsw-alias-state-error-primary`、`--dsw-radius-sm`。
- 卡片：`border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-2)`，分组头 `min-height:38px; padding:0 10px`。
- 字号/行高：标题 13px/20px（600），说明 12px/18px，meta 11px/13px，正文 14px/22px。
- 行：最小高 40px，`padding:4px 10px`，分隔线 `1px solid border-l2`。
- 控件：优先用 `@deepseek-ai/dsh-client-ui-primitives` 的 `SegmentedControl`、`Button`（`variant:'outline', size:'sm'`）、`Switch`，不手写原生表单控件。
- 文案全部走 Client locale（zh/en），不硬编码。

## 四、交互流程

1. 打开 **设置 → 会话同步**。
2. 若 `syncDir` 未配置：顶部显示提示行「请先在中转目录配置 syncDir」，连接配置组高亮。
3. 配好连接后点「刷新列表」→ 宿主执行 `/session-sync list` → 解析 commit 索引填充会话列表。
4. 「拉取」卡片中（列表**默认按时间降序**，无排序选项）用搜索框定位会话，勾选若干 uuid →「拉取所选」（对每行调用 `pull_session <uuid>`）；或点单行「拉取」；**只有严格点击标题文字本身**才弹出会话详情（鼠标移到与标题并列的空白区不触发），点击行其他位置切换勾选。点「批量删除」弹出**二次确认框**确认后，仅从同步索引移除所选会话（不删除本机原始会话文件）。
5. **在「推送」卡片同一行用勾选框决定「是否推送附件」（默认不勾选）和「附件最大上限」**，再用搜索框定位会话，按工作区勾选要推送的会话（**点击数据行任意位置即可切换勾选**）。
6. 点「推送所选」→ `/session-sync push <cwdDir...> --attach[=0] --max=<MB>` → 宿主仅镜像所选工作区的会话；附件开关与大小上限生效；结果区回显提交摘要与跳过的超大附件告警。「状态」同在该卡片工具栏。
   - 命令行参数：`push` 后可跟 0 或多个 cwdDir（工作区目录名），为空＝全部工作区；`--attach=0` 关闭附件同步；`--max=<MB>` 单文件上限。
   - 拉取：在「拉取」卡片顶部用「拉取附件」**勾选框**（默认勾选）决定是否同时恢复附件，拉取时透传 `--attach=0/1`。
7. 失败时结果区用 `settingsError` 样式（红色、pre-line）显示宿主返回的 text。

## 五、与现有实现的改动范围

- `client.js`：由「输入框下控制条」改为「设置分区组件」；**同时实现侧边栏展示**——`ctx.slots.register({name:'sidebar.panellist', id:'session-sync', order:5, label, locale})` 注册侧边栏行（位于「归档的会话」之前），`ctx.slots.register({name:'main', key:'session-sync', inject})` 渲染面板。
  - **设置分区**（`ui-prototype.html`）：**仅「连接配置」一张卡片**（中转媒介 / 中转目录 / 仓库地址 / 分支 / 本机标识），无拉取 / 推送 / 自动化面板。
  - **侧边栏面板**（`ui-sidebar-prototype.html`）：**只展示拉取 / 推送相关功能**——「拉取」卡片（拉取附件勾选框 + 搜索 + 平铺会话列表默认时间降序 + 仅点标题弹详情 / 点行其他位置勾选 + 单会话拉取 + 删除及二次确认）+「推送」卡片（附件勾选框 / 上限同一行 + 搜索 + 工作区勾选 + 点击数据行切换勾选 + 推送所选 / 状态）；不放连接配置、自动化、入口开关等设置项（引导用户去设置页调整）。面板复用与设置页相同的推送/拉取组件，且**去掉所有说明文字 / 注册方式文本 / 顶部「会话同步 · 侧边栏面板」「以 Git / Gitee 为媒介…」两段文字，连顶部「会话同步」大标题也一并去掉**（侧边栏行已显示会话同步，面板内不再重复），面板直接以「拉取」「推送」两张卡片开始。
  - 入口位置由 `plugins.bundle.config` 的 `settings | sidebar | both` 开关控制（同归档插件的 `ArchiveBundleConfigCard`，该开关本身放在设置页）。
- `package.json`：`dsh.client.inject` 增加 `@deepseek-ai/dsh-client-ui-primitives`（SegmentedControl/Button/Switch）。
- `locale/zh.json`、`en.json`：新增 `section.*`、`config.*`、`list.*`、`action.*`、`result.*` 文案键。
- `index.js`：**需小改** —— `push()` 增加「工作区白名单」「附件开关」「单文件上限」参数（`push(config, ctx, logger, options)`）：按 cwdDir 过滤 `SYNC_TREES[0]`/`[1]` 的扫描，附件按开关决定是否复制、按 `stat.size` 过滤超大文件并汇总告警；水位 `watermark` 仍需推进以免漏推；工具与斜杠命令透传新参数；`runAction('push', extra, ..., options)` 透传。此为本次新增三项功能所需的唯一宿主改动。
- 文档 `DETAIL.md`：把「Web UI」章节从控制条改为设置分区说明。

## 六、待确认
1. 入口位置默认放「设置页」还是「设置页 + 侧边栏」？原型按「设置页」主展示，并画出侧边栏备选入口。
2. 会话列表是否需要日期过滤（归档插件有日期范围控件）？若需要，可加 `from/to` 过滤 commit 时间。
3. 图标：用内置 `sync` 图标还是沿用归档插件的 `archive` 图标？
