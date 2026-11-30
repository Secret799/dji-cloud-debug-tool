import type { DrcInstrumentView } from '../lib/drc-panel'

// 只读仪表：显示 2-1c 主进程投影；超过 2 秒整块置灰并写「已过期」。
export const DrcInstruments = ({ view }: { view: DrcInstrumentView }) => (
  <section className={`drc-instruments ${view.status}`} aria-label="DRC 仪表">
    <header><h4>仪表</h4>{view.status === 'stale' && <small>已过期</small>}</header>
    {view.status === 'empty'
      ? <p>进入 DRC 后显示 OSD 与避障数据</p>
      : (
        <dl>
          {view.rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
        </dl>
      )}
  </section>
)
