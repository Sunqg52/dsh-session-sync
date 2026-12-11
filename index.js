import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'

// A link-installed bundle lives outside DSH's node_modules, so bare ESM imports
// cannot resolve @deepseek-ai/* from here. Resolve them from the very same
// instances the host uses.
function resolveDep(name) {
  const requires = []
  if (process.resourcesPath) {
    try {
      requires.push(createRequire(path.join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')))
    } catch {}
  }
  if (process.env.DSH_INSTALL_DIR) {
    try {
      requires.push(createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json')))
    } catch {}
  }
  requires.push(createRequire(import.meta.url))
  for (const req of requires) {
    try {
      return req(name)
    } catch {}
  }
  return requires[requires.length - 1](name)
}

const z = resolveDep('@deepseek-ai/schemastery')
const { defineTool, ToolArgsError } = resolveDep('@deepseek-ai/dsh-tools')

// These are operational errors surfaced in the UI error modal, not tool-argument
// validation failures. ToolArgsError expects a violations array (a plain string
// made it throw "violations.join is not a function" and hide the real reason),
// so use a plain Error to show a clean, direct message to the user.
function fail(message) {
  throw new Error(String(message))
}
let cordisSymbols = {}
try { cordisSymbols = resolveDep('@deepseek-ai/cordis').symbols || {} } catch {}

export const name = 'session-sync'

export const Config = z.object({
  medium: z.string().default('git'),
  syncDir: z.string().default(''),
  repoUrl: z.string().default(''),
  branch: z.string().default('main'),
  machineId: z.string().default(''),
  autoCommit: z.boolean().default(true),
  interval: z.number().default(0),
  // Directory used by the dedicated workspace that receives cloned sessions.
  // Empty = auto (<syncDir>/会话同步区, i.e. a folder under the configured
  // sync directory). Set an absolute path to override.
  cloneWorkspaceDir: z.string().default(''),
})

// workspaceRegistry is fetched lazily via ctx.get() in ensureCloneWorkspace so
// a missing service degrades gracefully instead of blocking plugin load.
export const inject = ['tools', 'commands', 'webServer']

const execFileAsync = promisify(execFile)
const SESSION_PREFIX = '[session-sync] session '
const ATTACH_PREFIX = '[session-sync] attachments '
const API_BASE = '/api/local/dsh-session-sync'
const TRUST_HEADER = 'x-dsh-session-sync'

// Both "git" and "gitee" media are backed by a git repository (Gitee is a git host).
function usesGit(config) {
  return config.medium === 'git' || config.medium === 'gitee'
}

// Live push progress, shared between push() and the /push-progress poll endpoint.
// The client polls this while the long-running /push request is in flight.
let pushState = { active: false, pct: 0, stage: '', detail: '', machine: '', error: '', startedAt: 0 }
function updatePushState(patch) {
  pushState = Object.assign({}, pushState, patch)
}

function dshHome() {
  if (process.env.DSH_HOME) return process.env.DSH_HOME
  return path.join(os.homedir(), '.dsh')
}

const SYNC_TREES = [
  'sessions',
  path.join('storages', 'session_projcache', 'sessions'),
  path.join('attachments', 'v1', 'objects'),
  path.join('attachments', 'v1', 'file-objects'),
  path.join('attachments', 'v1', 'files'),
]
const SESSION_TREE = SYNC_TREES[0]
const PROJCACHE_TREE = SYNC_TREES[1]
const ATTACH_TREES = SYNC_TREES.slice(2)

function mirrorDir() { return 'dsh-sync' }
function markersDir() { return '.dsh-sync' }
function lastPushPath(syncDir, machineId) {
  return path.join(syncDir, markersDir(), `last-push.${machineId}.json`)
}
function deletedPath(syncDir) {
  return path.join(syncDir, markersDir(), 'deleted.json')
}
function syncLogPath(syncDir) {
  return path.join(syncDir, mirrorDir(), '.sync-log.md')
}

function normalizeUuid(value) {
  return String(value || '').trim().replace(/^session-/, '').replace(/\.json$/, '')
}

async function walkFiles(root) {
  const out = []
  async function rec(dir, rel) {
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      const r = rel ? path.join(rel, e.name) : e.name
      if (e.isDirectory()) await rec(full, r)
      else if (e.isFile()) out.push({ full, rel: r })
    }
  }
  await rec(root, '')
  return out
}

function walkFilesSync(root) {
  const out = []
  function rec(dir, rel) {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      const r = rel ? path.join(rel, e.name) : e.name
      if (e.isDirectory()) rec(full, r)
      else if (e.isFile()) out.push({ full, rel: r })
    }
  }
  rec(root, '')
  return out
}

async function newestMtime(files) {
  let max = 0
  for (const f of files) {
    try {
      const st = await fs.stat(f.full)
      if (st.mtimeMs > max) max = st.mtimeMs
    } catch {}
  }
  return max
}

async function copyFileIfNewer(src, dest, watermark) {
  let st
  try { st = await fs.stat(src) } catch { return false }
  let dstat = null
  try { dstat = await fs.stat(dest) } catch {}
  // The mirror copy is missing (e.g. it was tombstoned/deleted on another
  // machine): always restore it, regardless of the watermark. Otherwise a
  // deleted-but-unchanged session could never be re-pushed.
  if (!dstat) {
    await fs.mkdir(path.dirname(dest), { recursive: true })
    await fs.copyFile(src, dest)
    return true
  }
  if (watermark && st.mtimeMs <= watermark) return false
  if (dstat.size === st.size && dstat.mtimeMs >= st.mtimeMs) return false
  await fs.mkdir(path.dirname(dest), { recursive: true })
  await fs.copyFile(src, dest)
  return true
}

async function appendLog(syncDir, line) {
  try {
    const p = syncLogPath(syncDir)
    await fs.mkdir(path.dirname(p), { recursive: true })
    await fs.appendFile(p, `- ${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch {}
}

async function runGit(cwd, args) {
  const { stdout } = await execFileAsync('git', args, {
    cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  })
  return (stdout || '').trim()
}

async function prepareGit(config, logger) {
  const syncDir = config.syncDir
  await fs.mkdir(syncDir, { recursive: true })
  const gitDir = path.join(syncDir, '.git')
  // 空目录且配置了远端 → 直接 clone。
  if (config.repoUrl && !existsSync(gitDir)) {
    const entries = await fs.readdir(syncDir)
    if (!entries.length) {
      await runGit(syncDir, ['clone', '--branch', config.branch, config.repoUrl, '.'])
    }
  }
  // 不是 git 仓库（含非空但无 .git 的目录）→ 自动初始化为 git 仓库，
  // 这样即使目录里已有镜像内容也能继续同步，不再因“非空非仓库”而中断。
  if (!existsSync(gitDir)) {
    await runGit(syncDir, ['init'])
    try { await runGit(syncDir, ['checkout', '-b', config.branch]) } catch {}
    logger?.info?.(`[session-sync] 已在 ${syncDir} 自动初始化 git 仓库`)
  }
  // 配置了远端但仓库还没关联 origin → 自动关联，便于后续 push/pull。
  if (config.repoUrl) {
    try {
      const remote = await runGit(syncDir, ['remote'])
      if (!remote) await runGit(syncDir, ['remote', 'add', 'origin', config.repoUrl])
    } catch {}
  }
}

// Preflight before every push. When the remote is reached over SSH, verify that
// "方案 A" (a local SSH key + a known_hosts entry + successful authentication)
// actually works. If it does not, return a structured result so the UI can show
// a guided setup modal instead of letting git fail deep inside push with a
// cryptic "Host key verification failed" / "Permission denied (publickey)".
async function sshPreflight(config, onProgress) {
  const tick = (pct, detail) => onProgress && onProgress({ pct, stage: '预检', detail })
  const url = config.repoUrl || ''
  if (!usesGit(config) || !url) return { ok: true, scheme: 'none' }
  let scheme = 'unknown', host = ''
  let m = url.match(/^git@([^:]+):/)
  if (m) { scheme = 'ssh'; host = m[1] }
  if (!host && (m = url.match(/^ssh:\/\/[^@/]*@?([^/]+)\//))) { scheme = 'ssh'; host = m[1] }
  if (!host && (m = url.match(/^https?:\/\/([^/]+)\//))) { scheme = 'https'; host = m[1] }
  // HTTPS / local / file remotes have no SSH-key requirement — pass straight through.
  if (scheme !== 'ssh') { tick(8, '远端无需 SSH 检查'); return { ok: true, scheme, host } }

  const sshDir = path.join(os.homedir(), '.ssh')
  const reasons = []
  const steps = []

  // 1) host key recorded in known_hosts?
  tick(2, `检查 ${host} 主机密钥（known_hosts）`)
  let knownHostOk = false
  try {
    await execFileAsync('ssh-keygen', ['-F', host], { windowsHide: true, encoding: 'utf8' })
    knownHostOk = true
  } catch {}
  if (!knownHostOk) reasons.push(`known_hosts 中缺少 ${host} 的主机密钥`)

  // 2) private key present locally?
  tick(4, '检查本机 SSH 私钥')
  const keyNames = ['id_ed25519', 'id_rsa', 'id_ecdsa', 'id_ed25519_sk']
  const hasKey = keyNames.some((k) => existsSync(path.join(sshDir, k)))
  if (!hasKey) reasons.push(`本机 ${sshDir} 下没有 SSH 私钥（id_ed25519 / id_rsa 等）`)

  // 3) real authentication probe (BatchMode so it never prompts for a password)
  tick(6, `验证 SSH 认证（${host}）`)
  let authOk = false
  // Gitee / GitHub reply to `ssh -T git@host` with EXIT CODE 1 and a message like
  // "Hi <user>! You've successfully authenticated, but GITEE.COM does not provide
  // shell access" on SUCCESS. Strip ANSI colour codes first — they wrap words
  // (e.g. "\x1b[32msuccessfully\x1b[0m authenticated") and would otherwise break
  // the "successfully authenticated" match and misreport success as failure.
  const stripAnsi = (s) => String(s == null ? '' : s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
  const classifyAuth = (raw) => {
    const out = stripAnsi(raw)
    const ok = /successfully authenticated/i.test(out) || /does not provide shell access/i.test(out)
    return { ok: ok && !/permission denied/i.test(out), out }
  }
  try {
    const { stdout = '', stderr = '' } = await execFileAsync('ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=no', '-T', `git@${host}`],
      { windowsHide: true, encoding: 'utf8' })
    const { ok, out } = classifyAuth(`${stdout}${stderr}`)
    authOk = ok
    if (!authOk) {
      if (/permission denied \(publickey\)/i.test(out) && hasKey) {
        reasons.push(`${host} 拒绝了本机 SSH 公钥，请把公钥添加到该平台账户`)
      } else if (/could not resolve hostname|connection timed out|network is unreachable/i.test(out)) {
        reasons.push(`无法连接 ${host}（网络或 DNS 问题）`)
      } else if (out.trim()) {
        reasons.push(`SSH 认证探测失败：${out.trim().slice(0, 240)}`)
      }
    }
  } catch (err) {
    // ssh -T exits 1 on authenticated-but-no-shell; that response lands here.
    const raw = String((err && (err.stderr || err.stdout)) || err?.message || err)
    const { ok, out } = classifyAuth(raw)
    authOk = ok
    if (!authOk) {
      if (/permission denied/i.test(out)) {
        if (hasKey) reasons.push(`${host} 拒绝了本机 SSH 公钥，请把公钥添加到该平台账户`)
      } else if (/host key verification failed/i.test(out)) {
        reasons.push(`${host} 的主机密钥校验失败（known_hosts 缺失或不匹配）`)
      } else {
        reasons.push(`SSH 认证探测失败：${out.trim().slice(0, 240)}`)
      }
    }
  }

  // A genuine successful auth probe implies a usable key; known_hosts is still
  // authoritative because git push verifies it with its own (non-relaxed) settings.
  if (authOk && knownHostOk) { tick(8, 'SSH 检查通过'); return { ok: true, scheme, host } }
  if (!reasons.length) reasons.push(`无法通过 SSH 连接到 ${host}，请按下面的步骤配置`)

  const pub = path.join(sshDir, 'id_ed25519.pub').replace(/\\/g, '/')
  steps.push(`1. 打开 Git Bash，生成密钥：ssh-keygen -t ed25519 -C "你的邮箱"（一路回车）`)
  steps.push(`2. 复制公钥：cat ${pub}`)
  steps.push(`3. 到 ${host} → 设置 → SSH 公钥，粘贴保存`)
  steps.push(`4. 添加主机密钥：ssh-keyscan -t rsa,ed25519 ${host} >> ~/.ssh/known_hosts`)
  steps.push(`5. 验证：ssh -T git@${host}，看到 "Hi ...! You have successfully authenticated" 即成功`)
  steps.push(`6. 或改用 HTTPS：把仓库地址改成 https://${host}/<用户>/<仓库>.git，用私人访问令牌推送（免 SSH 配置）`)

  return { ok: false, scheme, host, reasons: [...new Set(reasons)], steps }
}

// Identify which session (uuid + cwd dir) a sync-relative path belongs to.
function scopeOfRel(rel) {
  const parts = rel.split(path.sep)
  const i = parts.indexOf('sessions')
  if (i >= 0 && i + 2 < parts.length && /^session-.+/.test(parts[i + 2])) {
    return {
      uuid: normalizeUuid(parts[i + 2]),
      cwdDir: parts[i + 1],
      sessionDir: parts[i + 2],
    }
  }
  const base = parts[parts.length - 1] || ''
  const m = base.match(/^session-(.+)\.json$/)
  if (m) return { uuid: normalizeUuid(m[1]), cwdDir: '', sessionDir: '' }
  return null
}

function sessionUuidOfRel(rel) {
  const s = scopeOfRel(rel)
  return s && s.sessionDir ? s : null
}

async function commitIfDirty(syncDir, message, logger) {
  await runGit(syncDir, ['add', '-A'])
  const status = await runGit(syncDir, ['status', '--porcelain'])
  if (!status) return false
  await runGit(syncDir, ['commit', '-m', message])
  return true
}

// `git add -A <path>` fails with "pathspec did not match any files" when a
// pathspec doesn't exist. Only stage paths that are actually present.
async function gitAddExisting(syncDir, relPaths) {
  const present = relPaths.filter((p) => existsSync(path.join(syncDir, p)))
  if (present.length) await runGit(syncDir, ['add', '-A', ...present])
}

async function commitChangedSessions(syncDir, mirrorBase, changedFiles, machineId) {
  const byUuid = new Map()
  let attachmentFiles = 0
  for (const rel of changedFiles) {
    const info = sessionUuidOfRel(rel)
    if (info) {
      if (!byUuid.has(info.uuid)) byUuid.set(info.uuid, info)
    } else if (rel.startsWith('attachments') || rel.startsWith('storages')) {
      attachmentFiles++
    }
  }
  const now = new Date().toISOString()
  const sessionPath = path.join(mirrorDir(), SESSION_TREE)
  for (const [uuid, info] of byUuid) {
    await gitAddExisting(syncDir, [sessionPath])
    await commitIfDirty(syncDir, `${SESSION_PREFIX}${uuid} | cwd=${info.cwdDir} | machine=${machineId} | ${now}`, undefined)
  }
  if (attachmentFiles) {
    await gitAddExisting(syncDir, [path.join(mirrorDir(), PROJCACHE_TREE), path.join(mirrorDir(), 'attachments')])
    await commitIfDirty(syncDir, `${ATTACH_PREFIX}${attachmentFiles} | machine=${machineId} | ${now}`, undefined)
  }
  await commitIfDirty(syncDir, `[session-sync] housekeeping | machine=${machineId} | ${now}`, undefined)
}

// options: { uuids?:string[], cwds?:string[], attach?:boolean, maxMB?:number }
function inScope(rel, options) {
  if (!options) return true
  const hasUuids = Array.isArray(options.uuids) && options.uuids.length > 0
  const hasCwds = Array.isArray(options.cwds) && options.cwds.length > 0
  if (!hasUuids && !hasCwds) return true
  if (rel.startsWith(SESSION_TREE) || rel.startsWith(PROJCACHE_TREE)) {
    const info = scopeOfRel(rel)
    if (!info) return false
    if (hasUuids && !options.uuids.includes(info.uuid)) return false
    if (hasCwds && info.cwdDir && !options.cwds.includes(info.cwdDir)) return false
    return true
  }
  return true // attachments are content-addressed; handled by the attach flag
}

// Snapshot the mutable state a push touches, so a failed push can be rolled
// back to exactly its pre-push state (no advanced watermark, no half-synced
// mirror, no local commits that were never pushed).
async function snapshotPushState(syncDir, wmPath, gitEnabled) {
  const snap = { wmExisted: false, wmContent: '', head: '', logContent: null, deletedContent: null }
  try { snap.wmContent = await fs.readFile(wmPath, 'utf8'); snap.wmExisted = true } catch {}
  try { snap.deletedContent = await fs.readFile(deletedPath(syncDir), 'utf8') } catch {}
  if (gitEnabled && existsSync(path.join(syncDir, '.git'))) {
    try { snap.head = await runGit(syncDir, ['rev-parse', 'HEAD']) } catch {}
  }
  // Git stores these files with LF blobs; restore exactly that canonical form.
  try {
    const b = await fs.readFile(syncLogPath(syncDir))
    snap.logContent = Buffer.from(String(b).replace(/\r\n/g, '\n'), 'utf8')
  } catch {}
  return snap
}

async function restorePushState(syncDir, wmPath, snap, gitEnabled, copiedFiles) {
  // Drop the local commit(s) the failed push made. This MUST run first: on
  // Windows with core.autocrlf, `reset --hard` rewrites tracked worktree files
  // as CRLF. Restoring exact bytes afterwards leaves a clean, LF worktree;
  // doing it the other way round lets the reset re-introduce the CRLF churn.
  if (gitEnabled && existsSync(path.join(syncDir, '.git'))) {
    if (snap.head) { try { await runGit(syncDir, ['reset', '--hard', snap.head]) } catch {} }
  }
  // Watermark is the critical one: if it stays advanced, later pushes skip
  // files that were never actually pushed.
  try {
    if (snap.wmExisted) await fs.writeFile(wmPath, snap.wmContent, 'utf8')
    else { try { await fs.unlink(wmPath) } catch {} }
  } catch {}
  // Untracked copies (git disabled or autoCommit=false) are not reverted by reset.
  for (const c of copiedFiles) {
    if (!c.existedBefore) { try { await fs.unlink(c.dest) } catch {} }
  }
  // Restore the sync log's EXACT pre-push bytes (avoids CRLF/LF churn).
  try {
    const p = syncLogPath(syncDir)
    if (snap.logContent !== null) await fs.writeFile(p, snap.logContent)
    else { try { await fs.unlink(p) } catch {} }
  } catch {}
  // Restore the tombstone list exactly; a failed push must not un-delete a
  // session that was deliberately removed.
  try {
    const p = deletedPath(syncDir)
    if (snap.deletedContent !== null) await fs.writeFile(p, snap.deletedContent)
    else { try { await fs.unlink(p) } catch {} }
  } catch {}
  // Restore every tracked file the push overwrote to its EXACT pre-push bytes.
  for (const c of copiedFiles) {
    if (c.existedBefore && c.original !== null) {
      try { await fs.writeFile(c.dest, c.original) } catch {}
    }
  }
  // Rewriting files leaves git's stat cache stale (" M" with an empty diff).
  // Staging then resetting is the only reliable way on Windows to force git to
  // re-read each file and rebuild the worktree from HEAD's canonical LF blobs.
  if (gitEnabled && existsSync(path.join(syncDir, '.git'))) {
    try { await runGit(syncDir, ['add', '-A']) } catch {}
    try { await runGit(syncDir, ['reset', '--hard', snap.head || 'HEAD']) } catch {}
  }
}

async function push(config, ctx, logger, options) {
  const syncDir = config.syncDir
  const home = dshHome()
  const mirrorBase = path.join(syncDir, mirrorDir())
  const machineId = config.machineId || os.hostname()
  const wmPath = lastPushPath(syncDir, machineId)
  const gitEnabled = usesGit(config)
  // Snapshot before touching anything so a failed push can be rolled back.
  const snap = await snapshotPushState(syncDir, wmPath, gitEnabled)
  const copiedFiles = []
  let rolledBack = false
  const rollback = async () => {
    if (rolledBack) return
    rolledBack = true
    // Do NOT write any log here: appending after the reset would itself leave a
    // modified file, contradicting a clean rollback.
    await restorePushState(syncDir, wmPath, snap, gitEnabled, copiedFiles)
  }
  try {
  // Weights roughly follow where push spends its time; the scan loop reports by
  // file count so the bar advances smoothly while walking the session trees.
  const T_PREP = 8, T_SCAN = 55, T_WM = 5, T_GIT = 32
  updatePushState({ active: true, pct: 0, stage: '准备', detail: '初始化中转目录', machine: machineId, error: '', startedAt: Date.now() })
  await fs.mkdir(mirrorBase, { recursive: true })
  updatePushState({ pct: T_PREP, stage: '准备', detail: usesGit(config) ? '准备 git 仓库' : '初始化中转目录' })
  if (usesGit(config)) await prepareGit(config, logger)

  let watermark = 0
  try { watermark = JSON.parse(await fs.readFile(wmPath, 'utf8')).watermark || 0 } catch {}

  const wantAttach = options ? options.attach !== false : true
  const maxBytes = options && options.maxMB > 0 ? options.maxMB * 1024 * 1024 : 0
  // Pre-count scannable files so the scan loop can map file count to percent.
  const scanSets = []
  let scanTotal = 0
  for (const rel of SYNC_TREES) {
    const isAttach = ATTACH_TREES.includes(rel)
    if (isAttach && !wantAttach) continue
    const files = (await walkFiles(path.join(home, rel))).filter((f) => inScope(path.join(rel, f.rel), options))
    scanTotal += files.length
    scanSets.push({ rel, isAttach, files })
  }
  const changedRel = []
  const skippedLarge = []
  let scanned = 0
  updatePushState({ pct: T_PREP, stage: '扫描', detail: `共 ${scanTotal} 个文件` })
  for (const set of scanSets) {
    for (const f of set.files) {
      scanned++
      if (set.isAttach && maxBytes) {
        try {
          if ((await fs.stat(f.full)).size > maxBytes) { skippedLarge.push(f.rel); continue }
        } catch {}
      }
      const dest = path.join(mirrorBase, set.rel, f.rel)
      const existedBefore = existsSync(dest)
      // Capture the exact original bytes so rollback can restore them and no
      // CRLF/LF churn survives (git normalizes EOL on commit, reset won't).
      let original = null
      if (existedBefore) {
        try {
          const b = await fs.readFile(dest)
          original = Buffer.from(String(b).replace(/\r\n/g, '\n'), 'utf8')
        } catch {}
      }
      if (await copyFileIfNewer(f.full, dest, watermark)) {
        changedRel.push(path.join(set.rel, f.rel))
        copiedFiles.push({ dest, existedBefore, original })
      }
      if (scanned % 5 === 0 || scanned === scanTotal) {
        const pct = T_PREP + (scanTotal ? Math.round((scanned / scanTotal) * T_SCAN) : T_SCAN)
        updatePushState({ pct: Math.min(T_PREP + T_SCAN, pct), stage: '复制文件', detail: `${scanned}/${scanTotal} · 新增 ${changedRel.length}` })
      }
    }
  }
  // A session that was previously deleted (tombstoned) but is pushed again is
  // back in the mirror — un-tombstone it so the pull panel shows it again.
  // Only session uuids actually copied in this push are un-deleted, and only
  // when a file for that uuid really exists in the mirror after copying.
  try {
    const deleted = await readDeleted(syncDir)
    if (deleted.length) {
      const pushedIds = new Set()
      for (const rel of changedRel) {
        const info = sessionUuidOfRel(rel)
        if (info) pushedIds.add(info.uuid)
      }
      const kept = []
      for (const id of deleted) {
        if (!pushedIds.has(id)) { kept.push(id); continue }
        // Keep the tombstone unless a session file for it now exists in mirror.
        if (!(await findSessionRel(mirrorBase, id))) kept.push(id)
      }
      if (kept.length !== deleted.length) {
        await fs.mkdir(path.dirname(deletedPath(syncDir)), { recursive: true })
        await fs.writeFile(deletedPath(syncDir), JSON.stringify(kept, null, 2), 'utf8')
      }
    }
  } catch {}

  updatePushState({ pct: T_PREP + T_SCAN, stage: '校验', detail: '计算时间戳水位' })

  const newWatermark = await newestMtime(
    SYNC_TREES.flatMap((rel) => walkFilesSync(path.join(home, rel)))
  )
  await fs.mkdir(path.dirname(wmPath), { recursive: true })
  await fs.writeFile(wmPath, JSON.stringify({ machineId, watermark: newWatermark }), 'utf8')
  await appendLog(syncDir, `push from ${machineId}: ${changedRel.length} new file(s), ${scanned} scanned`)

  let gitInfo = ''
  if (usesGit(config)) {
    updatePushState({ pct: T_PREP + T_SCAN + T_WM, stage: 'Git', detail: '提交改动' })
    if (config.autoCommit) {
      await commitChangedSessions(syncDir, mirrorBase, changedRel, machineId)
    } else {
      await runGit(syncDir, ['add', '-A'])
      const status = await runGit(syncDir, ['status', '--porcelain'])
      if (status) fail(`中转仓库有未提交的改动（autoCommit=false）：\n${status.slice(0, 2000)}`)
    }
    const hasRemote = await runGit(syncDir, ['remote'])
    if (hasRemote) {
      updatePushState({ pct: T_PREP + T_SCAN + T_WM + 20, stage: 'Git', detail: '同步远端（pull --rebase）' })
      // First push to an empty remote: `pull` fails with "couldn't find remote
      // ref <branch>" because the branch does not exist there yet. Treat that
      // specific case as a normal bootstrap and skip the pull; any other pull
      // failure (e.g. a real rebase conflict) must still surface to the user.
      try {
        await runGit(syncDir, ['pull', '--rebase', '--autostash', 'origin', config.branch])
      } catch (err) {
        const text = String((err && (err.stderr || err.stdout)) || err?.message || err)
        const emptyRemote = /couldn't find remote ref|could not find remote ref|no such ref|does not appear to be a git repository/i.test(text)
        if (!emptyRemote) throw err
        updatePushState({ detail: '远端为空，首次推送跳过 pull' })
      }
      updatePushState({ pct: T_PREP + T_SCAN + T_WM + 26, stage: 'Git', detail: '推送远端（push -u）' })
      // `-u` sets upstream and creates refs/remotes/origin/<branch>, which the
      // pull panel relies on to decide a session actually reached the remote.
      await runGit(syncDir, ['push', '-u', 'origin', config.branch])
      gitInfo = '，已同步远端 git'
    } else {
      gitInfo = '，已提交到本地 git（无远端）'
    }
  }
  const attachmentCount = changedRel.filter((r) => r.startsWith('attachments')).length
  const attachNote = wantAttach ? `，附件 ${attachmentCount} 个` : '，未包含附件'
  let msg = `推送完成：复制 ${changedRel.length} 个文件，扫描 ${scanned} 个文件${attachNote}${gitInfo}。`
  updatePushState({ pct: 100, stage: '完成', detail: `复制 ${changedRel.length} 个文件${attachNote}`, active: false })
  if (skippedLarge.length) msg += `\n跳过 ${skippedLarge.length} 个超过上限的附件。`
  if (wantAttach && attachmentCount === 0 && scanned === changedRel.filter((r) => !r.startsWith('attachments')).length) {
    msg += '\n提示：本机 attachments 目录暂无附件文件（粘贴图片/上传文件才会生成）。'
  }
  return msg
  } catch (err) {
    // Any failure (git, copy, commit, ...) rolls back everything this push did,
    // so a failed push leaves no half-synced artifacts and does not advance the
    // watermark. SSH-check failures are classified on this path by the /push
    // route (see below), which now runs the check only after a push fails.
    updatePushState({ active: false, error: String(err?.message || err), detail: '推送失败，正在回滚' })
    await rollback()
    updatePushState({ detail: '推送失败，已回滚本次产物' })
    throw err
  }
}

async function readDeleted(syncDir) {
  try { return JSON.parse(await fs.readFile(deletedPath(syncDir), 'utf8')) } catch { return [] }
}

// In git mode the shared tombstone list is the one COMMITTED on the remote
// tracking ref. A machine's local working copy of deleted.json can drift from
// the remote (e.g. it still lists a uuid that another machine re-pushed and
// un-tombstoned, or its HEAD is behind). Filtering the REMOTE session list with
// that stale local file wrongly hides sessions that are actually on the remote.
// Prefer the version committed on <ref>; fall back to the local file.
async function readDeletedFromRef(syncDir, ref) {
  if (!ref) return null
  try {
    const txt = await runGit(syncDir, ['show', `${ref}:${markersDir()}/deleted.json`])
    const arr = JSON.parse(txt)
    return Array.isArray(arr) ? arr : null
  } catch { return null }
}

async function readTitle(mirrorBase, uuid) {
  const p = path.join(mirrorBase, PROJCACHE_TREE, `session-${uuid}.json`)
  try {
    const j = JSON.parse(await fs.readFile(p, 'utf8'))
    const rows = j?.record?.rows || {}
    let t = rows.title?.val
    if (typeof t !== 'string') t = rows.titleInput?.val?.first?.text
    if (typeof t === 'string' && t.trim()) return t.trim()
  } catch {}
  return ''
}

// Structured session index (uuid + human title + cwd + machine + time).
// Only sessions that actually reached the remote are listed. The authoritative
// local evidence for that is the remote-tracking ref refs/remotes/origin/<branch>:
// it advances only after a successful `git push` / `git fetch`. Local commits that
// were never pushed, and files merely copied into the mirror, sit outside this
// ref and must not appear in the pull list. On a pulling machine the same ref is
// updated by pull/fetch, so the identical rule applies there.
async function listSessionsData(config) {
  const syncDir = config.syncDir
  const mirrorBase = path.join(syncDir, mirrorDir())
  const rows = []
  let committedDeleted = null
  if (existsSync(path.join(syncDir, '.git'))) {
    const hasRemote = (await runGit(syncDir, ['remote']).catch(() => ''))
    if (hasRemote) {
      const ref = `refs/remotes/origin/${config.branch || 'main'}`
      let refExists = false
      try { await runGit(syncDir, ['rev-parse', '--verify', ref]); refExists = true } catch {}
      if (refExists) {
        // Use the tombstone list COMMITTED on the remote ref, not the local
        // working copy — the latter can be stale and hide re-pushed sessions.
        committedDeleted = await readDeletedFromRef(syncDir, ref)
        let log = ''
        try { log = await runGit(syncDir, ['log', ref, '--grep=session-sync', '--pretty=format:%s']) } catch {}
        const seen = new Set()
        for (const line of log.split('\n')) {
          if (!line.startsWith(SESSION_PREFIX)) continue
          const m = line.slice(SESSION_PREFIX.length).match(/^(\S+) \| cwd=(.*?) \| machine=(.*?) \| (.+)$/)
          if (!m) continue
          const [uuid, cwdDir, machine, time] = m.slice(1)
          if (seen.has(uuid)) continue
          seen.add(uuid)
          rows.push({ uuid, cwdDir, machine, time, title: await readTitle(mirrorBase, uuid) })
        }
      }
    }
    // A git remote is configured: only sessions on its tracking ref count.
    // If origin/<branch> doesn't exist yet, nothing reached the remote — stay empty.

    // Cloud-drive / shared-folder mode has NO git remote at all: the "remote" is
    // the shared mirror directory itself, so fall back to listing what is in it.
    if (!hasRemote) {
      const seen = new Set()
      for (const f of await walkFiles(path.join(mirrorBase, SESSION_TREE))) {
        const info = sessionUuidOfRel(f.rel)
        if (!info || seen.has(info.uuid)) continue
        seen.add(info.uuid)
        rows.push({
          uuid: info.uuid, cwdDir: info.cwdDir, machine: '',
          time: new Date(f.full && (await fs.stat(f.full)).mtimeMs).toISOString(),
          title: await readTitle(mirrorBase, info.uuid),
        })
      }
    }
  }
  const deleted = new Set(committedDeleted !== null ? committedDeleted : await readDeleted(syncDir))
  return rows.filter((r) => !deleted.has(r.uuid)).sort((a, b) => String(b.time).localeCompare(String(a.time)))
}

// Enumerate THIS machine's local DSH sessions — used by the push panel so it is
// non-empty even before the first push (listSessionsData only reads the mirror).
async function listLocalSessions(config) {
  const home = dshHome()
  const seen = new Set()
  const rows = []
  const machine = config.machineId || os.hostname()
  for (const f of await walkFiles(path.join(home, SESSION_TREE))) {
    const info = sessionUuidOfRel(path.join(SESSION_TREE, f.rel))
    if (!info || seen.has(info.uuid)) continue
    seen.add(info.uuid)
    let time = ''
    try { time = new Date((await fs.stat(f.full)).mtimeMs).toISOString() } catch {}
    rows.push({
      uuid: info.uuid, cwdDir: info.cwdDir, machine, time,
      title: await readTitle(home, info.uuid),
    })
  }
  return rows.sort((a, b) => String(b.time).localeCompare(String(a.time)))
}

async function listSessions(config, ctx, logger) {
  if (!existsSync(path.join(config.syncDir, '.git'))) {
    return '尚无会话索引（中转目录还不是 git 仓库，或尚未执行过 push）。'
  }
  const rows = await listSessionsData(config)
  if (!rows.length) return '会话索引为空（还没有任何 [session-sync] session 提交）。'
  const head = `共 ${rows.length} 个会话（标题 | uuid | 机器 | 时间）：`
  return [head, ...rows.map((r) => `${r.title || '(无标题)'} | ${r.uuid} | ${r.machine} | ${r.time}`)].join('\n')
}

async function findSessionRel(mirrorBase, uuid) {
  const files = await walkFiles(path.join(mirrorBase, SESSION_TREE))
  for (const f of files) {
    const parts = f.rel.split(path.sep)
    const i = parts.indexOf('session-' + uuid)
    if (i >= 1) return path.join(SESSION_TREE, ...parts.slice(0, i + 1))
  }
  return null
}

// --- zstd frame helpers (for cloning a session under a fresh uuid) ---
// A session.v4.jsonl.zstd is a concatenation of independent zstd frames,
// one JSONL line per frame. Walk the frame structure so each frame can be
// decompressed, rewritten and re-compressed independently.
function frameBounds(buf) {
  const out = []
  const n = buf.length
  let i = 0
  while (i + 4 <= n) {
    if (buf[i] !== 0x28 || buf[i + 1] !== 0xb5 || buf[i + 2] !== 0x2f || buf[i + 3] !== 0xfd) break
    const start = i
    i += 4
    const fhd = buf[i++]
    const fcsFlag = (fhd >> 6) & 3
    const single = !!(fhd & 0x20)
    const checksum = !!(fhd & 0x04)
    const dictFlag = fhd & 3
    if (!single) i += 1 // window descriptor
    if (dictFlag === 1) i += 1
    else if (dictFlag === 2) i += 2
    else if (dictFlag === 3) i += 4
    if (fcsFlag === 0) { if (single) i += 1 }
    else if (fcsFlag === 1) i += 2
    else if (fcsFlag === 2) i += 4
    else i += 8
    let last = false
    while (!last && i + 3 <= n) {
      const bh = buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16)
      i += 3
      last = !!(bh & 1)
      const type = (bh >> 1) & 3
      const size = bh >> 3
      if (type === 1) i += 1 // RLE block = one byte
      else i += size // Raw / Compressed block
    }
    if (checksum) i += 4
    if (i <= n) out.push({ start, end: i })
    else break
  }
  return out
}

async function rewriteSessionLog(src, dest, oldUuid, newUuid, cloneTitle, targetCwd) {
  const buf = await fs.readFile(src)
  const from = 'session-' + oldUuid
  const to = 'session-' + newUuid
  // Rewrite structural uuid refs in every frame; additionally retitle the
  // authoritative session/title events so the clone shows its own name even
  // when DSH rebuilds the projection from the log. Frame 0 carries the
  // authoritative session header (incl. cwd) — retarget it so the relocated
  // clone groups under the new workspace, and assertStoredIdentity stays valid.
  const transform = (text) => {
    // Frames can hold many JSONL lines; rewrite per line so per-event changes
    // (header cwd, session/title) actually apply instead of failing JSON.parse.
    return text.split('\n').map((line) => {
      let out = line
      if (targetCwd && out.includes('"type":"session"')) {
        try {
          const j = JSON.parse(out)
          if (j && j.type === 'session' && j.version === 4) {
            j.cwd = targetCwd
            out = JSON.stringify(j)
          }
        } catch {}
      }
      if (out.includes(from)) out = out.split(from).join(to)
      if (cloneTitle && out.includes('"session/title"')) {
        try {
          const j = JSON.parse(out)
          if (j && j.type === 'session/title' && j.data && typeof j.data.title === 'string') {
            j.data.title = cloneTitle
            out = JSON.stringify(j)
          }
        } catch {}
      }
      return out
    }).join('\n')
  }
  const isZstd = buf.length >= 4 && buf[0] === 0x28 && buf[1] === 0xb5 && buf[2] === 0x2f && buf[3] === 0xfd
  let outBuf
  if (isZstd) {
    const bounds = frameBounds(buf)
    if (bounds.length && bounds[bounds.length - 1].end === buf.length) {
      const parts = []
      for (const { start, end } of bounds) {
        let text = zstdDecompressSync(buf.subarray(start, end)).toString('utf8')
        parts.push(zstdCompressSync(Buffer.from(transform(text), 'utf8')))
      }
      outBuf = Buffer.concat(parts)
    } else {
      // Fallback: split on magic boundaries and decompress each slice.
      const parts = []
      let pos = 0
      while (pos < buf.length) {
        let next = buf.indexOf(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), pos + 4)
        if (next < 0) next = buf.length
        let text = zstdDecompressSync(buf.subarray(pos, next)).toString('utf8')
        parts.push(zstdCompressSync(Buffer.from(transform(text), 'utf8')))
        pos = next
      }
      outBuf = Buffer.concat(parts)
    }
  } else {
    outBuf = Buffer.from(transform(buf.toString('utf8')), 'utf8')
  }
  await fs.mkdir(path.dirname(dest), { recursive: true })
  await fs.writeFile(dest, outBuf)
}

async function rewriteProjcache(src, dest, oldUuid, newUuid, newTitle, targetCwd) {
  let text = await fs.readFile(src, 'utf8')
  text = text.split('session-' + oldUuid).join('session-' + newUuid)
  try {
    const j = JSON.parse(text)
    if (j && j.record) {
      if (typeof newTitle === 'string' && j.record.rows && j.record.rows.title) {
        j.record.rows.title.val = newTitle
      }
      if (targetCwd) {
        if (j.record.identity) j.record.identity.cwd = targetCwd
        if (j.record.rows && j.record.rows.workingDirectory) j.record.rows.workingDirectory.val = targetCwd
      }
    }
    text = JSON.stringify(j)
  } catch {}
  await fs.mkdir(path.dirname(dest), { recursive: true })
  await fs.writeFile(dest, text, 'utf8')
}

// Ensure a dedicated workspace named 会话同步区 exists and return its directory.
// The workspace registry creates a record from an EXISTING fully-qualified
// directory; we create the directory first, then create/reuse the record by
// path so repeated clones all land in the same workspace.
async function ensureCloneWorkspace(ctx, config, logger) {
  // Per user request: create the "会话同步区" folder UNDER the configured sync
  // directory (e.g. E:\dsh-sync\会话同步区). Fall back to DSH_HOME/workspaces
  // only when no syncDir is configured.
  const home = dshHome()
  const dir = (config.cloneWorkspaceDir && path.isAbsolute(config.cloneWorkspaceDir))
    ? config.cloneWorkspaceDir
    : (config.syncDir ? path.join(config.syncDir, '会话同步区') : path.join(home, 'workspaces', '会话同步区'))
  await fs.mkdir(dir, { recursive: true })
  // The folder now lives inside the git sync dir; keep its contents out of
  // commits/pushes (git add -A in commitIfDirty would otherwise stage them).
  if (config.syncDir && path.resolve(dir).startsWith(path.resolve(config.syncDir) + path.sep)) {
    try {
      const ignorePath = path.join(config.syncDir, '.gitignore')
      const rel = path.relative(config.syncDir, dir).split(path.sep).join('/')
      let lines = existsSync(ignorePath) ? await fs.readFile(ignorePath, 'utf8') : ''
      const entry = '/' + rel + '/'
      if (!lines.split(/\r?\n/).some((l) => l.trim() === entry)) {
        lines = (lines ? lines.replace(/\s*$/, '') + '\n' : '') + entry + '\n'
        await fs.writeFile(ignorePath, lines, 'utf8')
      }
    } catch {}
  }

  let registry = null
  try { registry = ctx?.get?.('workspaceRegistry') || ctx?.workspaceRegistry || null } catch {}
  if (!registry || typeof registry.list !== 'function' || typeof registry.create !== 'function') {
    logger?.warn?.('[session-sync] workspaceRegistry 不可用，副本仍写入目录但可能不显示在 workspace 列表')
    return { dir, workspace: null }
  }

  let workspace = null
  const wanted = path.resolve(dir)
  const wantedKey = path.normalize(wanted).toLowerCase()
  const staleEmpty = []
  for (const ws of registry.list()) {
    let same = false
    try { same = path.normalize(path.resolve(String(ws.path || ''))).toLowerCase() === wantedKey } catch {}
    if (same) { workspace = ws; break }
    // A previous run may have created a same-titled workspace at the wrong
    // location (e.g. DSH_HOME/workspaces). Do NOT reuse it by title — a
    // workspace's path is immutable and attachSession would fail on cwd
    // mismatch. Collect empty ones for cleanup below.
    if (ws.title === '会话同步区') {
      let ids = []
      try { ids = ws.sessionIds || [] } catch {}
      if (ids.length === 0) staleEmpty.push(ws)
    }
  }
  // Remove stale empty 会话同步区 workspaces so only the correct one remains.
  for (const ws of staleEmpty) {
    try {
      if (typeof registry.delete === 'function') {
        await registry.delete(ws.id)
        logger?.info?.(`[session-sync] 已清理旧工作区 会话同步区 (${ws.path})`)
      }
    } catch (err) {
      logger?.warn?.(`[session-sync] 清理旧工作区失败: ${String(err?.message || err)}`)
    }
  }
  if (!workspace) {
    try {
      workspace = await registry.create(wanted, '会话同步区')
      logger?.info?.(`[session-sync] 已创建工作区 会话同步区 -> ${wanted}`)
    } catch (err) {
      logger?.warn?.(`[session-sync] 创建工作区失败: ${String(err?.message || err)}`)
    }
  } else if (workspace.title !== '会话同步区' && typeof workspace.setTitle === 'function') {
    try { await workspace.setTitle('会话同步区') } catch {}
  }
  return { dir: wanted, workspace }
}

// projectKey per @deepseek-ai/dsh-session-persistence-jsonl format.ts: separators
// (/ \ :) collapse to '-', unsafe code units use ~XXXX, strip leading '-',
// wrap in '--', truncate to 251 chars. Used to place a clone into the matching
// session directory so assertStoredIdentity accepts the rewritten header cwd.
function projectKey(cwd) {
  if (!cwd) return '--root--'
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

// Clone a pulled session into a brand-new local session (fresh uuid), leaving
// the existing local session untouched. Only structural "session-<uuid>"
// references are rewritten; bare uuids inside message content are preserved.
async function cloneSession(config, ctx, logger, rawUuid, attach = true, target = null) {
  const syncDir = config.syncDir
  const home = dshHome()
  const mirrorBase = path.join(syncDir, mirrorDir())
  const uuid = normalizeUuid(rawUuid)
  if (!uuid) fail('clone_session 需要 sessionId（uuid）')

  if (usesGit(config)) {
    const hasRemote = await runGit(syncDir, ['remote'])
    if (hasRemote) await runGit(syncDir, ['pull', '--rebase', '--autostash', 'origin', config.branch])
  }
  if (!existsSync(mirrorBase)) return `中转目录 ${mirrorBase} 尚不存在，无法新增会话。`

  const sessionRel = await findSessionRel(mirrorBase, uuid)
  if (!sessionRel) return `未在镜像中找到会话 ${uuid}，无法新增。`

  const newUuid = crypto.randomUUID()
  // When cloning, relocate the copy into a workspace: an explicitly chosen
  // target (from the pull dialog) wins; otherwise fall back to the dedicated
  // 会话同步区 workspace. Rewrite the header cwd and place the files in that
  // project dir, then register membership so DSH shows it under that workspace.
  let targetCwd
  let workspace
  let targetTitle
  if (target && (target.path || target.id)) {
    let registry = null
    try { registry = ctx?.get?.('workspaceRegistry') || ctx?.workspaceRegistry || null } catch {}
    const keyOf = (p) => { try { return path.normalize(path.resolve(p)).toLowerCase() } catch { return String(p).toLowerCase() } }
    const wantedKey = target.path ? keyOf(String(target.path)) : ''
    for (const ws of (registry && typeof registry.list === 'function') ? registry.list() : []) {
      if ((target.id && String(ws.id) === String(target.id)) ||
          (target.path && keyOf(String(ws.path || '')) === wantedKey)) { workspace = ws; break }
    }
    if (workspace) {
      targetCwd = workspace.path || (workspace.record && workspace.record.path)
      targetTitle = workspace.title || targetTitle
    }
  }
  if (!targetCwd) {
    const fallback = await ensureCloneWorkspace(ctx, config, logger)
    targetCwd = fallback.dir
    workspace = fallback.workspace
  }
  const parts = sessionRel.split(path.sep)
  const uuidIndex = parts.findIndex((p) => p === 'session-' + uuid)
  if (uuidIndex >= 0) parts[uuidIndex - 1] = projectKey(targetCwd)
  const newSessionRel = parts.join(path.sep).split('session-' + uuid).join('session-' + newUuid)

  // A clone is a brand-new session; give it a distinguishable title so the
  // copy does not look identical to the source in the session list. Compute
  // it once and apply to BOTH the log's session/title events and projcache.
  const cacheSrc = path.join(mirrorBase, PROJCACHE_TREE, `session-${uuid}.json`)
  let sourceTitle = ''
  try {
    const j = JSON.parse(await fs.readFile(cacheSrc, 'utf8'))
    const rows = j?.record?.rows || {}
    sourceTitle = (typeof rows.title?.val === 'string' && rows.title.val.trim())
      ? rows.title.val.trim()
      : (typeof rows.titleInput?.val?.first?.text === 'string' ? rows.titleInput.val.first.text.trim() : '')
  } catch {}
  const baseTitle = sourceTitle || '未命名会话'
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const stamp = `${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
  const cloneTitle = `${baseTitle}（副本 ${stamp}）`

  let copied = 0
  for (const f of await walkFiles(path.join(mirrorBase, sessionRel))) {
    const dest = path.join(home, newSessionRel, f.rel)
    if (/(^|[\\/])session\.v4\.jsonl(?:\.zstd)?$/.test(f.rel)) {
      await rewriteSessionLog(f.full, dest, uuid, newUuid, cloneTitle, targetCwd)
      copied++
    } else if (await copyFileIfNewer(f.full, dest, 0)) copied++
  }

  if (existsSync(cacheSrc)) {
    const cacheDest = path.join(home, PROJCACHE_TREE, `session-${newUuid}.json`)
    await rewriteProjcache(cacheSrc, cacheDest, uuid, newUuid, cloneTitle, targetCwd)
    copied++
  }

  if (attach) {
    for (const rel of ATTACH_TREES) {
      for (const f of await walkFiles(path.join(mirrorBase, rel))) {
        if (await copyFileIfNewer(f.full, path.join(home, rel, f.rel), 0)) copied++
      }
    }
  }
  // Register the clone with the workspace so DSH actually lists it under
  // 会话同步区. attachSession re-reads the stored header (fresh disk scan),
  // validates its cwd === workspace path, and updates the workspace record.
  if (workspace && typeof workspace.attachSession === 'function') {
    try {
      await workspace.attachSession('session-' + newUuid)
      logger?.info?.(`[session-sync] 副本 ${newUuid} 已登记到工作区 会话同步区`)
    } catch (err) {
      logger?.warn?.(`[session-sync] 登记副本到工作区失败: ${String(err?.message || err)}`)
    }
  }

  const machineId = config.machineId || os.hostname()
  await appendLog(syncDir, `clone_session ${uuid} -> ${newUuid} by ${machineId}: ${copied} file(s) -> ${targetCwd}`)
  const wsName = (workspace && workspace.title) || (workspace && workspace.record && workspace.record.title) || targetCwd
  return `已新增会话 ${newUuid}（源 ${uuid}，标题已加「（副本）」后缀）：写入 ${copied} 个文件到 ${home}，并归入工作区「${wsName}」(${targetCwd})。`
}

async function pullSession(config, ctx, logger, rawUuid, attach = true) {
  const syncDir = config.syncDir
  const home = dshHome()
  const mirrorBase = path.join(syncDir, mirrorDir())
  if (!existsSync(mirrorBase)) return `中转目录 ${mirrorBase} 尚不存在，无需拉取。`
  const uuid = normalizeUuid(rawUuid)
  if (!uuid) fail('pull_session 需要提供 sessionId（uuid）')

  if (usesGit(config)) {
    const hasRemote = await runGit(syncDir, ['remote'])
    if (hasRemote) await runGit(syncDir, ['pull', '--rebase', '--autostash', 'origin', config.branch])
  }

  const sessionRel = await findSessionRel(mirrorBase, uuid)
  let copied = 0
  if (sessionRel) {
    for (const f of await walkFiles(path.join(mirrorBase, sessionRel))) {
      if (await copyFileIfNewer(f.full, path.join(home, sessionRel, f.rel), 0)) copied++
    }
  }
  const cacheRel = path.join(PROJCACHE_TREE, `session-${uuid}.json`)
  const cacheSrc = path.join(mirrorBase, cacheRel)
  if (existsSync(cacheSrc) && await copyFileIfNewer(cacheSrc, path.join(home, cacheRel), 0)) copied++

  if (attach) {
    for (const rel of ATTACH_TREES) {
      for (const f of await walkFiles(path.join(mirrorBase, rel))) {
        if (await copyFileIfNewer(f.full, path.join(home, rel, f.rel), 0)) copied++
      }
    }
  }
  const machineId = config.machineId || os.hostname()
  await appendLog(syncDir, `pull_session ${uuid} by ${machineId}: ${copied} file(s)`)
  if (!sessionRel) return `未在镜像中找到会话 ${uuid}，已恢复 ${copied} 个文件。`
  return `已按 uuid 拉取会话 ${uuid}：恢复 ${copied} 个文件到 ${home}。`
}

// Pull a session and place it into a user-chosen workspace. The uuid is kept
// (this is a pull, not a clone), but the authoritative cwd — the session log's
// first frame + the projcache identity/workingDirectory — is rewritten to the
// target workspace path, and files are stored under that workspace's project
// dir. Membership is registered via workspace.attachSession, and the registry's
// sessionPaths is updated so DSH groups the session under the chosen workspace.
async function pullIntoWorkspace(config, ctx, logger, rawUuid, target, attach = true) {
  const syncDir = config.syncDir
  const home = dshHome()
  const mirrorBase = path.join(syncDir, mirrorDir())
  const uuid = normalizeUuid(rawUuid)
  if (!uuid) fail('pull 需要提供 sessionId（uuid）')

  let registry = null
  try { registry = ctx?.get?.('workspaceRegistry') || ctx?.workspaceRegistry || null } catch {}
  if (!registry || typeof registry.list !== 'function') fail('工作区注册表不可用，无法拉取到指定工作区')

  const wantedId = String((target && target.id) || '')
  const wantedPath = String((target && target.path) || '')
  const keyOf = (p) => { try { return path.normalize(path.resolve(p)).toLowerCase() } catch { return String(p).toLowerCase() } }
  const wantedKey = wantedPath ? keyOf(wantedPath) : ''
  let workspace = null
  for (const ws of registry.list()) {
    if (wantedId && String(ws.id) === wantedId) { workspace = ws; break }
    if (wantedPath && String(ws.path) === wantedPath) { workspace = ws; break }
    if (wantedKey && keyOf(String(ws.path || '')) === wantedKey) { workspace = ws; break }
  }
  if (!workspace) fail(`指定的工作区不存在：${wantedPath || wantedId}`)
  const targetCwd = workspace.path || (workspace.record && workspace.record.path)
  if (!targetCwd) fail('目标工作区没有可用路径')

  if (usesGit(config)) {
    const hasRemote = await runGit(syncDir, ['remote'])
    if (hasRemote) await runGit(syncDir, ['pull', '--rebase', '--autostash', 'origin', config.branch])
  }

  const sessionRel = await findSessionRel(mirrorBase, uuid)
  let copied = 0
  const targetProject = projectKey(targetCwd)
  if (sessionRel) {
    const parts = sessionRel.split(path.sep)
    const uuidIndex = parts.findIndex((p) => p === 'session-' + uuid)
    if (uuidIndex >= 1) parts[uuidIndex - 1] = targetProject
    const destRel = parts.join(path.sep)
    for (const f of await walkFiles(path.join(mirrorBase, sessionRel))) {
      const dest = path.join(home, destRel, f.rel)
      if (/(^|[\\/])session\.v4\.jsonl(?:\.zstd)?$/.test(f.rel)) {
        // Same uuid, no retitle — only relocate the cwd to the chosen workspace.
        await rewriteSessionLog(f.full, dest, uuid, uuid, null, targetCwd)
        copied++
      } else if (await copyFileIfNewer(f.full, dest, 0)) copied++
    }
    // Remove any stale local copy of this uuid sitting under a different
    // project dir (e.g. an overwrite+relocate of an already-local session),
    // so DSH does not index two copies with the same id.
    try {
      const root = path.join(home, SESSION_TREE)
      for (const f of await walkFiles(root)) {
        const fp = f.full.split(path.sep)
        const si = fp.indexOf('session-' + uuid)
        if (si >= 1 && fp[si - 1] !== targetProject && /session\.v4\.jsonl(?:\.zstd)?$/.test(fp[fp.length - 1])) {
          await fs.rm(path.join(root, ...fp.slice(si - 1, si + 1)), { recursive: true, force: true })
        }
      }
    } catch {}

    const cacheSrc = path.join(mirrorBase, PROJCACHE_TREE, `session-${uuid}.json`)
    if (existsSync(cacheSrc)) {
      const cacheDest = path.join(home, PROJCACHE_TREE, `session-${uuid}.json`)
      await rewriteProjcache(cacheSrc, cacheDest, uuid, uuid, null, targetCwd)
      copied++
    }
  }

  if (attach) {
    for (const rel of ATTACH_TREES) {
      for (const f of await walkFiles(path.join(mirrorBase, rel))) {
        if (await copyFileIfNewer(f.full, path.join(home, rel, f.rel), 0)) copied++
      }
    }
  }

  const sid = 'session-' + uuid
  // The live `sessions` snapshot may still hold this session's OLD header (cwd),
  // and workspace attachSession validates via that snapshot BEFORE trusting the
  // on-disk header we just rewrote. Refresh the session list so the new cwd is
  // observed, and seed the registry's cwd map so candidateMatches keeps the id.
  try {
    const liveSessions = ctx.get('sessions')
    if (liveSessions && typeof liveSessions.refresh === 'function') await liveSessions.refresh()
  } catch {}
  try { if (registry.sessionPaths && typeof registry.sessionPaths.set === 'function') registry.sessionPaths.set(sid, targetCwd) } catch {}
  try { if (registry.headers && typeof registry.headers.set === 'function') registry.headers.set(sid, { cwd: targetCwd }) } catch {}

  // Register membership in the target workspace.
  if (typeof workspace.attachSession === 'function') {
    try {
      await workspace.attachSession(sid)
    } catch (err) {
      logger?.warn?.(`[session-sync] 会话登记到工作区失败: ${String(err?.message || err)}`)
    }
  }
  // Detach from any OTHER workspace that still lists this session, so a
  // relocated (already-local) session is not a member of two workspaces at once.
  const targetId = workspace.id
  for (const ws of registry.list()) {
    if (targetId && ws.id === targetId) continue
    if (ws === workspace) continue
    try {
      const ids = ws.sessionIds || []
      if (Array.isArray(ids) && ids.includes(sid) && typeof ws.detachSession === 'function') {
        await ws.detachSession(sid)
      }
    } catch {}
  }

  const machineId = config.machineId || os.hostname()
  await appendLog(syncDir, `pull_session ${uuid} -> workspace ${targetCwd} by ${machineId}: ${copied} file(s)`)
  if (!sessionRel) return `未在镜像中找到会话 ${uuid}，无法拉取到工作区。`
  return `已将会话 ${uuid} 拉取到工作区「${workspace.title || targetCwd}」：恢复 ${copied} 个文件。`
}

async function pull(config, ctx, logger) {
  const syncDir = config.syncDir
  const home = dshHome()
  const mirrorBase = path.join(syncDir, mirrorDir())
  if (usesGit(config)) {
    const hasRemote = await runGit(syncDir, ['remote'])
    if (hasRemote) await runGit(syncDir, ['pull', '--rebase', '--autostash', 'origin', config.branch])
  }
  if (!existsSync(mirrorBase)) return `中转目录 ${mirrorBase} 尚不存在，无需拉取。`
  const deleted = new Set(await readDeleted(syncDir))
  let copied = 0
  for (const rel of SYNC_TREES) {
    for (const f of await walkFiles(path.join(mirrorBase, rel))) {
      const info = scopeOfRel(path.join(rel, f.rel))
      if (info && deleted.has(info.uuid)) continue
      if (await copyFileIfNewer(f.full, path.join(home, rel, f.rel), 0)) copied++
    }
  }
  const machineId = config.machineId || os.hostname()
  await appendLog(syncDir, `pull by ${machineId}: ${copied} file(s) restored`)
  return `拉取完成：恢复 ${copied} 个文件到 ${home}。`
}

// Discover sessions pushed from OTHER machines. `git fetch` advances the
// remote-tracking ref refs/remotes/origin/<branch> that listSessionsData() uses
// as the authoritative "this session reached the remote" signal. Unlike pull(),
// this never touches local mirrored session files — it only refreshes git's
// view of the remote, so the pull list can be updated without restoring anything.
async function syncRemote(config, ctx, logger) {
  const syncDir = config.syncDir
  if (!usesGit(config)) return '当前中转媒介不是 Git，无需同步远端。'
  // prepareGit is idempotent: on a fresh machine it clones the remote when the
  // sync dir is empty, and ensures `origin` is configured. It never overwrites
  // an existing repository.
  await prepareGit(config, logger)
  const hasRemote = await runGit(syncDir, ['remote']).catch(() => '')
  if (!hasRemote) return '未配置远端仓库（repoUrl），无需同步远端。'
  let branch = config.branch || 'main'
  // Fetch with an EXPLICIT refspec. On a machine where the repo was created by
  // `git init` + `git remote add` (not `git clone`), or where origin lacks a
  // fetch refspec, a plain `git fetch origin <branch>` only updates FETCH_HEAD
  // and never creates refs/remotes/origin/<branch> — which is exactly what
  // listSessionsData() checks. The explicit refspec guarantees the tracking ref.
  // If the configured branch is absent on the remote, fall back to 'main'.
  let lastFetchErr = null
  try {
    await runGit(syncDir, ['fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`])
  } catch (e) {
    lastFetchErr = e
    if (branch !== 'main') {
      branch = 'main'
      try {
        await runGit(syncDir, ['fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main'])
        lastFetchErr = null
      } catch (e2) { lastFetchErr = e2 }
    }
  }
  if (lastFetchErr) {
    throw new Error(`同步远端失败：git fetch origin/${branch} — ${String(lastFetchErr?.message || lastFetchErr)}`)
  }
  // Read-only discovery: do NOT appendLog here. A dirty .sync-log.md left by a
  // fetch would make a later `git pull --rebase` (in push/pull) fail with
  // "cannot pull with rebase: You have unstaged changes".
  const rows = await listSessionsData(config)
  // Diagnostics make a "0 sessions" result actionable on a machine we cannot
  // inspect directly: report whether the tracking ref exists, how many session
  // commits it holds, and the local tombstone list that filters the result.
  let diag = ''
  if (!rows.length) {
    const ref = `refs/remotes/origin/${branch}`
    let refExists = false
    try { await runGit(syncDir, ['rev-parse', '--verify', ref]); refExists = true } catch {}
    let sessionCommits = 0
    try {
      const log = await runGit(syncDir, ['log', ref, '--grep=session-sync', '--pretty=format:%s'])
      sessionCommits = log ? log.split('\n').filter((l) => l.startsWith(SESSION_PREFIX)).length : 0
    } catch {}
    const deleted = await readDeleted(syncDir)
    const committed = await readDeletedFromRef(syncDir, refExists ? ref : '')
    diag = `（诊断：分支 ${branch}，远端追踪引用 ${refExists ? '存在' : '不存在'}，会话提交 ${sessionCommits} 条，本机墓碑 ${JSON.stringify(deleted)}${committed !== null ? `，远端墓碑 ${JSON.stringify(committed)}` : ''}）`
  }
  return `已同步远端 git（fetch origin/${branch}）：远端现有 ${rows.length} 个可拉取会话。${diag}`
}

