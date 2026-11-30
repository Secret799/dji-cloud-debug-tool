export const EMERGENCY_STOP_PANEL_NOTICE = '急停将在实时飞控面板提供'

export const genericServiceRestriction = (method: string): string | undefined => {
  if (method === 'drone_emergency_stop') return EMERGENCY_STOP_PANEL_NOTICE
  if (method === 'drc_mode_enter') return '不能通过通用发布进入 DRC'
  return undefined
}

export const mqttJsonMethod = (payload: string): string => {
  try {
    const envelope: unknown = JSON.parse(payload)
    if (envelope && typeof envelope === 'object' && 'method' in envelope && typeof envelope.method === 'string') {
      return envelope.method.trim()
    }
  } catch {
    return ''
  }
  return ''
}
