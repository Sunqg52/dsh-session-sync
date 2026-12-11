# 会话同步插件 (Session Sync)

以 **Git 仓库（Git / Gitee）** 作为中转媒介，在多台机器之间同步 DSH 的：

- 会话日志：`sessions/--<cwd>--/session-<uuid>/session.vN.jsonl[.zstd]`
- 会话投影缓存：`storages/session_projcache/sessions/session-<uuid>.json`（会话标题也在这里）
- 附件对象：`attachments/v1/objects/**`（图片）、`attachments/v1/file-objects/**` 与 `attachments/v1/files/**`（普通文件）

不同步（可再生或含机器私有数据）：`cache/attachments/request-images/**`、`logs/**`、`profiles/**`、`.credentials.yaml`。

## 工作原理

插件把上述数据以“原始相对路径”镜像到中转目录的 `dsh-sync/` 下，**不改动 DSH_HOME 的目录布局**，因此拷回目标机器后可直接被 DSH 读取。

```
<中转目录>/dsh-sync/
  sessions/...
  storages/session_projcache/sessions/...
  attachments/v1/...
  .sync-log.md             # 追加式同步记录
<中转目录>/.dsh-sync/
  last-push.<machineId>.json   # 各机器的上次推送水位（按 mtime）
  deleted.json                 # 已删除会话的墓碑（避免被重新拉回）
```

### uuid + git commit 备注作为会话索引

每个发生变化的会话单独生成一条提交，提交信息即为可检索索引：

```
[session-sync] session <uuid> | cwd=<目录名> | machine=<机器> | <ISO 时间>
[session-sync] attachments <文件数> | machine=<机器> | <时间>
[session-sync] delete <uuids> | machine=<机器> | <时间>
```

- 会话列表用 `git log --grep=session-sync` 解析这些提交，得到所有可拉取会话的 uuid、来源机器与时间。
- 会话标题取自镜像中的投影缓存 `record.rows.title.val`（无标题时回退到 `titleInput.val.first.text`，再回退到 commit 描述）。因为投影缓存也在同步范围内，所以跨机器能看到标题。
- 按 uuid 拉取只恢复该 uuid 的会话目录、投影缓存和（可选）附件；镜像里保存的是最新快照，不需要 checkout 历史提交。
- 水位按 `last-push.<machineId>.json` 中的 mtime 计算，只推送上次之后变化的文件，首次 push 为全量。

两种媒介都用 `machineId` 区分机器，避免水位互相覆盖。

## 安装与启用

1. 打开 DSH → **插件 (Plugins) → 添加插件 (Add plugin)**，选择本插件目录 `dsh-session-sync`；
2. 或在具备 `plugin_manager` 能力的会话中安装本地目录；
3. 启用插件后，点击**左侧边栏的「会话同步」图标**，内容会在**右侧边栏**以「会话同步」标签页打开（会话标题栏也有「推送当前会话」快捷按钮）。

刷新一次 Web 页面让客户端插件注册生效。

## 使用方式

### 一、设置页：连接配置

| 字段 | 说明 |
| --- | --- |
| 中转媒介 | `Git` 或 `Gitee`（下拉切换；Gitee 时仓库地址占位符自动变为 `git@gitee.com:<账号>/dsh-sync.git`） |
| 中转目录 (syncDir) | 本地镜像与水位存放位置（必填，未填时页面给出警告） |
| 仓库地址 (repoUrl) | Git 远端地址；为空时仅做本地镜像 |
| 分支 (branch) | 默认 `main` |
| 机器标识 (machineId) | 区分不同机器，留空自动用主机名 |

点 **保存配置** 写回 DSH 配置（`configEditor`）。

### 二、右侧边栏面板（推荐）

点击左侧边栏「会话同步」图标后，面板以标签页形式出现在**右侧边栏**。拉取/推送面板内容如下：

拉取面板（默认排在最前）：

