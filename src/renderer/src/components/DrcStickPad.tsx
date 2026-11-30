import type { PointerEvent as ReactPointerEvent } from 'react'
import type { PointerInput, PointerStick } from '../lib/drc-input'

export type StickSide = 'left' | 'right'

interface DrcStickPadProps {
  armed: boolean
  left: PointerStick
  right: PointerStick
  onPointer: (side: StickSide, input: PointerInput) => void
}

// 归一化到以圆心为原点、半径为 1 的坐标；只有取得 pointer capture 的指针才会被 reducePointer 接受。
const pointerInput = (event: ReactPointerEvent<HTMLDivElement>): PointerInput => {
  const rect = event.currentTarget.getBoundingClientRect()
  const radius = Math.max(1, rect.width / 2)
  if (event.type === 'pointerdown') {
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* 无法捕获时不接受该指针 */ }
  }
  return {
    type: event.type as PointerInput['type'],
    pointerId: event.pointerId,
    x: (event.clientX - rect.left - radius) / radius,
    y: (event.clientY - rect.top - radius) / radius,
    captured: event.currentTarget.hasPointerCapture?.(event.pointerId) ?? false,
  }
}

const Stick = ({ side, label, keys, stick, armed, onPointer }: {
  side: StickSide; label: string; keys: string; stick: PointerStick; armed: boolean; onPointer: DrcStickPadProps['onPointer']
}) => {
  const handle = (event: ReactPointerEvent<HTMLDivElement>) => { if (armed) onPointer(side, pointerInput(event)) }
  return (
    <div
      className={`drc-stick ${armed ? 'armed' : 'locked'}`}
      aria-label={label}
      aria-disabled={!armed}
      onPointerDown={handle}
      onPointerMove={handle}
      onPointerUp={handle}
      onPointerCancel={handle}
      onLostPointerCapture={handle}
    >
      <span className="drc-stick-knob" style={{ left: `${50 + stick.x * 50}%`, top: `${50 + stick.y * 50}%` }} />
      <small>{label}<br />{keys}</small>
    </div>
  )
}

export const DrcStickPad = ({ armed, left, right, onPointer }: DrcStickPadProps) => (
  <section className="drc-stick-pad" aria-label="杆量">
    <div className="drc-sticks">
      <Stick side="left" label="升降 / 偏航" keys="W S · A D" stick={left} armed={armed} onPointer={onPointer} />
      <Stick side="right" label="俯仰 / 横滚" keys="方向键" stick={right} armed={armed} onPointer={onPointer} />
    </div>
    <small>{armed ? '连续非中位最长 15 秒，到时自动归中，需重新解锁' : '解锁杆量后可用；未解锁时摇杆不响应'}</small>
  </section>
)
