import type { ConnectionProfile } from '../shared/contracts'
import type { DrcSession } from './drc-session'

// 机场与工具各派生一个 client_id，二者互不相同，也不与任何已保存配置的 clientId 相同。
export const simulationBroker = (
  profile: Pick<ConnectionProfile, 'protocol' | 'host' | 'port'>,
  existingIds: readonly string[],
  prefixes: readonly [string, string] = ['sim-dock', 'sim-tool'],
) => {
  if (profile.protocol !== 'mqtt' && profile.protocol !== 'mqtts') throw new Error('只支持 TCP 或 TLS 的 MQTT')
  const host = profile.host.trim()
  const parsed = new URL(`https://${host}`)
  if (/[\s/@?#\\]/.test(host) || !parsed.hostname || parsed.port || parsed.username || parsed.password
    || host.replace(/^\[[^\]]+\]$/, '').includes(':')) throw new Error('DRC Broker 地址格式无效')
  const occupied = new Set(existingIds)
  const allocate = (prefix: string) => {
    let id: string
    do { id = `${prefix}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}` } while (occupied.has(id))
    occupied.add(id)
    return id
  }
  return {
    address: `${parsed.hostname}:${profile.port}`,
    enableTls: profile.protocol === 'mqtts',
    dockClientId: allocate(prefixes[0]),
    toolClientId: allocate(prefixes[1]),
  }
}

export const beginSimulation = (session: DrcSession, target: Parameters<DrcSession['begin']>[0]): string | undefined => {
  let sessionId: string | undefined
  sessionId = session.begin(target, {
    write: (frame) => {
      queueMicrotask(() => {
        if (sessionId) session.reply(sessionId, target.epoch, frame.kind, frame.seq)
      })
      return true
    },
    exit: async () => true,
    close: () => undefined,
  })
  if (sessionId) session.acceptEnter(sessionId, target.epoch)
  return sessionId
}
