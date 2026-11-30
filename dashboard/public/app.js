import { ALERTS, normalizePacket, parseLine, TelemetryStore, connectionState, inclineDeg, tileState } from './lib/protocol.js';
import { SerialInput } from './lib/serial.js';
import { icon, boatLogo } from './lib/icons.js';
import { authView, shellView, overviewView, historyView, settingsView, escape as esc } from './lib/views.js';
import { drawChart } from './lib/charts.js';

const $ = selector => document.querySelector(selector);
const setText = (selector, value) => { const node = $(selector); if (node) node.textContent = value; };
const setHTML = (selector, value) => { const node = $(selector); if (node) node.innerHTML = value; };
const number = (n, digits = 1) => n == null ? '—' : n.toLocaleString('vi-VN', { maximumFractionDigits: digits });
const seconds = ms => ms < 1000 ? 'vừa xong' : ms < 60000 ? `${Math.floor(ms / 1000)} giây trước` : ms < 3600000 ? `${Math.floor(ms / 60000)} phút trước` : `${Math.floor(ms / 3600000)} giờ trước`;
const time = n => new Date(n).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const date = n => new Date(n).toLocaleDateString('vi-VN');
const sourceName = () => 'USB trạm bờ';
const levels = { critical: 'Khẩn cấp', warning: 'Cảnh báo', info: 'Thông tin' };
// Viewport/reference landmark only. Never supplied to telemetry or lastFix.
// UIT building A: OpenStreetMap way/259211695 (approximate footprint center).
const DEFAULT_MAP_CENTER = [10.8705154, 106.8029623];
const DEFAULT_MAP_ZOOM = 17;
const DEFAULT_GOOGLE_MAP_URL = 'https://www.google.com/maps/embed?origin=mfe&pb=!1m10!1m8!1m3!1d3918.2244736895113!2d106.8029623!3d10.8705154!3m2!1i1024!2i768!4f13.1!6i17!3m1!1svi!5m1!1svi';
const saved = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const state = {
  user: null, source: 'serial', page: 'overview', store: new TelemetryStore(), lastLiveAlerts: {}, activeBoat: { serial: null },
  baud: saved('bs-baud', 115200), follow: saved('bs-follow', true), sound: saved('bs-sound', false),
  filters: { date: '', source: 'serial', level: 'all', search: '', page: 1 }, events: [], selectedEvent: null, recent: [],
  serialConnectedAt: 0, serialPackets: 0, serialErrors: 0, duplicates: 0, logs: [], map: null, marker: null, trail: null, tiles: null, googleMapReady: false,
  tileFailed: false, online: navigator.onLine, inFlight: false, linkRecorded: new Set(), historyRequest: 0,
  generation: 0, resetting: false,
};
let needsSetup = false, pollTimer = null, lastErrorAt = 0;
const root = $('#app');
function toast(message, error = false, durationMs = 5000) {
  const t = document.createElement('div'); t.className = `toast ${error ? 'error' : ''}`; t.textContent = message;
  $('#toasts').replaceChildren(t); setTimeout(() => t.remove(), durationMs);
}
async function api(path, data, timeoutMs = 6000) {
  const response = await fetch(path, { method: data === undefined ? 'GET' : 'POST', headers: data === undefined ? {} : { 'Content-Type': 'application/json', 'X-BoatSafety': '1' }, body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(timeoutMs) });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && state.user) { await leave(); showAuth(false); }
    throw new Error(result.error ?? 'Không thể kết nối với máy chủ.');
  }
  return result;
}
const serial = new SerialInput(line => {
  if (state.resetting) return;
  logPacket(line);
  let packet;
  try { packet = parseLine(line); } catch (error) { serialError(error.message); return; }
  receive(packet, 'serial');
}, connected => {
  if (connected) { state.serialConnectedAt = Date.now(); toast('Đã kết nối thiết bị USB.', false, 1200); }
  else toast('Thiết bị USB đã ngắt kết nối.');
  updateTelemetry(); updateSettings();
}, serialError);

