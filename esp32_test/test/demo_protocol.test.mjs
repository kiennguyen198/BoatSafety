import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseLine, TelemetryStore, connectionState } from '../../dashboard/public/lib/protocol.js';

// JSON emitted by the actual C++ shore encoder, after a real codec round-trip.
// Synthetic test input stays inside this test process, never the live dashboard DB.
const exe = fileURLToPath(new URL('../.pio/host-tests/demo_codec_test.exe', import.meta.url));
const lines = execFileSync(exe, ['--json'], { encoding: 'utf8' }).trim().split(/\r?\n/);
const packets = lines.map((line, i) => parseLine(line, 'serial', 1000 + i * 2000));
test('C++ shore JSON accepted by the existing dashboard without changing web/schema', () => {
  const p = packets[0];
  assert.equal(p.boat_id, 'BOAT01'); assert.equal(p.boot_id, 'test-boot-a');
  assert.equal(p.temperature_c, 29); assert.equal(p.smoke_raw, 245);
  assert.equal(p.rssi_dbm, -34); assert.equal(p.snr_db, 9.5);
  assert.equal(p.source, 'serial');
});
test('Unimplemented parts stay unknown; measured acceleration supplies sensor-frame angles', () => {
  const p = packets[0];
  for (const k of ['water_low', 'water_high', 'auto_mode', 'pump_command', 'gps_valid', 'lat', 'lon', 'gps_age_ms']) assert.equal(p[k], null, k);
  for (const k of ['tilt', 'capsize', 'high_temperature', 'high_water']) assert.equal(p.alerts[k], null, k);
  assert.equal(p.alerts.smoke, false);
  assert.equal(p.sensor_status.imu, 'ok');
  assert.equal(p.roll_deg, 1.4); assert.equal(p.pitch_deg, -30.8);
  assert.equal(p.sensor_status.gps, 'unknown');
  assert.deepEqual(JSON.parse(lines[0]).acceleration_g, { x: 0.5, y: 0.02, z: 0.84 });
});
test('Known orientations, inverted sensor, invalid gravity and unobservable roll', () => {
  assert.equal(packets[6].roll_deg, 0); assert.equal(packets[6].pitch_deg, 0);
  assert.equal(packets[7].roll_deg, 45); assert.equal(packets[7].pitch_deg, 0);
  assert.equal(packets[8].pitch_deg, 45);
  assert.equal(packets[9].roll_deg, 180);
  assert.equal(packets[10].roll_deg, null); assert.equal(packets[10].pitch_deg, null);
  assert.equal(packets[11].roll_deg, null); assert.equal(packets[11].pitch_deg, 90);
});
test('Latched SOS and calibrated HIGH can coexist independently', () => {
  assert.equal(packets[1].alerts.sos, true);
  assert.equal(packets[2].alerts.sos, true);
  assert.equal(packets[2].water_high, true);
  assert.equal(packets[2].alerts.high_water, true);
});
test('A failed DHT/MPU read clears measurements but never masks SOS', () => {
  const p = packets[3];
  assert.equal(p.temperature_c, null); assert.equal(p.sensor_status.temperature, 'error');
  assert.equal(p.roll_deg, null); assert.equal(p.sensor_status.imu, 'error');
  assert.equal(p.alerts.sos, true);
});
test('Before first sample use unknown; new boot, duplicate and stale use existing semantics', () => {
  assert.equal(packets[4].sensor_status.temperature, 'unknown');
  assert.equal(packets[4].sensor_status.imu, 'unknown');
  const s = new TelemetryStore();
  assert(s.ingest(packets[0]).accepted); assert.equal(s.ingest(packets[0]).reason, 'duplicate');
  assert(s.ingest(packets[4]).accepted); assert.equal(s.ingest(packets[0]).reason, 'old-boot');
  assert.equal(connectionState(1000, 7000), 'stale');
  assert.equal(connectionState(1000, 16000), 'lost');
});
test('Boat uptime beyond 32-bit millis and max sequence survive the complete path', () => {
  assert.equal(packets[5].uptime_ms, 4294967297); assert.equal(packets[5].seq, 4294967295);
});
test('GPS: no fix, real-valued fixture fix, loss and return preserve contract and last fix', () => {
  const [noFix, fix, missing, invalid] = packets.slice(12, 16);
  assert.equal(noFix.sensor_status.gps, 'ok'); assert.equal(noFix.gps_valid, false);
  for (const k of ['lat', 'lon', 'gps_age_ms']) assert.equal(noFix[k], null);
  assert.equal(fix.gps_valid, true); assert.equal(fix.lat, -33.1234567);
  assert.equal(fix.lon, 151.2345678); assert.equal(fix.gps_age_ms, 250);
  assert.equal(missing.sensor_status.gps, 'missing'); assert.equal(missing.gps_valid, null);
  assert.equal(invalid.sensor_status.gps, 'error'); assert.equal(invalid.lat, null);
  const s = new TelemetryStore();
  s.ingest(fix); s.ingest(missing);
  assert.equal(s.get('serial', 'BOAT01').lastFix.lat, fix.lat);
});

test('BS4 pump GPIO command reaches existing web parser; AUTO stays unknown', () => {
  assert.equal(packets[16].pump_command, false);
  assert.equal(packets[17].pump_command, true);
  assert.equal(packets[16].auto_mode, null);
  assert.equal(packets[17].auto_mode, null);
  assert.equal(packets[17].sensor_status.gps, 'unknown');
});

test('Automatic float truth table reaches web with separate fault and HIGH alerts', () => {
  const cases = packets.slice(18, 22);
  for (let i = 0; i < cases.length; ++i) {
    const p = cases[i], low = i >= 2, high = i % 2 === 1;
    assert.equal(p.water_low, low); assert.equal(p.water_high, high);
    assert.equal(p.auto_mode, true); assert.equal(p.pump_command, low || high);
    assert.equal(p.alerts.water_sensor_fault, high && !low);
    assert.equal(p.alerts.high_water, high);
  }
});

test('Smoke threshold: 699/700 clear, 701/4095 alert, missing remains unknown', () => {
  const cases = packets.slice(22, 27);
  assert.deepEqual(cases.map(p => p.alerts.smoke), [false, false, true, true, null]);
  assert.deepEqual(cases.map(p => p.smoke_raw), [699, 700, 701, 4095, null]);
  assert(cases.every(p => p.alerts.sos === false));
  assert.equal(packets[1].alerts.sos, true);
  assert.equal(packets[1].alerts.smoke, false); // Smoke clear does not clear SOS.
});

test('Fire requires BOTH ADC >=1000 and temperature >=45 C; missing input is unknown', () => {
  const cases = packets.slice(27, 34);
  assert.deepEqual(cases.map(p => p.alerts.fire), [false, false, true, true, null, null, false]);
  assert.equal(cases[0].alerts.smoke, true);
  assert.equal(cases[4].alerts.smoke, true); // Failed DHT never hides MQ warning.
  assert(cases.every(p => p.alerts.sos === false));
});
