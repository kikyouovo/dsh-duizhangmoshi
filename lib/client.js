// 队长调度页面：对话管理员、点选队长、给队长下达命令。
// 通过 DSH 的 main 槽位挂成整页（sidebar.panellist 出图标），数据来自宿主插件起的 127.0.0.1:8778。
import { createElement as h, useEffect, useRef, useState } from 'react'

const API = 'http://127.0.0.1:8778'
const PANEL_ID = 'session-steward'

async function jget(url) {
  const res = await fetch(url)
  return res.json()
}
async function jpost(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return res.json()
}

function StewardIcon() {
  return h('span', { style: { fontWeight: 700 } }, '队')
}

function StewardPage() {
  const [state, setState] = useState({ captains: [], sessions: [], admin: '' })
  const [target, setTarget] = useState('')
  const [msgs, setMsgs] = useState([])
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const [sending, setSending] = useState(false)
  const listRef = useRef(null)

  const load = async () => {
    try {
      const s = await jget(API + '/state')
      if (!s.ok) throw new Error(s.error || 'state failed')
      setState(s)
      setErr('')
      setTarget((cur) => cur || s.admin || (s.captains[0] && s.captains[0].sessionId) || '')
    } catch (e) {
      setErr('连不上调度服务（127.0.0.1:8778）：' + String((e && e.message) || e))
    }
  }
  useEffect(() => {
    load()
    const timer = setInterval(load, 4000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!target) return undefined
    let stop = false
    const pull = async () => {
      try {
        const r = await jget(API + '/transcript?session=' + encodeURIComponent(target) + '&limit=80')
        if (!stop && r && r.ok) setMsgs(r.messages || [])
      } catch {
        /* ignore poll errors */
      }
    }
    pull()
    const timer = setInterval(pull, 2500)
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [target])

  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [msgs])

  const chooseAdmin = async (event) => {
    const sid = event.target.value
    try {
      await jpost(API + '/admin', { session: sid })
      setState((s) => ({ ...s, admin: sid }))
      setTarget(sid)
    } catch (e) {
      setErr(String(e))
    }
  }

  const send = async () => {
    const content = text.trim()
    if (!content || !target || sending) return
    setSending(true)
    setText('')
    try {
      const r = await jpost(API + '/send', { session: target, text: content })
      if (!r.ok) setErr(r.error || '发送失败')
    } catch (e) {
      setErr(String(e))
    } finally {
      setSending(false)
    }
  }

  const all = state.sessions || []
  const captains = state.captains || []
  const cur = all.find((one) => one.sessionId === target)
  const admin = all.find((one) => one.sessionId === state.admin)

  const rowStyle = (active) => ({
    padding: '8px 10px',
    borderRadius: 8,
    cursor: 'pointer',
    marginBottom: 6,
    background: active ? 'var(--dsh-accent, #2563eb)' : 'transparent',
    color: active ? '#fff' : 'inherit',
    fontSize: 13,
    lineHeight: 1.35,
  })

  return h(
    'div',
    { style: { display: 'flex', height: '100%', minHeight: 0, fontSize: 13 } },
    // 左侧：管理员 + 队长
    h(
      'div',
      { style: { width: 270, flexShrink: 0, borderRight: '1px solid var(--dsh-border, #e5e7eb)', padding: 12, overflowY: 'auto' } },
      h('div', { style: { fontWeight: 700, fontSize: 15, marginBottom: 8 } }, '队长调度'),
      h('div', { style: { opacity: 0.7, marginBottom: 4 } }, '管理员'),
      h(
        'div',
        { style: rowStyle(target === state.admin && state.admin), onClick: () => state.admin && setTarget(state.admin) },
        admin ? admin.title || admin.sessionId.slice(0, 18) : '（还没选管理员会话）',
        h('div', { style: { fontSize: 11, opacity: 0.7 } }, admin ? admin.sessionId.slice(0, 24) : '在下面选择'),
      ),
      h(
        'select',
        { value: state.admin || '', onChange: chooseAdmin, style: { width: '100%', margin: '4px 0 14px', fontSize: 12 } },
        h('option', { value: '' }, '选择管理员会话…'),
        all.map((one) => h('option', { key: one.sessionId, value: one.sessionId }, `${one.title || '(无标题)'} · ${one.project || ''}`)),
      ),
      h('div', { style: { opacity: 0.7, marginBottom: 4 } }, '队长（队长模式的新会话）'),
      captains.length === 0
        ? h('div', { style: { opacity: 0.6, padding: '6px 2px' } }, '还没有队长模式会话，去 DSH 新建一个（预设选“队长模式”）。')
        : captains.map((one) =>
            h(
              'div',
              { key: one.sessionId, style: rowStyle(target === one.sessionId), onClick: () => setTarget(one.sessionId) },
              one.title || '(无标题)',
              h('div', { style: { fontSize: 11, opacity: 0.7 } }, `${one.lastActive || ''} · ${one.sessionId.slice(0, 22)}`),
            ),
          ),
      errorNode(err),
    ),
    // 右侧：对话
    h(
      'div',
      { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', padding: 14 } },
      h(
        'div',
        { style: { fontWeight: 700, marginBottom: 8 } },
        cur ? `${target === state.admin ? '管理员 · ' : '队长 · '}${cur.title || cur.sessionId.slice(0, 20)}` : '选一个会话开始对话',
      ),
      h(
        'div',
        { ref: listRef, style: { flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 4 } },
        msgs.length === 0
          ? h('div', { style: { opacity: 0.55 } }, '还没有消息')
          : msgs.map((m, i) =>
              h(
                'div',
                { key: i, style: { marginBottom: 10, display: 'flex', flexDirection: 'column', alignItems: m.role === 'user' ? 'flex-end' : 'flex-start' } },
                h(
                  'div',
                  {
                    style: {
                      maxWidth: '82%',
                      padding: '8px 10px',
                      borderRadius: 10,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      background: m.role === 'user' ? 'var(--dsh-accent, #2563eb)' : 'var(--dsh-surface, rgba(127,127,127,0.12))',
                      color: m.role === 'user' ? '#fff' : 'inherit',
                    },
                  },
                  m.text,
                ),
                h('div', { style: { fontSize: 11, opacity: 0.5 } }, `${m.time || ''} · ${m.role === 'user' ? '我' : (target === state.admin ? '管理员' : '队长')}`),
              ),
            ),
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 8, paddingTop: 8 } },
        h('textarea', {
          value: text,
          onChange: (e) => setText(e.target.value),
          onKeyDown: (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          },
          placeholder: cur ? `对「${cur.title || '会话'}」说…（Enter 发送，Shift+Enter 换行）` : '先选一个会话',
          rows: 2,
          style: { flex: 1, resize: 'vertical', padding: 8, borderRadius: 8, border: '1px solid var(--dsh-border, #d1d5db)' },
        }),
        h(
          'button',
          { onClick: send, disabled: sending || !target || !text.trim(), style: { padding: '0 18px', borderRadius: 8, cursor: 'pointer' } },
          sending ? '发送中…' : '发送',
        ),
      ),
    ),
  )
}