async function deleteSessions(config, ctx, logger, uuids) {
  const syncDir = config.syncDir
  const mirrorBase = path.join(syncDir, mirrorDir())
  const ids = [...new Set((uuids || []).map(normalizeUuid).filter(Boolean))]
  if (!ids.length) fail('删除需要提供至少一个会话 uuid')
  const deleted = await readDeleted(syncDir)
  for (const id of ids) if (!deleted.includes(id)) deleted.push(id)
  await fs.mkdir(path.dirname(deletedPath(syncDir)), { recursive: true })
  await fs.writeFile(deletedPath(syncDir), JSON.stringify(deleted, null, 2), 'utf8')

  // Remove only the mirrored copies; local originals are left untouched.
  for (const id of ids) {
    const rel = await findSessionRel(mirrorBase, id)
    if (rel) await fs.rm(path.join(mirrorBase, rel), { recursive: true, force: true })
    await fs.rm(path.join(mirrorBase, PROJCACHE_TREE, `session-${id}.json`), { force: true })
  }
  const now = new Date().toISOString()
  await appendLog(syncDir, `delete by ${config.machineId || os.hostname()}: ${ids.join(', ')}`)
  if (usesGit(config)) {
    await commitIfDirty(syncDir, `[session-sync] delete ${ids.join(',')} | machine=${config.machineId || os.hostname()} | ${now}`, logger)
    const hasRemote = await runGit(syncDir, ['remote'])
    if (hasRemote) {
      await runGit(syncDir, ['pull', '--rebase', '--autostash', 'origin', config.branch])
      await runGit(syncDir, ['push', 'origin', config.branch])
    }
  }
  return `已从同步索引移除 ${ids.length} 个会话（本机原始会话文件未删除）。`
}

