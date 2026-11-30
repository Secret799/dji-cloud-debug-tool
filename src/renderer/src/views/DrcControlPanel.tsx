import { useEffect, useRef, useState } from 'react'
import type { DjiDesktopApi, DrcEnterSummary, DrcLinkRequest, DrcSnapshot, DrcTelemetryBatch, OperationResult } from '../../../shared/contracts'
import { DRC_RENEW_INTERVAL_MS, isDrcKeyCode } from '../../../shared/drc-keys'
import { DrcEmergencyStrip } from '../components/DrcEmergencyStrip'
import { DrcInstruments } from '../components/DrcInstruments'
import { DrcSessionStatus } from '../components/DrcSessionStatus'
import { DrcStickPad, type StickSide } from '../components/DrcStickPad'
import { keyAxes, mergeAxes, pointerAxes, reduceKeys, reducePointer, RELEASED_STICK, type PointerInput, type PointerStick, type PressedKeys } from '../lib/drc-input'
import { DRC_DISABLED_REASON, DRC_EXIT_NOTICE, DrcRenewLoop, drcEmergencyBlocker, drcInstrumentView, drcOwnership } from '../lib/drc-panel'

type DrcApi = DjiDesktopApi['drc']
export interface DrcPendingConfirm { confirmId: string; expiresAt: number; summary: DrcEnterSummary }

interface DrcControlPanelProps {
  profileId: string
  gatewaySn: string
  brokers: { id: string; name: string }[]
  state: DrcSnapshot
  linkEnabled: boolean
  telemetry?: { batch: DrcTelemetryBatch; receivedAt: number }
  api?: DrcApi
  // 静态渲染测试用：直接给出一张待确认卡。
  initialConfirm?: DrcPendingConfirm
}

