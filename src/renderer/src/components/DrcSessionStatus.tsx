import type { DrcSnapshot } from '../../../shared/contracts'
import { drcStatusView } from '../lib/drc-panel'

interface DrcSessionStatusProps {
  state: DrcSnapshot
  mine: boolean
  onRelease?: () => void
  releaseError?: string
}

// 会话状态条与置顶提示：状态胶囊与文案成对出现，不只靠颜色区分。
export const DrcSessionStatus = ({ state, mine, onRelease, releaseError }: DrcSessionStatusProps) => {
  const view = drcStatusView(mine ? state : { phase: 'idle', armed: false })
  return (
    <header className="drc-session-status">
      <div className="drc-status-bar" role="status">
        <span className={`drc-status-chip ${view.tone}`}>{view.label}</span>
        <span>{view.detail}</span>
        {mine && state.reason && <small>{state.reason}</small>}
        {mine && state.phase === 'fault' && onRelease && (
          <span className="drc-release">
            <button type="button" className="button compact" onClick={onRelease}>解除隔离</button>
            <small>机场上报 drc_state=0（未连接）后可解除</small>
          </span>
        )}
      </div>
      {mine && state.alert && <div className="drc-alert" role="alert">{state.alert}</div>}
      {releaseError && <div className="drc-notice">{releaseError}</div>}
    </header>
  )
}
