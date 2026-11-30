import { useEffect, useState } from 'react'
import type { DjiDesktopApi, FlyToPrepareRequest, FlyToSnapshot, FlyToSummary, FlyToTaskSnapshot, OperationResult } from '../../../shared/contracts'
import {
  EMPTY_FLYTO_FORM, FLYTO_CLOSE_NOTICE, FLYTO_DISABLED_REASON, flyToStatusView, flyToStopBlocker, formatTarget, formWithDraft, parseFlyToForm, type FlyToDraft, type FlyToForm,
} from '../lib/fly-to'

type FlyToApi = DjiDesktopApi['flyTo']
export interface FlyToPendingConfirm { confirmId: string; expiresAt: number; summary: FlyToSummary }

interface FlyToPanelProps {
  profileId: string
  gatewaySn: string
  snapshot: FlyToSnapshot
  enabled: boolean
  draft?: FlyToDraft
  onDiscardDraft?: () => void
  api?: FlyToApi
  // 静态渲染测试用：直接给出一张待确认卡。
  initialConfirm?: FlyToPendingConfirm
}

const flyToApi = (api?: FlyToApi): FlyToApi => api ?? window.djiApi.flyTo
const TITLES: Record<FlyToSummary['kind'], string> = { start: '确认指点飞行', update: '确认更新目标点' }

// 页内确认卡：没有遮罩；只回显主进程摘要，缺失值由主进程写「未知」。
export const FlyToConfirm = ({ summary, secondsLeft, onCancel, onConfirm }: {
  summary: FlyToSummary; secondsLeft: number; onCancel: () => void; onConfirm: () => void
}) => (
  <section className="drc-confirm" aria-label={TITLES[summary.kind]}>
    <header><strong>{TITLES[summary.kind]}</strong><small>{secondsLeft} 秒后作废</small></header>
    <dl>
      <dt>机场 SN</dt><dd><code>{summary.gatewaySn}</code></dd>
      <dt>连接</dt><dd>{summary.profileName}</dd>
      <dt>飞行器 SN</dt><dd><code>{summary.aircraftSn}</code></dd>
      {summary.taskId && <><dt>任务 ID</dt><dd><code>{summary.taskId}</code></dd></>}
      {summary.previousTarget && <><dt>更新前</dt><dd>{formatTarget(summary.previousTarget)}</dd></>}
      {summary.target && <><dt>{summary.kind === 'update' ? '更新后' : '目标点'}</dt><dd>{formatTarget(summary.target)}</dd></>}
      {summary.maxSpeed !== undefined && <><dt>最大速度</dt><dd>{summary.maxSpeed} m/s</dd></>}
      <dt>飞行器当前位置</dt><dd>{summary.aircraftPosition}</dd>
      {summary.distanceFromDock && <><dt>距机场</dt><dd>{summary.distanceFromDock}</dd></>}
      <dt>指点飞行高度</dt><dd>{summary.commanderFlightHeight}</dd>
    </dl>
    {summary.notices.map(notice => <div key={notice} className="drc-notice">{notice}</div>)}
    <footer>
      <button type="button" className="button" onClick={onCancel}>取消</button>
      <button type="button" className="button primary" onClick={onConfirm}>确认下发</button>
    </footer>
  </section>
)

// 一键结束：独立放置、不弹确认、不设快捷键、不抢默认焦点；不可用时写原因，按钮不隐藏。
export const FlyToStopButton = ({ task, busy, onStop }: { task: FlyToTaskSnapshot; busy: boolean; onStop: () => void }) => {
  const blocker = busy ? '结束指令正在等待回执，不会重复下发' : flyToStopBlocker(task)
  return (
    <div className="flyto-stop">
      <button type="button" className="drc-emergency-landing" disabled={Boolean(blocker)} onClick={onStop}>结束指点飞行</button>
      <small>{blocker ?? '点击一次即下发 fly_to_point_stop，不自动重发；回执不代表已停止，以进度事件为准'}</small>
    </div>
  )
}

export const FlyToTaskCard = ({ task, onUpdate, onRelease }: {
  task: FlyToTaskSnapshot; onUpdate: () => void; onRelease: () => void
}) => {
  const view = flyToStatusView(task)
  return (
    <section className="flyto-task" aria-label="指点飞行任务">
      <header>
        <span className={`drc-status-chip ${view.tone}`}>{view.label}</span>
        <code>{task.id}</code>
      </header>
      <dl>
        <dt>目标点</dt><dd>{formatTarget(task.target)}</dd>
        <dt>最大速度</dt><dd>{task.maxSpeed} m/s</dd>
        {task.remainingDistance !== undefined && <><dt>剩余距离</dt><dd>{task.remainingDistance.toFixed(1)} m</dd></>}
        {task.remainingTime !== undefined && <><dt>剩余时间</dt><dd>{task.remainingTime.toFixed(1)} s</dd></>}
        {task.result !== undefined && task.result !== 0 && <><dt>返回码</dt><dd>{task.result}</dd></>}
      </dl>
      {task.reason && <div className="drc-notice">{task.reason}</div>}
      {view.notes.map(note => <small key={note}>{note}</small>)}
      <div className="drc-actions">
        {view.canAmend && <button type="button" className="button" onClick={onUpdate}>更新目标点</button>}
        {view.canRelease && <button type="button" className="button" onClick={onRelease}>解除跟踪</button>}
      </div>
    </section>
  )
}