function serialError(message) { state.serialErrors++; logPacket(message, true); updateSettings(); }
function logPacket(text, error = false) { state.logs.unshift({ text: String(text).slice(0, 16384), time: Date.now(), error }); state.logs = state.logs.slice(0, 60); paintPacketLog(); }
function currentNode() { return state.activeBoat.serial ? state.store.get('serial', state.activeBoat.serial) : null; }
function currentLink() {
  if (!serial.connected) return 'disconnected';
  const receivedAt = currentNode()?.packet.received_at;
  if (!receivedAt || receivedAt < state.serialConnectedAt) return 'waiting';
  return connectionState(receivedAt);
}
const pendingPackets = [];
let draining = false;
function receive(raw, source) {
  if (!state.user || state.resetting) return;
  if (pendingPackets.length >= 500) { if (source === 'serial') serialError('Bộ đệm nhận đầy. Một gói tin bị bỏ qua.'); return; }
  pendingPackets.push({ raw, source, at: Date.now(), session: state.serialConnectedAt });
  drainPackets();
}
// A serial line that waited too long in the queue (slow API) or belongs to an earlier USB
// session must not be shown as live data: the server stamps the time it PROCESSES a packet.
const MAX_QUEUE_AGE_MS = 4000;
async function drainPackets() {
  if (draining) return;
  draining = true;
  try {
    while (pendingPackets.length && state.user && !state.resetting) {
      const p = pendingPackets.shift();
      if (p.source === 'serial' && (p.session !== state.serialConnectedAt || Date.now() - p.at > MAX_QUEUE_AGE_MS)) {
        state.staleDropped = (state.staleDropped ?? 0) + 1;
        logPacket(`Bỏ gói cũ trong hàng đợi (${Math.round((Date.now() - p.at) / 1000)} s hoặc phiên USB trước)`, true);
        continue;
      }
      await transmit(p.raw, p.source, p.at, p.session);
    }
  } finally { draining = false; }
}
async function transmit(raw, source, lineAt = Date.now(), session = state.serialConnectedAt) {
  if (!state.user || state.resetting) return;
  const generation = state.generation;
  try { normalizePacket(raw, source); } catch (error) { if (source === 'serial') serialError(error.message); return; }
  state.inFlight = true;
  try {
    const result = await api('/api/telemetry', { packet: raw, source, generation, line_at: lineAt });
    if (!state.user || state.resetting || generation !== state.generation) return;
    if (!result.accepted) { if (source === 'serial') state.duplicates++; return; }
    // Live state uses the time the serial LINE arrived, not when the API answered, so a slow
    // response (or one from a previous USB session) can never look like fresh data.
    const late = source === 'serial' && (session !== state.serialConnectedAt || Date.now() - lineAt > MAX_QUEUE_AGE_MS);
    if (source === 'serial') result.packet.received_at = Math.min(result.packet.received_at, lineAt);
    const change = state.store.ingest(result.packet);
    if (!change.accepted) return;
    state.activeBoat[source] ??= result.packet.boat_id;
    if (source === 'serial') state.serialPackets++;
    state.linkRecorded.delete(`${source}:${result.packet.boat_id}`);
    if (late) logPacket('Gói được xử lý trễ: hiển thị theo thời điểm nhận thực tế, không coi là trực tiếp', true);
    // Beep on a rising alert compared with the last LIVE packet (late packets never consume it).
    if (!late) {
      const before = state.lastLiveAlerts?.[source];
      if (state.sound && Object.keys(ALERTS).some(k => result.packet.alerts[k] === true && before?.[k] !== true)) beep();
      (state.lastLiveAlerts ??= {})[source] = result.packet.alerts;
    }
    updateTelemetry(); updateSettings();
  } catch (error) {
    if (Date.now() - lastErrorAt > 10000 && state.user) { toast(error.message, true); lastErrorAt = Date.now(); }
  } finally { state.inFlight = false; }
}
function beep() {
  try {
    const Audio = window.AudioContext || window.webkitAudioContext; if (!Audio) return;
    const ctx = new Audio(), oscillator = ctx.createOscillator(), gain = ctx.createGain();
    oscillator.type = 'sine'; oscillator.frequency.setValueAtTime(660, ctx.currentTime);
    gain.gain.setValueAtTime(0, ctx.currentTime); gain.gain.linearRampToValueAtTime(.08, ctx.currentTime + .02); gain.gain.linearRampToValueAtTime(0, ctx.currentTime + .3);
    oscillator.connect(gain); gain.connect(ctx.destination); oscillator.start(); oscillator.stop(ctx.currentTime + .35); oscillator.onended = () => ctx.close();
  } catch {}
}

