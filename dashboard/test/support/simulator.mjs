// Test fixtures only. This module is not served or imported by the application.
export const SCENARIOS = [
  { id: 'normal', label: 'Bình thường', icon: 'boat', description: 'Theo dõi hành trình ổn định' },
  { id: 'water', label: 'Nước dâng', icon: 'water', description: 'LOW, HIGH và lệnh bơm' },
  { id: 'sos', label: 'SOS', icon: 'sos', description: 'Tín hiệu cầu cứu khẩn cấp' },
  { id: 'tilt', label: 'Nghiêng / lật', icon: 'tilt', description: 'Góc nghiêng lớn' },
  { id: 'smoke', label: 'Khói / nhiệt', icon: 'smoke', description: 'Hai cảnh báo độc lập' },
  { id: 'gps', label: 'Mất GPS', icon: 'pin-off', description: 'Giữ vị trí hợp lệ cuối' },
  { id: 'link', label: 'Mất liên lạc', icon: 'signal-off', description: 'Ngừng phát gói tin' },
  { id: 'multi', label: 'Lỗi đồng thời', icon: 'layers', description: 'SOS, nước HIGH và nghiêng' },
  { id: 'sensor', label: 'Lỗi cảm biến', icon: 'sensor', description: 'Dữ liệu thiếu và lỗi' },
];
export class Simulator {
  constructor(onPacket) { this.onPacket = onPacket; this.reset(); }
  reset() {
    this.pause(); this.bootId = `sim-${Date.now().toString(36)}`; this.seq = 0; this.startedAt = Date.now(); this.scenario = 'normal'; this.phase = 0;
    this.values = { roll_deg: 3, pitch_deg: 1, temperature_c: 31, smoke_raw: 280, water_low: false, water_high: false, sos: false, auto_mode: true, pump_command: false, gps_valid: true, tilt: false, capsize: false, smoke: false, high_temperature: false };
  }
  select(id) {
    const running = this.running;
    this.reset(); this.scenario = id;
    const v = this.values;
    if (id === 'water') Object.assign(v, { water_low: true, water_high: true, pump_command: true });
    if (id === 'sos') v.sos = true;
    if (id === 'tilt') Object.assign(v, { roll_deg: 68, pitch_deg: 18, tilt: true, capsize: true });
    if (id === 'smoke') Object.assign(v, { smoke_raw: 1780, temperature_c: 64, smoke: true, high_temperature: true });
    if (id === 'gps') v.gps_valid = false;
    if (id === 'multi') Object.assign(v, { water_low: true, water_high: true, sos: true, roll_deg: 32, tilt: true });
    if (running) this.start();
  }
  packet() {
    const v = this.values;
    this.phase += 0.11;
    const sensorError = this.scenario === 'sensor';
    const offset = this.seq * 0.000006;
    return {
      version: 1, boat_id: 'BS-01', boot_id: this.bootId, seq: this.seq++, uptime_ms: Date.now() - this.startedAt,
      alerts: { sos: v.sos, high_water: v.water_high, tilt: sensorError ? null : v.tilt, capsize: sensorError ? null : v.capsize, smoke: sensorError ? null : v.smoke, high_temperature: v.high_temperature },
      water_low: v.water_low, water_high: v.water_high, auto_mode: v.auto_mode,
      // Pump state is an explicit simulation input. No fire/capsize policy is implied.
      pump_command: v.pump_command,
      roll_deg: sensorError ? null : +(v.roll_deg + Math.sin(this.phase) * 1.4).toFixed(1), pitch_deg: sensorError ? null : +(v.pitch_deg + Math.cos(this.phase * .8) * .7).toFixed(1),
      smoke_raw: sensorError ? null : Math.round(v.smoke_raw + Math.sin(this.phase) * 8), temperature_c: +(v.temperature_c + Math.sin(this.phase * .3) * .2).toFixed(1),
      gps_valid: v.gps_valid, lat: v.gps_valid ? 10.325 + offset : null, lon: v.gps_valid ? 107.055 + offset * .7 : null, gps_age_ms: v.gps_valid ? 200 : null,
      rssi_dbm: -68 - Math.round(Math.sin(this.phase) * 3), snr_db: 8.5,
      sensor_status: { imu: sensorError ? 'error' : 'ok', water_low: 'ok', water_high: 'ok', smoke: sensorError ? 'missing' : 'ok', temperature: 'ok', gps: 'ok' },
    };
  }
  tick() { if (this.scenario !== 'link') this.onPacket(this.packet()); }
  start() { if (this.running) return; this.running = true; this.tick(); this.timer = setInterval(() => this.tick(), 1000); }
  pause() { if (this.timer) clearInterval(this.timer); this.timer = null; this.running = false; }
}