function errorNode(err) {
  if (!err) return null
  return h('div', { style: { color: '#b42318', fontSize: 12, marginTop: 10, whiteSpace: 'pre-wrap' } }, err)
}

function StewardSayDock() {
  const [open, setOpen] = useState(false)
  const [sessions, setSessions] = useState([])
  const [target, setTarget] = useState('')
  const [text, setText] = useState('')
  const [msg, setMsg] = useState('')
  const load = async () => {
    try {
      const s = await jget(API + '/state')
      const list = s.sessions || []
      setSessions(list)
      setTarget((cur) => cur || (list[0] && list[0].sessionId) || '')
    } catch (e) {
      setMsg('连不上 8778：' + String(e))
    }
  }
  useEffect(() => {
    if (open) load()
  }, [open])
  const go = async () => {
    const content = text.trim()
    if (!content || !target) return
    try {
      const r = await jpost(API + '/send', { session: target, text: '[需求 · 来自当前会话]\n' + content })
      if (r.ok) {
        setMsg('已发送给「' + ((sessions.find((x) => x.sessionId === target) || {}).title || target.slice(0, 16)) + '」')
        setText('')
      } else setMsg(r.error || '发送失败')
    } catch (e) {
      setMsg(String(e))
    }
  }
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 8px' } },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 8 } },
      h('button', { type: 'button', onClick: () => setOpen(!open), style: { fontSize: 12, padding: '2px 10px', borderRadius: 6, cursor: 'pointer' } }, open ? '收起「发给会话」' : '发给会话…'),
      msg ? h('span', { style: { fontSize: 11, opacity: 0.7 } }, msg) : null,
    ),
    open
      ? h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderRadius: 8, border: '1px solid var(--dsh-border, #d1d5db)' } },
          h(
            'select',
            { value: target, onChange: (e) => setTarget(e.target.value), style: { fontSize: 12 } },
            sessions.map((one) => h('option', { key: one.sessionId, value: one.sessionId }, (one.title || '(无标题)') + ' · ' + (one.project || '') + ' · ' + one.sessionId.slice(0, 14))),
          ),
          h('textarea', {
            value: text,
            onChange: (e) => setText(e.target.value),
            rows: 2,
            placeholder: '写下要发给对方会话的需求…',
            style: { width: '100%', padding: 6, borderRadius: 6, border: '1px solid var(--dsh-border, #d1d5db)' },
          }),
          h('button', { type: 'button', onClick: go, disabled: !target || !text.trim(), style: { alignSelf: 'flex-end', padding: '3px 14px', borderRadius: 6, cursor: 'pointer' } }, '发送需求'),
        )
      : null,
  )
}

export function apply(ctx) {
  const slots = ctx.slots ?? (typeof ctx.get === 'function' ? ctx.get('slots') : undefined)
  if (!slots || typeof slots.register !== 'function') return
  const stops = []
  try {
    stops.push(slots.inject('conversation.input.dock', () => slots.register({ name: 'conversation.input.dock', id: 'steward-say-dock', order: 20 }, StewardSayDock)))
  } catch (e) {}
  try {
    stops.push(slots.inject('sidebar.panellist', () => slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 12, label: '队长调度' }, StewardIcon)))
  } catch (e) {}
  try {
    stops.push(slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID }, StewardPage)))
  } catch (e) {}
  return () => {
    for (const stop of stops) {
      try { stop() } catch (e) {}
    }
  }
}