const drcApi = (api?: DrcApi): DrcApi => api ?? window.djiApi.drc
const isEditable = (target: EventTarget | null): boolean => target instanceof HTMLElement
  && (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')

// 页内确认卡：没有遮罩，不覆盖应急区；只回显主进程脱敏摘要。
export const DrcEnterConfirm = ({ summary, secondsLeft, onCancel, onConfirm }: {
  summary: DrcEnterSummary; secondsLeft: number; onCancel: () => void; onConfirm: () => void
}) => (
  <section className="drc-confirm" aria-label="确认进入 DRC">
    <header><strong>确认进入 DRC</strong><small>{secondsLeft} 秒后作废</small></header>
    <dl>
      <dt>机场 SN</dt><dd><code>{summary.gatewaySn}</code></dd>
      <dt>连接</dt><dd>{summary.profileName}</dd>
      <dt>DRC Broker</dt><dd>{summary.brokerName} · <code>{summary.brokerAddress}</code> · TLS {summary.enableTls ? '是' : '否'}</dd>
      <dt>频率</dt><dd>OSD {summary.osdFrequency} Hz · HSI {summary.hsiFrequency} Hz</dd>
    </dl>
    <div className="drc-notice">{summary.notice}</div>
    <footer>
      <button type="button" className="button" onClick={onCancel}>取消</button>
      <button type="button" className="button primary" onClick={onConfirm}>确认进入</button>
    </footer>
  </section>
)

export const DrcControlPanel = ({ profileId, gatewaySn, brokers, state, linkEnabled, telemetry, api, initialConfirm }: DrcControlPanelProps) => {
  const [brokerId, setBrokerId] = useState(() => brokers.some(broker => broker.id === profileId) ? profileId : brokers[0]?.id ?? '')
  const [osd, setOsd] = useState(10)
  const [hsi, setHsi] = useState(1)
  const [confirm, setConfirm] = useState(initialConfirm)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [armError, setArmError] = useState<string>()
  const [releaseError, setReleaseError] = useState<string>()
  const [emergencyNote, setEmergencyNote] = useState<string>()
  const [left, setLeft] = useState<PointerStick>(RELEASED_STICK)
  const [right, setRight] = useState<PointerStick>(RELEASED_STICK)
  const [now, setNow] = useState(() => Date.now())
  const pressed = useRef<PressedKeys>(new Set())
  const sticks = useRef({ left: RELEASED_STICK, right: RELEASED_STICK })
  const ownership = drcOwnership(state, profileId, gatewaySn)
  const mine = ownership === 'mine'
  const sessionId = mine ? state.sessionId : undefined
  const armed = mine && state.phase === 'entered' && state.armed
  const latest = useRef({ sessionId, phase: state.phase })
  latest.current = { sessionId, phase: state.phase }
  const activeConfirm = confirm && confirm.expiresAt > now ? confirm : undefined

  const link = (action: Exclude<DrcLinkRequest['action'], 'renew'>): Promise<OperationResult> => sessionId
    ? drcApi(api).link({ action, sessionId }).catch(() => ({ ok: false, error: 'DRC 请求失败' }))
    : Promise.resolve({ ok: false, error: 'DRC 会话已变化' })
  const clearInputs = () => {
    pressed.current = new Set()
    sticks.current = { left: RELEASED_STICK, right: RELEASED_STICK }
    setLeft(RELEASED_STICK)
    setRight(RELEASED_STICK)
  }

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    const blur = () => setConfirm(undefined)
    window.addEventListener('blur', blur)
    return () => {
      clearInterval(timer)
      window.removeEventListener('blur', blur)
    }
  }, [])

  // 切页签或换设备会卸载本面板：一级停止，不保留活动输入。
  useEffect(() => () => {
    const { sessionId: id, phase } = latest.current
    if (id && phase === 'entered') void drcApi(api).link({ action: 'pause', sessionId: id }).catch(() => undefined)
  }, [api])

  // 本机场持有会话时就跟踪按键，使续租快照与主进程 before-input-event 一致。
  useEffect(() => {
    if (!mine) return
    const key = (event: KeyboardEvent) => {
      if (isDrcKeyCode(event.code) && !isEditable(event.target)) event.preventDefault()
      pressed.current = reduceKeys(pressed.current, {
        type: event.type === 'keyup' ? 'keyup' : 'keydown', code: event.code, repeat: event.repeat, isComposing: event.isComposing,
        editable: isEditable(event.target), modifier: event.ctrlKey || event.altKey || event.metaKey,
      })
    }
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', key)
    window.addEventListener('blur', clearInputs)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', key)
      window.removeEventListener('blur', clearInputs)
      clearInputs()
    }
  }, [mine])

  useEffect(() => {
    if (!armed || !sessionId) return
    const loop = new DrcRenewLoop(request => drcApi(api).link(request), () => {
      clearInputs()
      void drcApi(api).link({ action: 'pause', sessionId }).catch(() => undefined)
    })
    const timer = setInterval(() => {
      const { left: l, right: r } = sticks.current
      const axes = mergeAxes(keyAxes(pressed.current), pointerAxes(l, r))
      const held = pressed.current.size > 0 || l.pointerId !== undefined || r.pointerId !== undefined
      loop.tick(sessionId, pressed.current, axes, held, Date.now())
    }, DRC_RENEW_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [armed, sessionId, api])

  const onPointer = (side: StickSide, input: PointerInput) => {
    const next = reducePointer(sticks.current[side], input)
    sticks.current = { ...sticks.current, [side]: next }
    if (side === 'left') setLeft(next)
    else setRight(next)
  }
  const prepare = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const result = await drcApi(api).prepareEnter({ profileId, gatewaySn, brokerProfileId: brokerId, osdFrequency: osd, hsiFrequency: hsi })
      if (result.ok) setConfirm({ confirmId: result.confirmId, expiresAt: Date.now() + result.expiresInMs, summary: result.summary })
      else setError(result.error)
    } catch {
      setError('准备进入失败')
    } finally {
      setBusy(false)
    }
  }
  const enter = async () => {
    if (!activeConfirm) return
    setConfirm(undefined)
    setBusy(true)
    setError(undefined)
    try {
      const result = await drcApi(api).enter(activeConfirm.confirmId)
      if (!result.ok) setError(result.error ?? '进入 DRC 失败')
    } catch {
      setError('进入 DRC 失败')
    } finally {
      setBusy(false)
    }
  }
  const arm = async () => {
    setArmError(undefined)
    const result = await link('arm')
    if (!result.ok) setArmError(result.error ?? '解锁未生效')
  }
  const emergency = async (action: 'stop' | 'landing') => {
    const label = action === 'stop' ? '急停' : '紧急降落'
    const result = await link(action)
    setEmergencyNote(result.ok ? `${label}已下发；设备回执不代表已悬停或已着陆` : result.error ?? `${label}未能下发`)
  }
  const release = async () => {
    const result = await link('release')
    setReleaseError(result.ok ? undefined : result.error)
  }
  const canEnter = linkEnabled && ownership === 'none' && !busy
  const running = mine && (state.phase === 'entering' || state.phase === 'entered')

  return (
    <section className="drc-control-panel">
      <DrcSessionStatus state={state} mine={mine} onRelease={() => void release()} releaseError={releaseError} />
      <div className="drc-body">
        <div className="drc-main">
          {!linkEnabled && <div className="drc-notice">{DRC_DISABLED_REASON}</div>}
          {ownership === 'other' && <div className="drc-notice">机场 <code>{state.gatewaySn}</code> 正在 DRC 会话中，本页只读</div>}
          {ownership === 'none' && state.phase === 'idle' && state.reason && <div className="drc-notice">已退出 DRC：{DRC_EXIT_NOTICE}</div>}
          {ownership === 'none' && (activeConfirm
            ? <DrcEnterConfirm summary={activeConfirm.summary} secondsLeft={Math.ceil((activeConfirm.expiresAt - now) / 1_000)}
                onCancel={() => setConfirm(undefined)} onConfirm={() => void enter()} />
            : (
              <form className="drc-enter-form" onSubmit={(event) => { event.preventDefault(); void prepare() }}>
                <label>DRC Broker
                  <select value={brokerId} disabled={!canEnter} onChange={(event) => setBrokerId(event.target.value)}>
                    {brokers.map(broker => <option key={broker.id} value={broker.id}>{broker.name}</option>)}
                  </select>
                  <small>只支持 TCP/TLS 的 MQTT</small>
                </label>
                <label>OSD 频率（Hz）<input type="number" min={1} max={30} step={1} value={osd} disabled={!canEnter} onChange={(event) => setOsd(Number(event.target.value))} /></label>
                <label>HSI 频率（Hz）<input type="number" min={1} max={30} step={1} value={hsi} disabled={!canEnter} onChange={(event) => setHsi(Number(event.target.value))} /></label>
                <button type="submit" className="button primary" disabled={!canEnter}>{busy ? '正在进入…' : '准备进入'}</button>
              </form>
            ))}
          {error && <div className="drc-notice">{error}</div>}
          {mine && (
            <div className="drc-controls">
              <div className="drc-actions">
                <button type="button" className="button primary" disabled={state.phase !== 'entered' || state.armed || Boolean(state.alert)} onClick={() => void arm()}>解锁杆量</button>
                <button type="button" className="button" disabled={!armed} onClick={() => { clearInputs(); void link('pause') }}>停止杆量</button>
                <button type="button" className="button danger-ghost" disabled={!running} onClick={() => void link('exit')}>退出 DRC</button>
              </div>
              {armError && <div className="drc-notice drc-arm-error">{armError}</div>}
              <small className="drc-exit-notice">{DRC_EXIT_NOTICE}</small>
            </div>
          )}
          <DrcStickPad armed={armed} left={left} right={right} onPointer={onPointer} />
          <DrcInstruments view={drcInstrumentView(telemetry?.batch, telemetry?.receivedAt, now)} />
        </div>
        <DrcEmergencyStrip blocker={drcEmergencyBlocker(state, mine)} note={emergencyNote}
          onStop={() => void emergency('stop')} onLanding={() => void emergency('landing')} />
      </div>
    </section>
  )
}
