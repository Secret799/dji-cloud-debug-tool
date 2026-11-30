import { isDrcKeyCode, type DrcKeyCode } from '../shared/drc-keys'

// 主进程按键快照，来自 webContents 的 before-input-event：真实 keyDown 加入，isAutoRepeat 视为仍按住，keyUp 立即移出。
export class DrcKeyTracker {
  private readonly pressed = new Set<DrcKeyCode>()

  observe(input: { type: string; code: string }): void {
    if (!isDrcKeyCode(input.code)) return
    if (input.type === 'keyDown') this.pressed.add(input.code)
    else if (input.type === 'keyUp') this.pressed.delete(input.code)
  }

  clear(): void {
    this.pressed.clear()
  }

  matches(codes: readonly string[]): boolean {
    return codes.length === this.pressed.size && codes.every(code => this.pressed.has(code as DrcKeyCode))
  }
}
