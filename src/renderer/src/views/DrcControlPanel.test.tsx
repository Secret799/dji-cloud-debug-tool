import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { DrcSnapshot } from '../../../shared/contracts'
import { DrcEmergencyStrip } from '../components/DrcEmergencyStrip'
import { DrcSessionStatus } from '../components/DrcSessionStatus'
import { DRC_DISABLED_REASON, DRC_EXIT_NOTICE, DRC_LANDING_NOTICE } from '../lib/drc-panel'
import { DrcControlPanel, type DrcPendingConfirm } from './DrcControlPanel'

const idle: DrcSnapshot = { phase: 'idle', armed: false }
const mine = (patch: Partial<DrcSnapshot> = {}): DrcSnapshot =>
  ({ phase: 'entered', armed: false, sessionId: 's1', profileId: 'p', gatewaySn: 'DOCK-1', ...patch })
const confirm: DrcPendingConfirm = {
  confirmId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', expiresAt: Date.now() + 30_000,
  summary: {
    gatewaySn: 'DOCK-1', profileName: '台架连接', brokerName: '台架 Broker', brokerAddress: 'broker.example:8883',
    enableTls: true, osdFrequency: 10, hsiFrequency: 2, notice: '将先获取飞行控制权，成功后才进入 DRC；退出 DRC 不会自动返航或降落',
  },
}
const render = (state: DrcSnapshot, patch: Partial<Parameters<typeof DrcControlPanel>[0]> = {}) => renderToStaticMarkup(
  <DrcControlPanel profileId="p" gatewaySn="DOCK-1" brokers={[{ id: 'p', name: '台架连接' }]} state={state} linkEnabled {...patch} />,
)
const emergencyBlock = (markup: string) => markup.slice(markup.indexOf('<aside class="drc-emergency-strip"'))

describe('DRC control panel', () => {
  it('shows the enter confirmation inline, without a modal, and keeps the emergency strip as a separate column', () => {
    const markup = render(idle, { initialConfirm: confirm })
    expect(markup).toContain('确认进入 DRC')
    for (const text of ['DOCK-1', '台架连接', '台架 Broker', 'broker.example:8883', 'TLS 是', 'OSD 10 Hz · HSI 2 Hz', '将先获取飞行控制权']) {
      expect(markup).toContain(text)
    }
    expect(markup).not.toMatch(/role="dialog"|modal|backdrop|overlay/)
    const main = markup.indexOf('<div class="drc-main">')
    const strip = markup.indexOf('<aside class="drc-emergency-strip"')
    expect(main).toBeGreaterThan(-1)
    expect(strip).toBeGreaterThan(markup.indexOf('</section>', markup.indexOf('class="drc-confirm"')))
    expect(emergencyBlock(markup)).toContain('急停')
  })

  it('renders both emergency buttons with the landing notice, no shortcut and no autofocus', () => {
    const markup = renderToStaticMarkup(<DrcEmergencyStrip onStop={() => undefined} onLanding={() => undefined} />)
    expect(markup).toContain('>急停</button>')
    expect(markup).toContain('>紧急降落</button>')
    expect(markup).toContain(DRC_LANDING_NOTICE)
    expect(markup).not.toMatch(/accesskey|autofocus|aria-keyshortcuts/i)
    expect(markup).not.toContain('disabled')
  })

  it('keeps emergency buttons visible with a reason when they cannot be used', () => {
    const markup = emergencyBlock(render(idle))
    expect(markup).toContain('>急停</button>')
    expect(markup).toContain('未进入 DRC')
    expect(markup.match(/disabled=""/g)).toHaveLength(2)
    expect(emergencyBlock(render(mine({ armed: true })))).not.toContain('disabled')
  })

  it('disables every control and shows why when the real link switch is off', () => {
    const markup = render(idle, { linkEnabled: false })
    expect(markup).toContain(DRC_DISABLED_REASON)
    expect(markup).toMatch(/<button type="submit" class="button primary" disabled="">准备进入<\/button>/)
    expect(markup).toMatch(/<select disabled="">/)
  })

  it('shows the exit warning next to the exit button and after leaving DRC', () => {
    const entered = render(mine())
    expect(entered).toContain('>退出 DRC</button>')
    expect(entered).toContain(DRC_EXIT_NOTICE)
    expect(render({ phase: 'idle', armed: false, reason: '主动退出' })).toContain(`已退出 DRC：${DRC_EXIT_NOTICE}`)
  })

  it('pins alerts, shows the stop reason and blocks unlock while an alert is active', () => {
    const markup = render(mine({ alert: '控制权已被现场遥控器接管', reason: '控制权已被现场遥控器接管' }))
    expect(markup).toContain('role="alert">控制权已被现场遥控器接管</div>')
    expect(markup).toMatch(/class="button primary" disabled="">解锁杆量/)
    expect(markup).toContain('控制权已被现场遥控器接管，请由现场处置')
  })

  it('shows the gate denial reported by main after renew stops the sticks', () => {
    const markup = renderToStaticMarkup(<DrcSessionStatus state={mine({ reason: '真机杆量未签核' })} mine />)
    expect(markup).toContain('已进入未解锁')
    expect(markup).toContain('<small>真机杆量未签核</small>')
  })

  it('offers isolation release only in fault, with its condition spelled out', () => {
    expect(render(mine({ phase: 'fault' }))).toContain('机场上报 drc_state=0（未连接）后可解除')
    expect(render(mine())).not.toContain('解除隔离')
  })

  it('is read-only when another dock holds the session', () => {
    const markup = render(mine({ gatewaySn: 'DOCK-9' }))
    expect(markup).toContain('机场 <code>DOCK-9</code> 正在 DRC 会话中，本页只读')
    expect(markup).not.toContain('准备进入')
    expect(markup).not.toContain('>解锁杆量</button>')
    expect(markup).not.toContain('>退出 DRC</button>')
  })

  it('locks the stick pad until armed', () => {
    expect(render(mine())).toContain('解锁杆量后可用；未解锁时摇杆不响应')
    expect(render(mine({ armed: true }))).toContain('连续非中位最长 15 秒，到时自动归中，需重新解锁')
  })
})
