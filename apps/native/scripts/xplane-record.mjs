#!/usr/bin/env node
/**
 * xplane-record.mjs -- records X-Plane's true motion to a CSV file, to test the attitude filter against it.
 *
 * Asks X-Plane (UDP 49000, its documented RREF request) for the true attitude, body rates, accelerations and ground
 * track at up to 50 Hz. packages/shared/src/attitudeReplay.ts turns such a file into what a phone in the cockpit
 * would have measured, runs the app's filter on it and reports the error. No dependencies, no plugin.
 *
 *   node xplane-record.mjs flight.csv [host] [hz]        (Ctrl+C ends the recording)
 *   ATTITUDE_RECORDING=/path/flight.csv npx vitest run attitudeReplay --silent=false     (in apps/web: the report)
 *
 * Samples are stamped with X-Plane's own flight time, and nothing is written while it is paused.
 */
import { createSocket } from 'node:dgram'
import { createWriteStream } from 'node:fs'

const [out, host = '127.0.0.1', hz = '50'] = process.argv.slice(2)
if (!out) { console.error('usage: node xplane-record.mjs <out.csv> [host] [hz]'); process.exit(1) }

/** CSV column -> dataref. The column names are what attitudeReplay.ts reads. */
const COLUMNS = {
  t: 'sim/time/total_flight_time_sec',
  pitch: 'sim/flightmodel/position/true_theta',
  roll: 'sim/flightmodel/position/true_phi',
  hdg: 'sim/flightmodel/position/true_psi',
  p: 'sim/flightmodel/position/P',
  q: 'sim/flightmodel/position/Q',
  r: 'sim/flightmodel/position/R',
  ax: 'sim/flightmodel/position/local_ax',
  ay: 'sim/flightmodel/position/local_ay',
  az: 'sim/flightmodel/position/local_az',
  gnrml: 'sim/flightmodel/forces/g_nrml',
  gaxil: 'sim/flightmodel/forces/g_axil',
  gside: 'sim/flightmodel/forces/g_side',
  gs: 'sim/flightmodel/position/groundspeed',
  trk: 'sim/flightmodel/position/hpath',
  vy: 'sim/flightmodel/position/local_vy',
  agl: 'sim/flightmodel/position/y_agl',
  paused: 'sim/time/paused',
}
const names = Object.keys(COLUMNS)
const csvNames = names.filter((n) => n !== 'paused')
const sock = createSocket('udp4')
const file = createWriteStream(out)
file.on('error', (e) => { console.error(`cannot write ${out}: ${e.message}`); process.exit(1) })
file.write(csvNames.join(',') + '\n')

/** X-Plane answers from port 49001, not from the port it was asked on, so a firewall on this computer drops the answers
 *  as unsolicited. One empty packet to that port first makes them replies. */
const openReplyPath = () => sock.send(Buffer.alloc(0), 49001, host)

function request(freq) {
  openReplyPath()
  names.forEach((n, i) => {
    const b = Buffer.alloc(413)
    b.write('RREF\0', 0, 'latin1')
    b.writeInt32LE(freq, 5)
    b.writeInt32LE(i, 9)
    b.write(COLUMNS[n], 13, 'latin1')
    sock.send(b, 49000, host)
  })
}

const row = new Array(names.length).fill(NaN)
let lastT = -1, rows = 0, lastPacketAt = 0
sock.on('message', (msg) => {
  if (msg.toString('latin1', 0, 4) !== 'RREF') return
  lastPacketAt = Date.now()
  for (let o = 5; o + 8 <= msg.length; o += 8) {
    const i = msg.readInt32LE(o)
    if (i >= 0 && i < row.length) row[i] = msg.readFloatLE(o + 4)
  }
  const v = Object.fromEntries(names.map((n, i) => [n, row[i]]))
  if (v.paused || !row.every(Number.isFinite) || v.t === lastT) return
  lastT = v.t
  rows++
  file.write(csvNames.map((n) => +v[n].toFixed(5)).join(',') + '\n')
})
sock.on('error', (e) => { console.error(e.message); process.exit(1) })
sock.bind(0, () => request(Number(hz)))

setInterval(() => {
  if (Date.now() - lastPacketAt > 3000) {
    console.log('waiting for X-Plane (running, with a flight loaded? Settings > Network must accept incoming traffic)')
    request(Number(hz))
    return
  }
  openReplyPath()
  const [, pitch, roll] = row
  console.log(`${rows} samples, flight time ${lastT.toFixed(0)} s, pitch ${pitch.toFixed(1)}, roll ${roll.toFixed(1)}`)
}, 5000)

let ending = false
function end() {
  if (ending) return
  ending = true
  request(0)
  setTimeout(() => file.end(() => { console.log(`${rows} samples written to ${out}`); process.exit(0) }), 200)
}
process.on('SIGINT', end)
process.on('SIGTERM', end)
