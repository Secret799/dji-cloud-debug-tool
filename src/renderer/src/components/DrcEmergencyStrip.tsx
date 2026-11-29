import { DRC_LANDING_NOTICE } from '../lib/drc-panel'

interface DrcEmergencyStripProps {
  blocker?: string
  note?: string
  onStop: () => void
  onLanding: () => void
}

// 独立应急区：不弹确认、不设快捷键、不抢默认焦点；紧急降落发出后急停仍可点（用于取消降落）。
export const DrcEmergencyStrip = ({ blocker, note, onStop, onLanding }: DrcEmergencyStripProps) => (
  <aside className="drc-emergency-strip" aria-label="应急处置">
    <strong>应急</strong>
    <button type="button" className="drc-emergency-stop" disabled={Boolean(blocker)} onClick={onStop}>急停</button>
    <button type="button" className="drc-emergency-landing" disabled={Boolean(blocker)} onClick={onLanding}>紧急降落</button>
    <small>{DRC_LANDING_NOTICE}</small>
    {blocker && <small className="drc-emergency-blocker">{blocker}</small>}
    {note && <small>{note}</small>}
  </aside>
)
