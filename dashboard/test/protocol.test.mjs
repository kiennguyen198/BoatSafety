import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePacket, parseLine, TelemetryStore, sequenceDecision, connectionState, eventChanges } from '../public/lib/protocol.js';
import { Simulator } from './support/simulator.mjs';
import { SerialInput } from '../public/lib/serial.js';
const sample = () => new Simulator(() => {}).packet();
test('Independent simultaneous warnings remain independent; pump is only a command', () => {
  const raw = sample(); raw.alerts.sos = true; raw.alerts.high_water = true; raw.alerts.smoke = true; raw.pump_command = false;
  const p = normalizePacket(raw); assert.equal(p.alerts.sos, true); assert.equal(p.alerts.high_water, true); assert.equal(p.alerts.smoke, true); assert.equal(p.pump_command, false);
  assert.equal(eventChanges(null, p).filter(e => e.level !== 'info').length, 3);
});
test('Missing readings and flags remain unknown instead of zero or safe', () => {
  const p = normalizePacket({ version: 1, boat_id: 'BS-01', boot_id: 'boot-a', seq: 1, uptime_ms: 1 });
  for (const key of ['roll_deg', 'pitch_deg', 'water_low', 'temperature_c', 'pump_command', 'gps_valid']) assert.equal(p[key], null);
  assert.equal(p.alerts.sos, null); assert.equal(p.sensor_status.imu, 'unknown');
});
test('A known HIGH float always raises a water warning even if its flag was false', () => {
  const raw = sample(); raw.water_high = true; raw.alerts.high_water = false;
  assert.equal(normalizePacket(raw).alerts.high_water, true);
});

test('MQ threshold also supports old shore JSON with null smoke flag', () => {
  for (const [adc, alarm] of [[699, false], [700, false], [701, true], [4095, true]]) {
    const raw = sample(); raw.smoke_raw = adc; raw.alerts.smoke = null;
    const p = normalizePacket(raw); assert.equal(p.alerts.smoke, alarm);
  }
  const raw = sample(); raw.smoke_raw = 701; raw.alerts.smoke = false;
  assert.equal(normalizePacket(raw).alerts.smoke, true);
  raw.smoke_raw = null; raw.alerts.smoke = null; raw.sensor_status.smoke = 'unknown';
  assert.equal(normalizePacket(raw).alerts.smoke, null);
});

test('Fire AND gate, warning severity, unknown DHT and event transitions', () => {
  for (const [adc, temperature, fire] of [[999,50,false],[1000,44.9,false],[1000,45,true],[1001,50,true]]) {
    const raw = sample(); raw.smoke_raw = adc; raw.temperature_c = temperature;
    assert.equal(normalizePacket(raw).alerts.fire, fire);
  }
  const raw = sample(); raw.smoke_raw = 1000; raw.temperature_c = 45;
  const fire = normalizePacket(raw);
  assert.equal(fire.alerts.smoke, true);
  assert(eventChanges(null, fire).some(e => e.type === 'fire' && e.level === 'critical'));
  raw.temperature_c = null; raw.sensor_status.temperature = 'error';
  assert.equal(normalizePacket(raw).alerts.fire, null);
  assert.equal(normalizePacket(raw).alerts.smoke, true);
  raw.temperature_c = 30; raw.sensor_status.temperature = 'ok';
  assert(eventChanges(fire, normalizePacket(raw)).some(e => e.type === 'fire_clear'));
});

