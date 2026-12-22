// 队长调度插件（M3）：用 DSH 全局 tools 服务注册 steward_* 工具，任何会话都能调用
// （队长在新建的「队长模式」会话里即可使用；早先注册到 DS Bot 的版本只有 bot 会话可用，已弃用）。
// 依赖：DSH 的 tools 服务；同机 Python 3 与 D:\dsh-workspace\session-steward 下的两个脚本。
import { execFile } from 'node:child_process'
import http from 'node:http'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const name = 'dsh-session-steward'
export const inject = ['tools', 'sessionController', 'workspaceRegistry']

const MAX_BUFFER = 16 * 1024 * 1024

function runPython(python, cwd, args, timeout = 60000) {
  return new Promise((resolve, reject) => {
    execFile(
      python,
      args,
      { cwd, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: MAX_BUFFER },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(String(stderr || error.message || error).trim().slice(0, 800)))
          return
        }
        resolve(String(stdout || ''))
      },
    )
  })
}

const OUTPUT = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
}

function schema(properties = {}, required = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

function resolvePython(config) {
  const given = String(config.python || process.env.STEWARD_PYTHON || '').trim()
  if (given) return given
  if (process.platform === 'win32') {
    for (const candidate of ['C:\\Program Files\\Python312\\python.exe', 'C:\\Python312\\python.exe']) {
      try {
        if (readFileSync(candidate)) return candidate
      } catch {
        /* 下一个候选 */
      }
    }
    return 'python'
  }
  return 'python3'
}

export function apply(ctx, config = {}) {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const packageRoot = path.resolve(here, '..')
  const python = resolvePython(config)
  const dir = String(config.dir || path.join(packageRoot, 'python'))
  const dataDir = String(config.dataDir || path.join(os.homedir(), '.dsh', 'session-steward'))
  try {
    mkdirSync(dataDir, { recursive: true })
  } catch {
    /* ignore */
  }
  if (!process.env.STEWARD_REGISTRY) process.env.STEWARD_REGISTRY = path.join(dataDir, 'registry.json')
  try {
    writeFileSync(path.join(dataDir, 'plugin-loaded.json'), JSON.stringify({ at: new Date().toISOString(), via: 'dsh-tools' }))
  } catch {
    /* ignore */
  }
  const indexPath = path.join(dir, 'session_index.py')
  const stewardPath = path.join(dir, 'steward.py')
  const registryPath = path.join(dataDir, 'registry.json')

  const readRegistry = () => {
    try {
      const data = JSON.parse(readFileSync(registryPath, 'utf8'))
      return data && typeof data === 'object' ? data : { members: {}, captains: {} }
    } catch {
      return { members: {}, captains: {} }
    }
  }

  const saveRegistry = (data) => {
    writeFileSync(registryPath, JSON.stringify(data, null, 2) + '\n', 'utf8')
  }
  // steward_say 的来回：A 发给 B 的需求登记在 bridges.json，B 一轮结束时把回复转回 A。
  const bridgesPath = path.join(dataDir, 'bridges.json')
  const readBridges = () => {
    try {
      const data = JSON.parse(readFileSync(bridgesPath, 'utf8'))
      return Array.isArray(data) ? data : []
    } catch {
      return []
    }
  }
  const saveBridges = (rows) => {
    writeFileSync(bridgesPath, JSON.stringify(rows.slice(-200), null, 2) + '\n', 'utf8')
  }
  // 每个会话最近一轮的轮次号（turn 事件里的 data.turn），用来判断回复是否来自我们发消息之后的那一轮
  const lastTurnBySession = new Map()
  // 正在同步等待某个成员干完的派活（像子代理一样：工具调用等结果）
  const assignWaiters = new Map()

  const listSessions = async () => {
    const text = await runPython(python, dir, [indexPath, 'list', '--json', '--limit', '200'])
    return JSON.parse(text || '[]')
  }

  const resolveSession = async (prefix) => {
    const needle = String(prefix || '').trim()
    if (!needle) throw new Error('需要 session（会话 id 片段）')
    const registry = readRegistry()
    for (const id of Object.keys(registry.members || {})) {
      if (id.includes(needle)) return id
    }
    const rows = await listSessions()
    const hit = rows.find((one) => String(one.session_id || '').includes(needle))
    if (!hit) throw new Error(`找不到会话：${needle}`)
    return hit.session_id
  }

  const tools = [
    {
      name: 'steward_list_sessions',
      description:
        '列出 DSH 的会话（按最近活跃倒序）。可给 project 过滤（工作目录/项目名/标题），可给 limit。' +
        '返回每条：最近活跃时间、项目、标题、模型、会话 id、最近一条用户发言。只读。',
      parameters: schema({
        project: { type: 'string', description: '按项目/工作目录/标题过滤，可空' },
        limit: { type: 'number', description: '最多返回几条，默认 10' },
      }),
      output: OUTPUT,
      async execute(args) {
        const rows = await listSessions()
        const needle = String(args.project || '').trim().toLowerCase()
        let list = rows
        if (needle) {
          list = rows.filter((one) =>
            ['cwd', 'project', 'title'].some((k) => String(one[k] || '').toLowerCase().includes(needle)),
          )
        }
        const limit = Number(args.limit) > 0 ? Number(args.limit) : 10
        list = list.slice(0, limit)
        if (!list.length) return { text: '没有符合条件的会话。' }
        return {
          text: list
            .map(
              (one) =>
                `${one.last_active} | ${one.project} | ${one.title || '(无标题)'} | ${one.model || '?'} | ` +
                `${one.turns}轮/${one.user_messages}条发言 | ${one.session_id}\n    最近发言：${one.last_user || ''}`,
            )
            .join('\n'),
        }
      },
    },
    {
      name: 'steward_read_session',
      description: '查看单个会话的摘要：标题、项目目录、模型、时间范围、规模、最近一条用户发言和最近一条回复。只读。',
      parameters: schema({ session: { type: 'string', description: '会话 id 或其中一段' } }, ['session']),
      output: OUTPUT,
      async execute(args) {
        const text = await runPython(python, dir, [indexPath, 'show', String(args.session || ''), '--json'])
        const row = JSON.parse(text || '{}')
        if (!row || !row.session_id) return { text: '没找到这个会话。' }
        return {
          text: [
            `会话：${row.session_id}`,
            `标题：${row.title}`,
            `项目：${row.cwd}`,
            `模型：${row.model || '?'}`,
            `时间：${row.created_at} → ${row.last_active}`,
            `规模：${row.turns} 轮 / ${row.user_messages} 条用户发言 / ${row.assistant_messages} 条回复 / ${row.tool_calls} 次工具调用`,
            `最近发言：${row.last_user}`,
            `最近回复：${row.last_assistant}`,
          ].join('\n'),
        }
      },
    },
    {
      name: 'steward_claim',
      description: '把一条旧会话认领到队长名下当成员（只登记，不改会话本身）。可派活要显式给 dispatchable=yes。',
      parameters: schema(
        {
          session: { type: 'string', description: '会话 id 片段' },
          captain: { type: 'string', description: '队长名（通常等于队长会话的标题或项目名）' },
          dispatchable: { type: 'string', description: '是否允许派活，填 yes 或 no，默认 no' },
        },
        ['session', 'captain'],
      ),
      output: OUTPUT,
      async execute(args) {
        const sid = await resolveSession(args.session)
        const extra = String(args.dispatchable || '').toLowerCase() === 'yes' ? ['--dispatchable'] : []
        return {
          text: (
            await runPython(python, dir, [stewardPath, 'claim', sid, '--captain', String(args.captain || '队长'), ...extra])
          ).trim(),
        }
      },
    },
    {
      name: 'steward_members',
      description: '列出队长名下的成员（认领关系、可派活状态、租约占用）。可给 captain 只看某个队长。',
      parameters: schema({ captain: { type: 'string', description: '队长名，可空' } }),
      output: OUTPUT,
      async execute(args) {
        const extra = args.captain ? ['--captain', String(args.captain)] : []
        return { text: (await runPython(python, dir, [stewardPath, 'members', ...extra])).trim() }
      },
    },
    {
      name: 'steward_assign',
      description:
        '给已认领且开启了可派活的成员派一个任务：先占排他租约，再向该会话注入一条带「[任务 #n · 来自 队长]」前缀的消息并唤醒它。' +
        '成员正忙（已有租约或会话正在跑）时会拒绝。成员这一轮结束后自动发回执并释放租约。',
      parameters: schema(
        {
          session: { type: 'string', description: '成员会话 id 片段' },
          task: { type: 'string', description: '任务号或短标题，如 T-001 或「修 UCL 标签」' },
          message: { type: 'string', description: '任务正文：要做什么、验收标准、相关文件路径' },
          wait: {
            type: 'boolean',
            description: '是否等成员跑完再把结果返回（像子代理一样），默认 true；设 false 则派完就返回，完成后再回执。',
          },
        },
        ['session', 'message'],
      ),
      output: OUTPUT,
      async execute(args, exec) {
        const sid = await resolveSession(args.session)
        const registry = readRegistry()
        const member = (registry.members || {})[sid]
        if (!member) throw new Error('这个会话还没有被认领，先用 steward_claim。')
        if (!member.dispatchable) throw new Error('这个成员没有开「可派活」，需要队长确认后重新认领并带 dispatchable=yes。')
        if (member.lease) throw new Error(`成员正忙：${JSON.stringify(member.lease)}`)
        // 再看一眼宿主里的实时状态：会话正在跑就不派，免得回执对错轮次
        try {
          const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
          const liveAgent = agents?.get?.(sid)
          if (liveAgent?.status === 'running') throw new Error('成员正在跑别的活，等它空闲再派')
        } catch (error) {
          if (String(error?.message || '').includes('正在跑别的活')) throw error
        }
        const task = String(args.task || '').trim() || `T-${Date.now()}`
        const claimed = await runPython(python, dir, [stewardPath, 'lease', sid, '--take', '--task', task])
        if (!String(claimed).includes('已占用租约')) throw new Error(String(claimed).trim())
        // 记下派活的队长会话（exec.agent.id 就是会话 id），成员 turn/end 时把回执发回这个会话
        const caller = String(exec?.agent?.id || exec?.agent?.session?.id || exec?.sessionId || exec?.session?.id || '')
        if (caller) {
          const fresh = readRegistry()
          const freshMember = (fresh.members || {})[sid]
          if (freshMember && freshMember.lease) {
            freshMember.lease.captain_session = caller
            saveRegistry(fresh)
          }
        }
        const body = `[任务 #${task} · 来自 队长]\n${String(args.message || '').trim()}\n——完成后直接在本会话回复结果，队长会收到回执。`
        let waitForMember = null
        if (args.wait !== false) {
          waitForMember = new Promise((resolve) => {
            const timer = setTimeout(() => {
              assignWaiters.delete(sid)
              resolve(null)
            }, 15 * 60 * 1000)
            assignWaiters.set(sid, (summary) => {
              clearTimeout(timer)
              assignWaiters.delete(sid)
              resolve(summary)
            })
          })
        }
        try {
          await ctx.sessionController.prompt(
            {
              requestId: `steward:${task}:${Date.now()}`,
              sessionId: sid,
              mode: 'queue',
              content: [{ type: 'text', text: body }],
            },
            AbortSignal.timeout(30000),
          )
        } catch (error) {
          assignWaiters.delete(sid)
          await runPython(python, dir, [stewardPath, 'lease', sid, '--release']).catch(() => {})
          throw new Error(`注入消息失败，已释放租约：${error?.message || error}`)
        }
        if (waitForMember) {
          const summary = await waitForMember
          if (summary === null) {
            return { text: `已派活：${task} → ${sid}；15 分钟内没跑完，租约保留，跑完会自动回执。` }
          }
          return { text: `已派活并完成：${task} → ${sid}\n最近回复：${summary || '（没取到摘要）'}` }
        }
        return { text: `已派活：${task} → ${sid}（租约已占用，成员本轮结束后自动回执）` }
      },
    },
    {
      name: 'steward_release',
      description: '释放某个成员的排他租约（用户直接接管该会话也视为释放）。',
      parameters: schema({ session: { type: 'string', description: '成员会话 id 片段' } }, ['session']),
      output: OUTPUT,
      async execute(args) {
        const sid = await resolveSession(args.session)
        return { text: (await runPython(python, dir, [stewardPath, 'lease', sid, '--release'])).trim() }
      },
    },
    {
      name: 'steward_say',
      description: '把一条需求/话直接发给另一个会话（不占租约、不改注册表）：对方会被唤醒并读到你的话，然后回复。',
      parameters: schema(
        {
          session: { type: 'string', description: '目标会话 id 片段' },
          text: { type: 'string', description: '要说给对方的内容（需求、问题、请对方确认的事）' },
        },
        ['session', 'text'],
      ),
      output: OUTPUT,
      async execute(args, exec) {
        const sid = await resolveSession(args.session)
        const from = String(exec?.agent?.id || exec?.sessionId || '').trim()
        const who = from ? `来自会话 ${from}` : '来自另一个会话'
        const bridgeId = from && from !== sid ? `b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` : ''
        const hint = bridgeId ? `\n（要单独回复这条需求，可调用 steward_reply，bridge=${bridgeId}）` : ''
        const body = `[需求 · ${who}]\n${String(args.text || '').trim()}\n——请直接在本会话回复，对方会读到。${hint}`
        await ctx.sessionController.prompt(
          {
            requestId: `steward-say:${Date.now()}`,
            sessionId: sid,
            mode: 'queue',
            content: [{ type: 'text', text: body }],
          },
          AbortSignal.timeout(30000),
        )
        // 登记来回：B 这一轮结束后把回复转回 A（见 onSessionEvent）
        if (bridgeId) {
          const rows = readBridges()
          rows.push({
            id: bridgeId,
            from,
            to: sid,
            text: String(args.text || '').trim().slice(0, 300),
            at: new Date().toISOString(),
            baseTurn: lastTurnBySession.has(sid) ? lastTurnBySession.get(sid) : null,
            status: 'pending',
            attempts: 0,
          })
          saveBridges(rows)
        }
        return { text: `已发送给 ${sid}：${String(args.text || '').trim().slice(0, 60)}（对方这一轮结束会把回复转回来）` }
      },
    },
    {
      name: 'steward_reply',
      description:
        '精确回复某条 steward_say 需求：带上 bridge id（需求消息里有）或对方会话，把回复直接发给原来的发送方，并把该需求标记完成，' +
        '不会再被自动转发重复一次。不填 bridge/session 时回复最早一条待回复。',
      parameters: schema(
        {
          text: { type: 'string', description: '回复内容' },
          bridge: { type: 'string', description: '可选：需求 id（形如 b-xxxx-xxxx）' },
          session: { type: 'string', description: '可选：对方会话 id 片段（不知道 bridge 时用）' },
        },
        ['text'],
      ),
      output: OUTPUT,
      async execute(args) {
        const text = String(args.text || '').trim()
        if (!text) throw new Error('需要 text（回复内容）')
        const rows = readBridges()
        const pendingRows = rows
          .filter((one) => one.status === 'pending')
          .sort((a, b) => String(a.at).localeCompare(String(b.at)))
        const needle = String(args.bridge || '').trim()
        const peer = String(args.session || '').trim()
        let entry
        if (needle) entry = pendingRows.find((one) => String(one.id).includes(needle))
        else if (peer)
          entry = pendingRows.find(
            (one) => String(one.to).includes(peer) || String(one.from).includes(peer),
          )
        else entry = pendingRows[0]
        if (!entry) throw new Error('没有待回复的需求（可能已被自动转发完成）')
        let delivered = false
        for (const mode of ['steer', 'queue']) {
          try {
            await ctx.sessionController.prompt(
              {
                requestId: `steward-reply:${entry.id}:${mode}`,
                sessionId: entry.from,
                mode,
                content: [
                  {
                    type: 'text',
                    text: `[回复 · 来自会话 ${entry.to}]\n你之前发给它的需求：${String(entry.text || '').slice(0, 120)}\n它的回复：${text}`,
                  },
                ],
              },
              AbortSignal.timeout(30000),
            )
            delivered = true
            break
          } catch {
            /* 试下一种投递方式 */
          }
        }
        if (!delivered) throw new Error('回复投递失败（对方会话可能已关闭）')
        entry.status = 'done'
        entry.reply = text.slice(0, 300)
        entry.repliedAt = new Date().toISOString()
        entry.via = 'steward_reply'
        saveBridges(rows)
        return { text: `已回复 ${entry.from}（需求 ${entry.id}）` }
      },
    },
    {
      name: 'steward_archive',
      description: '归档一个会话（从会话列表里收走，不再占位置）；同时从成员注册表里移除。用于清理建错的临时会话。',
      parameters: schema({ session: { type: 'string', description: '会话 id 片段' } }, ['session']),
      output: OUTPUT,
      async execute(args) {
        const sid = await resolveSession(args.session)
        const wsr = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
        if (!wsr || typeof wsr.archiveSession !== 'function') throw new Error('workspaceRegistry.archiveSession 不可用')
        await wsr.archiveSession(sid, { stopActivity: true })
        const reg = readRegistry()
        if (reg.members && reg.members[sid]) {
          delete reg.members[sid]
          saveRegistry(reg)
        }
        return { text: `已归档：${sid}` }
      },
    },
    {
      name: 'steward_integrate',
      description:
        '按项目把同工作目录下的旧会话批量认领到队长名下（整组会话收编）。project 填工作目录或项目名里的一段；' +
        'dispatchable 给 yes 才允许之后派活。',
      parameters: schema(
        {
          project: { type: 'string', description: '项目关键词，如 报告审查 / 体系管理' },
          captain: { type: 'string', description: '队长名' },
          dispatchable: { type: 'string', description: 'yes 时同时开可派活，默认 no' },
        },
        ['project', 'captain'],
      ),
      output: OUTPUT,
      async execute(args) {
        const extra = String(args.dispatchable || '').toLowerCase() === 'yes' ? ['--dispatchable'] : []
        return {
          text: (
            await runPython(python, dir, [
              stewardPath,
              'integrate',
              String(args.project),
              '--captain',
              String(args.captain),
              ...extra,
            ])
          ).trim(),
        }
      },
    },
    {
      name: 'steward_new_captain',
      description:
        '新建一个「队长模式」(team-lead) 的会话当队长，工作目录放在指定项目目录下。返回新会话 id（它就是队长会话，' +
        '之后用它的标题作为 captain 名把该项目会话认领到它名下）。',
      parameters: schema(
        {
          cwd: { type: 'string', description: '该项目的目录，如 D:\\codex\\报告审查' },
          prompt: { type: 'string', description: '可选：建好后给新队长发的第一句话（它的任务/职责）' },
        },
        ['cwd'],
      ),
      output: OUTPUT,
      async execute(args) {
        const cwd = String(args.cwd || '').trim()
        if (!cwd) throw new Error('需要 cwd（项目目录）')
        // 会话只有带 workspaceId 创建才会挂到对应工作区；没登记过的目录先建一个工作区
        const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
        let workspace = registry ? await registry.resolveByPath(cwd) : undefined
        if (!workspace && registry) {
          const title = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd
          workspace = await registry.create(cwd, title)
        }
        const created = workspace
          ? await ctx.sessionController.create({ workspaceId: workspace.id, agentPreset: 'team-lead' })
          : await ctx.sessionController.create({ cwd, agentPreset: 'team-lead' })
        const id =
          created?.sessionId || created?.id || created?.session?.id || created?.record?.sessionId || ''
        if (!id) return { text: `已创建但没拿到会话 id：${JSON.stringify(created).slice(0, 300)}` }
        const prompt = String(args.prompt || '').trim()
        if (prompt) {
          await ctx.sessionController
            .prompt(
              {
                requestId: `steward-captain-init:${Date.now()}`,
                sessionId: id,
                mode: 'queue',
                content: [{ type: 'text', text: prompt }],
              },
              AbortSignal.timeout(30000),
            )
            .catch(() => {})
        }
        return { text: `已新建队长模式会话：${id}（cwd=${cwd}）` }
      },
    },
    {
      name: 'steward_attach_workspace',
      description:
        '把会话按工作目录挂到对应工作区（没有 workspaceId 的会话会一直在“未分组”）。' +
        '可选 preset：同时把已认领成员会话的权限预设批量设为该值（如 auto = 自动审核）。',
      parameters: schema({
        cwd: { type: 'string', description: '只看这个目录，可空' },
        preset: { type: 'string', description: '可选：给所有已认领成员设置权限预设，如 auto / danger-full-access / workspace-write' },
      }),
      output: OUTPUT,
      async execute(args) {
        const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
        if (!registry) throw new Error('workspaceRegistry 不可用')
        const rows = await listSessions()
        const needle = String(args.cwd || '').trim().toLowerCase()
        let attached = 0
        for (const row of rows) {
          const cwd = String(row.cwd || '')
          if (!cwd) continue
          if (needle && cwd.toLowerCase() !== needle) continue
          const workspace = await registry.resolveByPath(cwd)
          if (!workspace) continue
          if (workspace.sessionIds.includes(row.session_id)) continue
          await workspace.attachSession(row.session_id)
          attached += 1
        }
        let permissionNote = ''
        if (args.preset) {
          const agents = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents
          const presets = typeof ctx.get === 'function' ? ctx.get('permissionPresets') : ctx.permissionPresets
          if (!agents || !presets) throw new Error('agents 或 permissionPresets 服务不可用')
          let changed = 0
          const failed = []
          for (const sid of Object.keys(readRegistry().members || {})) {
            try {
              const agent = agents.get?.(sid) ?? (await agents.resume({ resumeSessionId: sid }))?.agent
              if (!agent?.session) throw new Error('拿不到 session')
              presets.set(agent.session, String(args.preset))
              changed += 1
            } catch (error) {
              failed.push(`${sid}: ${String(error?.message || error).slice(0, 120)}`)
            }
          }
          permissionNote = `；已把 ${changed} 个成员会话权限设为 ${args.preset}` +
            (failed.length ? `，失败 ${failed.length} 个：${failed.join(' | ').slice(0, 500)}` : '')
        }
        return { text: `已把 ${attached} 个会话挂回对应工作区${permissionNote}` }
      },
    },
    {
      name: 'steward_transcript',
      description: '读取某个会话最近 N 条对话（用户发言 + 助手回复文本）。只读。队长用它看队员最近在干什么。',
      parameters: schema(
        {
          session: { type: 'string', description: '会话 id 片段' },
          limit: { type: 'number', description: '最多几条，默认 20，上限 80' },
        },
        ['session'],
      ),
      output: OUTPUT,
      async execute(args) {
        const sid = await resolveSession(args.session)
        const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 80)
        const text = await runPython(python, dir, [transcriptPath, sid, '--limit', String(limit), '--json'])
        const messages = JSON.parse(text || '[]')
        if (!messages.length) return { text: '（最近没有可读对话）' }
        return {
          text: messages
            .map((one) => `[${one.time}] ${one.role === 'user' ? '用户' : '助手'}：${one.text}`)
            .join('\n\n'),
        }
      },
    },
    {
      name: 'steward_new_session',
      description: '在指定项目目录下新建一个普通会话，当队员/子代理用；会挂到对应工作区。可选给第一句话让它自己起标题。',
      parameters: schema(
        {
          cwd: { type: 'string', description: '项目目录，如 D:\\体系管理' },
          prompt: { type: 'string', description: '可选：建好后发的第一句话' },
        },
        ['cwd'],
      ),
      output: OUTPUT,
      async execute(args) {
        const cwd = String(args.cwd || '').trim()
        if (!cwd) throw new Error('需要 cwd（项目目录）')
        const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
        let workspace = registry ? await registry.resolveByPath(cwd) : undefined
        if (!workspace && registry) {
          const title = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd
          workspace = await registry.create(cwd, title)
        }
        const created = workspace
          ? await ctx.sessionController.create({ workspaceId: workspace.id })
          : await ctx.sessionController.create({ cwd })
        const id = created?.sessionId || created?.id || created?.session?.id || created?.record?.sessionId || ''
        if (!id) return { text: `已创建但没拿到会话 id：${JSON.stringify(created).slice(0, 300)}` }
        const prompt = String(args.prompt || '').trim()
        if (prompt) {
          await ctx.sessionController
            .prompt(
              {
                requestId: `steward-session-init:${Date.now()}`,
                sessionId: id,
                mode: 'queue',
                content: [{ type: 'text', text: prompt }],
              },
              AbortSignal.timeout(30000),
            )
            .catch(() => {})
        }
        return { text: `已新建会话：${id}（cwd=${cwd}）` }
      },
    },
    {
      name: 'steward_delete_session',
      description: '把一个会话从列表里删掉：先解绑工作区，再把会话目录移到回收区（不销毁文件）。',
      parameters: schema({ session: { type: 'string', description: '会话 id 片段' } }, ['session']),
      output: OUTPUT,
      async execute(args) {
        const sid = await resolveSession(args.session)
        const rows = await listSessions()
        const row = rows.find((one) => one.session_id === sid)
        if (!row) throw new Error(`找不到会话：${sid}`)
        const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
        try {
          const workspace = registry ? await registry.resolveByPath(String(row.cwd || '')) : undefined
          await workspace?.detachSession?.(sid)
        } catch {
          /* 解绑失败不挡移动 */
        }
        const trashDir = path.join(dir, 'trash')
        mkdirSync(trashDir, { recursive: true })
        const from = path.dirname(row.path)
        const to = path.join(trashDir, sid)
        renameSync(from, to)
        return { text: `已删除会话 ${sid}（移到 ${to}）` }
      },
    },
  ]

  const registry = typeof ctx.get === 'function' ? ctx.get('tools') : ctx.tools
  if (!registry?.register) throw new Error('dsh-session-steward: tools 服务不可用')
  // 认领会话这条线已停用：不再注册成员认领/派活相关工具
  const disabledTools = new Set([
    'steward_claim',
    'steward_integrate',
    'steward_assign',
    'steward_release',
    'steward_members',
  ])
  for (const definition of tools) {
    if (!disabledTools.has(definition.name)) registry.register(definition)
  }

  // ---------------------------------------------------------------- 页面用 HTTP 接口
  // 给「管理员/队长」页面用：列队长、选管理员会话、取对话记录、向某个会话发消息。
  const uiFile = path.join(dir, 'ui.json')
  const transcriptPath = path.join(dir, 'transcript.py')
  const readUi = () => {
    try {
      return JSON.parse(readFileSync(uiFile, 'utf8')) || {}
    } catch {
      return {}
    }
  }
  const writeUi = (data) => writeFileSync(uiFile, JSON.stringify(data, null, 2) + '\n', 'utf8')
  const port = Number(config.uiPort || 8778)
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  }
  const sendJson = (res, code, payload) => {
    const body = JSON.stringify(payload)
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...cors })
    res.end(body)
  }
  const readBody = (req) =>
    new Promise((resolve) => {
      let raw = ''
      req.on('data', (chunk) => {
        raw += chunk
        if (raw.length > 2_000_000) req.destroy()
      })
      req.on('end', () => {
        try {
          resolve(JSON.parse(raw || '{}'))
        } catch {
          resolve({})
        }
      })
      req.on('error', () => resolve({}))
    })

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      res.end()
      return
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'GET' && url.pathname === '/state') {
        const ui = readUi()
        const rows = await listSessions()
        const slim = rows.map((r) => ({
          sessionId: r.session_id,
          title: r.title || '',
          project: r.project || '',
          cwd: r.cwd || '',
          preset: r.preset || '',
          model: r.model || '',
          lastActive: r.last_active || '',
          lastUser: r.last_user || '',
        }))
        sendJson(res, 200, {
          ok: true,
          port,
          admin: ui.admin_session || '',
          captains: slim.filter((one) => one.preset === 'team-lead'),
          sessions: slim,
        })
        return
      }
      if (req.method === 'POST' && url.pathname === '/admin') {
        const body = await readBody(req)
        const ui = readUi()
        ui.admin_session = String(body.session || '').trim()
        writeUi(ui)
        sendJson(res, 200, { ok: true, admin: ui.admin_session })
        return
      }
      if (req.method === 'GET' && url.pathname === '/transcript') {
        const sid = String(url.searchParams.get('session') || '')
        const limit = Number(url.searchParams.get('limit') || 40)
        if (!sid) {
          sendJson(res, 400, { ok: false, error: '缺少 session' })
          return
        }
        const out = await runPython(python, dir, [transcriptPath, sid, '--limit', String(limit), '--json'])
        sendJson(res, 200, { ok: true, messages: JSON.parse(out || '[]') })
        return
      }
      if (req.method === 'POST' && url.pathname === '/send') {
        const body = await readBody(req)
        const text = String(body.text || '').trim()
        const sid = String(body.session || '').trim()
        if (!sid || !text) {
          sendJson(res, 400, { ok: false, error: '缺少 session 或 text' })
          return
        }
        await ctx.sessionController.prompt(
          {
            requestId: `steward-ui:${Date.now()}`,
            sessionId: sid,
            mode: 'queue',
            content: [{ type: 'text', text }],
          },
          AbortSignal.timeout(30000),
        )
        sendJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'POST' && url.pathname === '/archive') {
        const body = await readBody(req)
        const sid = String(body.session || '').trim()
        if (!sid) {
          sendJson(res, 400, { ok: false, error: '缺少 session' })
          return
        }
        const wsr = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
        if (!wsr || typeof wsr.archiveSession !== 'function') {
          sendJson(res, 500, { ok: false, error: 'workspaceRegistry.archiveSession 不可用' })
          return
        }
        await wsr.archiveSession(sid, { stopActivity: true })
        const reg = readRegistry()
        if (reg.members && reg.members[sid]) {
          delete reg.members[sid]
          saveRegistry(reg)
        }
        sendJson(res, 200, { ok: true, archived: sid })
        return
      }
      sendJson(res, 404, { ok: false, error: 'not found' })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error?.message || error).slice(0, 500) })
    }
  })
  server.on('error', (error) => {
    try {
      console.warn('[dsh-session-steward] ui server error:', error?.message || error)
    } catch {
      /* ignore */
    }
  })
  try {
    server.listen(port, '127.0.0.1')
  } catch {
    /* ignore */
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      try {
        server.close()
      } catch {
        /* ignore */
      }
    })
  }

  // 完成回传：被认领的成员在某一轮结束时（turn/end），把最后一条回复摘要回执给派活的队长会话，
  // 自动释放该任务的租约；记 last_receipt 供队长/巡检查看。
  const onSessionEvent = async (session, event) => {
    try {
      if (!event) return
      const sid = String(session?.id || event?.sessionId || '')
      if (!sid) return
      // 记下每个会话的轮次号：轮次号变大，说明这是发消息之后新开的一轮。
      const turn = Number(event?.data?.turn)
      if (Number.isFinite(turn)) {
        lastTurnBySession.set(sid, Math.max(turn, lastTurnBySession.get(sid) ?? 0))
      }
      if (String(event.type || '') !== 'turn/end') return
      // steward_say 的来回：只把「我们发消息之后的那一轮」的回复转回 A，一次处理最早的一条。
      const bridge = readBridges()
        .filter((one) => one.to === sid && one.status === 'pending')
        .sort((a, b) => String(a.at).localeCompare(String(b.at)))[0]
      if (bridge) {
        const baseTurn = Number(bridge.baseTurn)
        let mine = Number.isFinite(turn) && (!Number.isFinite(baseTurn) || turn > baseTurn)
        if (mine && !Number.isFinite(baseTurn)) {
          // 插件重启过、不知道基准轮次：核对 B 最后一条用户消息是不是我们发的
          try {
            const text = await runPython(python, dir, [transcriptPath, sid, '--limit', '20', '--json'])
            const messages = JSON.parse(text || '[]')
            const lastUser = [...messages].reverse().find((m) => m.role === 'user')
            mine = Boolean(lastUser && String(lastUser.text || '').includes(String(bridge.text || '').slice(0, 20)))
          } catch {
            mine = false
          }
        }
        if (mine) {
          let reply = ''
          try {
            const text = await runPython(python, dir, [indexPath, 'show', sid, '--json'])
            const row = JSON.parse(text || '{}')
            reply = String(row?.last_assistant || '').slice(0, 1500)
          } catch {
            /* 取不到摘要也照样通知 */
          }
          const rows = readBridges()
          const entry = rows.find((one) => one.id === bridge.id)
          if (entry && entry.status === 'pending') {
            const note =
              `[回复 · 来自会话 ${sid}]\n` +
              `你之前发给它的需求：${String(entry.text || '').slice(0, 120)}\n` +
              `它的回复：${reply || '（没取到回复摘要，请去该会话查看）'}`
            let delivered = false
            for (const mode of ['steer', 'queue']) {
              try {
                await ctx.sessionController.prompt(
                  {
                    requestId: `steward-bridge:${entry.id}:${mode}`,
                    sessionId: entry.from,
                    mode,
                    content: [{ type: 'text', text: note }],
                  },
                  AbortSignal.timeout(30000),
                )
                delivered = true
                break
              } catch {
                /* 试下一种投递方式 */
              }
            }
            entry.attempts = Number(entry.attempts || 0) + 1
            entry.repliedAt = new Date().toISOString()
            entry.reply = reply.slice(0, 300)
            entry.status = delivered ? 'done' : entry.attempts >= 3 ? 'failed' : 'pending'
            saveBridges(rows)
          }
        }
      }
      const data = readRegistry()
      const member = (data.members || {})[sid]
      if (!member || !member.lease) return
      const lease = member.lease
      const captainSession = String(lease.captain_session || '')
      let summary = ''
      try {
        const text = await runPython(python, dir, [indexPath, 'show', sid, '--json'])
        const row = JSON.parse(text || '{}')
        summary = String(row?.last_assistant || '').slice(0, 600)
      } catch {
        /* 摘要取不到也照样回执 */
      }
      const waitResolve = assignWaiters.get(sid)
      if (waitResolve) {
        waitResolve(summary || '')
        await runPython(python, dir, [stewardPath, 'lease', sid, '--release']).catch(() => {})
        const done = readRegistry()
        const doneMember = (done.members || {})[sid]
        if (doneMember) {
          doneMember.last_receipt = {
            task: lease.task,
            at: new Date().toISOString(),
            summary: String(summary || '').slice(0, 200),
          }
          saveRegistry(done)
        }
        return
      }
      if (captainSession && captainSession !== sid) {
        const receipt =
          `[回执 · 任务 #${lease.task}] 成员「${member.title || sid}」本轮已结束。\n` +
          `最近回复：${summary || '（没取到摘要）'}\n` +
          '——可察看后用 steward_release 收尾或继续派下一单。'
        const receiptMessage = { type: 'text', text: receipt }
        const sendReceipt = (mode) =>
          ctx.sessionController.prompt(
            {
              requestId: `steward-receipt:${lease.task}:${Date.now()}:${mode}`,
              sessionId: captainSession,
              mode,
              content: [receiptMessage],
            },
            AbortSignal.timeout(30000),
          )
        // 先插进队长正在等的那一轮；插不进去（或队长已空闲）再排队
        let delivered = false
        try {
          await sendReceipt('steer')
          delivered = true
        } catch {
          /* 退到排队 */
        }
        if (!delivered) await sendReceipt('queue').catch(() => {})
      }
      await runPython(python, dir, [stewardPath, 'lease', sid, '--release']).catch(() => {})
      const fresh = readRegistry()
      const m = (fresh.members || {})[sid]
      if (m) {
        m.last_receipt = {
          task: lease.task,
          at: new Date().toISOString(),
          summary: String(summary || '').slice(0, 200),
        }
        saveRegistry(fresh)
      }
    } catch (error) {
      try {
        console.warn('[dsh-session-steward] receipt failed:', error?.message || error)
      } catch {
        /* ignore */
      }
    }
  }

  if (typeof ctx.on === 'function') {
    ctx.on('session/event', (session, event) => {
      void onSessionEvent(session, event)
    })
  }
}