function showAuth(setup) {
  needsSetup = setup; root.innerHTML = authView(setup); document.title = `${setup ? 'Tạo tài khoản' : 'Đăng nhập'} · BoatSafety`;
  $('#toggle-password').onclick = () => { const input = $('#auth-form [name=password]'); input.type = input.type === 'password' ? 'text' : 'password'; $('#toggle-password').setAttribute('aria-label', input.type === 'password' ? 'Hiện mật khẩu' : 'Ẩn mật khẩu'); };
  $('#auth-form').onsubmit = async event => {
    event.preventDefault(); const form = event.currentTarget; const values = Object.fromEntries(new FormData(form)); const button = form.querySelector('[type=submit]');
    if (setup && values.password !== values.confirm) { setText('#auth-error', 'Mật khẩu xác nhận chưa khớp.'); return; }
    button.disabled = true; setText('#auth-error', '');
    try { const result = await api(setup ? '/api/auth/setup' : '/api/auth/login', values); await enter(result.user); }
    catch (error) { setText('#auth-error', error.message); button.disabled = false; }
  };
}
async function enter(user) {
  state.user = user; state.store = (state.lastLiveAlerts = {}, new TelemetryStore()); state.source = 'serial'; state.activeBoat = { serial: null };
  try {
    for (const source of ['serial']) {
      const result = await api(`/api/samples?source=${source}`);
      state.generation = result.generation ?? 0;
      for (const packet of result.packets) { state.store.ingest(packet); state.activeBoat[source] = packet.boat_id; }
      for (const fix of result.last_fix_packets ?? []) {
        const node = state.store.get(source, fix.boat_id);
        if (node && (!node.lastFix || fix.received_at > node.lastFix.received_at)) node.lastFix = { lat: fix.lat, lon: fix.lon, age_ms: fix.gps_age_ms, received_at: fix.received_at };
      }
    }
  } catch (error) { toast(error.message, true); }
  const desired = location.hash.slice(1); state.page = ['overview', 'history', 'settings'].includes(desired) ? desired : 'overview';
  root.innerHTML = shellView(user, state.page);
  const navLabels = { overview: 'Tổng quan', history: 'Lịch sử', settings: 'Thiết bị' };
  document.querySelectorAll('[data-page]').forEach(link => link.setAttribute('aria-label', navLabels[link.dataset.page]));
  $('#account-button').setAttribute('aria-label', 'Tài khoản');
  $('#logout-button').setAttribute('aria-label', 'Đăng xuất');
  $('#logout-button').onclick = async () => { try { await api('/api/auth/logout', {}); await leave(); showAuth(false); } catch (e) { toast(e.message, true); } };
  $('#account-button').onclick = accountDialog;
  renderPage(); await refreshRecent();
  clearInterval(pollTimer); pollTimer = setInterval(tick, 1000);
}
async function leave() {
  clearInterval(pollTimer); pollTimer = null;
  if (serial.connected) await serial.disconnect();
  if (state.map) { state.map.remove(); state.map = null; }
  state.user = null; pendingPackets.length = 0; state.store = (state.lastLiveAlerts = {}, new TelemetryStore()); state.recent = []; state.events = []; state.logs = []; state.selectedEvent = null;
  state.serialPackets = 0; state.serialErrors = 0; state.duplicates = 0; state.linkRecorded.clear();
  const dialog = $('#account-dialog'); if (dialog.open) dialog.close();
}
function renderPage() {
  if (!state.user) return;
  if (state.map) { state.map.remove(); state.map = null; state.marker = null; state.trail = null; }
  state.page = ['overview', 'history', 'settings'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
  const names = { overview: 'Tổng quan', history: 'Lịch sử', settings: 'Thiết bị' };
  document.title = `${names[state.page]} · BoatSafety`;
  setText('#breadcrumb-page', names[state.page]);
  document.querySelectorAll('[data-page]').forEach(link => { const active = link.dataset.page === state.page; link.classList.toggle('active', active); if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
  const content = $('#page-content');
  if (state.page === 'overview') {
    content.innerHTML = overviewView(); initMap();
    $('#chart-kind').onchange = updateTelemetry;
    $('#map-center').onclick = () => { state.follow = true; const fix = currentNode()?.lastFix; if (fix) state.map?.setView([fix.lat, fix.lon], 13); else if ($('#gps-map-placeholder')) $('#gps-map-placeholder').src = DEFAULT_GOOGLE_MAP_URL; };
  }
  if (state.page === 'history') { content.innerHTML = historyView(state.filters); bindHistory(); refreshHistory(); }
  if (state.page === 'settings') { content.innerHTML = settingsView(state.baud, SerialInput.supported()); bindSettings(); }
  updateTelemetry(); updateSettings();
}
window.addEventListener('hashchange', renderPage);

function initMap() {
  state.tileFailed = !navigator.onLine;
  state.googleMapReady = false;
  const placeholder = $('#gps-map-placeholder');
  if (placeholder) {
    placeholder.hidden = true;
    placeholder.onload = () => {
      if (placeholder !== $('#gps-map-placeholder')) return;
      try { if (placeholder.contentDocument?.URL === 'about:blank') return; } catch {}
      state.googleMapReady = true; updateMap();
    };
    placeholder.onerror = () => { if (placeholder === $('#gps-map-placeholder')) { state.googleMapReady = false; updateMap(); } };
    placeholder.src = DEFAULT_GOOGLE_MAP_URL;
  }
  if (!window.L || !$('#vessel-map')) return;
  state.marker = null; state.trail = null;
  const node = currentNode(); const center = node?.lastFix ? [node.lastFix.lat, node.lastFix.lon] : DEFAULT_MAP_CENTER;
  state.map = L.map('vessel-map', { zoomControl: true, attributionControl: true }).setView(center, node?.lastFix ? 12 : DEFAULT_MAP_ZOOM);
  state.tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>' });
  state.tiles.on('tileerror', () => { state.tileFailed = true; updateMap(); });
  state.tiles.on('tileload', () => { if (navigator.onLine) { state.tileFailed = false; updateMap(); } });
  if (navigator.onLine) state.tiles.addTo(state.map);
  state.map.on('dragstart', () => { state.follow = false; });
}
function updateMap() {
  if (!$('#vessel-map')) return;
  const n = currentNode(), fix = n?.lastFix, link = currentLink();
  const fresh = fix && n?.packet.gps_valid === true && link === 'live' && Date.now() - fix.received_at + fix.age_ms < 10000;
  $('#vessel-map').style.visibility = fix || !state.googleMapReady ? 'visible' : 'hidden';
  $('#vessel-map').closest('.map-wrap').classList.toggle('no-gps', !fix);
  const placeholder = $('#gps-map-placeholder');
  if (placeholder) placeholder.hidden = !!fix || !state.googleMapReady;
  setText('#overview-gps', !fix ? n?.packet.gps_valid === false ? 'Chưa có vị trí' : 'Chưa có dữ liệu' : fresh ? 'Có vị trí hợp lệ' : 'Vị trí cũ');
  const note = $('#map-note');
  if (note) {
    note.textContent = !navigator.onLine ? 'Ngoại tuyến' : !fix ? 'Chưa có tín hiệu GPS' : state.tileFailed ? 'Không tải được nền bản đồ' : '';
    note.classList.toggle('hidden', !!fix && !state.tileFailed && navigator.onLine);
    note.classList.toggle('offline', !navigator.onLine || state.tileFailed);
  }
  setText('#map-coordinates', fix ? `${Math.abs(fix.lat).toFixed(6)}° ${fix.lat >= 0 ? 'N' : 'S'}  /  ${Math.abs(fix.lon).toFixed(6)}° ${fix.lon >= 0 ? 'E' : 'W'}` : '');
  if ($('#map-coordinates')) $('#map-coordinates').hidden = !fix;
  const external = $('#external-map');
  if (external) { external.classList.toggle('disabled', !fix); if (fix) external.href = `https://www.google.com/maps?q=${fix.lat},${fix.lon}`; else external.removeAttribute('href'); }
  const gpsStatus = $('#gps-status');
  if (gpsStatus) { gpsStatus.className = fix ? fresh ? 'valid' : 'stale' : ''; gpsStatus.innerHTML = `<span class="pulse-dot"></span>${!fix ? 'Chưa có vị trí GPS' : fresh ? 'GPS hợp lệ' : 'Vị trí cuối đã biết'}`; }
  setText('#gps-age', fix ? `Cập nhật vị trí: ${seconds(Date.now() - fix.received_at + fix.age_ms)}` : 'Cập nhật vị trí: —');
  if (!state.map) return;
  if (!fix) {
    if (state.marker) { state.marker.remove(); state.marker = null; state.map.setView(DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM); }
    if (state.trail) { state.trail.remove(); state.trail = null; }
    if (!state.googleMapReady && state.tiles && navigator.onLine && !state.map.hasLayer(state.tiles)) state.tiles.addTo(state.map);
    return;
  }
  if (state.tiles && navigator.onLine && !state.map.hasLayer(state.tiles)) state.tiles.addTo(state.map);
  if (!state.marker) { state.map.setView([fix.lat, fix.lon], 12); state.marker = L.marker([fix.lat, fix.lon], { icon: L.divIcon({ className: 'boat-marker', html: `<span>${icon('boat')}</span>`, iconSize: [36, 36], iconAnchor: [18, 18] }) }).addTo(state.map); }
  else state.marker.setLatLng([fix.lat, fix.lon]);
  state.marker.setOpacity(fresh ? 1 : .55);
  if (!state.trail) state.trail = L.polyline(n.track, { color: '#4b657d', weight: 2, dashArray: '5 6', opacity: .7 }).addTo(state.map);
  else state.trail.setLatLngs(n.track);
  if (state.follow && !state.map.getBounds().pad(-.3).contains([fix.lat, fix.lon])) state.map.panTo([fix.lat, fix.lon], { animate: false });
}
window.addEventListener('offline', () => { state.tileFailed = true; updateMap(); });
window.addEventListener('online', () => { state.tileFailed = false; if (state.map && state.tiles && !state.map.hasLayer(state.tiles)) state.tiles.addTo(state.map); else state.tiles?.redraw(); if (!currentNode()?.lastFix && $('#gps-map-placeholder')) $('#gps-map-placeholder').src = DEFAULT_GOOGLE_MAP_URL; updateMap(); });

function updateTelemetry() {
  if (!state.user) return;
  const node = currentNode(), p = node?.packet, link = currentLink();
  const statuses = { disconnected: 'Chưa xác định', waiting: 'Chờ gói tin', live: 'Đang nhận dữ liệu', stale: 'Dữ liệu đã cũ', lost: 'Mất liên lạc' };
  setText('#overview-usb', serial.connected ? 'Đã kết nối' : 'Chưa kết nối');
  setText('#overview-link', statuses[link]);
  setText('#vessel-name', p?.boat_id ?? '—');
  setText('#last-received', p ? time(p.received_at) : '—');
  if ($('#last-received')) $('#last-received').title = p ? `${date(p.received_at)} ${time(p.received_at)}` : '';
  setText('#radio-value', p ? `${p.rssi_dbm == null ? '—' : `${p.rssi_dbm} dBm`} / ${p.snr_db == null ? '—' : `${number(p.snr_db)} dB`}` : '— / —');
  setText('#sequence-value', p ? `#${p.seq}` : '—');
  for (const level of ['low', 'high']) {
    const value = p?.[`water_${level}`];
    setText(`#water-${level}`, value == null ? '—' : value ? 'Có nước' : 'Khô');
    const dot = $(`#water-${level}-dot`); if (dot) dot.className = `float-dot ${value === true ? level === 'high' ? 'high' : 'wet' : ''}`;
  }
  setText('#water-note', !p ? 'Chưa có dữ liệu' : p.water_high === true && p.water_low === false ? 'Tín hiệu LOW/HIGH mâu thuẫn' : p.water_low == null || p.water_high == null ? 'Thiếu dữ liệu cảm biến' : 'Phao LOW / HIGH');
  setText('#pump-value', p?.pump_command == null ? '—' : p.pump_command ? 'BẬT' : 'TẮT');
  setText('#auto-mode', p?.auto_mode == null ? '' : p.auto_mode ? 'AUTO' : 'OFF');
  if ($('#auto-mode')) $('#auto-mode').hidden = p?.auto_mode == null;
  setText('#pump-note', p?.pump_command == null ? 'Chưa có dữ liệu' : 'Lệnh điều khiển tại tàu');
  setText('#roll-value', p?.roll_deg == null ? '—' : `${number(p.roll_deg)}°`);
  setText('#pitch-value', p?.pitch_deg == null ? '—' : `${number(p.pitch_deg)}°`);
  setText('#imu-note', p?.sensor_status.imu === 'error' ? 'Cảm biến IMU lỗi' : p?.sensor_status.imu === 'ok' ? 'MPU6050' : 'Chưa có dữ liệu IMU');
  setText('#temperature-value', number(p?.temperature_c)); setText('#smoke-value', number(p?.smoke_raw, 0));
  setText('#environment-note', !p ? 'Chưa có dữ liệu' : p.smoke_raw == null || p.temperature_c == null ? 'Cảm biến thiếu hoặc lỗi' : 'MQ-2 / DHT11');
  for (const tile of ['water', 'tilt', 'env']) {
    const el = $(`#inst-${tile}`); if (el) el.dataset.state = tileState(p?.alerts, tile);
  }
  const inc = inclineDeg(p?.roll_deg, p?.pitch_deg);
  const fill = $('#incline-fill');
  if (fill) {
    fill.style.width = inc == null ? '0%' : `${Math.min(100, inc / 90 * 100)}%`;
    fill.dataset.level = inc == null ? '' : inc >= 75 ? 'danger' : inc >= 20 ? 'warning' : 'ok';
  }
  setText('#incline-text', inc == null ? 'Góc tổng —' : `Góc tổng ${number(inc)}°${inc > 90 ? ' (quá 90°: gần úp ngược)' : ''} · ngưỡng nghiêng 20° / lật 75°`);
  paintAlerts(p, link); updateMap();
  if ($('#overview-chart')) {
    const kind = $('#chart-kind').value; drawChart($('#overview-chart'), node?.series ?? [], kind === 'temperature' ? ['temperature'] : ['roll', 'pitch']);
    setHTML('#chart-legend', kind === 'temperature' ? '<span class="legend roll">Nhiệt độ</span><span class="muted">3 phút gần nhất</span>' : '<span class="legend roll">Roll</span><span class="legend pitch">Pitch</span><span class="muted">3 phút gần nhất</span>');
  }
  paintRecent();
}
const ALERT_SENSORS = { tilt: ['imu'], capsize: ['imu'], flood_tilt: ['imu', 'water_high'], high_water: ['water_high'], water_not_receding: ['water_high'], water_sensor_fault: ['water_low', 'water_high'], smoke: ['smoke'], fire: ['smoke', 'temperature'], high_temperature: ['temperature'] };
function paintAlerts(p, link) {
  const strip = $('#alert-strip'); if (!strip) return;
  if (!p) { strip.className = 'alert-strip neutral'; strip.textContent = serial.connected ? 'Đã kết nối USB. Đang chờ gói tin từ tàu.' : 'Chưa kết nối trạm bờ.'; return; }
  const active = Object.entries(ALERTS).filter(([k]) => p.alerts[k] === true);
  const unknown = Object.values(p.alerts).some(v => v == null) || Object.values(p.sensor_status).some(v => v !== 'ok');
  const stale = ['lost', 'stale', 'disconnected', 'waiting'].includes(link);
  if (active.length) {
    // ALERTS order = priority; the first critical one is the headline, related flags follow.
    const critical = active.filter(([, c]) => c.level === 'critical'), warning = active.filter(([, c]) => c.level !== 'critical');
    // The boat keeps an active alert when its sensor drops out; say so on the card.
    const held = k => (ALERT_SENSORS[k] ?? []).some(s => p.sensor_status?.[s] !== 'ok');
    const card = ([k, c], primary = false) => `<div class="alert-card ${c.level}${primary ? ' primary' : ''}">${icon(c.icon)}<div><strong>${esc(c.label)}</strong><small>${esc(c.action)}</small>${held(k) ? '<em class="held-tag">Giữ từ lần đo cuối – cảm biến liên quan đang mất dữ liệu</em>' : ''}</div></div>`;
    const [head, ...rest] = [...critical, ...warning];
    strip.className = `alert-strip alert-board ${critical.length ? 'danger' : 'warning'}`;
    strip.innerHTML = `<div class="alert-head"><span>${icon('sos')} ${esc(head[1].label).toUpperCase()}${rest.length ? ` <small class="alert-count">+ ${rest.length} cờ khác đang bật (${rest.filter(([, c]) => c.level === 'critical').length} nguy hiểm, ${rest.filter(([, c]) => c.level !== 'critical').length} cảnh báo)</small>` : ''}</span><span class="alert-meta">${stale ? 'Dữ liệu cũ – giá trị tại lần nhận cuối' : `Cập nhật ${time(p.received_at)}`}${link === 'lost' ? ' · MẤT LIÊN LẠC' : ''}${p.pump_command == null ? '' : ` · Lệnh bơm: ${p.pump_command ? 'BẬT' : 'TẮT'}`}</span></div><div class="alert-cards">${card(head, true)}${rest.map(a => card(a)).join('')}</div>`;
  } else if (link === 'lost') { strip.className = 'alert-strip danger'; strip.innerHTML = `<span>${icon('signal-off')} Mất liên lạc với tàu</span><span>Đang hiển thị dữ liệu cuối đã nhận</span>`; }
  else if (stale) { strip.className = 'alert-strip neutral'; strip.innerHTML = `<span>${link === 'disconnected' ? 'USB chưa kết nối' : link === 'waiting' ? 'Đang chờ gói tin mới' : 'Dữ liệu đã cũ'}</span><span>Giá trị tại lần nhận cuối</span>`; }
  else if (unknown) { strip.className = 'alert-strip warning'; strip.innerHTML = `<span>${icon('sensor')} Một số cảm biến chưa có dữ liệu</span><span>Kiểm tra trạng thái cảm biến</span>`; }
  else { strip.className = 'alert-strip'; strip.innerHTML = `<span>${icon('check')} Chưa ghi nhận cảnh báo</span><span>Đang theo dõi tàu</span>`; }
}
function paintRecent() {
  if (!$('#recent-events')) return;
  setHTML('#recent-events', state.recent.length ? state.recent.slice(0, 5).map(e => `<a class="recent-event" href="#history"><span class="event-dot ${esc(e.level)}"></span><time>${time(e.received_at)}</time><span>${esc(e.label)}</span></a>`).join('') : '<div class="empty-small">Chưa có sự kiện</div>');
}
async function refreshRecent() { if (!state.user || state.resetting) return; const generation = state.generation; try { const r = await api(`/api/events?source=${state.source}`); if (!state.user || state.resetting || generation !== state.generation) return; state.recent = r.rows; paintRecent(); } catch {} }

function historyQuery() {
  const p = new URLSearchParams(); for (const [k, v] of Object.entries(state.filters)) if (v && v !== 'all') p.set(k, v); return p.toString();
}
function bindHistory() {
  for (const key of ['date', 'level']) $(`#history-${key}`).onchange = event => { state.filters[key] = event.target.value; state.filters.page = 1; refreshHistory(); };
  let debounce; $('#history-search').oninput = event => { state.filters.search = event.target.value; state.filters.page = 1; clearTimeout(debounce); debounce = setTimeout(refreshHistory, 250); };
  $('#history-prev').onclick = () => { if (state.filters.page > 1) { state.filters.page--; refreshHistory(); } };
  $('#history-next').onclick = () => { state.filters.page++; refreshHistory(); };
  $('#history-refresh').onclick = refreshHistory;
  $('#export-csv').onclick = () => { const link = document.createElement('a'); link.href = `/api/events.csv?${historyQuery()}`; link.download = 'BoatSafety-history.csv'; link.click(); };
}
async function refreshHistory() {
  if (!state.user || state.page !== 'history') return;
  const request = ++state.historyRequest;
  try {
    const result = await api(`/api/events?${historyQuery()}`);
    if (state.resetting || state.page !== 'history' || request !== state.historyRequest) return;
    state.events = result.rows;
    for (const [name, field] of [['total', 'total'], ['sos', 'sos'], ['water', 'high_water'], ['link', 'link_lost']]) setText(`#stat-${name}`, result.stats[field] ?? 0);
    setHTML('#history-rows', result.rows.length ? result.rows.map(e => `<tr data-event-id="${e.id}" tabindex="0" role="button" aria-label="${esc(e.label)}"><td>${time(e.received_at)}<small>${date(e.received_at)}</small></td><td>${esc(e.label)}</td><td><span class="severity ${esc(e.level)}"><span class="event-dot ${esc(e.level)}"></span>${levels[e.level]}</span></td></tr>`).join('') : '<tr><td colspan="3"><div class="empty-state">'+icon('history')+'<h3>Chưa có sự kiện</h3><p>Sự kiện sẽ được lưu khi nhận dữ liệu từ tàu.</p></div></td></tr>');
    const start = result.stats.total ? (result.page - 1) * result.limit + 1 : 0;
    setText('#history-range', `${start}–${Math.min(result.page * result.limit, result.stats.total)} / ${result.stats.total} sự kiện`);
    setText('#history-page', result.page); $('#history-prev').disabled = result.page <= 1; $('#history-next').disabled = result.page * result.limit >= result.stats.total;
    document.querySelectorAll('[data-event-id]').forEach(row => { const select = () => selectEvent(Number(row.dataset.eventId)); row.onclick = select; row.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); } }; });
    if (state.selectedEvent && result.rows.some(e => e.id === state.selectedEvent)) selectEvent(state.selectedEvent);
    else if (result.rows.length) selectEvent(result.rows[0].id);
    else setHTML('#event-detail', '<div class="empty-state">'+icon('history')+'<h3>Chi tiết sự kiện</h3><p>Chọn một sự kiện để xem thông tin.</p></div>');
  } catch (error) { toast(error.message, true); }
}
function selectEvent(id) {
  const e = state.events.find(e => e.id === id); if (!e) return;
  state.selectedEvent = id; const p = e.packet;
  document.querySelectorAll('[data-event-id]').forEach(row => row.classList.toggle('selected', Number(row.dataset.eventId) === id));
  setHTML('#event-detail', `<h2>Chi tiết sự kiện</h2><span class="severity ${esc(e.level)}"><span class="event-dot ${esc(e.level)}"></span>${levels[e.level]}</span><p class="detail-label">${esc(e.label)}</p><div class="detail-fields"><div><small>THỜI GIAN</small><strong>${time(e.received_at)}</strong></div><div><small>NGÀY</small><strong>${date(e.received_at)}</strong></div><div><small>TÀU</small><strong>${esc(e.boat_id)}</strong></div><div><small>NGUỒN</small><strong>${sourceName(e.source)}</strong></div></div><div class="detail-readings"><div><span>Roll</span><strong>${number(p.roll_deg)}°</strong></div><div><span>Pitch</span><strong>${number(p.pitch_deg)}°</strong></div><div><span>Nhiệt độ</span><strong>${number(p.temperature_c)}°</strong></div></div><div class="detail-fields"><div><small>LỆNH BƠM</small><strong>${p.pump_command == null ? 'Không rõ' : p.pump_command ? 'BẬT' : 'TẮT'}</strong></div><div><small>GPS</small><strong>${p.gps_valid == null ? 'Không rõ' : p.gps_valid ? 'Hợp lệ' : 'Không có vị trí'}</strong></div></div>`);
  setText('#event-detail .detail-readings>div:last-child strong', `${number(p.temperature_c)} °C`);
  const activeAtEvent = Object.entries(ALERTS).filter(([k]) => p.alerts?.[k] === true);
  $('#event-detail').insertAdjacentHTML('beforeend', `<div class="detail-alerts"><small>CẢNH BÁO ĐANG CÓ LÚC ĐÓ</small>${activeAtEvent.length ? activeAtEvent.map(([, c]) => `<div class="alert-card ${c.level}">${icon(c.icon)}<div><strong>${esc(c.label)}</strong><small>${esc(c.action)}</small></div></div>`).join('') : '<p class="muted">Không có</p>'}</div>`);
}