export const FlyToPanel = ({ profileId, gatewaySn, snapshot, enabled, draft, onDiscardDraft, api, initialConfirm }: FlyToPanelProps) => {
  const [form, setForm] = useState<FlyToForm>(EMPTY_FLYTO_FORM)
  const [confirm, setConfirm] = useState(initialConfirm)
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string>()
  const [now, setNow] = useState(() => Date.now())
  const task = snapshot.task
  const mine = task && task.profileId === profileId && task.gatewaySn === gatewaySn ? task : undefined
  const activeElsewhere = task && !mine && !flyToStatusView(task).terminal
  const activeMine = mine && !flyToStatusView(mine).terminal
  const activeConfirm = confirm && confirm.expiresAt > now ? confirm : undefined

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    const blur = () => setConfirm(undefined)
    window.addEventListener('blur', blur)
    return () => {
      clearInterval(timer)
      window.removeEventListener('blur', blur)
    }
  }, [])

  const prepare = async (kind: FlyToPrepareRequest['kind']) => {
    setError(undefined)
    setConfirm(undefined)
    const parsed = parseFlyToForm(form)
    if ('error' in parsed) {
      setError(parsed.error)
      return
    }
    const request: FlyToPrepareRequest = kind === 'start'
      ? { kind, profileId, gatewaySn, ...parsed } : { kind, profileId, gatewaySn, taskId: mine?.id ?? '', ...parsed }
    setBusy(true)
    try {
      const result = await flyToApi(api).prepare(request)
      if (result.ok) setConfirm({ confirmId: result.confirmId, expiresAt: Date.now() + result.expiresInMs, summary: result.summary })
      else setError(result.error)
    } catch {
      setError('准备指点飞行失败')
    } finally {
      setBusy(false)
    }
  }
  const submit = async () => {
    if (!activeConfirm) return
    setConfirm(undefined)
    setBusy(true)
    try {
      const result = await flyToApi(api).submit(activeConfirm.confirmId)
      if (!result.ok) setError(result.error ?? '指点飞行提交失败')
    } catch {
      setError('指点飞行提交失败')
    } finally {
      setBusy(false)
    }
  }
  // 本地也只允许一条在途；主进程另有在途判定，二者都不自动重发。
  const stop = async () => {
    if (!mine || stopping) return
    setStopping(true)
    setError(undefined)
    const result: OperationResult = await flyToApi(api).stop({ profileId, gatewaySn, taskId: mine.id })
      .catch(() => ({ ok: false, error: '结束指点飞行失败' }))
    setStopping(false)
    if (!result.ok) setError(result.error)
  }
  const release = async () => {
    if (!mine) return
    const result = await flyToApi(api).release(mine.id).catch(() => ({ ok: false, error: '解除跟踪失败' }))
    setError(result.ok ? undefined : result.error)
  }
  const field = (key: keyof FlyToForm, label: string, hint?: string) => (
    <label>{label}
      <input inputMode="decimal" value={form[key]} disabled={!enabled} onChange={(event) => setForm({ ...form, [key]: event.target.value })} />
      {hint && <small>{hint}</small>}
    </label>
  )

  return (
    <section className="flyto-panel">
      {!enabled && <div className="drc-notice">{FLYTO_DISABLED_REASON}</div>}
      {draft && (
        <div className="flyto-draft">
          <span>地图草稿：<code>{draft.latitude.toFixed(6)}, {draft.longitude.toFixed(6)}</code>（WGS84，只是草稿，不会自动提交）</span>
          <button type="button" className="button compact" onClick={() => setForm(formWithDraft(form, draft))}>填入经纬度</button>
          {onDiscardDraft && <button type="button" className="button compact ghost" onClick={onDiscardDraft}>丢弃</button>}
        </div>
      )}
      <form className="drc-enter-form" onSubmit={(event) => { event.preventDefault(); void prepare('start') }}>
        {field('latitude', '纬度（WGS84）')}
        {field('longitude', '经度（WGS84）')}
        {field('height', 'WGS84 椭球高（m）', '不是海拔或相对起飞点高度')}
        {field('maxSpeed', '最大速度（m/s，整数）')}
        <button type="submit" className="button primary" disabled={!enabled || busy || Boolean(activeMine) || Boolean(activeElsewhere)}>准备指点飞行</button>
      </form>
      {activeMine && <small>本工具已有指点飞行任务未结束</small>}
      {activeElsewhere && <div className="drc-notice">机场 <code>{task!.gatewaySn}</code> 有本工具的指点飞行任务未结束，本页不能发起</div>}
      {error && <div className="drc-notice">{error}</div>}
      {activeConfirm && (
        <FlyToConfirm summary={activeConfirm.summary} secondsLeft={Math.ceil((activeConfirm.expiresAt - now) / 1_000)}
          onCancel={() => setConfirm(undefined)} onConfirm={() => void submit()} />
      )}
      {activeMine && <div className="drc-notice">{FLYTO_CLOSE_NOTICE}</div>}
      {mine && <FlyToStopButton task={mine} busy={stopping} onStop={() => void stop()} />}
      {mine && <FlyToTaskCard task={mine} onUpdate={() => void prepare('update')} onRelease={() => void release()} />}
    </section>
  )
}
