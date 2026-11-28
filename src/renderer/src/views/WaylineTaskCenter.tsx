import { useMemo, useState } from 'react'
import type { ConnectionProfile, ConnectionStatus, MqttMessageRecord, ObjectStorageProfile } from '../../../shared/contracts'
import { buildFlightTaskPreparePayload, createWaylineTaskDraft, waylineTaskIssues, waylineOptions, type WaylineTaskDraft } from '../lib/wayline-task'
import { gatewayEventPayloads, parseDeviceExitHomingNotify, parseReturnHomeInfo, parseWaylineProgress } from '../lib/wayline-progress'
import { buildWaylineControlPayload } from '../lib/wayline-progress'

interface WaylineTaskCenterProps {
  profile: ConnectionProfile
  dock3?: boolean
  gatewaySn: string
  status: ConnectionStatus
  busy: boolean
  objectStorageProfiles: ObjectStorageProfile[]
  activeObjectStorageId: string
  onSelectObjectStorage: (profileId: string) => void
  onOpenOssManager: () => void
  onService?: (gatewaySn: string, method: string, data: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>
  onNotify?: (text: string, tone?: 'info' | 'success' | 'error') => void
  records: MqttMessageRecord[]
}

export function WaylineTaskCenter({ dock3 = false, gatewaySn, status, busy, objectStorageProfiles, activeObjectStorageId, onSelectObjectStorage, onOpenOssManager, onService, onNotify, records }: WaylineTaskCenterProps) {
  const [draft, setDraft] = useState<WaylineTaskDraft>(createWaylineTaskDraft)
  const [submitting, setSubmitting] = useState(false)
  const [selection, setSelection] = useState<{ token: string; fileName: string; fileSize: number }>()
  const [uploading, setUploading] = useState(false)
  const [objectKey, setObjectKey] = useState('waylines/mission.kmz')
  const [confirming, setConfirming] = useState<'prepare' | 'execute' | null>(null)
  const [conditionError, setConditionError] = useState('')
  const [conditionText, setConditionText] = useState({ readyConditions: '', executableConditions: '' })
  const events = useMemo(() => gatewayEventPayloads(records, gatewaySn), [records, gatewaySn])
  const latestProgress = events.map(parseWaylineProgress).find(item => item && item.flightId === draft.flightId.trim())
  const returnHome = events.map(parseReturnHomeInfo).find(Boolean)
  const exitHoming = events.map(parseDeviceExitHomingNotify).find(Boolean)
  const update = <K extends keyof WaylineTaskDraft>(key: K, value: WaylineTaskDraft[K]): void => setDraft((current) => ({ ...current, [key]: value }))
  const prepare = async (): Promise<void> => {
    if (conditionError) return onNotify?.(conditionError, 'error')
    const issues = waylineTaskIssues(draft)
    if (issues.length) return onNotify?.(issues[0], 'error')
    if (!onService) return onNotify?.('当前连接未提供航线下发通道', 'error')
    setConfirming('prepare')
  }
  const confirmPrepare = async (): Promise<void> => {
    setConfirming(null)
    if (!onService) return
    setSubmitting(true)
    try {
      const result = await onService(gatewaySn, 'flighttask_prepare', buildFlightTaskPreparePayload(draft, Date.now(), dock3))
      onNotify?.(result.ok ? '航线任务已下发，等待 flighttask_ready' : result.error ?? '航线任务下发失败', result.ok ? 'success' : 'error')
    } catch (error) {
      onNotify?.(error instanceof Error ? error.message : '航线准备失败', 'error')
    } finally {
      setSubmitting(false)
    }
  }
  const pickAndUpload = async (): Promise<void> => {
    const storage = objectStorageProfiles.find((profile) => profile.id === activeObjectStorageId)
    if (!storage) return onNotify?.('请先选择对象存储', 'error')
    const picked = await window.djiApi.firmware.pickPackage()
    if (picked.canceled || !picked.package) return
    setSelection(picked.package)
    setObjectKey(`waylines/${picked.package.fileName}`)
    setUploading(true)
    try {
      const result = await window.djiApi.firmware.uploadPackage({ selectionToken: picked.package.token, objectStorageProfileId: storage.id, objectKey: `waylines/${picked.package.fileName}` })
      if (!result.ok || !result.artifact) throw new Error(result.error ?? '航线文件上传失败')
      setDraft((current) => ({ ...current, fileUrl: result.artifact?.fileUrl ?? '', fingerprint: result.artifact?.md5 ?? '' }))
      onNotify?.('KMZ 已上传，已填入 URL 与 fingerprint', 'success')
    } catch (error) {
      onNotify?.(error instanceof Error ? error.message : '航线文件上传失败', 'error')
    } finally {
      setUploading(false)
    }
  }
  const control = async (method: 'flighttask_execute' | 'flighttask_undo' | 'flighttask_pause' | 'flighttask_recovery'): Promise<void> => {
    if (!onService) return
    if (method === 'flighttask_execute') {
      setConfirming('execute')
      return
    }
    await sendControl(method)
  }
  const sendControl = async (method: Parameters<typeof buildWaylineControlPayload>[0]): Promise<void> => {
    if (!onService) return
    try {
      const result = await onService(gatewaySn, method, buildWaylineControlPayload(method, draft.flightId))
      onNotify?.(result.ok ? '控制指令已下发' : result.error ?? '下发失败', result.ok ? 'success' : 'error')
    } catch (error) { onNotify?.(error instanceof Error ? error.message : '下发失败', 'error') }
  }
  const confirmExecute = async (): Promise<void> => {
    setConfirming(null)
    await sendControl('flighttask_execute')
  }
  const commitConditions = (): void => {
    try {
      const parse = (value: string): Record<string, unknown> => {
        const parsed = JSON.parse(value.trim() || '{}') as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('条件须为 JSON 对象')
        return parsed as Record<string, unknown>
      }
      const readyConditions = draft.taskType === 2 ? parse(conditionText.readyConditions) : {}
      const executableConditions = parse(conditionText.executableConditions)
      setDraft(current => ({ ...current, readyConditions, executableConditions }))
      setConditionError('')
    } catch { setConditionError('条件 JSON 无效，请修改后再下发') }
  }
  const select = (key: keyof typeof waylineOptions, label: string, fixed = false) => (
    <label>{label}<select aria-label={label} value={draft[key]} disabled={fixed} onChange={event => update(key, Number(event.target.value))}>
      {waylineOptions[key].map((text, value) => <option key={value} value={value}>{text}</option>)}
    </select></label>
  )
  return <section className="firmware-center">
    <header className="firmware-panel-header"><div><strong>航线任务</strong><small>flighttask_prepare / KMZ</small></div></header>
    <div className="settings-group">
      <div className="settings-control-row"><div><strong>对象存储</strong><span>{objectStorageProfiles.find((profile) => profile.id === activeObjectStorageId)?.name ?? '未选择对象存储'}{selection ? ` · ${selection.fileName} · ${selection.fileSize} B` : ''}</span></div>{objectStorageProfiles.length ? <select value={activeObjectStorageId} onChange={(event) => onSelectObjectStorage(event.target.value)}>{objectStorageProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select> : <button className="button secondary compact" onClick={onOpenOssManager}>去配置</button>}</div>
      <div className="settings-control-row"><div><strong>KMZ 上传</strong><span>{objectKey}</span></div><button className="button secondary compact" disabled={uploading} onClick={() => void pickAndUpload()}>{uploading ? '上传中' : '选择并上传'}</button></div>
      <label className="settings-control-row"><div><strong>flight_id</strong><span>航线任务唯一标识</span></div><input value={draft.flightId} onChange={(event) => update('flightId', event.target.value)} /></label>
      <label className="settings-control-row"><div><strong>file.url</strong><span>对象存储临时 URL</span></div><input value={draft.fileUrl} onChange={(event) => update('fileUrl', event.target.value)} /></label>
      <label className="settings-control-row"><div><strong>fingerprint</strong><span>KMZ 指纹</span></div><input value={draft.fingerprint} onChange={(event) => update('fingerprint', event.target.value)} /></label>
      <div className="settings-control-row">{select('taskType', '任务类型')}{select('waylinePrecisionType', '航线精度')}
        {draft.taskType === 1 && <label>执行时间<input type="datetime-local" onChange={event => update('executeTime', new Date(event.target.value).getTime())} /></label>}
      </div>
      <div className="settings-control-row"><label>返航高度（米）<input type="number" value={draft.rthAltitude} onChange={event => update('rthAltitude', Number(event.target.value))} /></label>
        {select('rthMode', '返航模式（机场仅支持设定高度）', true)}{select('outOfControlAction', '失控动作（当前固定返航）', true)}
        {select('exitWaylineWhenRcLost', '遥控器失联')}
      </div>
      <div className="settings-control-row">{(['readyConditions', 'executableConditions'] as const).filter(key => key !== 'readyConditions' || draft.taskType === 2).map(key =>
        <label key={key}>{key === 'readyConditions' ? '就绪条件：battery_capacity、begin_time、end_time' : '执行条件（可选）：storage_capacity'}
          <textarea value={conditionText[key]} onChange={event => setConditionText({ ...conditionText, [key]: event.target.value })} onBlur={commitConditions} />
        </label>)}{conditionError && <strong role="alert">{conditionError}</strong>}
      </div>
      <div className="settings-control-row"><label><input type="checkbox" checked={draft.simulateMission.isEnable} onChange={event => update('simulateMission', { ...draft.simulateMission, isEnable: event.target.checked })} />仿真</label>
        <label><input type="checkbox" checked={draft.flightSafetyAdvanceCheck === 1} onChange={event => update('flightSafetyAdvanceCheck', event.target.checked ? 1 : 0)} />提前安全检查</label>
      </div>
      {draft.simulateMission.isEnable && <div className="settings-control-row"><strong role="alert">模拟飞行前务必取下桨叶</strong>
        {(['latitude', 'longitude', 'altitude'] as const).filter(key => key !== 'altitude' || dock3).map(key => <label key={key}>{{ latitude: '纬度', longitude: '经度', altitude: '仿真高度（米，可选）' }[key]}
          <input type="number" step="any" value={draft.simulateMission[key] ?? ''} onChange={event => update('simulateMission', { ...draft.simulateMission, [key]: event.target.value === '' ? undefined : event.target.valueAsNumber })} />
        </label>)}
      </div>}
      <div className="settings-control-row"><div><strong>任务进度</strong><span>{latestProgress?.status ?? '等待 flighttask_progress'}{returnHome?.homeDockSn ? ` · 返航机场 ${returnHome.homeDockSn}` : ''}{exitHoming && ` · ${exitHoming.sn ?? ''} ${exitHoming.action === 0 ? '退出' : exitHoming.action === 1 ? '进入' : '未核实'}返航退出状态，原因 ${exitHoming.reason ?? '--'}`}{latestProgress?.currentStep && ` · ${latestProgress.currentStep}`}{latestProgress?.waylineMissionState && ` · ${latestProgress.waylineMissionState}`}</span></div><span>{latestProgress?.percent !== undefined ? `${latestProgress.percent}%` : latestProgress?.currentWaypointIndex !== undefined ? `航点 ${latestProgress.currentWaypointIndex}` : '--'}</span></div>
      <div className="footer-actions"><button className="button primary compact" disabled={status !== 'connected' || busy || submitting} onClick={() => void prepare()}>{submitting ? '下发中' : '准备航线任务'}</button></div>
      <div className="footer-actions"><button className="button secondary compact" disabled={busy || !draft.flightId.trim() || status !== 'connected'} onClick={() => void control('flighttask_execute')}>执行</button><button className="button secondary compact" disabled={busy || status !== 'connected'} onClick={() => void control('flighttask_pause')}>暂停</button><button className="button secondary compact" disabled={busy || status !== 'connected'} onClick={() => void control('flighttask_recovery')}>恢复</button><button className="button secondary compact" disabled={busy || !draft.flightId.trim() || status !== 'connected'} onClick={() => void control('flighttask_undo')}>取消任务</button></div>
    </div>
    {confirming && <div className="toast" role="alert"><span>确认{confirming === 'prepare' ? '准备航线任务' : '执行航线任务'}？返航高度 {draft.rthAltitude} m，返航模式 {waylineOptions.rthMode[draft.rthMode]}，失控动作 {waylineOptions.outOfControlAction[draft.outOfControlAction]}，{draft.simulateMission.isEnable ? '仿真任务' : '真实任务'}</span><button className="button primary compact" onClick={() => void (confirming === 'prepare' ? confirmPrepare() : confirmExecute())}>确认</button><button className="button secondary compact" onClick={() => setConfirming(null)}>取消</button></div>}
  </section>
}
