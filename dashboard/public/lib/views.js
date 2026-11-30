import { icon } from './icons.js';

export const escape = value => String(value ?? '').replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s]));
const navs = [['overview', 'Tổng quan'], ['history', 'Lịch sử'], ['settings', 'Thiết bị']];
const heading = (title, action = '') => `<div class="page-heading"><h1>${title}</h1><div class="page-actions">${action}</div></div>`;

export function authView(setup) {
  return `<main class="auth-layout"><section class="auth-panel"><a class="auth-brand" href="/">BoatSafety</a>
    <h1>${setup ? 'Tạo tài khoản' : 'Đăng nhập'}</h1>
    <form id="auth-form">
      ${setup ? '<label>Tên hiển thị<input name="name" autocomplete="name" required maxlength="60"></label>' : ''}
      <label>Tên đăng nhập<input name="username" autocomplete="username" required minlength="3" maxlength="32" spellcheck="false" autocapitalize="none"></label>
      <label>Mật khẩu<span class="password-field"><input name="password" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}" required ${setup ? 'minlength="8"' : ''} maxlength="128"><button type="button" id="toggle-password" aria-label="Hiện mật khẩu">${icon('eye')}</button></span></label>
      ${setup ? '<label>Xác nhận mật khẩu<input name="confirm" type="password" autocomplete="new-password" required minlength="8" maxlength="128"></label>' : ''}
      <div class="form-error" id="auth-error" role="alert"></div>
      <button class="btn primary auth-submit" type="submit">${setup ? 'Tạo tài khoản' : 'Đăng nhập'}</button>
    </form>
  </section></main>`;
}

