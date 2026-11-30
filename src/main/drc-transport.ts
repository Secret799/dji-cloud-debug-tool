import { readFile } from 'node:fs/promises'
import mqtt, { type IClientOptions, type MqttClient } from 'mqtt'
import type { ConnectionProfile } from '../shared/contracts'
import { MAX_DRC_UP_BYTES, parseDrcUplink } from './drc-telemetry'

const READY_TIMEOUT_MS = 5_000

export interface DrcTransportOptions {
  url: string
  clientOptions: IClientOptions
  gatewaySn: string
  onMessage: (payload: Buffer, parsed: unknown) => void
  onLost: () => void
  connect?: (url: string, options: IClientOptions) => MqttClient
  readyTimeoutMs?: number
}

type Backlog = { _storeProcessing?: boolean; _storeProcessingQueue?: unknown[]; queue?: unknown[] }

// DRC 专用链路：独立 client_id、clean session、不自动重连、QoS 0 且不排离线队列。
// 只订阅当前机场的 drc/up；收到 SUBACK 前不可写；底层流积压时拒绝写入，不排队、不补发。
export class DrcTransport {
  private readonly client: MqttClient
  private readonly topicUp: string
  private readonly topicDown: string
  private subscribed = false
  private closed = false
  private readonly ready: Promise<void>

  constructor(private readonly options: DrcTransportOptions) {
    this.topicUp = `thing/product/${options.gatewaySn}/drc/up`
    this.topicDown = `thing/product/${options.gatewaySn}/drc/down`
    this.client = (options.connect ?? mqtt.connect)(options.url, {
      ...options.clientOptions, clean: true, reconnectPeriod: 0, resubscribe: false, queueQoSZero: false,
    })
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(), options.readyTimeoutMs ?? READY_TIMEOUT_MS)
      const fail = () => { clearTimeout(timer); reject(new Error('DRC 专用链路未就绪')) }
      const lost = () => {
        if (!this.subscribed) fail()
        else this.lose()
      }
      this.client.on('offline', lost)
      this.client.on('close', lost)
      this.client.on('error', lost)
      this.client.once('connect', () => {
        if (this.closed) return
        this.client.subscribe(this.topicUp, { qos: 0 }, (error, grants) => {
          if (this.closed) return
          if (error || !grants?.length || grants.some(grant => grant.qos >= 0x80 || grant.topic !== this.topicUp)) return fail()
          clearTimeout(timer)
          this.subscribed = true
          resolve()
        })
      })
    })
    this.ready.catch(() => this.close())
    this.client.on('message', (topic, payload, packet) => {
      if (this.closed || !this.subscribed || topic !== this.topicUp || packet.retain || payload.byteLength > MAX_DRC_UP_BYTES) return
      this.options.onMessage(payload, parseDrcUplink(payload.toString('utf8')))
    })
  }

  whenReady(): Promise<void> { return this.ready }

  write(payload: string): boolean {
    if (this.closed || !this.subscribed || !this.client.connected || this.backlogged()) return false
    try {
      this.client.publish(this.topicDown, payload, { qos: 0, retain: false })
      return true
    } catch {
      return false
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.subscribed = false
    try { this.client.end(true) } catch {
      try { this.client.stream?.destroy() } catch { /* 已无可释放的连接 */ }
    }
  }

  private backlogged(): boolean {
    const stream = this.client.stream as { writableNeedDrain?: boolean; writableLength?: number } | undefined
    const internal = this.client as unknown as Backlog
    return Boolean(stream?.writableNeedDrain || (stream?.writableLength ?? 0) > 0 || internal._storeProcessing
      || internal._storeProcessingQueue?.length || internal.queue?.length)
  }

  private lose(): void {
    if (this.closed) return
    this.close()
    this.options.onLost()
  }
}

export const drcTransportUrl = (profile: Pick<ConnectionProfile, 'protocol'>, address: string): string => {
  if (profile.protocol !== 'mqtt' && profile.protocol !== 'mqtts') throw new Error('只支持 TCP 或 TLS 的 MQTT')
  return `${profile.protocol}://${address}`
}

export const drcClientOptions = async (profile: ConnectionProfile, password: string, clientId: string): Promise<IClientOptions> => ({
  clientId,
  username: profile.username || undefined,
  password: password || undefined,
  protocolVersion: profile.mqttVersion === '5.0' ? 5 : 4,
  keepalive: Math.min(Math.max(profile.keepalive, 5), 30),
  connectTimeout: READY_TIMEOUT_MS,
  rejectUnauthorized: profile.rejectUnauthorized,
  ...(profile.caPath ? { ca: await readFile(profile.caPath) } : {}),
  ...(profile.certPath ? { cert: await readFile(profile.certPath) } : {}),
  ...(profile.keyPath ? { key: await readFile(profile.keyPath) } : {}),
})