| 操作 | 说明 |
| --- | --- |
| 拉取附件 | 勾选框，拉取会话时是否一并恢复引用的附件 |
| 拉取到工作区 | 下拉框，选择拉取的会话放进哪个工作区（列表与左侧工作区一致）；默认「原工作区（保持不变）」则维持会话自身 cwd。选择后，宿主侧改写会话日志首帧 cwd 与投影缓存的 identity/workingDirectory，把文件放进该工作区的项目目录，并通过 `workspaceRegistry.attachSession` 登记归属 |
| 搜索 / 同步远端 / 刷新列表 | 按标题或 uuid 过滤；**同步远端**执行 git fetch 拉取其它机器推送的会话（发现跨机器新会话必须用这个）；**刷新列表**只重读本机已有索引 |
| 会话行 | 仅点击标题文字弹出详情（标题 / UUID / commit 描述 / cwd / 来源机器 / 时间 / 同步媒介）；点击行其它位置＝切换勾选 |
| 拉取 / 拉取所选 | 恢复单个或勾选的会话；若 uuid 在本机已存在，弹窗让用户逐个选「覆盖」或「新增」（新 uuid 独立会话） |
| 批量删除 | 二次确认后从**同步索引**移除会话（写入墓碑并删除镜像副本），不删除本机原始会话文件；之后重新推送该会话会自动清除其墓碑、重新出现在拉取列表 |

推送面板：

| 操作 | 说明 |
| --- | --- |
| 同时同步附件 / 附件最大上限 | 勾选框 + 单文件大小上限（MB），同一行显示；列宽不足时自动折成两行 |
| 工作区树 | 按工作区分组、可展开/收起、可勾选；默认全部收起且未勾选；点击数据行任意位置切换勾选 |
| 搜索 / 推送所选 / 状态 | 过滤会话；按勾选推送；查看当前配置与镜像状态 |

**会话头部「推送当前会话」按钮**：在每个会话界面的标题栏（`conversation.session.header.actions`）新增一个按钮，点击即把当前打开的会话（取其 sessionId）单独推送到中转镜像/远端，无需切到侧边栏勾选。推送结果以短提示条（portal 到 document.body，避免被标题栏裁剪）显示；推送中禁用按钮。失败时若属 SSH 配置问题，提示条会带上诊断原因（完整引导仍在侧边栏弹窗）。底层复用同一 `POST /push {uuids:[当前会话]}` 接口。

- 会话按 uuid + commit 备注索引；工作区分类来自会话记录里的 `cwd`。
- 拉取列表按时间倒序显示，时间 + uuid 在列宽不足时自动折成两行。

### 三、斜杠命令（与 UI 共用同一底层实现）

在任意会话输入：

```
/session-sync push
/session-sync pull
/session-sync list
/session-sync status
/session-sync pull_session <uuid>
```

### 四、Agent 工具

模型可直接调用 `session_sync`：

- `session_sync(action="push" | "pull" | "both" | "list" | "status")`
- `session_sync(action="pull_session", sessionId="<uuid>")`

也可开启 `interval`（分钟）做周期性自动推送（0 表示关闭）。

### 五、Gitee 私有仓库配置示例

1. 在 Gitee 创建私有仓库，例如 `git@gitee.com:<你的账号>/dsh-sync.git`，分支 `main`。
2. 建议用 SSH key（或 HTTPS + 私人令牌）；确保 `git push/pull` 在本机免交互可用。
3. 在设置页填写：`medium=git`、`syncDir=D:\dsh-sync`、`repoUrl=git@gitee.com:<账号>/dsh-sync.git`、`branch=main`、`machineId=office-pc`。
4. 首次推送会自动 clone（若 syncDir 为空）或初始化本地仓库，再写入镜像并提交。
5. 日常流程：机器 A 工作结束点 **推送**；机器 B 开启时点 **刷新列表 → 拉取**，或勾选若干会话 **拉取所选**。

## UI 与宿主通信

界面不直接操作文件，而是调用宿主的同源 JSON API（本地回环 + 自定义请求头 `x-dsh-session-sync: 1` 校验，无需活动会话，因此设置页/侧边栏都能用）：