test('HIGH wet and LOW dry reports inconsistency without hiding actual contacts', () => {
  const raw = sample(); raw.water_low = false; raw.water_high = true;
  raw.alerts.water_sensor_fault = false;
  const p = normalizePacket(raw);
  assert.equal(p.water_low, false); assert.equal(p.water_high, true);
  assert.equal(p.alerts.high_water, true); assert.equal(p.alerts.water_sensor_fault, true);
  assert(eventChanges(null, p).some(e => e.type === 'water_sensor_fault'));
  raw.water_low = true; const restored = normalizePacket(raw);
  assert.equal(restored.alerts.water_sensor_fault, false);
  assert(eventChanges(p, restored).some(e => e.type === 'water_sensor_fault_clear'));
  raw.sensor_status.water_low = 'missing';
  assert.equal(normalizePacket(raw).alerts.water_sensor_fault, null);
});
test('Sensor error masks plausible numeric readings and does not clear an active alert', () => {
  const raw = sample(); raw.sensor_status.imu = 'error'; raw.sensor_status.smoke = 'missing'; raw.alerts.smoke = true;
  const p = normalizePacket(raw); assert.equal(p.roll_deg, null); assert.equal(p.pitch_deg, null); assert.equal(p.smoke_raw, null); assert.equal(p.alerts.tilt, null); assert.equal(p.alerts.smoke, true);
});
test('Malformed, oversized, wrong-version and wrong-type packets are rejected', () => {
  assert.throws(() => parseLine('not JSON')); assert.throws(() => parseLine('x'.repeat(16385)));
  for (const patch of [{ version: 2 }, { water_high: 'true' }, { roll_deg: 200 }, { lat: 99 }, { seq: -1 }, { boat_id: '<script>' }, { temperature_c: NaN }, { sensor_status: { imu: 'good' } }]) assert.throws(() => normalizePacket({ ...sample(), ...patch }));
  assert.throws(() => normalizePacket({ ...sample(), lat: null }));
});
test('Known GPS no-fix can coexist with SOS; last valid fix ages without teleporting', () => {
  const store = new TelemetryStore(), first = sample();
  store.ingest(normalizePacket(first, 'serial', 1000));
  const second = { ...first, seq: 1, gps_valid: false, lat: null, lon: null, gps_age_ms: null, alerts: { ...first.alerts, sos: true } };
  delete second.sensor_status;
  const p = normalizePacket(second, 'serial', 6000);
  assert.equal(p.gps_valid, false); assert.equal(p.alerts.sos, true);
  store.ingest(p); const node = store.get('serial'); assert.equal(node.lastFix.lat, first.lat); assert.equal(node.lastFix.received_at, 1000); assert.equal(node.track.length, 1);
  assert.equal(6000 - node.lastFix.received_at + node.lastFix.age_ms, 5200);
});
test('Duplicate and reordered packets do not refresh last-received time', () => {
  const store = new TelemetryStore(), raw = { ...sample(), seq: 10 };
  store.ingest(normalizePacket(raw, 'serial', 1000));
  assert.equal(store.ingest(normalizePacket(raw, 'serial', 2000)).reason, 'duplicate');
  assert.equal(store.ingest(normalizePacket({ ...raw, seq: 9 }, 'serial', 3000)).reason, 'old');
  assert.equal(store.get('serial').packet.received_at, 1000);
});
test('Sequence wraps; a reboot accepts fresh sequence and rejects delayed packets of old boot', () => {
  assert.equal(sequenceDecision({ boot_id: 'a', seq: 4294967295 }, { boot_id: 'a', seq: 0 }), 'accept');
  const store = new TelemetryStore(), a = { ...sample(), boot_id: 'a', seq: 30 };
  store.ingest(normalizePacket(a)); store.ingest(normalizePacket({ ...a, boot_id: 'b', seq: 0 }));
  assert.equal(store.ingest(normalizePacket({ ...a, seq: 31 })).reason, 'old-boot'); assert.equal(store.get('simulator').packet.boot_id, 'b');
});
test('Simulator and serial readings never replace one another', () => {
  const s = new TelemetryStore(); s.ingest(normalizePacket(sample(), 'simulator')); s.ingest(normalizePacket({ ...sample(), roll_deg: 45 }, 'serial'));
  assert.notEqual(s.get('simulator').packet.roll_deg, s.get('serial').packet.roll_deg);
});
test('Receiver infers stale and loss from arrival time', () => {
  assert.equal(connectionState(null, 90000), 'waiting'); assert.equal(connectionState(1000, 5000), 'live'); assert.equal(connectionState(1000, 7000), 'stale'); assert.equal(connectionState(1000, 16000), 'lost');
});
test('Chart history expires by time, not only by packet count', () => {
  const s = new TelemetryStore(), raw = sample(); s.ingest(normalizePacket(raw, 'serial', 1000)); s.ingest(normalizePacket({ ...raw, seq: 1 }, 'serial', 182000));
  assert.equal(s.get('serial').series.length, 1);
});
test('Simulator sensor failure emits null and exception policy does not invent a pump command', () => {
  const sim = new Simulator(() => {}); sim.select('sensor'); const p = normalizePacket(sim.packet()); assert.equal(p.roll_deg, null); assert.equal(p.alerts.tilt, null);
  sim.select('multi'); const q = sim.packet(); assert.equal(q.alerts.sos, true); assert.equal(q.water_high, true); assert.equal(q.alerts.tilt, true); assert.equal(q.pump_command, false);
});
test('USB decoder handles split UTF-8, fragmented lines and multiple packets per chunk', async () => {
  const lines = [], encoder = new TextEncoder(); const bytes = encoder.encode('{"value":"nước"}\r\n{"seq":2}\n');
  const input = new SerialInput(line => lines.push(line), () => {}, message => assert.fail(message));
  input.port = { readable: new ReadableStream({ start(controller) { controller.enqueue(bytes.slice(0, 12)); controller.enqueue(bytes.slice(12, 18)); controller.enqueue(bytes.slice(18)); controller.close(); } }), close: async () => {} };
  input.closing = false; await input.readLoop(); assert.deepEqual(lines, ['{"value":"nước"}', '{"seq":2}']);
});
test('USB oversized line is discarded through its newline, not parsed as a new packet', async () => {
  const lines = [], errors = [], encoder = new TextEncoder();
  const input = new SerialInput(line => lines.push(line), () => {}, e => errors.push(e));
  input.port = { readable: new ReadableStream({ start(c) { c.enqueue(encoder.encode('x'.repeat(17000))); c.enqueue(encoder.encode('tail\n{"seq":3}\n')); c.close(); } }), close: async () => {} }; input.closing = false;
  await input.readLoop(); assert.deepEqual(lines, ['{"seq":3}']); assert.equal(errors.length, 1);
});