async function status(config, ctx, logger) {
  const syncDir = config.syncDir
  const home = dshHome()
  const mirrorBase = path.join(syncDir, mirrorDir())
  const lines = [
    `medium: ${config.medium}`,
    `syncDir: ${syncDir || '(未设置)'}`,
    `machineId: ${config.machineId || os.hostname()}`,
    `DSH_HOME: ${home}`,
    `中转镜像: ${existsSync(mirrorBase) ? '存在' : '不存在'}`,
  ]
  if (usesGit(config) && existsSync(path.join(syncDir, '.git'))) {
    try {
      lines.push(`git 分支: ${await runGit(syncDir, ['branch', '--show-current'])}`)
      lines.push(`git 状态: ${(await runGit(syncDir, ['status', '--porcelain'])).slice(0, 500) || 'clean'}`)
      const count = (await runGit(syncDir, ['log', '--grep=session-sync', '--oneline'])).split('\n').filter(Boolean).length
      lines.push(`同步提交数: ${count}`)
    } catch {}
  }
  return lines.join('\n')
}

const RENDER = (_args, value) => [{ type: 'text', text: String(value ?? '') }]


function ensureConfigured(config) {
  if (!config.syncDir) fail('尚未配置 syncDir，请先在插件配置中设置中转目录的绝对路径')
  if (config.medium !== 'git' && config.medium !== 'gitee') {
    fail('medium 必须是 git 或 gitee')
  }
}