function bindSettings() {
  $('#connect-usb').onclick = async () => {
    const button = $('#connect-usb'); button.disabled = true;
    try { await serial.connect(state.baud); }
    catch (error) { if (error.name !== 'NotFoundError') toast(error.message, true); }
    finally { updateSettings(); }
  };
  $('#disconnect-usb').onclick = async () => { try { await serial.disconnect(); } catch (error) { toast(error.message, true); } updateSettings(); };
  $('#baud-rate').onchange = e => { state.baud = Number(e.target.value); localStorage.setItem('bs-baud', JSON.stringify(state.baud)); };
  $('#follow-vessel').checked = state.follow; $('#alarm-sound').checked = state.sound;
  $('#follow-vessel').onchange = e => { state.follow = e.target.checked; localStorage.setItem('bs-follow', JSON.stringify(state.follow)); };
  $('#alarm-sound').onchange = e => { state.sound = e.target.checked; localStorage.setItem('bs-sound', JSON.stringify(state.sound)); if (state.sound) beep(); };
  $('#settings-account').onclick = accountDialog;
  $('#reset-demo').onclick = resetDemoDialog;
}
function updateSettings() {
  if (!$('#usb-status')) return;
  const status = $('#usb-status'); status.className = `status-chip ${serial.connected ? 'live' : ''}`; status.innerHTML = `<span class="pulse-dot"></span>${serial.connected ? 'Đã kết nối USB' : 'Chưa kết nối'}`;
  const info = serial.port?.getInfo?.(); setText('#usb-device-name', serial.connected ? `Thiết bị ${info?.usbVendorId ? `USB ${info.usbVendorId.toString(16).toUpperCase()}` : 'Serial'} · ${state.baud} baud` : 'Chưa chọn thiết bị');
  $('#connect-usb').disabled = serial.connected || !SerialInput.supported(); $('#disconnect-usb').disabled = !serial.connected; $('#baud-rate').disabled = serial.connected;
  setText('#usb-packets', state.serialPackets); setText('#usb-errors', state.serialErrors); setText('#usb-duplicates', state.duplicates);
  const node = currentNode();
  setText('#usb-last', node ? time(node.packet.received_at) : '—');
  if ($('#usb-last')) $('#usb-last').title = node ? `${date(node.packet.received_at)} ${time(node.packet.received_at)}` : '';
  const link = currentLink(); setText('#usb-boat-state', { disconnected: 'Chưa xác định', waiting: 'Chờ gói tin', live: 'Đang nhận dữ liệu', stale: 'Dữ liệu đã cũ', lost: 'Mất liên lạc' }[link]);
  paintPacketLog();
}
function paintPacketLog() {
  if (!$('#packet-log') || !state.logs.length) return;
  setHTML('#packet-log', state.logs.slice(0, 20).map(log => `<div class="packet-line ${log.error ? 'error' : ''}"><time>${time(log.time)}</time><span>${esc(log.text)}</span></div>`).join(''));
}
function accountDialog() {
  const dialog = $('#account-dialog');
  dialog.classList.remove('reset-dialog');
  dialog.innerHTML = `<div class="section-title"><h2>Tài khoản</h2><button class="icon-button" id="close-account" aria-label="Đóng">${icon('close')}</button></div><p class="muted" style="margin-bottom:24px;font-size:12px">${esc(state.user.name)} · ${esc(state.user.username)}</p><form id="password-form"><label>Mật khẩu hiện tại<input name="currentPassword" type="password" autocomplete="current-password" required maxlength="128"></label><label>Mật khẩu mới<input name="newPassword" type="password" autocomplete="new-password" required minlength="8" maxlength="128"></label><label>Xác nhận mật khẩu mới<input name="confirm" type="password" autocomplete="new-password" required minlength="8" maxlength="128"></label><div class="form-error" id="password-error" role="alert"></div><button class="btn primary" type="submit">Lưu thay đổi</button></form>`;
  $('#close-account').onclick = () => dialog.close();
  $('#password-form').onsubmit = async e => {
    e.preventDefault(); const values = Object.fromEntries(new FormData(e.currentTarget));
    if (values.newPassword !== values.confirm) { setText('#password-error', 'Mật khẩu xác nhận chưa khớp.'); return; }
    const button = e.currentTarget.querySelector('button'); button.disabled = true;
    try { await api('/api/account', values); dialog.close(); toast('Đã cập nhật mật khẩu.'); }
    catch (error) { setText('#password-error', error.message); button.disabled = false; }
  };
  dialog.showModal();
}
const resetChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('boatsafety-data-reset') : null;
if (resetChannel) resetChannel.onmessage = async ({ data }) => {
  if (!state.user || data?.userId !== state.user.id || data.generation <= state.generation) return;
  state.resetting = true; pendingPackets.length = 0;
  if (serial.connected) await serial.disconnect();
  location.reload();
};
function resetDemoDialog() {
  const dialog = $('#account-dialog'); dialog.classList.add('reset-dialog');
  dialog.innerHTML = `<h2>Xóa dữ liệu giám sát?</h2><p>Toàn bộ số đo, lịch sử sự kiện và vị trí đã lưu của tài khoản này sẽ bị xóa. Tài khoản và cấu hình được giữ nguyên.</p><p>Hệ thống sẽ ngắt kết nối USB và tạo bản sao lưu trước khi xóa. Thao tác không thay đổi trạng thái cảnh báo trên thiết bị.</p><div id="reset-error" class="form-error" role="alert"></div><div class="dialog-actions"><button id="cancel-reset" class="btn secondary">Hủy</button><button id="confirm-reset" class="btn primary">Xác nhận xóa</button></div>`;
  const cancel = $('#cancel-reset'), confirm = $('#confirm-reset');
  cancel.onclick = () => dialog.close();
  const preventClose = e => { if (state.resetting) e.preventDefault(); };
  dialog.addEventListener('cancel', preventClose);
  dialog.addEventListener('close', () => dialog.removeEventListener('cancel', preventClose), { once: true });
  confirm.onclick = async () => {
    if (state.resetting) return;
    state.resetting = true; confirm.disabled = cancel.disabled = true;
    confirm.textContent = 'Đang xử lý…';
    clearInterval(pollTimer); pendingPackets.length = 0; ++state.historyRequest;
    try {
      if (serial.connected) await serial.disconnect();
      while (draining) await new Promise(r => setTimeout(r, 20));
      const result = await api('/api/data/reset', { confirm: 'RESET_DATA', generation: state.generation }, 45000);
      state.generation = result.generation;
      state.store = (state.lastLiveAlerts = {}, new TelemetryStore()); state.activeBoat = { serial: null };
      state.recent = []; state.events = []; state.logs = []; state.selectedEvent = null;
      state.serialConnectedAt = 0; state.serialPackets = 0; state.serialErrors = 0; state.duplicates = 0;
      state.linkRecorded.clear(); state.tileFailed = false;
      state.filters = { date: '', source: 'serial', level: 'all', search: '', page: 1 };
      resetChannel?.postMessage({ userId: state.user.id, generation: result.generation });
      dialog.close(); state.resetting = false;
      if (location.hash === '#overview') renderPage(); else location.hash = 'overview';
      toast('Đã xóa dữ liệu giám sát.');
    } catch (error) {
      setText('#reset-error', error.message);
      confirm.disabled = cancel.disabled = false; confirm.textContent = 'Xác nhận xóa';
    } finally {
      state.resetting = false; pollTimer = setInterval(tick, 1000);
    }
  };
  dialog.showModal(); cancel.focus();
}
let tickNumber = 0;
async function tick() {
  if (!state.user || state.resetting) return;
  updateTelemetry(); updateSettings();
  const n = currentNode(), link = currentLink(), key = n ? `${state.source}:${n.packet.boat_id}` : '';
  if (n && link === 'lost' && !state.linkRecorded.has(key)) {
    state.linkRecorded.add(key);
    api('/api/link-lost', { source: state.source, boat_id: n.packet.boat_id, generation: state.generation }).catch(() => state.linkRecorded.delete(key));
  }
  if (++tickNumber % 3 === 0) { await refreshRecent(); if (state.page === 'history') await refreshHistory(); }
}
try { const session = await api('/api/auth/status'); if (session.user) await enter(session.user); else showAuth(session.needsSetup); }
catch (error) { root.innerHTML = `<div class="empty-state" style="min-height:100vh">${boatLogo}<h3>Chưa thể mở BoatSafety</h3><p>${esc(error.message)}</p><button class="btn primary" id="retry-load">Thử lại</button></div>`; $('#retry-load').onclick = () => location.reload(); }
