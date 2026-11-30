import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DjiDevice, DrcSnapshot, DrcTelemetryBatch } from '../../../shared/contracts'
import {
  DRC_DISABLED_REASON, DRC_TAKEOVER_ALERT, DrcRenewLoop, drcEmergencyBlocker, drcEntry, drcInstrumentView, drcOwnership, drcStatusView,
} from './drc-panel'

const dock: DjiDevice = { id: 'd', sn: 'DOCK-1', name: 'Dock', type: 'dock', enabled: true, dockModel: 'dock2' }
const session = (patch: Partial<DrcSnapshot> = {}): DrcSnapshot =>
  ({ phase: 'entered', armed: false, sessionId: 's1', profileId: 'p', gatewaySn: 'DOCK-1', ...patch })

describe('DRC panel entry', () => {
  it('shows the tab only for enabled DJI Dock 2 / Dock 3, never for SuperDock', () => {
    expect(drcEntry(dock, true)).toEqual({ visible: true, enabled: true })
    expect(drcEntry({ ...dock, dockModel: 'dock3' }, true)).toEqual({ visible: true, enabled: true })
    for (const device of [{ ...dock, dockModel: 's24m4' as const }, { ...dock, provider: 'superdock' as const }, { ...dock, enabled: false },
      { ...dock, type: 'aircraft' as const }, { ...dock, dockModel: undefined }, undefined]) {
      expect(drcEntry(device, true)).toEqual({ visible: false })
    }
  })

  it('keeps the tab visible but disabled with the reason when the real link switch is off', () => {
    expect(drcEntry(dock, false)).toEqual({ visible: true, enabled: false, reason: DRC_DISABLED_REASON })
    expect(DRC_DISABLED_REASON).toContain('DJI_STUDIO_ENABLE_DRC=1')
  })
})

describe('DRC session status view', () => {
  it.each([
    [{ phase: 'idle' }, 'idle', '未连接'],
    [{ phase: 'entering' }, 'entering', '进入中'],
    [{ phase: 'entered', armed: false }, 'disarmed', '已进入未解锁'],
    [{ phase: 'entered', armed: true }, 'armed', '正在控制'],
    [{ phase: 'exiting' }, 'exiting', '退出中'],
    [{ phase: 'fault' }, 'fault', '已停发（设备未确认）'],
  ] as const)('maps %o to %s', (patch, tone, label) => {
    expect(drcStatusView(session(patch))).toMatchObject({ tone, label })
  })

  it('tells this dock apart from another dock holding the session', () => {
    expect(drcOwnership({ phase: 'idle', armed: false }, 'p', 'DOCK-1')).toBe('none')
    expect(drcOwnership(session(), 'p', 'DOCK-1')).toBe('mine')
    expect(drcOwnership(session(), 'p', 'DOCK-2')).toBe('other')
    expect(drcOwnership(session(), 'q', 'DOCK-1')).toBe('other')
  })
})

describe('DRC emergency availability', () => {
  it('is available once entered, including while armed and after a control-source alert', () => {
    expect(drcEmergencyBlocker(session(), true)).toBeUndefined()
    expect(drcEmergencyBlocker(session({ armed: true }), true)).toBeUndefined()
    expect(drcEmergencyBlocker(session({ alert: '控制源已变化，已停止杆量；本工具只能确认控制权在某个云端，且抢权后未变化' }), true)).toBeUndefined()
  })

  it('explains why it is unavailable instead of hiding the buttons', () => {
    expect(drcEmergencyBlocker(session(), false)).toBe('未进入 DRC')
    expect(drcEmergencyBlocker(session({ phase: 'entering' }), true)).toBe('未进入 DRC')
    expect(drcEmergencyBlocker(session({ phase: 'fault' }), true)).toBe('未进入 DRC')
    expect(drcEmergencyBlocker(session({ alert: DRC_TAKEOVER_ALERT }), true)).toBe('控制权已被现场遥控器接管，请由现场处置')
  })
})

describe('DRC instruments', () => {
  const batch: DrcTelemetryBatch = {
    profileId: 'p', gatewaySn: 'DOCK-1', epoch: 1,
    samples: {
      osd_info_push: { values: { height: 52.34, speed_x: 3, speed_y: 4, speed_z: -0.5, attitude_head: 90 }, count: 3, receivedAt: 1 },
      hsi_info_push: { values: { down_distance: 1200 }, count: 1, receivedAt: 1 },
    },
  }

  it('formats projected values, marks unknown fields and flags data older than 2 s', () => {
    const view = drcInstrumentView(batch, 1_000, 3_000)
    expect(view.status).toBe('fresh')
    expect(view.rows).toContainEqual({ label: '高度（基准未核实）', value: '52.3 m' })
    expect(view.rows).toContainEqual({ label: '水平速度', value: '5.0 m/s' })
    expect(view.rows).toContainEqual({ label: '下方避障', value: '1200 mm' })
    expect(view.rows).toContainEqual({ label: '上方避障', value: '—' })
    expect(drcInstrumentView(batch, 1_000, 3_001).status).toBe('stale')
    expect(drcInstrumentView(undefined, undefined, 0)).toEqual({ status: 'empty', rows: [] })
  })
})

describe('DRC renew loop', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('keeps at most one renew in flight and never backfills skipped ticks', async () => {
    let settle!: () => void
    const send = vi.fn((_request: { version: number }) => new Promise<{ ok: boolean }>(resolve => { settle = () => resolve({ ok: true }) }))
    const loop = new DrcRenewLoop(send, vi.fn())
    const axes = { roll: 0, pitch: 1, throttle: 0, yaw: 0 }
    expect(loop.tick('s', new Set(), axes, true, 0)).toBe(true)
    expect(loop.tick('s', new Set(), axes, true, 150)).toBe(false)
    expect(loop.tick('s', new Set(), axes, true, 300)).toBe(false)
    settle()
    await vi.advanceTimersByTimeAsync(0)
    expect(loop.tick('s', new Set(['ArrowUp'] as const), axes, true, 450)).toBe(true)
    expect(send.mock.calls.map(([request]) => request.version)).toEqual([1, 2])
    expect(send.mock.calls[1][0]).toMatchObject({ action: 'renew', pressedCodes: ['ArrowUp'], deadman: true })
  })

  it('stops sending and reports expiry after 15 s of continuous non-neutral input', async () => {
    const send = vi.fn(async (_request: { version: number }) => ({ ok: true }))
    const onExpired = vi.fn()
    const loop = new DrcRenewLoop(send, onExpired)
    const axes = { roll: 1, pitch: 0, throttle: 0, yaw: 0 }
    for (let now = 0; now < 15_000; now += 150) {
      expect(loop.tick('s', new Set(), axes, true, now)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
    }
    const sent = send.mock.calls.length
    expect(loop.tick('s', new Set(), axes, true, 15_000)).toBe(false)
    expect(onExpired).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(sent)
  })
})