async function runAction(action, extra, config, ctx, logger) {
  switch (action) {
    case 'push': return push(config, ctx, logger)
    case 'pull': return pull(config, ctx, logger)
    case 'both': {
      const a = await push(config, ctx, logger)
      const b = await pull(config, ctx, logger)
      return `${a}\n${b}`
    }
    case 'status': return status(config, ctx, logger)
    case 'list': return listSessions(config, ctx, logger)
    case 'sync': return syncRemote(config, ctx, logger)
    case 'pull_session': return pullSession(config, ctx, logger, extra)
    default: fail(`未知 action: ${action}`)
  }
}

// ---- HTTP RPC (same-origin, loopback only) used by the Web UI -----------------
function header(request, name) {
  const value = request.headers?.[name]
  return Array.isArray(value) ? value[0] : value
}
function isLoopbackAddress(value) {
  const a = value?.toLowerCase().replace(/^\[|\]$/g, '')
  return a === 'localhost' || a === 'localhost.' || a === '::1' ||
    a?.startsWith('127.') === true || a?.startsWith('::ffff:127.') === true
}
function isTrustedLocalRequest(request) {
  if (header(request, TRUST_HEADER) !== '1') return false
  if (!isLoopbackAddress(request.socket?.remoteAddress)) return false
  const site = header(request, 'sec-fetch-site')
  if (site !== undefined && site !== 'same-origin') return false
  const host = header(request, 'host')
  if (!host) return false
  const origin = header(request, 'origin')
  if (!origin) {
    try { return isLoopbackAddress(new URL(`http://${host}`).hostname) } catch { return false }
  }
  try {
    const url = new URL(origin)
    return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackAddress(url.hostname) && url.host === host
  } catch { return false }
}
function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(value))
}
function readJsonBody(request) {
  return new Promise((resolve) => {
    const chunks = []
    let bytes = 0
    request.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += buffer.length
      if (bytes <= 1024 * 1024) chunks.push(buffer)
    })
    request.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}) }
      catch { resolve(null) }
    })
    request.on('error', () => resolve(null))
  })
}
function publicConfig(config) {
  return {
    medium: config.medium, syncDir: config.syncDir, repoUrl: config.repoUrl,
    branch: config.branch, machineId: config.machineId,
    autoCommit: config.autoCommit, interval: config.interval,
    configured: Boolean(config.syncDir),
  }
}
async function persistConfig(ctx, config, patch) {
  const allowed = ['medium', 'syncDir', 'repoUrl', 'branch', 'machineId']
  const numeric = []
  const boolean = []
  const clean = {}
  for (const k of allowed) if (Object.prototype.hasOwnProperty.call(patch, k)) clean[k] = String(patch[k] ?? '')
  try {
    const entry = ctx.fiber?.entry
    const editor = entry && ctx.get('configEditor')
    if (entry && editor && typeof editor.edit === 'function') {
      await editor.edit(entry, (current) => ({ ...(current || {}), ...clean }))
    }
  } catch {}
  Object.assign(config, clean) // in-memory fallback for this process
  return publicConfig(config)
}