test('BS6 boat-decided alerts are shown as-is (no web re-derivation)', async () => {
  const { normalizePacket: n } = await import('../public/lib/protocol.js');
  const base = { version: 1, boat_id: 'BOAT01', boot_id: 'b6', seq: 1, uptime_ms: 1, alert_source: 'boat',
    water_low: false, water_high: true, smoke_raw: 900, temperature_c: 30, roll_deg: 25, pitch_deg: 0,
    sensor_status: { imu: 'ok', water_low: 'ok', water_high: 'ok', smoke: 'ok', temperature: 'ok', gps: 'unknown' },
    alerts: { sos: false, high_water: false, water_sensor_fault: false, smoke: false, fire: false, tilt: true, capsize: false, high_temperature: false, flood_tilt: false, water_not_receding: false } };
  const p = n(base, 'serial');
  assert.equal(p.alert_source, 'boat');
  assert.equal(p.alerts.smoke, false);      // ADC 900 but boat still in hold/warm-up: trust boat
  assert.equal(p.alerts.high_water, false); // HIGH wet alone is not high water on BS6
  assert.equal(p.alerts.tilt, true);
  const q = n({ ...base, sensor_status: { ...base.sensor_status, imu: 'error' }, alerts: { ...base.alerts, tilt: false } }, 'serial');
  assert.equal(q.alerts.tilt, null);
});

test('Tile state and total incline follow boat alerts', async () => {
  const { inclineDeg, tileState } = await import('../public/lib/protocol.js');
  assert.equal(inclineDeg(null, 1), null);
  assert(Math.abs(inclineDeg(0, 0)) < 1e-9);
  assert(Math.abs(inclineDeg(25, 0) - 25) < 1e-9);
  assert(Math.abs(inclineDeg(180, 0) - 180) < 1e-9);
  assert.equal(tileState({ tilt: true }, 'tilt'), 'warning');
  assert.equal(tileState({ tilt: true, capsize: true }, 'tilt'), 'danger');
  assert.equal(tileState({ high_water: true }, 'water'), 'danger');
  assert.equal(tileState({ water_sensor_fault: true }, 'water'), 'warning');
  assert.equal(tileState({ smoke: true }, 'env'), 'warning');
  assert.equal(tileState({ fire: true }, 'env'), 'danger');
  assert.equal(tileState({ smoke: null }, 'env'), '');
  assert.equal(tileState(undefined, 'env'), '');
});