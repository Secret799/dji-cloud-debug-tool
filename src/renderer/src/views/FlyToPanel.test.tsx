import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { FlyToSnapshot } from '../../../shared/contracts'
import { FLYTO_CLOSE_NOTICE, FLYTO_DISABLED_REASON } from '../lib/fly-to'
import { FlyToPanel, type FlyToPendingConfirm } from './FlyToPanel'

const confirm = (kind: 'start' | 'update' = 'start'): FlyToPendingConfirm => ({
  confirmId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', expiresAt: Date.now() + 30_000,
  summary: {
    kind, gatewaySn: 'DOCK-1', profileName: '台架', aircraftSn: 'AIR-1', maxSpeed: 5,
    target: { latitude: 22.501123, longitude: 113.9, height: 100 },
    previousTarget: kind === 'update' ? { latitude: 22.5, longitude: 113.9, height: 90 } : undefined,
    aircraftPosition: '22.500000, 113.900000 · 椭球高 80.0 m', distanceFromDock: '125 m（区域边界 300 m）', commanderFlightHeight: '80.0 m（相对起飞点）',
    notices: ['将先获取飞行控制权，成功后才下发指点飞行', '飞行器相对起飞点低于 20 m 时会先上升到 20 m'],
  },
})
const task = (patch = {}): FlyToSnapshot => ({
  task: { id: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff', profileId: 'p', gatewaySn: 'DOCK-1', status: 'progress', target: { latitude: 22.5, longitude: 113.9, height: 100 }, maxSpeed: 5, ...patch },
})
const render = (props: Partial<Parameters<typeof FlyToPanel>[0]> = {}) =>
  renderToStaticMarkup(<FlyToPanel profileId="p" gatewaySn="DOCK-1" snapshot={{}} enabled {...props} />)

describe('FlyTo panel', () => {
  it('echoes the ellipsoid height, the 20 m rule and the commander height inline, without a modal', () => {
    const markup = render({ initialConfirm: confirm() })
    for (const text of ['确认指点飞行', '22.501123, 113.900000 · 椭球高 100.0 m', '飞行器相对起飞点低于 20 m 时会先上升到 20 m',
      '<dt>指点飞行高度</dt><dd>80.0 m（相对起飞点）</dd>', '125 m（区域边界 300 m）', '>确认下发</button>']) expect(markup).toContain(text)
    expect(markup).not.toMatch(/role="dialog"|modal|backdrop|overlay/)
  })

  it('shows the before and after points for an update confirmation', () => {
    expect(render({ initialConfirm: confirm('update') })).toMatch(/<dt>更新前<\/dt><dd>22\.500000, 113\.900000 · 椭球高 90\.0 m<\/dd><dt>更新后<\/dt>/)
  })

  it('renders a separate one-click stop without confirmation, shortcut or autofocus, and keeps it visible with a reason', () => {
    const markup = render({ snapshot: task() })
    const stop = markup.slice(markup.indexOf('<div class="flyto-stop">'), markup.indexOf('<section class="flyto-task"'))
    expect(stop).toContain('<button type="button" class="drc-emergency-landing">结束指点飞行</button>')
    expect(stop).toContain('点击一次即下发 fly_to_point_stop，不自动重发')
    expect(stop).not.toMatch(/accesskey|autofocus|aria-keyshortcuts/i)
    expect(markup).not.toContain('确认结束')
    const pending = render({ snapshot: task({ stopPending: true }) })
    expect(pending).toMatch(/disabled="">结束指点飞行<\/button><small>结束指令正在等待回执，不会重复下发<\/small>/)
    expect(render({ snapshot: task({ status: 'ok' }) })).toMatch(/disabled="">结束指点飞行<\/button><small>该指点飞行任务已结束<\/small>/)
  })

  it('warns that closing the desktop app does not end an active task', () => {
    expect(render({ snapshot: task() })).toContain(FLYTO_CLOSE_NOTICE)
    expect(render({ snapshot: task({ status: 'ok' }) })).not.toContain(FLYTO_CLOSE_NOTICE)
    expect(render()).not.toContain(FLYTO_CLOSE_NOTICE)
  })

  it('shows a map draft as a draft only and never submits it by itself', () => {
    const markup = render({ draft: { latitude: 22.5, longitude: 113.9 }, onDiscardDraft: () => undefined })
    expect(markup).toContain('地图草稿：<code>22.500000, 113.900000</code>（WGS84，只是草稿，不会自动提交）')
    expect(markup).toContain('>填入经纬度</button>')
    expect(markup).not.toContain('确认指点飞行')
    expect(markup).toMatch(/<input inputMode="decimal" value=""\/>/)
  })

  it('disables everything and states why when the switch is off', () => {
    const markup = render({ enabled: false })
    expect(markup).toContain(FLYTO_DISABLED_REASON)
    expect(markup).toMatch(/class="button primary" disabled="">准备指点飞行/)
  })

  it('refuses a second task while its own task is active and offers update and stop only for it', () => {
    const markup = render({ snapshot: task() })
    expect(markup).toContain('本工具已有指点飞行任务未结束')
    expect(markup).toMatch(/class="button primary" disabled="">准备指点飞行/)
    expect(markup).toContain('>更新目标点</button>')
    expect(markup).toContain('>结束指点飞行</button>')
    expect(markup).not.toContain('解除跟踪')
  })

  it('marks an unknown task without ending it and offers release', () => {
    const markup = render({ snapshot: task({ status: 'unknown', reason: '超过 10 秒未收到进度事件，状态未知' }) })
    expect(markup).toContain('状态未知')
    expect(markup).toContain('不会自动结束；飞行器离开指令飞行状态后可解除跟踪')
    expect(markup).toContain('>解除跟踪</button>')
    expect(markup).not.toContain('>更新目标点</button>')
  })

  it('does not act on another dock task', () => {
    const markup = render({ snapshot: task({ gatewaySn: 'DOCK-9' }) })
    expect(markup).toContain('机场 <code>DOCK-9</code> 有本工具的指点飞行任务未结束，本页不能发起')
    expect(markup).not.toContain('结束指点飞行')
  })
})
