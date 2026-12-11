window.__ModuleLoader__.load({
  id: '@local/dsh-session-sync/client',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const NS = 'session-sync.ui'
    const SIDEBAR_ID = 'session-sync-panel'
    const RIGHTBAR_TAB_ID = '@local/dsh-session-sync/session-sync'
    const RIGHTBAR_TAB_KIND = 'sessionSync'
    const BASE = '/api/local/dsh-session-sync'
    const TRUST_HEADER = 'x-dsh-session-sync'

    const dict = {
      zh: {
        title: '会话同步', connect: '连接配置', medium: '中转媒介', syncDir: '中转目录',
        repoUrl: '仓库地址 (Git)', branch: '分支', machineId: '本机标识',
        save: '保存配置', saved: '已保存', saveFail: '保存失败',
        pull: '拉取', push: '推送', attachPull: '拉取附件', attachPush: '同时推送附件',
        maxLimit: '单文件上限 (MB)', search: '搜索会话…', searchWs: '搜索工作区/会话…',
        refresh: '刷新列表', syncRemote: '同步远端', syncing: '同步中…', syncRemoteOk: '已同步远端', pullSelected: '拉取所选', deleteSelected: '批量删除',
        pullWorkspace: '拉取到工作区', pullWorkspaceHint: '原工作区（保持不变）',
        pushSelected: '推送所选', status: '状态', running: '执行中…',
        selected: (n, t) => `已选 ${n} / ${t}`,
        noSessions: '暂无可拉取会话（先在“推送”里同步一次，或检查中转目录）',
        noLocalSessions: '本机暂无会话可推送',
        pushProgress: '推送进度', pushError: '推送失败', errorTitle: '操作失败',
        pushOkTitle: '推送成功', pushOkDetail: '本次会话已成功同步到远端。',
        confirmDelete: '确认删除所选会话？', deleteNote: '此操作仅从同步索引中移除，不会删除本机原始会话文件。',
        cancel: '取消', confirm: '确认删除', detail: '会话详情', close: '关闭',
        noTitle: '(无标题)', uuid: 'ID', time: '时间', cwd: '工作区', machine: '来源机器',
        commit: 'commit 描述', notConfigured: '尚未配置中转目录，请先在“会话同步”设置页填写 syncDir。',
        sessions: '个会话',
        sshSetupTitle: '推送前检查：需先配置 SSH',
        sshSetupIntro: '检测到使用 SSH 仓库，本机 SSH 密钥 + 主机密钥校验尚未配置或未生效，推送已在开始前中止。请按以下步骤配置，完成后重新推送。',
        sshSetupReasons: '当前问题',
        sshSetupSteps: '配置步骤（在 Git Bash 中执行）',
        sshSetupOrHttps: '或者改用 HTTPS（无需 SSH 配置）',
        sshSetupHint: '配置完成后回到“会话同步”设置页保存仓库地址，然后重新点击“推送所选”即可。',
        conflictTitle: '会话已存在', conflictIntro: '以下会话在本机已存在，请选择处理方式：',
        conflictOverwrite: '覆盖（更新本地会话）', conflictClone: '新增（生成为另一个会话）',
        conflictConfirm: '确认拉取',
        pushCurrent: '推送当前会话', pushingCurrent: '推送中…', pushCurrentOk: '已推送当前会话',

      },
      en: {
        title: 'Session Sync', connect: 'Connection', medium: 'Medium', syncDir: 'Sync directory',
        repoUrl: 'Repository (Git)', branch: 'Branch', machineId: 'Machine ID',
        save: 'Save', saved: 'Saved', saveFail: 'Save failed',
        pull: 'Pull', push: 'Push', attachPull: 'Pull attachments', attachPush: 'Push attachments',
        maxLimit: 'Max file size (MB)', search: 'Search sessions…', searchWs: 'Search workspaces/sessions…',
        refresh: 'Refresh', syncRemote: 'Sync remote', syncing: 'Syncing…', syncRemoteOk: 'Remote synced', pullSelected: 'Pull selected', deleteSelected: 'Delete selected',
        pullWorkspace: 'Pull into workspace', pullWorkspaceHint: 'Original workspace (keep unchanged)',
        pushSelected: 'Push selected', status: 'Status', running: 'Running…',
        selected: (n, t) => `${n} / ${t} selected`,
        noSessions: 'No sessions to pull (push once first, or check the sync directory)',
        noLocalSessions: 'No local sessions to push',
        pushProgress: 'Push progress', pushError: 'Push failed', errorTitle: 'Operation failed',
        pushOkTitle: 'Push successful', pushOkDetail: 'This session was synced to the remote successfully.',
        confirmDelete: 'Delete selected sessions?', deleteNote: 'This only removes them from the sync index; local originals are kept.',
        cancel: 'Cancel', confirm: 'Delete', detail: 'Session detail', close: 'Close',
        noTitle: '(untitled)', uuid: 'ID', time: 'Time', cwd: 'Workspace', machine: 'Machine',
        commit: 'commit', notConfigured: 'Sync directory not configured. Set syncDir in the Session Sync settings page first.',
        sessions: 'sessions',
        sshSetupTitle: 'Pre-push check: SSH setup required',
        sshSetupIntro: 'An SSH remote is configured but plan A (local SSH key + verified host key) is missing or not effective, so push was stopped before starting. Follow these steps, then push again:',
        sshSetupReasons: 'Issues found',
        sshSetupSteps: 'Setup steps (run in Git Bash)',
        sshSetupOrHttps: 'Or switch to HTTPS (no SSH setup needed)',
        sshSetupHint: 'After setup, save the repository URL in the Session Sync settings page, then click "Push selected" again.',
        conflictTitle: 'Sessions already exist', conflictIntro: 'The following sessions already exist locally. Choose how to handle each:',
        conflictOverwrite: 'Overwrite (update local)', conflictClone: 'Clone (create a new session)',
        conflictConfirm: 'Pull',
        pushCurrent: 'Push this session', pushingCurrent: 'Pushing…', pushCurrentOk: 'Session pushed',

      },
    }

    function apiUrl(p) {
      try {
        const base = document.baseURI
        if (base) return new URL(p.replace(/^\//, ''), base).href
      } catch {}
      return p
    }
    async function api(p, opts) {
      const options = Object.assign({}, opts || {})
      options.headers = Object.assign(
        { 'content-type': 'application/json', [TRUST_HEADER]: '1' },
        options.headers || {}
      )
      const res = await fetch(apiUrl(BASE + p), options)
      let body
      try { body = await res.json() } catch { body = null }
      if (!res.ok || !body || body.ok === false) {
        const err = new Error((body && body.error) || `HTTP ${res.status}`)
        // Preserve structured preflight data so callers can show a guided setup modal.
        if (body) {
          err.code = body.code
          err.sshSetup = body.sshSetup
          err.body = body
        }
        throw err
      }
      return body
    }

    let styleInjected = false
    function injectStyle() {
      if (styleInjected || typeof document === 'undefined') return
      styleInjected = true
      const el = document.createElement('style')
      el.textContent = `
.dshss{max-width:960px;font-family:var(--dsw-font-family);font-size:13px;font-weight:400;line-height:1.6;color:var(--dsw-alias-label-primary)}
.dshss *{box-sizing:border-box}
/* 细滚动条（拉取 / 推送列表面板） */
.dshss-list::-webkit-scrollbar,.dshss-tree::-webkit-scrollbar{width:8px}
.dshss-list::-webkit-scrollbar-thumb,.dshss-tree::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3);border-radius:8px;border:2px solid transparent;background-clip:padding-box}
.dshss-list::-webkit-scrollbar-thumb:hover,.dshss-tree::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-label-tertiary);background-clip:padding-box}
.dshss-list::-webkit-scrollbar-track,.dshss-tree::-webkit-scrollbar-track{background:transparent}
.dshss-list,.dshss-tree{scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l3) transparent}
/* 卡片 */
.dshss-card{margin:0 0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.dshss-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:36px;padding:0 10px;font-size:13px;font-weight:600}
.dshss-htitle{display:flex;align-items:center;gap:7px}
.dshss-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-business-primary);font-style:normal;flex:none}
.dshss-count{color:var(--dsw-alias-label-tertiary);font-size:11px;margin-left:auto}
/* 设置行 */
.dshss-row{display:grid;grid-template-columns:184px minmax(0,1fr);align-items:center;gap:16px;min-height:48px;padding:6px 12px;border-top:1px solid var(--dsw-alias-border-l2)}
.dshss-row>label{font-size:13px;font-weight:500}
.dshss-input,.dshss-sel{height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;font-weight:inherit;width:100%}
.dshss-input:focus,.dshss-sel:focus{outline:none;border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary)}
/* 按钮 */
.dshss-btn{border:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);height:28px;padding:0 11px;border-radius:8px;font-family:inherit;font-size:12px;font-weight:inherit;cursor:pointer;white-space:nowrap}
.dshss-btn:hover{border-color:var(--dsw-alias-state-business-primary)}
.dshss-btn:disabled{opacity:.5;cursor:not-allowed}
.dshss-btn-primary{background:var(--dsw-alias-state-business-primary);color:#fff;border-color:var(--dsw-alias-state-business-primary)}
.dshss-btn-danger{color:var(--dsw-alias-state-error-primary,#ef4444)}
.dshss-btn-danger:hover{border-color:var(--dsw-alias-state-error-primary,#ef4444)}
.dshss-btn-sm{height:26px;padding:0 10px}
/* 勾选 */
.dshss-check{display:inline-flex;align-items:center;gap:8px;cursor:pointer;user-select:none;font-size:13px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.dshss-check input[type=checkbox]{width:15px;height:15px;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer;margin:0;font-family:inherit}
.dshss-checks{display:inline-flex;align-items:center;gap:18px}
/* 工具栏 / 附件行 */
.dshss-toolbar{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l2)}
.dshss-attach{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 12px;align-items:center;min-height:44px;padding:6px 12px;border-top:1px solid var(--dsw-alias-border-l2)}
.dshss-unit{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dshss-unit input{width:70px;height:30px;border:.5px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:0 8px;font-family:inherit;font-size:13px;font-weight:inherit}
/* 拉取：平铺列表 */
.dshss-list{max-height:300px;overflow-y:auto;overscroll-behavior:contain;padding:4px 10px 8px}
.dshss-prow{display:grid;grid-template-columns:minmax(0,1fr) auto 16px;align-items:center;gap:8px;min-height:44px;padding:6px 4px;border-bottom:1px solid var(--dsw-alias-border-l1);cursor:pointer}
.dshss-prow:last-child{border-bottom:0}
.dshss-prow:hover{background:var(--dsw-alias-bg-layer-2)}
.dshss-title{font-size:12px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-primary);cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshss-title:hover{color:var(--dsw-alias-state-business-primary)}
.dshss-meta{margin-top:2px;display:flex;flex-wrap:wrap;gap:1px 8px;font-size:10px;line-height:14px;color:var(--dsw-alias-label-tertiary)}
.dshss-time{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dshss-uuid{font-family:var(--ds-font-family-code,SFMono-Regular,Menlo,Consolas);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 推送：工作区树（每个工作区为独立圆角卡片） */
.dshss-tree{padding:6px 12px 10px;max-height:340px;overflow-y:auto;overscroll-behavior:contain}
.dshss-grp{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);margin-bottom:7px;overflow:hidden}
.dshss-grp:last-child{margin-bottom:0}
.dshss-gh{display:grid;grid-template-columns:minmax(0,1fr) auto 16px;align-items:center;gap:8px;min-height:34px;padding:4px 10px;cursor:pointer;user-select:none}
.dshss-gh:hover{background:var(--dsw-alias-bg-layer-2)}
.dshss-gn{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;min-width:0;white-space:nowrap;overflow:hidden}
.dshss-gn .dshss-name{overflow:hidden;text-overflow:ellipsis}
.dshss-caret{color:var(--dsw-alias-label-tertiary);font-size:10px;transition:transform .15s;flex:none}
.dshss-grp.collapsed .dshss-caret{transform:rotate(-90deg)}
.dshss-grp.collapsed .dshss-sessions{display:none}
.dshss-sessions{padding:2px 0 2px 14px;margin-left:8px;border-radius:6px}
.dshss-srow{display:grid;grid-template-columns:minmax(0,1fr) auto 16px;align-items:center;gap:8px;min-height:44px;padding:6px 4px;border-bottom:1px solid var(--dsw-alias-border-l1);cursor:pointer;background:var(--dsw-alias-bg-layer-2)}
.dshss-sessions .dshss-srow:last-child{border-bottom:0}
.dshss-srow:hover,.dshss-srow:focus{background:var(--dsw-alias-bg-layer-2)}
.dshss-srow .dshss-title{display:inline;font-size:12px;font-weight:500;cursor:default;white-space:normal}
.dshss-srow .dshss-title:hover{color:var(--dsw-alias-label-primary)}
.dshss-srow .dshss-uuid{display:inline;font-family:var(--ds-font-family-code,SFMono-Regular,Menlo,Consolas);font-size:10px;color:var(--dsw-alias-label-tertiary)}
/* 结果 / 空状态 / 提示 */
.dshss-result{margin:8px 12px 10px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);white-space:pre-line;font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}
/* 推送进度条 */
.dshss-progress{margin:8px 12px 4px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.dshss-progress-top{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--dsw-alias-label-secondary);margin-bottom:6px}
.dshss-progress-stage{font-weight:500;color:var(--dsw-alias-label-primary)}
.dshss-progress-pct{font-variant-numeric:tabular-nums;color:var(--dsw-alias-state-business-primary);font-weight:600}
.dshss-progress-track{height:6px;border-radius:6px;background:var(--dsw-alias-border-l2);overflow:hidden}
.dshss-progress-fill{height:100%;border-radius:6px;background:var(--dsw-alias-state-business-primary);transition:width .2s ease}
.dshss-progress-detail{margin-top:5px;font-size:10px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshss-progress-spin{display:inline-block;width:8px;height:8px;margin-right:6px;border-radius:50%;background:var(--dsw-alias-state-business-primary);animation:dshss-pulse 1s ease-in-out infinite}
@keyframes dshss-pulse{0%,100%{opacity:.3}50%{opacity:1}}
.dshss-empty{padding:24px 10px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px}
.dshss-banner{margin:8px 12px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px}
/* 弹窗 */
.dshss-mask{position:fixed;inset:0;background:rgba(0,0,0,.46);display:flex;align-items:center;justify-content:center;z-index:100;padding:16px}
.dshss-modal{width:min(520px,92vw);max-height:82vh;overflow:auto;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.28);animation:dshss-pop .16s ease-out}
@keyframes dshss-pop{from{transform:translateY(6px) scale(.98);opacity:0}to{transform:none;opacity:1}}
.dshss-modal-head{display:flex;align-items:center;gap:9px;padding:16px 18px 10px}
.dshss-modal-icon{width:26px;height:26px;border-radius:8px;display:flex;align-items:center;justify-content:center;flex:none;font-size:15px;font-weight:700}
.dshss-modal-icon-error{background:rgba(239,68,68,.12);color:var(--dsw-alias-state-error-primary,#ef4444)}
.dshss-modal-icon-success{background:rgba(34,197,94,.14);color:var(--dsw-alias-state-success-primary,#22c55e)}
.dshss-modal h3{margin:0;font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dshss-modal-body{padding:2px 18px 4px;font-size:13px;line-height:19px;color:var(--dsw-alias-label-secondary)}
.dshss-error{display:block;padding:11px 12px;border:1px solid rgba(239,68,68,.3);border-radius:8px;background:rgba(239,68,68,.06);color:var(--dsw-alias-state-error-primary,#ef4444);white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:19px;max-height:260px;overflow:auto}
.dshss-setup-sec{margin:10px 0 0}
.dshss-setup-sec>b{display:block;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:5px}
.dshss-setup-list{margin:0;padding:8px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary)}
.dshss-setup-list>div{white-space:pre-wrap;word-break:break-word}
.dshss-setup-reason{color:var(--dsw-alias-state-error-primary,#ef4444)}
.dshss-setup-hint{margin:10px 0 0;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.dshss-conflict-row{display:flex;flex-direction:column;gap:5px;padding:8px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.dshss-conflict-row:last-child{border-bottom:0}
.dshss-conflict-title{font-size:12px;font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshss-conflict-opts{display:flex;gap:16px;flex-wrap:wrap}
.dshss-conflict-opts>label{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dshss-modal-actions{display:flex;justify-content:flex-end;gap:8px;padding:12px 18px 16px}
.dshss-kv{display:grid;grid-template-columns:88px minmax(0,1fr);gap:8px;padding:5px 0;font-size:12px;line-height:18px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.dshss-kv b{color:var(--dsw-alias-label-tertiary);font-weight:500}
`
      document.head.appendChild(el)
    }

    // Decode DSH's cwd folder encoding: non-alphanumerics become ~XXXX hex,
    // and the whole thing is wrapped as --<drive>-<encoded-path>--.
    function decodeCwd(cwd) {
      if (!cwd) return ''
      let s = String(cwd)
      if (/^--[\s\S]+--$/.test(s)) s = s.slice(2, -2)
      s = s.replace(/~([0-9A-Fa-f]{4})/g, (_, h) => {
        try { return String.fromCharCode(parseInt(h, 16)) } catch { return _ }
      })
      s = s.replace(/^[A-Za-z]:?-(?=.)/, (m) => m.replace(/-$/, ''))
      return s
    }

    // Canonicalise a path for matching a session's cwdDir to a workspace path:
    // lower-case, unify separators, strip punctuation. DSH encodes the cwd into
    // a folder name (e.g. --D-deepseek-harness-workspace--) where drive letter
    // and path separators are flattened, so compare on the alphanumeric stem.
    function canonPath(p) {
      return decodeCwd(p).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
    }

    // Group the push panel's local sessions by EXACTLY the workspaces shown in
    // the left sidebar (the client `workspaces` service). Sessions are attached
    // to a workspace by sessionId membership when available, else by matching
    // the encoded cwdDir against the workspace path. Unregistered workspaces are
    // intentionally excluded so this list stays identical to the sidebar.
    function groupByWorkspace(sessions, workspaceRows) {
      if (!Array.isArray(workspaceRows) || !workspaceRows.length) return []
      const byId = new Map()
      for (const s of sessions) byId.set(s.uuid, s)
      const groups = workspaceRows.map((w) => {
        const ids = Array.isArray(w.sessionIds) ? w.sessionIds : []
        const matched = []
        const seen = new Set()
        for (const id of ids) {
          const s = byId.get(id)
          if (s && !seen.has(s.uuid)) { matched.push(s); seen.add(s.uuid) }
        }
        const wcanon = canonPath(w.path || w.title)
        if (wcanon) {
          for (const s of sessions) {
            if (seen.has(s.uuid)) continue
            if (canonPath(s.cwdDir) === wcanon) { matched.push(s); seen.add(s.uuid) }
          }
        }
        return {
          cwd: w.path || w.workspaceId,
          id: w.workspaceId,
          name: w.title || decodeCwd(w.path) || '(未命名工作区)',
          sessions: matched,
        }
      })
      // Sessions not belonging to any registered workspace are dropped, keeping
      // the push panel aligned with the sidebar. Order is the Host registry order.
      return groups
    }

    function Modal({ title, children, onClose, actions, icon, tone }) {
      return h('div', { className: 'dshss-mask', onClick: onClose },
        h('div', { className: 'dshss-modal', onClick: (e) => e.stopPropagation() },
          h('div', { className: 'dshss-modal-head' },
            icon ? h('span', { className: 'dshss-modal-icon' + (tone ? ' dshss-modal-icon-' + tone : '') }, icon) : null,
            h('h3', null, title)
          ),
          h('div', { className: 'dshss-modal-body' }, children),
          h('div', { className: 'dshss-modal-actions' }, actions)
        )
      )
    }

    // Push the session currently open in the conversation, invoked from the
    // header's shared More (context-menu) button. Feedback goes through the
    // menu plugin's Toast so it stays visible outside the clipped header band.
    async function pushCurrentSession(sessionId, tr, notify) {
      const uuid = String(sessionId || '').replace(/^session-/, '')
      if (!uuid) { notify(tr('pushError') + ': no session id', false); return }
      try {
        const r = await api('/push', {
          method: 'POST',
          body: JSON.stringify({ uuids: [uuid], attach: true }),
        })
        notify(r.text || tr('pushCurrentOk'), true)
      } catch (e) {
        const code = e && e.code
        const msg = code === 'SSH_SETUP_REQUIRED'
          ? (tr('sshSetupTitle') + ': ' + (e.sshSetup && e.sshSetup.reasons ? e.sshSetup.reasons.join('；') : e.message))
          : (e && e.message) || tr('pushError')
        notify(msg, false)
      }
    }

    function SettingsSection({ tr }) {
      const [cfg, setCfg] = useState(null)
      const [msg, setMsg] = useState('')
      const [busy, setBusy] = useState(false)
      useEffect(() => {
        injectStyle()
        api('/config').then((r) => setCfg(r.config || {})).catch((e) => setMsg(e.message))
      }, [])
      const set = (k, v) => setCfg((c) => Object.assign({}, c, { [k]: v }))
      async function save() {
        setBusy(true); setMsg('')
        try {
          const r = await api('/config', { method: 'POST', body: JSON.stringify(cfg) })
          setCfg(r.config); setMsg(tr('saved'))
        } catch (e) { setMsg(tr('saveFail') + ': ' + e.message) }
        finally { setBusy(false) }
      }
      if (!cfg) return h('div', { className: 'dshss' }, h('div', { className: 'dshss-card' }, h('div', { className: 'dshss-empty' }, msg || '…')))
      const isGitee = cfg.medium === 'gitee'
      return h('div', { className: 'dshss' },
        h('div', { className: 'dshss-card' },
          h('div', { className: 'dshss-head' },
            h('span', { className: 'dshss-htitle' }, h('i', { className: 'dshss-dot' }), tr('connect'))
          ),
          h('div', { className: 'dshss-row' },
            h('label', null, tr('medium')),
            h('div', { className: 'dshss-checks' },
              h('label', { className: 'dshss-check' },
                h('input', {
                  type: 'checkbox', checked: !isGitee,
                  onChange: () => set('medium', 'git'),
                }), 'Git'
              ),
              h('label', { className: 'dshss-check' },
                h('input', {
                  type: 'checkbox', checked: isGitee,
                  onChange: () => set('medium', 'gitee'),
                }), 'Gitee'
              )
            )
          ),
          [['syncDir', tr('syncDir')], ['repoUrl', tr('repoUrl')], ['branch', tr('branch')], ['machineId', tr('machineId')]].map(([k, label]) =>
            h('div', { className: 'dshss-row', key: k },
              h('label', null, label),
              h('input', {
                className: 'dshss-input', type: 'text',
                value: cfg[k] === undefined || cfg[k] === null ? '' : cfg[k],
                placeholder: k === 'repoUrl' && isGitee ? 'git@gitee.com:<账号>/dsh-sync.git' : '',
                onChange: (e) => set(k, e.target.value),
              })
            )
          ),
          !cfg.syncDir ? h('div', { className: 'dshss-banner' }, tr('notConfigured')) : null,
          h('div', { className: 'dshss-toolbar' },
            h('button', { type: 'button', className: 'dshss-btn dshss-btn-primary', disabled: busy, onClick: save }, tr('save')),
            msg ? h('span', { className: 'dshss-count' }, msg) : null
          )
        )
      )
    }

    function SyncPanel({ tr, getWorkspaces, getSessions }) {
      return h('div', { className: 'dshss', style: { padding: 16, width: '100%', maxWidth: 960, margin: '0 auto' } },
        h(SidebarPanel, { tr, getWorkspaces, getSessions })
      )
    }

    function SidebarPanel({ tr, getWorkspaces, getSessions }) {
      const [sessions, setSessions] = useState([])
      const [localSessions, setLocalSessions] = useState([])
      const [workspaceRows, setWorkspaceRows] = useState([])
      const wsRetry = useRef(null)
      const [pullQuery, setPullQuery] = useState('')
      const [pushQuery, setPushQuery] = useState('')
      const [pullSel, setPullSel] = useState(() => new Set())
      const [pushSel, setPushSel] = useState(() => new Set())
      const [collapsed, setCollapsed] = useState(() => new Set())
      const [pullAttach, setPullAttach] = useState(true)
      const [pullWorkspace, setPullWorkspace] = useState('') // workspace id or '' = keep original
      const [pushAttach, setPushAttach] = useState(true)
      const [maxMB, setMaxMB] = useState(50)
      const [result, setResult] = useState('')
      const [busy, setBusy] = useState(false)
      const [detail, setDetail] = useState(null)
      const [delIds, setDelIds] = useState(null)
      const [progress, setProgress] = useState(null)
      const [error, setError] = useState('')
      const [sshSetup, setSshSetup] = useState(null)
      const [pushOk, setPushOk] = useState('')
      const [conflict, setConflict] = useState(null)
      const mounted = useRef(true)
      const pollTimer = useRef(null)
      const okTimer = useRef(null)
      useEffect(() => {
        mounted.current = true
        return () => {
          mounted.current = false
          if (pollTimer.current) clearInterval(pollTimer.current)
          if (okTimer.current) clearTimeout(okTimer.current)
        }
      }, [])

      // Mirror the left sidebar's workspace registry. Subscribe to the same
      // `workspaces.list` source so rows/names/order always match the sidebar.
      useEffect(() => {
        let unsubscribe = null
        const attach = () => {
          const ws = typeof getWorkspaces === 'function' ? getWorkspaces() : null
          const src = ws && ws.list
          if (!src || typeof src.getSnapshot !== 'function') return false
          const sync = () => {
            const snap = src.getSnapshot()
            if (mounted.current) setWorkspaceRows((snap && snap.items) ? [...snap.items] : [])
          }
          sync()
          if (typeof src.subscribe === 'function') unsubscribe = src.subscribe(sync)
          return true
        }
        if (!attach()) {
          // The workspaces service can mount a tick later than this panel.
          let tries = 0
          wsRetry.current = setInterval(() => {
            if (attach() || ++tries > 30) {
              if (wsRetry.current) clearInterval(wsRetry.current)
              wsRetry.current = null
            }
          }, 100)
        }
        return () => {
          if (wsRetry.current) { clearInterval(wsRetry.current); wsRetry.current = null }
          if (typeof unsubscribe === 'function') unsubscribe()
        }
      }, [getWorkspaces])

      function stopPolling() {
        if (pollTimer.current) { clearInterval(pollTimer.current); pollTimer.current = null }
      }
      function closeSshSetup() {
        // Dismissing the preflight setup modal also clears the (terminal) progress
        // bar so no stale 预检/失败 state is left behind.
        stopPolling()
        setSshSetup(null)
        setProgress(null)
      }
      function closePushOk() {
        if (okTimer.current) { clearTimeout(okTimer.current); okTimer.current = null }
        setPushOk('')
      }
      function startPolling() {
        stopPolling()
        pollTimer.current = setInterval(async () => {
          try {
            const p = await api('/push-progress')
            if (!mounted.current) return
            // Keep the bar visible through the preflight and after it ends: the
            // host sets active:false with a terminal stage/detail (e.g. 预检
            // failure or push completion). Stop polling, but do NOT clear the
            // bar — the user needs to see which step it stopped at.
            if (!p.active) stopPolling()
            setProgress(p)
          } catch {}
        }, 400)
      }

      const load = useCallback(async () => {
        // Pull/clone writes files straight to disk. Refresh DSH's client session
        // snapshot (host session.list re-scans disk) so pulled/cloned sessions —
        // including ones cloned before this refresh existed — appear in the
        // left sidebar. Runs on mount and after each operation.
        try { await refreshSessionList() } catch {}
        try {
          const r = await api('/sessions')
          if (mounted.current) setSessions(r.sessions || [])
        } catch (e) {
          if (mounted.current) setResult(e.message)
        }
        try {
          const lr = await api('/local-sessions')
          if (mounted.current) setLocalSessions(lr.sessions || [])
        } catch {}
      }, [])
      useEffect(() => { injectStyle(); load() }, [load])

      // Pull writes session files straight to disk, which bypasses DSH's client
      // session-list snapshot. Ask the client `sessions` service to refresh from
      // the host (host `session.list` re-scans disk) so added/cloned sessions show
      // up in the left sidebar immediately.
      async function refreshSessionList() {
        try {
          const svc = typeof getSessions === 'function' ? getSessions() : null
          if (svc && typeof svc.refresh === 'function') await svc.refresh()
        } catch {}
      }

      // Resolve the currently selected target workspace into the {id,path,title}
      // shape the host expects. '' means "keep original workspace" (no override).
      function targetWorkspace() {
        if (!pullWorkspace) return null
        const w = workspaceRows.find((x) => String(x.workspaceId) === String(pullWorkspace))
        if (!w) return null
        return { id: w.workspaceId, path: w.path || w.title, title: w.title || '' }
      }

      // Detect local conflicts and let the user decide overwrite vs. clone before
      // performing a pull. `localSessions` holds this machine's existing sessions.
      function requestPull(uuids, attach) {
        const localIds = new Set(localSessions.map((s) => s.uuid))
        const conflicting = uuids.filter((u) => localIds.has(u))
        const workspace = targetWorkspace()
        if (!conflicting.length) { run('/pull', { uuids, attach, workspace }); return }
        const choices = {}
        conflicting.forEach((u) => { choices[u] = 'overwrite' })
        setConflict({ uuids, attach, workspace, conflicting, choices })
      }
      function confirmConflict() {
        const c = conflict
        if (!c) return
        setConflict(null)
        run('/pull', { uuids: c.uuids, attach: c.attach, workspace: c.workspace, decisions: c.choices })
      }

      // Contact the remote (git fetch) so sessions pushed from OTHER machines
      // show up in the pull list. The 刷新列表 button only re-reads local data;
      // this is the explicit "check the remote" action.
      async function syncRemote() {
        if (busy) return
        setBusy(true); setResult(tr('syncing')); setError('')
        try {
          const r = await api('/sync-remote', { method: 'POST', body: '{}' })
          if (mounted.current) setResult(r.text || tr('syncRemoteOk'))
          await load()
        } catch (e) {
          if (mounted.current) { setResult(e.message); setError(e.message) }
        } finally {
          if (mounted.current) setBusy(false)
        }
      }

      async function run(p, body) {
        if (busy) return
        setBusy(true); setResult(tr('running')); setError('')
        const isPush = p === '/push'
        if (isPush) {
          setProgress({ active: true, pct: 0, stage: tr('pushProgress'), detail: '', error: '' })
          startPolling()
        }
        try {
          const r = await api(p, { method: 'POST', body: JSON.stringify(body || {}) })
          if (isPush) {
            // Success: stop polling and close the progress bar, then show a
            // success modal that auto-dismisses after one second.
            stopPolling()
            if (mounted.current) setProgress(null)
            if (mounted.current) {
              setPushOk(r.text || tr('pushOkDetail'))
              if (okTimer.current) clearTimeout(okTimer.current)
              okTimer.current = setTimeout(() => { if (mounted.current) closePushOk() }, 1000)
            }
          }
          if (mounted.current) setResult(r.text || 'OK')
          await load()
        } catch (e) {
          if (mounted.current) {
            setResult(e.message)
            // Surface the preflight result on the bar before the modal opens.
            // The check has already reached a terminal state on the host; read it
            // so the bar shows "预检 / SSH 检查未通过" instead of vanishing.
            if (isPush && e.body && e.body.progress) setProgress(e.body.progress)
            if (e.code === 'SSH_SETUP_REQUIRED' && e.sshSetup) {
              // Guided setup modal instead of a raw error — plan A (SSH key + known_hosts)
              // is missing or not effective.
              setSshSetup(e.sshSetup)
              setError('')
            } else {
              setError(e.message) // surface every operation error in a manual-close modal
            }
          }
        } finally {
          if (isPush) stopPolling()
          if (mounted.current) setBusy(false)
        }
      }

      const filteredPull = sessions.filter((s) =>
        !pullQuery || (s.title || '').toLowerCase().includes(pullQuery.toLowerCase()) || s.uuid.includes(pullQuery.toLowerCase())
      )
      const groups = groupByWorkspace(localSessions, workspaceRows).map((g) => Object.assign({}, g, {
        sessions: g.sessions.filter((s) =>
          !pushQuery || (s.title || '').toLowerCase().includes(pushQuery.toLowerCase()) ||
          s.uuid.toLowerCase().includes(pushQuery.toLowerCase()) || g.cwd.toLowerCase().includes(pushQuery.toLowerCase())
        ),
      })).filter((g) => g.sessions.length)

      function toggleSet(setter, id) {
        setter((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
      }
      function togglePullAll() {
        setPullSel((prev) => prev.size === filteredPull.length ? new Set() : new Set(filteredPull.map((s) => s.uuid)))
      }
      function togglePushGroup(g) {
        const ids = g.sessions.map((s) => s.uuid)
        setPushSel((prev) => {
          const n = new Set(prev)
          const all = ids.every((id) => n.has(id))
          ids.forEach((id) => all ? n.delete(id) : n.add(id))
          return n
        })
      }
      function toggleGroupCollapse(cwd) {
        setCollapsed((prev) => { const n = new Set(prev); n.has(cwd) ? n.delete(cwd) : n.add(cwd); return n })
      }

      const pullRows = filteredPull.map((s) =>
        h('div', {
          className: 'dshss-prow', key: s.uuid,
          onClick: (e) => {
            if (e.target.closest('button,input,.dshss-title')) return
            toggleSet(setPullSel, s.uuid)
          },
        },
          h('div', null,
            h('div', {
              className: 'dshss-title', title: s.title || tr('noTitle'),
              onClick: (e) => { e.stopPropagation(); setDetail(s) },
            }, s.title || tr('noTitle')),
            h('div', { className: 'dshss-meta' },
              h('span', { className: 'dshss-time' }, s.time ? String(s.time).slice(0, 16).replace('T', ' ') : ''),
              h('span', { className: 'dshss-uuid' }, s.uuid)
            )
          ),
          h('button', {
            type: 'button', className: 'dshss-btn dshss-btn-sm', disabled: busy,
            onClick: (e) => { e.stopPropagation(); requestPull([s.uuid], pullAttach) },
          }, tr('pull')),
          h('input', {
            type: 'checkbox', checked: pullSel.has(s.uuid),
            onChange: () => toggleSet(setPullSel, s.uuid), onClick: (e) => e.stopPropagation(),
          })
        )
      )

      const groupEls = groups.map((g) =>
        h('div', { className: 'dshss-grp' + (collapsed.has(g.cwd) ? ' collapsed' : ''), key: g.cwd },
          h('div', { className: 'dshss-gh', onClick: () => toggleGroupCollapse(g.cwd) },
            h('div', { className: 'dshss-gn' },
              h('span', { className: 'dshss-caret' }, '▼'),
              h('span', { className: 'dshss-name' }, g.name)
            ),
            h('span', { className: 'dshss-count' }, `${g.sessions.length} ${tr('sessions')}`),
            h('input', {
              type: 'checkbox',
              checked: g.sessions.length > 0 && g.sessions.every((s) => pushSel.has(s.uuid)),
              onClick: (e) => e.stopPropagation(),
              onChange: () => togglePushGroup(g),
            })
          ),
          h('div', { className: 'dshss-sessions' }, g.sessions.map((s) =>
            h('div', {
              className: 'dshss-srow', key: s.uuid,
              onClick: (e) => {
                if (e.target.closest('input')) return
                toggleSet(setPushSel, s.uuid)
              },
            },
              h('span', null,
                h('span', { className: 'dshss-title' }, s.title || tr('noTitle')),
                h('br'),
                h('span', { className: 'dshss-uuid' }, s.uuid)
              ),
              h('span'),
              h('input', {
                type: 'checkbox', checked: pushSel.has(s.uuid),
                onClick: (e) => e.stopPropagation(),
                onChange: () => toggleSet(setPushSel, s.uuid),
              })
            )
          ))
        )
      )

      return h('div', { className: 'dshss' },
        h('div', { className: 'dshss-card' },
          h('div', { className: 'dshss-head' },
            h('span', { className: 'dshss-htitle' }, h('i', { className: 'dshss-dot' }), tr('pull')),
            h('span', { className: 'dshss-count' }, tr('selected')(pullSel.size, filteredPull.length))
          ),
          h('div', { className: 'dshss-attach' },
            h('label', { className: 'dshss-check' },
              h('input', { type: 'checkbox', checked: pullAttach, onChange: (e) => setPullAttach(e.target.checked) }),
              tr('attachPull')
            ),
            h('span')
          ),
          h('div', { className: 'dshss-attach' },
            h('label', { className: 'dshss-unit' },
              tr('pullWorkspace'),
              h('select', {
                className: 'dshss-sel', value: pullWorkspace,
                style: { width: 200, flex: '0 0 200px' },
                onChange: (e) => setPullWorkspace(e.target.value),
              },
                h('option', { value: '' }, tr('pullWorkspaceHint')),
                workspaceRows.map((w) => h('option', { key: w.workspaceId, value: w.workspaceId },
                  (w.title || decodeCwd(w.path) || '(未命名工作区)'))
                )
              )
            ),
            h('span')
          ),
          h('div', { className: 'dshss-toolbar' },
            h('input', {
              className: 'dshss-input', style: { flex: '1 1 160px' }, type: 'text',
              value: pullQuery, placeholder: tr('search'), onChange: (e) => setPullQuery(e.target.value),
            }),
            h('button', { type: 'button', className: 'dshss-btn dshss-btn-sm', disabled: busy, onClick: syncRemote, title: tr('syncRemote') }, tr('syncRemote')),
            h('button', { type: 'button', className: 'dshss-btn dshss-btn-sm', onClick: load }, tr('refresh')),
            h('button', {
              type: 'button', className: 'dshss-btn dshss-btn-sm dshss-btn-primary', disabled: busy || !pullSel.size,
              onClick: () => requestPull([...pullSel], pullAttach),
            }, tr('pullSelected')),
            h('button', {
              type: 'button', className: 'dshss-btn dshss-btn-sm dshss-btn-danger', disabled: busy || !pullSel.size,
              onClick: () => setDelIds([...pullSel]),
            }, tr('deleteSelected'))
          ),
          h('div', { className: 'dshss-list' },
            filteredPull.length ? pullRows : h('div', { className: 'dshss-empty' }, tr('noSessions'))
          ),
          result ? h('pre', { className: 'dshss-result' }, result) : null
        ),

        h('div', { className: 'dshss-card' },
          h('div', { className: 'dshss-head' },
            h('span', { className: 'dshss-htitle' }, h('i', { className: 'dshss-dot' }), tr('push')),
            h('span', { className: 'dshss-count' }, tr('selected')(pushSel.size, localSessions.length))
          ),
          h('div', { className: 'dshss-attach' },
            h('label', { className: 'dshss-check' },
              h('input', { type: 'checkbox', checked: pushAttach, onChange: (e) => setPushAttach(e.target.checked) }),
              tr('attachPush')
            ),
            h('span', { className: 'dshss-unit' },
              tr('maxLimit'),
              h('input', { type: 'number', min: 0, value: maxMB, onChange: (e) => setMaxMB(e.target.value) })
            )
          ),
          h('div', { className: 'dshss-toolbar' },
            h('input', {
              className: 'dshss-input', style: { flex: '1 1 160px' }, type: 'text',
              value: pushQuery, placeholder: tr('searchWs'), onChange: (e) => setPushQuery(e.target.value),
            }),
            h('button', { type: 'button', className: 'dshss-btn dshss-btn-sm', disabled: busy, onClick: load }, tr('refresh')),
            h('button', {
              type: 'button', className: 'dshss-btn dshss-btn-sm dshss-btn-primary', disabled: busy,
              onClick: () => run('/push', { uuids: [...pushSel], attach: pushAttach, maxMB: Number(maxMB) || 0 }),
            }, tr('pushSelected')),
            h('button', { type: 'button', className: 'dshss-btn dshss-btn-sm', disabled: busy, onClick: () => run('/status', {}) }, tr('status'))
          ),
          progress ? h('div', { className: 'dshss-progress' },
            h('div', { className: 'dshss-progress-top' },
              h('span', { className: 'dshss-progress-stage' },
                progress.active ? h('i', { className: 'dshss-progress-spin' }) : null,
                progress.stage || tr('pushProgress')
              ),
              h('span', { className: 'dshss-progress-pct' }, `${progress.pct || 0}%`)
            ),
            h('div', { className: 'dshss-progress-track' },
              h('div', { className: 'dshss-progress-fill', style: { width: `${progress.pct || 0}%` } })
            ),
            progress.detail ? h('div', { className: 'dshss-progress-detail' }, progress.detail) : null
          ) : null,
          h('div', { className: 'dshss-tree' },
            groups.length ? groupEls : h('div', { className: 'dshss-empty' }, tr('noLocalSessions'))
          )
        ),

        sshSetup ? h(Modal, {
          title: tr('sshSetupTitle'), onClose: closeSshSetup,
          icon: '!', tone: 'error',
          actions: [
            h('button', { type: 'button', className: 'dshss-btn dshss-btn-primary', key: 'ok', onClick: closeSshSetup }, tr('close')),
          ],
        },
          h('div', null, tr('sshSetupIntro')),
          h('div', { className: 'dshss-setup-sec' },
            h('b', null, tr('sshSetupReasons')),
            h('div', { className: 'dshss-setup-list' },
              (sshSetup.reasons || []).map((r, i) => h('div', { className: 'dshss-setup-reason', key: 'r' + i }, '• ' + r))
            )
          ),
          h('div', { className: 'dshss-setup-sec' },
            h('b', null, tr('sshSetupSteps') + (sshSetup.host ? `（${sshSetup.host}）` : '')),
            h('div', { className: 'dshss-setup-list' },
              (sshSetup.steps || []).map((s, i) => h('div', { key: 's' + i }, s))
            )
          ),
          h('div', { className: 'dshss-setup-hint' }, tr('sshSetupHint'))
        ) : null,

        pushOk ? h(Modal, {
          title: tr('pushOkTitle'), onClose: closePushOk,
          icon: '✓', tone: 'success',
          actions: [],
        },
          h('div', { className: 'dshss-error', style: { borderColor: 'rgba(34,197,94,.3)', background: 'rgba(34,197,94,.06)', color: 'var(--dsw-alias-state-success-primary,#22c55e)' } }, pushOk)
        ) : null,

        error ? h(Modal, {
          title: tr('errorTitle'), onClose: () => setError(''),
          icon: '!', tone: 'error',
          actions: [
            h('button', { type: 'button', className: 'dshss-btn dshss-btn-primary', key: 'ok', onClick: () => setError('') }, tr('close')),
          ],
        },
          h('div', { className: 'dshss-error' }, error)
        ) : null,

        detail ? h(Modal, {
          title: tr('detail'), onClose: () => setDetail(null),
          actions: [
            h('button', { type: 'button', className: 'dshss-btn', key: 'close', onClick: () => setDetail(null) }, tr('close')),
            h('button', {
              type: 'button', className: 'dshss-btn dshss-btn-primary', key: 'pull', disabled: busy,
              onClick: () => { setDetail(null); requestPull([detail.uuid], pullAttach) },
            }, tr('pull')),
          ],
        },
          h('div', { className: 'dshss-kv' },
            h('b', null, tr('noTitle')), h('span', null, detail.title || tr('noTitle')),
            h('b', null, tr('uuid')), h('span', { className: 'dshss-uuid' }, detail.uuid),
            h('b', null, tr('time')), h('span', null, detail.time || '-'),
            h('b', null, tr('cwd')), h('span', null, detail.cwdDir || '-'),
            h('b', null, tr('machine')), h('span', null, detail.machine || '-'),
            h('b', null, tr('commit')), h('span', { className: 'dshss-uuid' },
              `[session-sync] session ${detail.uuid} | cwd=${detail.cwdDir || ''} | machine=${detail.machine || ''} | ${detail.time || ''}`)
          )
        ) : null,

        delIds ? h(Modal, {
          title: tr('confirmDelete'), onClose: () => setDelIds(null),
          actions: [
            h('button', { type: 'button', className: 'dshss-btn', key: 'c', onClick: () => setDelIds(null) }, tr('cancel')),
            h('button', {
              type: 'button', className: 'dshss-btn dshss-btn-danger', key: 'd', disabled: busy,
              onClick: () => { const ids = delIds; setDelIds(null); setPullSel(new Set()); run('/delete', { uuids: ids }) },
            }, tr('confirm')),
          ],
        },
          h('div', null, tr('deleteNote')),
          h('div', { className: 'dshss-meta', style: { marginTop: 8 } },
            delIds.map((id) => h('div', { className: 'dshss-uuid' }, id))
          )
        ) : null,

        conflict ? h(Modal, {
          title: tr('conflictTitle'), onClose: () => setConflict(null),
          actions: [
            h('button', { type: 'button', className: 'dshss-btn', key: 'c', onClick: () => setConflict(null) }, tr('cancel')),
            h('button', {
              type: 'button', className: 'dshss-btn dshss-btn-primary', key: 'ok', disabled: busy,
              onClick: confirmConflict,
            }, tr('conflictConfirm')),
          ],
        },
          h('div', { className: 'dshss-setup-hint', style: { marginTop: 0 } }, tr('conflictIntro')),
          h('div', null, conflict.conflicting.map((u) => {
            const s = sessions.find((x) => x.uuid === u)
            return h('div', { className: 'dshss-conflict-row', key: u },
              h('div', {
                className: 'dshss-conflict-title', title: u,
              }, (s && s.title) || tr('noTitle')),
              h('div', { className: 'dshss-uuid', style: { fontSize: 10 } }, u),
              h('div', { className: 'dshss-conflict-opts' },
                h('label', null,
                  h('input', {
                    type: 'radio', name: 'dshss-conflict-' + u,
                    checked: conflict.choices[u] === 'overwrite',
                    onChange: () => setConflict((c) => Object.assign({}, c, {
                      choices: Object.assign({}, c.choices, { [u]: 'overwrite' }),
                    })),
                  }),
                  tr('conflictOverwrite')
                ),
                h('label', null,
                  h('input', {
                    type: 'radio', name: 'dshss-conflict-' + u,
                    checked: conflict.choices[u] === 'clone',
                    onChange: () => setConflict((c) => Object.assign({}, c, {
                      choices: Object.assign({}, c.choices, { [u]: 'clone' }),
                    })),
                  }),
                  tr('conflictClone')
                )
              )
            )
          }))
        ) : null
      )
    }

    return {
      inject: ['slots', 'locale', 'workspaces', 'sessions', 'sidebarRight', 'sidebarRightTabs', 'contextMenus'],
      apply(ctx) {
        // The Host-authoritative workspace registry — the same source the left
        // sidebar uses. Resolve it lazily (client inject edges are informational,
        // not apply-ordering), so the service is mounted by the time the panel
        // actually renders. Reusing it keeps the push panel's workspace list,
        // names and order identical to the sidebar.
        const getWorkspaces = () => {
          try {
            return ctx.get && typeof ctx.get === 'function' ? ctx.get('workspaces') : null
          } catch { return null }
        }
        // The client `sessions` service owns the sidebar session list snapshot.
        // Pull/clone writes files straight to disk, so this snapshot must be
        // refreshed via `sessions.refresh()` (host session.list RPC re-scans
        // disk) or the newly-added session stays invisible in the UI.
        const getSessions = () => {
          // Cordis mounts injected client services both as ctx.<name> and via
          // ctx.get(name); accept either so refresh works across host versions.
          try {
            if (ctx.sessions && typeof ctx.sessions.refresh === 'function') return ctx.sessions
          } catch {}
          try {
            return ctx.get && typeof ctx.get === 'function' ? ctx.get('sessions') : null
          } catch { return null }
        }
        let bound = null
        if (ctx.locale && typeof ctx.locale.register === 'function') {
          try {
            ctx.effect(() => ctx.locale.register(NS, dict), 'session-sync: ui locale')
            if (typeof ctx.locale.bind === 'function') bound = ctx.locale.bind(NS)
          } catch {}
        }
        const tr = (k) => {
          let v
          try { v = bound && bound(k) } catch {}
          if (v && v !== k) return v
          const base = dict.zh[k]
          return typeof base === 'function' ? base : (base || k)
        }

        ctx.slots.inject('settings.section', () => {
          const d = ctx.slots.register({
            name: 'settings.section', id: 'session-sync', order: 46,
            label: () => tr('title'), icon: 'sync', locale: NS,
          }, () => h(SettingsSection, { tr }))
          return typeof d === 'function' ? d : () => {}
        })

        // Conversation header More menu: push the currently open session.
        // The header's rightmost button is the shared contextMenu.button for the
        // 'sessionHeader' target; contribute a data action to that menu instead
        // of rendering a separate button in header.actions.
        const contextMenus = () => {
          try {
            if (ctx.contextMenus && typeof ctx.contextMenus.register === 'function') return ctx.contextMenus
          } catch {}
          try {
            return ctx.get && typeof ctx.get === 'function' ? ctx.get('contextMenus') : null
          } catch { return null }
        }
        const cm = contextMenus()
        if (cm && typeof cm.register === 'function') {
          ctx.effect(() => cm.register({
            id: 'session-sync.pushCurrent', target: 'sessionHeader', order: 500,
            resolve: ({ sessionId }) => [{
              id: 'pushCurrent',
              label: tr('pushCurrent'),
              run: () => pushCurrentSession(sessionId, tr, (text, ok) => {
                try { cm.notify(text, !!ok) } catch { /* menu plugin may be unloading */ }
              }),
            }],
          }), 'session-sync: header push menu')
        }

        // Each slot must be registered independently. A shared guard would let
        // whichever inject fires first suppress the other, hiding the sidebar.
        // The panellist slot expects an ICON component sized 16-18px, not text.
        const SyncIcon = ({ size }) => h('svg', {
          width: size || 18, height: size || 18, viewBox: '0 0 24 24',
          fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round',
          'aria-hidden': 'true',
        },
          h('path', { d: 'M20 11a8 8 0 1 0-2.3 5.7' }),
          h('polyline', { points: '20 4 20 11 13 11' }),
          h('path', { d: 'M4 13a8 8 0 0 0 13.7 5.3' }),
          h('polyline', { points: '4 20 4 13 11 13' })
        )
        // Right-sidebar tab: register the page type, then its body. The body is
        // rendered inside the rightbar's per-session tab seat, not the center
        // main panel. Opening the tab also expands the right sidebar column.
        const openRightbar = () => {
          try {
            if (ctx.sidebarRight && typeof ctx.sidebarRight.openTab === 'function') {
              ctx.sidebarRight.openTab(RIGHTBAR_TAB_KIND, { params: {} })
              return true
            }
          } catch {}
          return false
        }
        if (ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === 'function') {
          ctx.effect(() => ctx.sidebarRightTabs.register({
            id: RIGHTBAR_TAB_ID,
            kind: RIGHTBAR_TAB_KIND,
            priority: 'extension',
            title: (_address) => tr('title'),
            keepMounted: true,
          }), 'session-sync: rightbar tab type')
        }
        ctx.slots.inject('sidebar.right.pane.tab', () => {
          const d = ctx.slots.register({
            name: 'sidebar.right.pane.tab', key: RIGHTBAR_TAB_ID, locale: NS,
          }, () => h(SyncPanel, { tr, getWorkspaces, getSessions }))
          return typeof d === 'function' ? d : () => {}
        })
        ctx.slots.inject('sidebar.panellist', () => {
          const d = ctx.slots.register({
            name: 'sidebar.panellist', id: SIDEBAR_ID, order: 6,
            label: () => tr('title'), locale: NS,
          }, ({ size }) => h('span', {
            onClick: (e) => { e.stopPropagation(); openRightbar() },
            style: { display: 'inline-flex', width: size || 18, height: size || 18, cursor: 'pointer' },
          }, h(SyncIcon, { size })))
          return typeof d === 'function' ? d : () => {}
        })
      },
    }
  },
})
