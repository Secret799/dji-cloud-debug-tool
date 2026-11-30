import { describe, expect, it, vi } from 'vitest'
import type { DjiDevice } from '../shared/contracts'
import { AircraftStateTracker } from './drc-aircraft-state'

const dock: DjiDevice = { id: 'd', sn: 'DOCK-1', name: 'Dock', type: 'dock', enabled: true, dockModel: 'dock2' }
const setup = (devices: DjiDevice[] = [dock]) => {
  let now = 100
  const onControlSource = vi.fn()
  const tracker = new AircraftStateTracker(id => id === 'p' ? { devices } : undefined, () => now, onControlSource)
  const send = (topic: string, body: object, retain = false, epoch = 1) =>
    tracker.observe('p', epoch, { direction: 'in', retain, topic, payload: JSON.stringify(body) })
  const topo = (subDevices: object[]) => send('sys/product/DOCK-1/status', { method: 'update_topo', data: { sub_devices: subDevices } })
  return { tracker, send, topo, onControlSource, tick: (ms: number) => { now += ms } }
}

describe('aircraft state tracker', () => {
  it('extracts gate fields from topology, OSD, state and hms with epoch and time stamps', () => {
    const { tracker, send, topo, onControlSource } = setup()
    topo([{ sn: 'AIR-1', domain: '0', type: 91, sub_type: 1, device_secret: '[REDACTED]' }])
    send('thing/product/AIR-1/osd', { data: { mode_code: 17, battery: { capacity_percent: 76 } } })
    send('thing/product/AIR-1/state', { data: { control_source: 'A', low_battery_warning_threshold: 20, serious_low_battery_warning_threshold: 10, firmware_version: '10.01.0001' } })
    send('thing/product/DOCK-1/osd', { data: { drc_state: 0 } })
    send('thing/product/DOCK-1/events', { method: 'hms', data: { list: [{ level: 1, device_type: '0-91-1' }] } })
    expect(tracker.view('p', 'DOCK-1')).toEqual({
      aircraftSn: 'AIR-1', declaredAircraftSn: undefined,
      model: { value: '0-91-1', epoch: 1, at: 100 },
      modeCode: { value: 17, epoch: 1, at: 100 }, capacity: { value: 76, epoch: 1, at: 100 },
      controlSource: { value: 'A', epoch: 1, at: 100 }, lowThreshold: { value: 20, epoch: 1, at: 100 },
      seriousThreshold: { value: 10, epoch: 1, at: 100 }, firmware: { value: '10.01.0001', epoch: 1, at: 100 },
      drcState: { value: 0, epoch: 1, at: 100 }, hmsBlocking: { value: true, epoch: 1, at: 100 },
    })
    expect(onControlSource).toHaveBeenCalledWith('p', 'AIR-1', 1)
  })

  it('keeps earlier state fields when a later partial state push omits them', () => {
    const { tracker, send, topo, tick } = setup()
    topo([{ sn: 'AIR-1', domain: 0, type: 91, sub_type: 1 }])
    send('thing/product/AIR-1/state', { data: { firmware_version: '1.0' } })
    tick(5)
    send('thing/product/AIR-1/state', { data: { control_source: 'B' } })
    expect(tracker.view('p', 'DOCK-1')).toMatchObject({ firmware: { value: '1.0', at: 100 }, controlSource: { value: 'B', at: 105 } })
  })

  it('ignores retained messages, untracked devices, other docks and non-aircraft HMS', () => {
    const { tracker, send, topo } = setup()
    topo([{ sn: 'AIR-1', domain: '0', type: 91, sub_type: 1 }])
    send('thing/product/AIR-1/osd', { data: { mode_code: 17 } }, true)
    send('thing/product/OTHER/osd', { data: { mode_code: 17 } })
    send('thing/product/DOCK-1/events', { method: 'hms', data: { list: [{ level: 2, device_type: '3-1-0' }, { level: 0, device_type: '0-91-1' }] } })
    expect(tracker.view('p', 'DOCK-1').modeCode).toBeUndefined()
    expect(tracker.view('p', 'DOCK-1').hmsBlocking?.value).toBe(false)
    expect(tracker.view('other', 'DOCK-1').aircraftSn).toBeUndefined()
  })

  it('falls back to the profile aircraft only until a topology arrives, and does not track disabled or SuperDock docks', () => {
    const air: DjiDevice = { id: 'a', sn: 'AIR-9', name: 'Air', type: 'aircraft', parentSn: 'DOCK-1' }
    const { tracker, topo } = setup([dock, air])
    expect(tracker.view('p', 'DOCK-1')).toMatchObject({ aircraftSn: 'AIR-9', declaredAircraftSn: 'AIR-9' })
    topo([])
    expect(tracker.view('p', 'DOCK-1').aircraftSn).toBeUndefined()
    const superdock = setup([{ ...dock, dockModel: 's24m4' }])
    superdock.topo([{ sn: 'AIR-1', domain: '0', type: 91, sub_type: 1 }])
    expect(superdock.tracker.view('p', 'DOCK-1').aircraftSn).toBeUndefined()
  })

  it('records an empty HMS list as received and needs a fresh list after reconnect', () => {
    const { tracker, send, topo } = setup()
    expect(tracker.view('p', 'DOCK-1').hmsBlocking).toBeUndefined()
    send('thing/product/DOCK-1/events', { method: 'hms', data: { list: [] } })
    expect(tracker.view('p', 'DOCK-1').hmsBlocking).toEqual({ value: false, epoch: 1, at: 100 })
    send('thing/product/DOCK-1/events', { method: 'hms', data: { list: [{ level: 2, device_type: '0-91-1' }] } })
    expect(tracker.view('p', 'DOCK-1').hmsBlocking?.value).toBe(true)
    tracker.clearProfile('p')
    topo([{ sn: 'AIR-1', domain: '0', type: 91, sub_type: 1 }])
    expect(tracker.view('p', 'DOCK-1').hmsBlocking).toBeUndefined()
    send('thing/product/DOCK-1/events', { method: 'hms', data: { list: [] } }, false, 2)
    expect(tracker.view('p', 'DOCK-1').hmsBlocking).toEqual({ value: false, epoch: 2, at: 100 })
  })

  it('records aircraft ellipsoid position, commander flight height and dock position, ignoring unlocated fixes', () => {
    const { tracker, send, topo } = setup()
    topo([{ sn: 'AIR-1', domain: '0', type: 91, sub_type: 1 }])
    send('thing/product/AIR-1/osd', { data: { latitude: 22.5, longitude: 113.9, height: 88.5, elevation: 30 } })
    send('thing/product/AIR-1/state', { data: { commander_flight_height: 80 } })
    send('thing/product/DOCK-1/osd', { data: { latitude: 22.49, longitude: 113.89 } })
    expect(tracker.view('p', 'DOCK-1')).toMatchObject({
      position: { value: { latitude: 22.5, longitude: 113.9, height: 88.5, elevation: 30 }, epoch: 1 },
      commanderHeight: { value: 80, epoch: 1 },
      dockPosition: { value: { latitude: 22.49, longitude: 113.89 }, epoch: 1 },
    })
    send('thing/product/AIR-1/osd', { data: { latitude: 0, longitude: 0, height: 0 } }, false, 2)
    expect(tracker.view('p', 'DOCK-1').position?.epoch).toBe(1)
  })

  it('clears a profile on disconnect', () => {
    const { tracker, send, topo } = setup()
    topo([{ sn: 'AIR-1', domain: '0', type: 91, sub_type: 1 }])
    send('thing/product/AIR-1/osd', { data: { mode_code: 17 } })
    tracker.clearProfile('p')
    expect(tracker.view('p', 'DOCK-1')).toEqual({ aircraftSn: undefined, declaredAircraftSn: undefined, drcState: undefined, hmsBlocking: undefined, model: undefined })
  })
})