function rawService(service) {
  try {
    const original = cordisSymbols.original && Reflect.get(service, cordisSymbols.original)
    return original !== null && typeof original === 'object' ? original : service
  } catch { return service }
}

// A link-installed bundle that was disabled/re-enabled can leave stale exact
// routes behind (cordis may not dispose them on plugin disable). Mirror the
// archive plugin's defensive cleanup so re-enabling never hits a duplicate.
function releaseStaleRoute(server, fullPath) {
  try {
    const raw = rawService(server)
    for (const key of ['exact', 'prefixes']) {
      const table = Reflect.get(raw, key)
      if (table instanceof Map && table.has(fullPath)) table.delete(fullPath)
    }
  } catch {}
}

function registerRoutes(ctx, config, logger) {
  const ws = ctx.webServer
  if (!ws || typeof ws.register !== 'function') return () => {}
  const routes = []
  const add = (suffix, handler) => {
    releaseStaleRoute(ws, API_BASE + suffix)
    return routes.push(ws.register({
    kind: 'exact', path: API_BASE + suffix,
    handler: async (request, response) => {
      try { return await handler(request, response) }
      catch (err) {
        return sendJson(response, 200, { ok: false, error: String(err?.message || err) })
      }
    }}))
  }

  add('/config', async (request, response) => {
    if (request.method === 'GET' || request.method === 'HEAD') {
      return sendJson(response, 200, { ok: true, config: publicConfig(config) })
    }
    if (request.method === 'POST') {
      if (!isTrustedLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '已拒绝非本机同源请求' })
      const body = await readJsonBody(request)
      if (!body) return sendJson(response, 400, { ok: false, error: '请求体不是合法 JSON' })
      return sendJson(response, 200, { ok: true, config: await persistConfig(ctx, config, body) })
    }
    response.writeHead(405, { allow: 'GET, HEAD, POST' }); return response.end()
  })

  add('/sessions', async (request, response) => {
    if (!isTrustedLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '已拒绝非本机同源请求' })
    return sendJson(response, 200, { ok: true, sessions: await listSessionsData(config) })
  })

  add('/sync-remote', async (request, response) => {
    if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); return response.end() }
    if (!isTrustedLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '已拒绝非本机同源请求' })
    ensureConfigured(config)
    const text = await syncRemote(config, ctx, logger)
    return sendJson(response, 200, { ok: true, text, sessions: await listSessionsData(config) })
  })

  add('/local-sessions', async (request, response) => {
    if (!isTrustedLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '已拒绝非本机同源请求' })
    return sendJson(response, 200, { ok: true, sessions: await listLocalSessions(config) })
  })

  add('/push', async (request, response) => {
    if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); return response.end() }
    if (!isTrustedLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '已拒绝非本机同源请求' })
    ensureConfigured(config)
    const body = (await readJsonBody(request)) || {}
    // The SSH preflight now runs ONLY when a push actually fails: a successful
    // push must never be blocked by a check, and a failed push has already been
    // rolled back by push(). On failure we run the check to classify the cause;
    // if SSH setup is missing/ineffective, return a guided-setup payload.
    try {
      const text = await push(config, ctx, logger, {
        uuids: body.uuids, cwds: body.cwds,
        attach: body.attach !== false, maxMB: Number(body.maxMB) || 0,
      })
      return sendJson(response, 200, { ok: true, text })
    } catch (err) {
      const message = String(err?.message || err)
      updatePushState({ active: false, error: message, detail: '推送失败，已回滚本次产物' })
      let preflight = null
      try {
        preflight = await sshPreflight(config)
      } catch {}
      if (preflight && !preflight.ok) {
        return sendJson(response, 200, {
          ok: false, code: 'SSH_SETUP_REQUIRED', sshSetup: preflight,
          error: preflight.reasons.join('；'), progress: { ...pushState },
        })
      }
      return sendJson(response, 200, { ok: false, error: message, progress: { ...pushState } })
    }
  })

  add('/push-progress', async (request, response) => {
    if (!isTrustedLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '已拒绝非本机同源请求' })
    return sendJson(response, 200, { ok: true, ...pushState })
  })

  add('/pull', async (request, response) => {
    if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); return response.end() }
    if (!isTrustedLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '已拒绝非本机同源请求' })
    ensureConfigured(config)
    const body = (await readJsonBody(request)) || {}
    const uuids = Array.isArray(body.uuids) ? body.uuids.map(normalizeUuid).filter(Boolean) : []
    const decisions = body.decisions && typeof body.decisions === 'object' ? body.decisions : {}
    const workspace = body.workspace && typeof body.workspace === 'object' ? body.workspace : null
    if (uuids.length) {
      const parts = []
      for (const u of uuids) {
        if (workspace) {
          // Explicit target workspace chosen in the pull dialog: relocate the
          // session's cwd and register it under that workspace (both for the
          // overwrite and the clone decisions).
          if (decisions[u] === 'clone') parts.push(await cloneSession(config, ctx, logger, u, body.attach !== false, workspace))
          else parts.push(await pullIntoWorkspace(config, ctx, logger, u, workspace, body.attach !== false))
        } else {
          const decision = decisions[u]
          if (decision === 'clone') parts.push(await cloneSession(config, ctx, logger, u, body.attach !== false))
          else parts.push(await pullSession(config, ctx, logger, u, body.attach !== false))
        }
      }
      return sendJson(response, 200, { ok: true, text: parts.join('\n') })
    }
    return sendJson(response, 200, { ok: true, text: await pull(config, ctx, logger) })
  })

  add('/delete', async (request, response) => {
    if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); return response.end() }
    if (!isTrustedLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '已拒绝非本机同源请求' })
    ensureConfigured(config)
    const body = (await readJsonBody(request)) || {}
    return sendJson(response, 200, { ok: true, text: await deleteSessions(config, ctx, logger, body.uuids) })
  })

  add('/status', async (request, response) => {
    if (!isTrustedLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '已拒绝非本机同源请求' })
    return sendJson(response, 200, { ok: true, text: await status(config, ctx, logger) })
  })

  return () => routes.forEach((d) => { try { d && d() } catch {} })
}