| 端点 | 作用 |
| --- | --- |
| `GET /api/local/dsh-session-sync/config` | 读取配置 |
| `POST /api/local/dsh-session-sync/config` | 保存配置 |
| `POST /api/local/dsh-session-sync/sync-remote` | 同步远端（`git fetch origin <branch>`），刷新可拉取列表，返回最新 sessions。拉取面板「同步远端」按钮调用它 |
| `GET /api/local/dsh-session-sync/sessions` | 列出可拉取会话（**仅真正推送到远端的**，含标题） |
| `GET /api/local/dsh-session-sync/local-sessions` | 列出本机会话（供推送面板勾选，首次推送前也有数据） |
| `POST /api/local/dsh-session-sync/push` | 按勾选推送（uuids / cwds / attach / maxMB / force）；宿主实时记录进度 |
| `GET /api/local/dsh-session-sync/push-progress` | 轮询推送进度（active/pct/stage/detail/error） |
| `POST /api/local/dsh-session-sync/pull` | 按 uuid 拉取（可带 attach、decisions：uuid → overwrite/clone、workspace：{id,path,title} 指定目标工作区，缺省保持原工作区） |
| `POST /api/local/dsh-session-sync/delete` | 批量删除（写墓碑） |
| `GET /api/local/dsh-session-sync/status` | 状态 |

> **拉取列表只显示真正推送到远端的会话**：`listSessionsData` 以远端追踪引用 `refs/remotes/origin/<branch>` 为准，只有成功 push（或拉取端 fetch/pull）过的会话才会出现。本地 git 提交未 push、或仅复制到镜像但没到远端的会话都不显示。无 git remote 的云盘/共享目录模式则回退为列出镜像目录内容。

> **「同步远端」与「刷新列表」的区别**：拉取面板工具栏的 **同步远端** 按钮调用 `POST /sync-remote`，执行 `git fetch origin <branch>` 更新远端追踪引用——这是发现**其它机器**推送会话的必要步骤（新机器/拉取端不会自动 fetch）。它只刷新 git 对远端的视图，不改动本地镜像会话文件。**刷新列表** 按钮（`load()` 重读 `/sessions` + `/local-sessions`）只刷新本机已知状态，不访问远端。工具/斜杠命令用 `sync` 执行同样操作。

> **拉取冲突处理（覆盖 / 新增）**：拉取前，前端用 `/local-sessions` 判断要拉取的 uuid 在本地是否已存在。存在则弹窗让用户对每个冲突会话选择「覆盖」（原样更新本地同名会话）或「新增」（生成一个全新 uuid 的独立会话，原本地会话保留）。「新增」在宿主侧完成：新建 `session-<新uuid>` 目录与投影缓存，并逐帧重写会话日志（多帧 zstd：解压→仅把结构引用 `session-<旧uuid>` 换成 `session-<新uuid>`→重新压缩），消息正文里的裸 uuid 不动。副本标题会加上「（副本 MM-DD HH:mm）」后缀（日志的 `session/title` 事件与投影缓存 `record.rows.title.val` 同步改写），并通过 `workspaceRegistry` 把副本登记到专用工作区 **会话同步区**；该工作区目录为 `<syncDir>\会话同步区`（无 syncDir 时为 `~/.dsh/workspaces/会话同步区`，可用 `cloneWorkspaceDir` 覆盖为其它绝对路径），且已加入 syncDir 的 `.gitignore`，不会被推送到远端。`/pull` 通过 `decisions` 映射（uuid → `overwrite` / `clone`）下发选择，默认 `overwrite`。
>
> **拉取到指定工作区**：拉取面板的「拉取到工作区」下拉框列出与左侧一致的工作区。默认「原工作区」不改变会话 cwd；选中某个工作区后，`/pull` 带 `workspace:{id,path,title}`，宿主侧 `pullIntoWorkspace` 保留 uuid、把会话日志首帧 cwd 与投影缓存 `record.identity.cwd` / `record.rows.workingDirectory.val` 改写为目标工作区路径，文件放进该工作区的项目目录（`projectKey(cwd)` 编码），清除可能存在的旧项目目录副本，并通过 `workspaceRegistry` 的 `attachSession` + `sessionPaths` 登记归属，使会话立即出现在该工作区下。`clone`（新增）决策同样支持目标工作区：指定的工作区优先，未指定则回退到「会话同步区」。