export function shellView(user, page) {
  return `<div class="app-layout">
    <header class="appbar">
      <a href="#overview" class="brand">BoatSafety</a>
      <nav aria-label="Điều hướng chính">${navs.map(([id, label]) => `<a href="#${id}" data-page="${id}" class="nav-item ${page === id ? 'active' : ''}" ${page === id ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
      <div class="account-actions"><button class="text-button" id="account-button">${escape(user.name)}</button><button class="text-button muted" id="logout-button">Đăng xuất</button></div>
    </header>
    <main id="page-content" class="page-content"></main>
  </div>`;
}

export function overviewView() {
  return heading('Tổng quan', '<a href="#settings" class="btn secondary">'+icon('usb')+' Kết nối USB</a>') + `
    <section class="alert-strip neutral" id="alert-strip" aria-live="polite"><span>Chưa nhận dữ liệu từ tàu.</span></section>
    <section class="connection-strip panel" aria-label="Trạng thái kết nối">
      <div><span>USB trạm bờ</span><strong id="overview-usb">Chưa kết nối</strong></div>
      <div><span>Liên lạc với tàu</span><strong id="overview-link">Chưa xác định</strong></div>
      <div><span>GPS</span><strong id="overview-gps">Chưa có dữ liệu</strong></div>
    </section>
    <section class="vessel-strip">
      <span>Tàu <strong id="vessel-name">—</strong></span>
      <span>Nhận lần cuối <strong id="last-received">—</strong></span>
      <span>RSSI / SNR <strong id="radio-value">— / —</strong></span>
      <span>Gói <strong id="sequence-value">—</strong></span>
    </section>
    <section class="telemetry-grid panel" aria-label="Dữ liệu cảm biến">
      <article class="instrument" id="inst-water"><h2>Mực nước</h2><div class="float-line"><span>LOW</span><strong id="water-low">—</strong></div><div class="float-line"><span>HIGH</span><strong id="water-high">—</strong></div><span class="instrument-foot" id="water-note">Chưa có dữ liệu</span></article>
      <article class="instrument" id="inst-pump"><h2>Lệnh bơm</h2><div class="pump-reading"><strong id="pump-value">—</strong><span class="thin-tag" id="auto-mode" hidden></span></div><span class="instrument-foot" id="pump-note">Chưa có dữ liệu</span></article>
      <article class="instrument" id="inst-tilt"><h2>Độ nghiêng</h2><div class="tilt-values"><div><strong id="roll-value">—</strong><small>Roll</small></div><div><strong id="pitch-value">—</strong><small>Pitch</small></div></div><div class="incline-gauge" aria-label="Góc nghiêng tổng so với ngưỡng"><div class="gauge-track"><span class="gauge-fill" id="incline-fill"></span><i class="gauge-mark warn" style="left:22.2%" title="Ngưỡng nghiêng 20°"></i><i class="gauge-mark danger" style="left:83.3%" title="Ngưỡng nghi lật 75°"></i></div><div class="gauge-scale"><span>0°</span><span style="left:22.2%">20°</span><span style="left:83.3%">75°</span><span>90°</span></div><small id="incline-text">Góc tổng —</small></div><span class="instrument-foot" id="imu-note">Chưa có dữ liệu</span></article>
      <article class="instrument" id="inst-env"><h2>Khói / nhiệt độ</h2><div class="environment-value"><strong id="temperature-value">—</strong><span>°C</span></div><div class="smoke-value"><span>MQ-2</span><strong id="smoke-value">—</strong></div><span class="instrument-foot" id="environment-note">Chưa có dữ liệu</span></article>
    </section>
    <details class="panel rules-panel"><summary>Khi nào hệ thống cảnh báo? <small>Ngưỡng thử trên mô hình, do tàu quyết định</small></summary>
      <table class="rules-table"><thead><tr><th>Mức</th><th>Cảnh báo</th><th>Điều kiện</th></tr></thead><tbody>
        <tr class="critical"><td>Nguy hiểm</td><td>SOS</td><td>Người trên tàu bấm nút SOS</td></tr>
        <tr class="critical"><td>Nguy hiểm</td><td>Nghi lật tàu</td><td>Góc nghiêng tổng ≥ 75° liên tục 3 s</td></tr>
        <tr class="critical"><td>Nguy hiểm</td><td>Nước cao kèm nghiêng kéo dài</td><td>Nước cao trong khoang <b>và</b> nghiêng kéo dài</td></tr>
        <tr class="critical"><td>Nguy hiểm</td><td>Nghi cháy</td><td>MQ-2 ≥ 1000 <b>và</b> nhiệt độ ≥ 45 °C, 2 lần đọc liên tiếp</td></tr>
        <tr class="critical"><td>Nguy hiểm</td><td>Nước cao trong khoang</td><td>Phao HIGH có nước 2 s, trừ khi tàu đã xác nhận cân bằng mà phao LOW khô (khi đó là lỗi phao)</td></tr>
        <tr class="warning"><td>Cảnh báo</td><td>Nước cao chưa giảm</td><td>Cờ nước cao và lệnh bơm BẬT cùng duy trì 60 s (không đo lưu lượng bơm)</td></tr>
        <tr class="warning"><td>Cảnh báo</td><td>Nghiêng kéo dài</td><td>Góc đã lọc ≥ 20° về cùng một phía 5 s, tắt khi &lt; 15°; lọc trung bình để giảm báo nhầm khi lắc ngắn</td></tr>
        <tr class="warning"><td>Cảnh báo</td><td>Nghi khói / khí</td><td>MQ-2 &gt; 700 hai lần đọc, tắt khi &lt; 650; bỏ qua 60 s đầu để cảm biến làm nóng</td></tr>
        <tr class="warning"><td>Cảnh báo</td><td>Nhiệt độ cao</td><td>DHT11 ≥ 45 °C hai lần đọc, tắt khi &lt; 43 °C</td></tr>
        <tr class="warning"><td>Lỗi thiết bị</td><td>Phao không nhất quán</td><td>HIGH có nước, LOW khô khi tàu đã cân bằng (&lt; 10°) trong 3 s</td></tr>
        <tr><td>Không cảnh báo</td><td>Có nước đáy</td><td>Chỉ phao LOW có nước: bơm AUTO tự chạy</td></tr>
      </tbody></table>
      <p class="muted rules-note">Mất dữ liệu cảm biến không tự tắt cảnh báo đang bật; chỉ số đo hợp lệ mới xoá được. Mất liên lạc khi không nhận gói quá 15 s.</p>
    </details>
    <div class="overview-grid">
      <section class="panel map-panel"><div class="section-title"><h2>Vị trí GPS</h2><div class="map-actions"><button class="icon-button" id="map-center" title="Căn giữa bản đồ" aria-label="Căn giữa bản đồ">${icon('compass')}</button><a id="external-map" class="icon-button disabled" title="Mở Google Maps" aria-label="Mở vị trí trong Google Maps" target="_blank" rel="noopener noreferrer">${icon('link')}</a></div></div><div class="map-wrap"><iframe id="gps-map-placeholder" title="Bản đồ Google Maps" loading="eager" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe><div id="vessel-map"></div><div class="map-note" id="map-note">Chưa có tín hiệu GPS</div></div><div class="map-coordinates" id="map-coordinates">—</div><div class="gps-footer"><span id="gps-status">Chưa có dữ liệu GPS</span><span id="gps-age">Cập nhật vị trí: —</span></div></section>
      <section class="panel chart-panel"><div class="section-title"><h2>Biểu đồ cảm biến</h2><select class="quiet-select" id="chart-kind" aria-label="Chọn biểu đồ"><option value="tilt">Roll / Pitch</option><option value="temperature">Nhiệt độ</option></select></div><div class="chart-legend" id="chart-legend"><span class="legend roll">Roll</span><span class="legend pitch">Pitch</span><span class="muted">3 phút gần nhất</span></div><div id="overview-chart" class="chart"></div></section>
    </div>
    <section class="panel recent-panel"><div class="section-title"><h2>Sự kiện gần nhất</h2><a class="text-button" href="#history">Xem lịch sử</a></div><div id="recent-events" class="recent-events"><div class="empty-small">Chưa có sự kiện</div></div></section>`;
}

export function historyView(filters) {
  return heading('Lịch sử', '<button id="export-csv" class="btn secondary">'+icon('download')+' Xuất CSV</button>') + `
    <section class="filter-bar">
      <label>Ngày<input type="date" id="history-date" value="${escape(filters.date)}"></label>
      <label>Mức độ<select id="history-level" aria-label="Mức độ"><option value="all">Tất cả mức độ</option><option value="critical" ${filters.level === 'critical' ? 'selected' : ''}>Khẩn cấp</option><option value="warning" ${filters.level === 'warning' ? 'selected' : ''}>Cảnh báo</option><option value="info" ${filters.level === 'info' ? 'selected' : ''}>Thông tin</option></select></label>
      <label class="search-field">Tìm sự kiện<input id="history-search" placeholder="Nội dung hoặc mã tàu" value="${escape(filters.search)}"></label>
      <button class="btn secondary" id="history-refresh">${icon('reset')} Làm mới</button>
    </section>
    <section class="stats-strip"><span><strong id="stat-total">0</strong> sự kiện</span><span><strong id="stat-sos">0</strong> SOS</span><span><strong id="stat-water">0</strong> nước HIGH</span><span><strong id="stat-link">0</strong> mất liên lạc</span></section>
    <div class="history-layout"><section class="panel history-table-panel"><div class="table-scroll"><table class="event-table"><thead><tr><th>Thời gian</th><th>Sự kiện</th><th>Mức độ</th></tr></thead><tbody id="history-rows"></tbody></table></div><div class="pagination"><span id="history-range">0 sự kiện</span><div><button class="icon-button previous" id="history-prev" aria-label="Trang trước">${icon('chevron')}</button><span id="history-page">1</span><button class="icon-button" id="history-next" aria-label="Trang sau">${icon('chevron')}</button></div></div></section><section class="panel event-detail" id="event-detail"><div class="empty-state"><h3>Chi tiết sự kiện</h3><p>Chọn một sự kiện để xem thông tin.</p></div></section></div>`;
}

export function settingsView(baud, serialSupported) {
  return heading('Thiết bị') + `
    <div class="settings-grid">
      <section class="panel device-panel"><div class="section-title"><h2>Trạm bờ USB</h2><span class="status-chip" id="usb-status">Chưa kết nối</span></div>
        <p id="usb-device-name" class="muted">Chưa chọn thiết bị</p>
        ${serialSupported ? '' : '<div class="notice">Mở trang bằng Chrome hoặc Edge để kết nối USB Serial.</div>'}
        <div class="device-connect"><label>Tốc độ baud<select id="baud-rate" aria-label="Tốc độ baud"><option value="9600" ${baud === 9600 ? 'selected' : ''}>9600</option><option value="57600" ${baud === 57600 ? 'selected' : ''}>57600</option><option value="115200" ${baud === 115200 ? 'selected' : ''}>115200</option></select></label><button id="connect-usb" class="btn primary" ${serialSupported ? '' : 'disabled'}>Kết nối USB</button><button id="disconnect-usb" class="btn secondary" disabled>Ngắt kết nối</button></div>
        <dl class="device-stats"><div><dt>Gói đã nhận</dt><dd id="usb-packets">0</dd></div><div><dt>Lần nhận cuối</dt><dd id="usb-last">—</dd></div><div><dt>Liên lạc với tàu</dt><dd id="usb-boat-state">Chưa xác định</dd></div></dl>
      </section>
      <section class="panel preferences-panel"><div class="section-title"><h2>Tùy chọn</h2></div><label class="preference-row"><span>Theo dõi tàu trên bản đồ</span><input id="follow-vessel" type="checkbox" checked></label><label class="preference-row"><span>Âm thanh cảnh báo</span><input id="alarm-sound" type="checkbox"></label><div class="preference-row"><span>Mật khẩu tài khoản</span><button id="settings-account" class="text-button">Thay đổi</button></div></section>
    </div>
    <section class="panel demo-reset-panel"><div><h2>Quản lý dữ liệu</h2><p class="muted">Lịch sử giám sát và dữ liệu cảm biến đã lưu.</p></div><button id="reset-demo" class="btn secondary">Xóa dữ liệu giám sát</button></section>
    <details class="panel advanced-panel" id="advanced-settings"><summary>Chẩn đoán dữ liệu</summary><div class="advanced-content"><div class="advanced-top"><span>Lỗi định dạng <strong id="usb-errors">0</strong></span><span>Gói trùng / cũ <strong id="usb-duplicates">0</strong></span></div><div class="packet-log" id="packet-log"><div class="empty-state"><p>Chưa nhận gói tin.</p></div></div></div></details>`;
}
