import type { MqttMessageRecord, OperationResult, PublishRequest } from '../shared/contracts'

type Record_ = Pick<MqttMessageRecord, 'direction' | 'retain' | 'topic' | 'payload'>
export type ServiceOutcome = { result: number } | { error: 'timeout' | 'unsent' }

interface Pending {
  profileId: string
  gatewaySn: string
  epoch: number
  method: string
  bid: string
  settle: (outcome: ServiceOutcome) => void
}

export interface ServiceCallerDeps {
  publish: (request: PublishRequest) => Promise<OperationResult>
  runtime: (profileId: string) => { status: string; epoch: number } | undefined
  clock?: () => number
}

// 主进程内部的 services 调用：经常规链路 QoS 0 下发（断线不由 MQTT.js 补发），回执的 tid/bid/method、
// 连接 epoch 全部一致且非 retained 才算数；超时后迟到的回执丢弃，从不重试。
export class StrictServiceCaller {
  private readonly pending = new Map<string, Pending>()

  constructor(private readonly deps: ServiceCallerDeps) {}

  call(profileId: string, gatewaySn: string, epoch: number, method: string, data: unknown, timeoutMs: number): Promise<ServiceOutcome> {
    const tid = crypto.randomUUID()
    const bid = crypto.randomUUID()
    return new Promise(resolve => {
      const timer = setTimeout(() => finish({ error: 'timeout' }), timeoutMs)
      const finish = (outcome: ServiceOutcome) => {
        if (!this.pending.delete(tid)) return
        clearTimeout(timer)
        resolve(outcome)
      }
      this.pending.set(tid, { profileId, gatewaySn, epoch, method, bid, settle: finish })
      const payload = JSON.stringify({ tid, bid, timestamp: (this.deps.clock ?? Date.now)(), method, data })
      this.deps.publish({ profileId, topic: `thing/product/${gatewaySn}/services`, payload, qos: 0, retain: false })
        .then(sent => { if (!sent.ok) finish({ error: 'unsent' }) }, () => finish({ error: 'unsent' }))
    })
  }

  observe(profileId: string, record: Record_): boolean {
    if (record.direction !== 'in' || record.retain || !record.topic.endsWith('/services_reply')) return false
    let message: { tid?: unknown; bid?: unknown; method?: unknown; data?: { result?: unknown } | null }
    try { message = JSON.parse(record.payload) } catch { return false }
    const pending = typeof message?.tid === 'string' ? this.pending.get(message.tid) : undefined
    if (!pending || pending.profileId !== profileId || record.topic !== `thing/product/${pending.gatewaySn}/services_reply`
      || message.bid !== pending.bid || message.method !== pending.method) return false
    const runtime = this.deps.runtime(profileId)
    if (runtime?.status !== 'connected' || runtime.epoch !== pending.epoch) return false
    const result = message.data?.result
    pending.settle(Number.isSafeInteger(result) ? { result: result as number } : { result: -1 })
    return true
  }
}
