// Order = display priority. action = what the operator should do (shown on the web).
// Thresholds are decided on the boat (BS6, alert_source "boat"); model test values.
export const ALERTS = {
  sos: { label: 'SOS – yêu cầu trợ giúp', level: 'critical', icon: 'sos', action: 'Người trên tàu bấm nút SOS. Liên hệ và điều động hỗ trợ tới vị trí GPS cuối.' },
  capsize: { label: 'Nghi lật tàu', level: 'critical', icon: 'boat', action: 'Góc nghiêng ≥ 75° kéo dài 3 s. Kiểm tra tàu ngay, chuẩn bị cứu hộ.' },
  flood_tilt: { label: 'Nước cao kèm nghiêng kéo dài', level: 'critical', icon: 'water', action: 'Khoang có nước cao và tàu lệch một phía ≥ 20° quá 5 s: nguy cơ mất ổn định.' },
  fire: { label: 'Nghi cháy', level: 'critical', icon: 'smoke', action: 'MQ-2 cao và nhiệt độ ≥ 45 °C qua 2 lần đọc. Kiểm tra nguồn cháy, ngắt điện nếu cần.' },
  high_water: { label: 'Nước cao trong khoang', level: 'critical', icon: 'water', action: 'Phao HIGH có nước liên tục 2 s (không bị phao LOW khô + tàu cân bằng bác bỏ). Kiểm tra khoang, xem lệnh bơm.' },
  water_not_receding: { label: 'Nước cao chưa giảm', level: 'warning', icon: 'water', action: 'Cờ nước cao và lệnh bơm BẬT cùng kéo dài 60 s. Kiểm tra bơm, đường xả, chỗ rò (không đo lưu lượng).' },
  tilt: { label: 'Nghiêng kéo dài', level: 'warning', icon: 'tilt', action: 'Góc đã lọc ≥ 20° về một phía quá 5 s (lọc giảm báo nhầm khi lắc ngắn). Kiểm tra tải và nước.' },
  smoke: { label: 'Nghi khói / khí', level: 'warning', icon: 'smoke', action: 'MQ-2 vượt ngưỡng qua 2 lần đọc (đã qua 60 s làm nóng). Kiểm tra khu vực máy, bếp.' },
  high_temperature: { label: 'Nhiệt độ cao', level: 'warning', icon: 'temperature', action: 'DHT11 ≥ 45 °C. Kiểm tra nguyên nhân nóng.' },
  water_sensor_fault: { label: 'Phao không nhất quán', level: 'warning', icon: 'water', action: 'HIGH có nước nhưng LOW khô khi tàu gần cân bằng. Kiểm tra dây, chiều lắp phao.' },
};
// With alert_source === 'boat' (BS6) the web shows the boat's decision and does not re-derive it.
export const SENSORS = ['imu', 'water_low', 'water_high', 'smoke', 'temperature', 'gps'];
// Same demo threshold as the boat; also supports existing BS5 shore firmware
// that forwards ADC but leaves the smoke flag null.
export const MQ_SMOKE_THRESHOLD = 700;
export const MQ_FIRE_THRESHOLD = 1000;
export const FIRE_TEMPERATURE_C = 45;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export class PacketError extends Error {}
export function normalizePacket(raw, source = 'simulator', receivedAt = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PacketError('Gói tin phải là một đối tượng JSON.');
  if (raw.version !== 1) throw new PacketError('Phiên bản gói tin không được hỗ trợ.');
  if (!['simulator', 'serial'].includes(source)) throw new PacketError('Nguồn dữ liệu không hợp lệ.');
  for (const key of ['boat_id', 'boot_id']) {
    if (typeof raw[key] !== 'string' || !/^[\w.-]{1,64}$/.test(raw[key])) throw new PacketError(`${key} không hợp lệ.`);
  }
  for (const key of ['seq', 'uptime_ms']) {
    if (!Number.isSafeInteger(raw[key]) || raw[key] < 0 || (key === 'seq' && raw[key] > 4294967295)) throw new PacketError(`${key} không hợp lệ.`);
  }
  const out = { version: 1, boat_id: raw.boat_id, boot_id: raw.boot_id, seq: raw.seq, uptime_ms: raw.uptime_ms, source, received_at: receivedAt };
  const bool = (value, key) => {
    if (value == null) return null;
    if (typeof value !== 'boolean') throw new PacketError(`${key} phải là true, false hoặc null.`);
    return value;
  };
  const num = (value, key, min, max) => {
    if (value == null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new PacketError(`${key} ngoài miền dữ liệu.`);
    return value;
  };
  for (const key of ['water_low', 'water_high', 'auto_mode', 'pump_command', 'gps_valid']) out[key] = bool(raw[key], key);
  for (const [key, min, max] of [['roll_deg', -180, 180], ['pitch_deg', -180, 180], ['smoke_raw', 0, 4095], ['temperature_c', -55, 125], ['lat', -90, 90], ['lon', -180, 180], ['gps_age_ms', 0, Number.MAX_SAFE_INTEGER], ['rssi_dbm', -200, 20], ['snr_db', -100, 100]]) out[key] = num(raw[key], key, min, max);
  if (raw.alerts != null && (typeof raw.alerts !== 'object' || Array.isArray(raw.alerts))) throw new PacketError('alerts không hợp lệ.');
  out.alerts = Object.fromEntries(Object.keys(ALERTS).map(k => [k, bool(raw.alerts?.[k], `alerts.${k}`)]));
  if (raw.sensor_status != null && (typeof raw.sensor_status !== 'object' || Array.isArray(raw.sensor_status))) throw new PacketError('sensor_status không hợp lệ.');
  const sensorFields = { imu: ['roll_deg', 'pitch_deg'], water_low: ['water_low'], water_high: ['water_high'], smoke: ['smoke_raw'], temperature: ['temperature_c'], gps: ['gps_valid', 'lat', 'lon', 'gps_age_ms'] };
  if (out.gps_valid === true && (out.lat == null || out.lon == null || out.gps_age_ms == null)) throw new PacketError('GPS hợp lệ cần đủ tọa độ và tuổi vị trí.');
  out.sensor_status = {};
  for (const sensor of SENSORS) {
    const status = raw.sensor_status?.[sensor];
    if (status != null && !['ok', 'missing', 'error', 'unknown'].includes(status)) throw new PacketError(`Trạng thái ${sensor} không hợp lệ.`);
    out.sensor_status[sensor] = status ?? ((sensor === 'gps' && out.gps_valid === false) || sensorFields[sensor].every(k => out[k] != null) ? 'ok' : 'unknown');
    if (out.sensor_status[sensor] !== 'ok') for (const field of sensorFields[sensor]) out[field] = null;
  }
  if (out.gps_valid === true && (out.lat == null || out.lon == null || out.gps_age_ms == null)) throw new PacketError('GPS hợp lệ cần đủ tọa độ và tuổi vị trí.');
  if (out.gps_valid !== true) { out.lat = null; out.lon = null; }
  out.alert_source = raw.alert_source === 'boat' ? 'boat' : 'shore';
  if (out.alert_source === 'boat') {
    // BS6: trust the boat (filtered, held, hysteresis). Only drop alerts whose sensor is not ok.
    for (const [sensor, keys] of Object.entries({ imu: ['tilt', 'capsize', 'flood_tilt'], smoke: ['smoke', 'fire'], temperature: ['fire', 'high_temperature'] })) {
      if (out.sensor_status[sensor] !== 'ok') for (const k of keys) if (out.alerts[k] !== true) out.alerts[k] = null;
    }
    return out;
  }
  if (out.water_high === true) out.alerts.high_water = true;
  if (out.smoke_raw != null) {
    if (out.smoke_raw > MQ_SMOKE_THRESHOLD) out.alerts.smoke = true;
    else if (out.alerts.smoke == null) out.alerts.smoke = false;
  }
  if (out.smoke_raw != null && out.temperature_c != null) {
    if (out.smoke_raw >= MQ_FIRE_THRESHOLD && out.temperature_c >= FIRE_TEMPERATURE_C) out.alerts.fire = true;
    else if (out.alerts.fire == null) out.alerts.fire = false;
  } else if (out.alerts.fire !== true) out.alerts.fire = null;
  if (out.water_low != null && out.water_high != null) {
    out.alerts.water_sensor_fault = out.alerts.water_sensor_fault === true || (out.water_high && !out.water_low);
  } else if (out.alerts.water_sensor_fault !== true) out.alerts.water_sensor_fault = null;
  for (const [sensor, keys] of Object.entries({ imu: ['tilt', 'capsize'], water_high: ['high_water'], smoke: ['smoke'], temperature: ['high_temperature'] })) {
    if (out.sensor_status[sensor] !== 'ok') for (const k of keys) if (out.alerts[k] !== true) out.alerts[k] = null;
  }
  return out;
}

// Total heel angle (0..180) from roll/pitch, same formula as the boat (alert_engine.h).
export function inclineDeg(roll, pitch) {
  if (roll == null || pitch == null) return null;
  const r = roll * Math.PI / 180, p = pitch * Math.PI / 180;
  return Math.acos(Math.max(-1, Math.min(1, Math.cos(r) * Math.cos(p)))) * 180 / Math.PI;
}
// Instrument tile state from active alerts: 'danger' | 'warning' | ''.
export const TILE_ALERTS = {
  water: { danger: ['high_water', 'flood_tilt'], warning: ['water_not_receding', 'water_sensor_fault'] },
  tilt: { danger: ['capsize', 'flood_tilt'], warning: ['tilt'] },
  env: { danger: ['fire'], warning: ['smoke', 'high_temperature'] },
};
export function tileState(alerts, tile) {
  const t = TILE_ALERTS[tile]; if (!alerts || !t) return '';
  return t.danger.some(k => alerts[k] === true) ? 'danger' : t.warning.some(k => alerts[k] === true) ? 'warning' : '';
}

export function parseLine(line, source = 'serial', receivedAt = Date.now()) {
  if (typeof line !== 'string' || line.length > 16384) throw new PacketError('Gói tin vượt quá 16 KB.');
  let raw;
  try { raw = JSON.parse(line); } catch { throw new PacketError('Không đọc được JSON.'); }
  return normalizePacket(raw, source, receivedAt);
}

// Half-range comparison handles uint32 sequence wrap; boot_id separates restarts.
export function sequenceDecision(previous, next) {
  if (!previous || previous.boot_id !== next.boot_id) return 'accept';
  const distance = (next.seq - previous.seq) >>> 0;
  if (distance === 0) return 'duplicate';
  return distance < 2147483648 ? 'accept' : 'old';
}
export function connectionState(lastReceivedAt, now = Date.now(), staleMs = 6000, lostMs = 15000) {
  if (!lastReceivedAt) return 'waiting';
  const age = Math.max(0, now - lastReceivedAt);
  return age >= lostMs ? 'lost' : age >= staleMs ? 'stale' : 'live';
}

export class TelemetryStore {
  constructor() { this.nodes = new Map(); this.retired = new Map(); }
  ingest(packet) {
    const key = `${packet.source}:${packet.boat_id}`;
    const previous = this.nodes.get(key);
    const retired = this.retired.get(key) ?? new Set();
    if (retired.has(packet.boot_id)) return { accepted: false, reason: 'old-boot' };
    const decision = sequenceDecision(previous?.packet, packet);
    if (decision !== 'accept') return { accepted: false, reason: decision };
    if (previous && previous.packet.boot_id !== packet.boot_id) { retired.add(previous.packet.boot_id); this.retired.set(key, retired); }
    const lastFix = packet.gps_valid === true ? { lat: packet.lat, lon: packet.lon, age_ms: packet.gps_age_ms, received_at: packet.received_at } : previous?.lastFix ?? null;
    const track = [...(previous?.track ?? [])];
    if (packet.gps_valid === true) track.push([packet.lat, packet.lon]);
    const series = [...(previous?.series ?? []), { t: packet.received_at, roll: packet.roll_deg, pitch: packet.pitch_deg, temperature: packet.temperature_c }].filter(s => s.t >= packet.received_at - 180000).slice(-180);
    const node = { packet, lastFix, track: track.slice(-240), series };
    this.nodes.set(key, node);
    return { accepted: true, node, previous };
  }
  get(source, boatId = 'BS-01') { return this.nodes.get(`${source}:${boatId}`) ?? null; }
}

export function eventChanges(previous, next) {
  const events = [];
  for (const [key, config] of Object.entries(ALERTS)) {
    const before = previous?.alerts[key] ?? null;
    const after = next.alerts[key];
    if (after === true && before !== true) events.push({ type: key, label: `${config.label} được kích hoạt`, level: config.level });
    if (before === true && after === false) events.push({ type: `${key}_clear`, label: `${config.label} đã kết thúc`, level: 'info' });
  }
  if (previous && previous.boot_id !== next.boot_id) events.push({ type: 'reboot', label: 'Tàu khởi động lại', level: 'info' });
  if (!previous || (previous.pump_command !== next.pump_command && next.pump_command != null)) {
    if (next.pump_command != null) events.push({ type: 'pump', label: `Lệnh bơm: ${next.pump_command ? 'BẬT' : 'TẮT'}`, level: 'info' });
  }
  if (previous?.gps_valid === true && next.gps_valid === false) events.push({ type: 'gps_lost', label: 'GPS mất tín hiệu', level: 'warning' });
  if (previous?.gps_valid === false && next.gps_valid === true) events.push({ type: 'gps_restored', label: 'GPS có tín hiệu trở lại', level: 'info' });
  for (const sensor of SENSORS) if (['error', 'missing'].includes(next.sensor_status[sensor]) && previous?.sensor_status[sensor] !== next.sensor_status[sensor]) events.push({ type: 'sensor_error', label: `Lỗi cảm biến ${sensor}`, level: 'warning' });
  return events;
}