export function apply(ctx, config) {
  const logger = ctx.logger

  ctx.tools.register(
    defineTool({
      name: 'session_sync',
      description: '通过 git 仓库（git / Gitee）在多台机器间同步 DSH 会话、投影缓存与附件。action: push/pull/both/list/status/pull_session。会话以 uuid + git commit 备注索引。',
      parameters: {
        action: {
          type: 'string', required: true,
          enum: ['push', 'pull', 'both', 'list', 'status', 'sync', 'pull_session'],
          description: 'push=推送本机，pull=全部拉取，both=先推后拉，list=列出可拉取的会话，status=状态，pull_session=按 uuid 拉取单个会话',
        },
        sessionId: { type: 'string', description: 'pull_session 时指定会话 uuid（可用 list 获取）' },
      },
      output: { schema: { type: 'string' }, render: RENDER },
      async execute(args, exec) {
        exec.signal?.throwIfAborted?.()
        ensureConfigured(config)
        const action = args.action
        const extra = action === 'pull_session' ? (args.sessionId || '') : ''
        return runAction(action, extra, config, ctx, logger)
      },
    })
  )

  ctx.commands.register({
    name: 'session-sync',
    description: '会话同步：push / pull / sync / list / status / pull_session <uuid>',
    input: { hint: '<push|pull|sync|both|list|status|pull_session> [uuid]' },
    handler: async ({ rawInput }) => {
      const tokens = String(rawInput || '').trim().split(/\s+/)
      const action = tokens.shift() || 'status'
      if (!['push', 'pull', 'both', 'list', 'status', 'sync', 'pull_session'].includes(action)) {
        return { kind: 'error', text: `未知操作: ${action}（可用 push/pull/sync/both/list/status/pull_session）` }
      }
      try {
        ensureConfigured(config)
        const text = await runAction(action, tokens.join(' '), config, ctx, logger)
        return { kind: 'success', text: String(text) }
      } catch (err) {
        return { kind: 'error', text: String(err?.message || err) }
      }
    },
  })

  // Register the Web UI RPC routes on the host web server.
  const releaseRoutes = registerRoutes(ctx, config, logger)
  ctx.on('dispose', () => { if (releaseRoutes) releaseRoutes() })

  if (config.interval > 0) {
    const timer = setInterval(() => {
      push(config, ctx, logger)
        .then((msg) => logger?.info?.(`[session-sync] ${msg}`))
        .catch((err) => logger?.warn?.(`[session-sync] auto push failed: ${err.message}`))
    }, config.interval * 60 * 1000)
    ctx.on('dispose', () => clearInterval(timer))
  }
}
