import type { FlyToTarget, FlyToTaskSnapshot, MapCoordinateSystem } from '../../../shared/contracts'

// 指点飞行渲染端纯逻辑：地图草稿、表单解析与任务状态文案。范围与前置条件以主进程判定为准。
export interface FlyToDraft { latitude: number; longitude: number }

export const FLYTO_DISABLED_REASON = '指点飞行默认关闭：仅开发版设置 DJI_STUDIO_ENABLE_DRC=1 后可用'
export const FLYTO_CLOSE_NOTICE = '关闭桌面端不会结束正在执行的指点飞行'
export const MAP_PICK_NOT_WGS84 = '底图为 GCJ-02/BD-09，点选位置不是 WGS84，不能用于指点飞行'

// 只有 WGS84 底图上的地球坐标才能成为草稿；GCJ/BD 底图上点到的位置带偏移，且不做反解。
export const mapPickDraft = (point: FlyToDraft | undefined, system: MapCoordinateSystem): { draft: FlyToDraft } | { error: string } => {
  if (system !== 'wgs84') return { error: MAP_PICK_NOT_WGS84 }
  if (!point || !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)
    || Math.abs(point.latitude) > 90 || Math.abs(point.longitude) > 180) return { error: '未点中地球表面' }
  return { draft: { latitude: Number(point.latitude.toFixed(6)), longitude: Number(point.longitude.toFixed(6)) } }
}

export interface FlyToForm { latitude: string; longitude: string; height: string; maxSpeed: string }
export const EMPTY_FLYTO_FORM: FlyToForm = { latitude: '', longitude: '', height: '', maxSpeed: '' }

// 草稿只填经纬度；椭球高必须手填，不从地图或地形推算。
export const formWithDraft = (form: FlyToForm, draft: FlyToDraft): FlyToForm =>
  ({ ...form, latitude: draft.latitude.toFixed(6), longitude: draft.longitude.toFixed(6) })

const parse = (value: string): number | undefined => {
  const text = value.trim()
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return undefined
  const number = Number(text)
  return Number.isFinite(number) ? number : undefined
}

export const parseFlyToForm = (form: FlyToForm): { target: FlyToTarget; maxSpeed: number } | { error: string } => {
  const latitude = parse(form.latitude)
  const longitude = parse(form.longitude)
  const height = parse(form.height)
  const maxSpeed = parse(form.maxSpeed)
  if (latitude === undefined || longitude === undefined) return { error: '请填写纬度与经度（WGS84）' }
  if (height === undefined) return { error: '请填写目标 WGS84 椭球高' }
  if (maxSpeed === undefined || !Number.isInteger(maxSpeed)) return { error: '最大速度须为整数 m/s' }
  return { target: { latitude, longitude, height }, maxSpeed }
}

export const FLYTO_TERMINAL: ReadonlySet<FlyToTaskSnapshot['status']> = new Set(['ok', 'failed', 'cancel', 'rejected'])

const LABELS: Record<FlyToTaskSnapshot['status'], [string, 'entering' | 'armed' | 'disarmed' | 'fault' | 'idle']> = {
  sending: ['下发中', 'entering'], accepted: ['已接受', 'disarmed'], progress: ['执行中', 'armed'], ok: ['已到达', 'idle'],
  failed: ['失败', 'fault'], cancel: ['已取消', 'idle'], rejected: ['被拒绝', 'fault'], unknown: ['状态未知', 'entering'],
}

export const flyToStatusView = (task: FlyToTaskSnapshot) => {
  const [label, tone] = LABELS[task.status]
  const notes: string[] = []
  if (task.status === 'unknown') notes.push('不会自动结束；飞行器离开指令飞行状态后可解除跟踪')
  if (task.stopPending && !FLYTO_TERMINAL.has(task.status)) notes.push('结束指令已下发，等待回执')
  else if (task.stopRequested && !FLYTO_TERMINAL.has(task.status)) notes.push('已请求结束，等待进度确认')
  return {
    label, tone, notes,
    terminal: FLYTO_TERMINAL.has(task.status),
    canAmend: task.status === 'progress',
    canRelease: FLYTO_TERMINAL.has(task.status) || task.status === 'unknown',
  }
}

// 一键结束按钮始终显示，不可用时返回原因；设备、epoch 与机况仍由主进程在点击后复查。
export const flyToStopBlocker = (task: FlyToTaskSnapshot): string | undefined => {
  if (FLYTO_TERMINAL.has(task.status)) return '该指点飞行任务已结束'
  if (task.status === 'sending') return '等待 fly_to_point 回执后才能结束'
  if (task.stopPending) return '结束指令正在等待回执，不会重复下发'
  return undefined
}

export const formatTarget = (target: FlyToTarget): string =>
  `${target.latitude.toFixed(6)}, ${target.longitude.toFixed(6)} · 椭球高 ${target.height.toFixed(1)} m`