### 推送失败处理与 SSH 诊断

`POST /push` 先正常执行推送，不预先阻断。**只有推送失败时**，宿主才回滚本次产物并做 SSH 诊断：

- **回滚**：把 git HEAD、水位（`last-push.<machine>.json`）、同步日志恢复到推送前的精确状态；删除本次新复制的文件；把覆盖过的文件按推送前的规范字节还原；最后用 `git add -A` + `git reset --hard HEAD` 清除 Windows CRLF/LF 造成的假性 `modified` 状态，保证工作区干净、水位不前进（下次推送不会漏文件）。
- **SSH 诊断**：当 `repoUrl` 是 SSH 形式（`git@host:...` 或 `ssh://...`）时，宿主用 `ssh-keygen -F <host>` 检查 `known_hosts`、检查 `~/.ssh` 下是否有私钥，并用 `ssh -o BatchMode=yes -T git@<host>` 做一次真实认证探测。若本机 SSH 密钥 + 主机密钥校验缺失或未生效，接口返回：

```json
{ "ok": false, "code": "SSH_SETUP_REQUIRED",
  "sshSetup": { "ok": false, "scheme": "ssh", "host": "gitee.com",
                "reasons": ["…"], "steps": ["…"] },
  "error": "…", "progress": { "…": "…" } }
```

客户端收到 `SSH_SETUP_REQUIRED` 后弹出引导式配置弹窗（列出问题原因 + Git Bash 配置步骤 + HTTPS 替代方案），保留终止态进度条，只能关闭弹窗（关闭时同时清除进度条）。这样避免把 git 深处的 `Host key verification failed` / `Permission denied (publickey)` 原始错误直接抛给用户。

### 推送成功反馈

推送成功后关闭进度条，弹出"推送成功"弹窗展示同步结果，**1 秒后自动关闭**。

## 限制

- **严禁两台机器同时写入同一个会话**：会话锁是本机命名信号量，不支持跨机器/网络文件系统。遵循“一台机器工作 → push → 另一台 pull → 再工作”的顺序。
- 会话记录里嵌入了创建时的 `cwd`。目标机器要继续该会话，其工作目录必须与记录中的 `cwd` 一致，否则 DSH 会拒绝打开（`session "<id>" belongs to "<cwd>", not "<requested>"`）。
- 需要两台机器使用兼容的 DSH 版本，并配置相同的 Provider（会话日志会引用 Provider ID 与凭证）。Provider ID 是永久标识，请确保一致。
- 附件按 sha256 内容寻址去重，合并安全；超过上限的单文件会跳过并给出提示。
- 删除是“从同步索引移除 + 删除镜像副本”，不会影响本机原始会话文件；被删除的会话写了墓碑，不会被其它机器再次推回。
- 中转目录的清理需人工处理。

## 配置项

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `medium` | `git` | `git`（当前 UI 只暴露 git / Gitee） |
| `syncDir` | `''` | 中转目录绝对路径（必填） |
| `repoUrl` | `''` | git 远端地址（可选，非空时自动 clone） |
| `cloneWorkspaceDir` | `''` | 「新增」副本所在工作区目录；留空 = `<syncDir>\会话同步区`（无 syncDir 时 `~/.dsh/workspaces/会话同步区`）；可设为绝对路径自定义 |
| `branch` | `main` | git 分支 |
| `machineId` | `''` | 本机标识（留空自动用 hostname） |
| `autoCommit` | `true` | git push 时自动 commit |
| `interval` | `0` | 自动推送周期（分钟，0=关闭） |
