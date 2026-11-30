import { createServer } from 'node:http';
import { DatabaseSync, backup } from 'node:sqlite';
import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePacket, TelemetryStore, eventChanges } from './public/lib/protocol.js';

const root = dirname(fileURLToPath(import.meta.url));
const scrypt = promisify(scryptCallback);
const SESSION_AGE = 12 * 60 * 60 * 1000;
const hashToken = s => createHash('sha256').update(s).digest('hex');
const publicUser = u => ({ id: u.id, username: u.username, name: u.name });
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

export function createApp({ dataDir = resolve(root, 'data'), port = 4173 } = {}) {
  const cookieName = `bs_session_${port}`;
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'boatsafety.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS samples (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), source TEXT NOT NULL, boat_id TEXT NOT NULL, received_at INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), source TEXT NOT NULL, boat_id TEXT NOT NULL, received_at INTEGER NOT NULL, type TEXT NOT NULL, label TEXT NOT NULL, level TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS data_generations (user_id INTEGER PRIMARY KEY REFERENCES users(id), generation INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS events_user_time ON events(user_id, received_at DESC);
    CREATE INDEX IF NOT EXISTS samples_user_source ON samples(user_id, source, id DESC);`);
  const stores = new Map(), loginFailures = new Map(), offline = new Set();
  const resettingUsers = new Set();
  const generationFor = userId => db.prepare('SELECT generation FROM data_generations WHERE user_id=?').get(userId)?.generation ?? 0;
  function checkGeneration(userId, data) {
    if (resettingUsers.has(userId) || (data.generation ?? 0) !== generationFor(userId))
      throw new HttpError(409, 'Phiên dữ liệu đã thay đổi. Vui lòng tải lại trang.');
  }
  function storeFor(userId) { if (!stores.has(userId)) stores.set(userId, new TelemetryStore()); return stores.get(userId); }
  function userOf(req) {
    const token = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    return db.prepare('SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires>?').get(hashToken(token), Date.now()) ?? null;
  }
  function newSession(res, user) {
    const token = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(hashToken(token), user.id, Date.now() + SESSION_AGE);
    res.setHeader('Set-Cookie', `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_AGE / 1000}`);
  }
  const json = (res, data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
  async function body(req) {
    if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'Định dạng yêu cầu không hợp lệ.');
    let text = '';
    for await (const chunk of req) { text += chunk; if (Buffer.byteLength(text) > 65536) throw new HttpError(413, 'Yêu cầu quá lớn.'); }
    try { return JSON.parse(text || '{}'); } catch { throw new HttpError(400, 'JSON không hợp lệ.'); }
  }
  function passwordValid(value) { if (typeof value !== 'string' || value.length < 8 || value.length > 128) throw new HttpError(400, 'Mật khẩu cần từ 8 đến 128 ký tự.'); }
  async function passwordMatches(password, user) {
    if (typeof password !== 'string' || password.length > 128) return false;
    const derived = await scrypt(password, user.salt, 64);
    return timingSafeEqual(derived, Buffer.from(user.password_hash, 'hex'));
  }
  function record(userId, packet, event) {
    db.prepare('INSERT INTO events(user_id,source,boat_id,received_at,type,label,level,payload) VALUES (?,?,?,?,?,?,?,?)').run(userId, packet.source, packet.boat_id, packet.received_at, event.type, event.label, event.level, JSON.stringify(packet));
  }
  function eventFilter(userId, url) {
    let where = 'user_id=? AND source=?'; const params = [userId, 'serial'];
    const source = url.searchParams.get('source');
    if (source && source !== 'serial') throw new HttpError(400, 'Chỉ hỗ trợ dữ liệu từ trạm bờ USB.');
    const level = url.searchParams.get('level'); if (['critical', 'warning', 'info'].includes(level)) { where += ' AND level=?'; params.push(level); }
    const date = url.searchParams.get('date');
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const start = Date.parse(`${date}T00:00:00+07:00`);
      if (!Number.isFinite(start)) throw new HttpError(400, 'Ngày không hợp lệ.');
      where += ' AND received_at>=? AND received_at<?'; params.push(start, start + 86400000);
    }
    const search = url.searchParams.get('search')?.slice(0, 100);
    if (search) { where += ' AND (label LIKE ? OR boat_id LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }
    return { where, params };
  }
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org; font-src 'self'; connect-src 'self'; frame-src https://www.google.com https://maps.google.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const allowedHost = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
      if (!allowedHost.has(req.headers.host)) throw new HttpError(403, 'Địa chỉ truy cập không hợp lệ.');
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (!['GET', 'HEAD', 'POST'].includes(req.method)) throw new HttpError(405, 'Phương thức không hợp lệ.');
      if (req.method === 'POST') {
        if (req.headers['x-boatsafety'] !== '1' || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) || req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Yêu cầu không được chấp nhận.');
      }
      if (url.pathname === '/api/auth/status') {
        const user = userOf(req); return json(res, { user: user ? publicUser(user) : null, needsSetup: !db.prepare('SELECT id FROM users LIMIT 1').get() });
      }
      if (url.pathname === '/api/auth/setup' && req.method === 'POST') {
        if (db.prepare('SELECT id FROM users LIMIT 1').get()) throw new HttpError(409, 'Tài khoản đã được thiết lập. Hãy đăng nhập.');
        const { username, name, password } = await body(req); passwordValid(password);
        if (typeof username !== 'string' || !/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) throw new HttpError(400, 'Tên đăng nhập cần 3–32 ký tự, gồm chữ, số, dấu chấm hoặc gạch.');
        if (typeof name !== 'string' || !name.trim() || name.length > 60) throw new HttpError(400, 'Vui lòng nhập tên hiển thị.');
        const salt = randomBytes(24).toString('hex'); const derived = await scrypt(password, salt, 64);
        // Recheck after the asynchronous hash: only the first setup may create an account.
        if (db.prepare('SELECT id FROM users LIMIT 1').get()) throw new HttpError(409, 'Tài khoản đã được thiết lập.');
        const added = db.prepare('INSERT INTO users(username,name,salt,password_hash) VALUES (?,?,?,?)').run(username.toLowerCase(), name.trim(), salt, derived.toString('hex'));
        const user = db.prepare('SELECT * FROM users WHERE id=?').get(added.lastInsertRowid); newSession(res, user); return json(res, { user: publicUser(user) }, 201);
      }
      if (url.pathname === '/api/auth/login' && req.method === 'POST') {
        const key = req.socket.remoteAddress;
        const failures = (loginFailures.get(key) ?? []).filter(t => t > Date.now() - 900000);
        if (failures.length >= 10) throw new HttpError(429, 'Bạn đã thử nhiều lần. Vui lòng thử lại sau.');
        const { username, password } = await body(req);
        const user = typeof username === 'string' ? db.prepare('SELECT * FROM users WHERE username=?').get(username.toLowerCase().slice(0, 32)) : null;
        if (!user || !await passwordMatches(password, user)) { failures.push(Date.now()); loginFailures.set(key, failures); throw new HttpError(401, 'Tên đăng nhập hoặc mật khẩu chưa đúng.'); }
        loginFailures.delete(key); newSession(res, user); return json(res, { user: publicUser(user) });
      }
      if (url.pathname.startsWith('/api/')) {
        const user = userOf(req); if (!user) throw new HttpError(401, 'Vui lòng đăng nhập.');
        if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
          const token = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
          if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(token));
          res.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`); return json(res, { ok: true });
        }
        if (url.pathname === '/api/account' && req.method === 'POST') {
          const data = await body(req); passwordValid(data.newPassword);
          if (!await passwordMatches(data.currentPassword, user)) throw new HttpError(400, 'Mật khẩu hiện tại chưa đúng.');
          const salt = randomBytes(24).toString('hex'); const derived = await scrypt(data.newPassword, salt, 64);
          db.prepare('UPDATE users SET salt=?, password_hash=? WHERE id=?').run(salt, derived.toString('hex'), user.id);
          db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id); newSession(res, user); return json(res, { ok: true });
        }
        if (url.pathname === '/api/data/reset' && req.method === 'POST') {
          const data = await body(req);
          if (data.confirm !== 'RESET_DATA') throw new HttpError(400, 'Vui lòng xác nhận xóa dữ liệu.');
          checkGeneration(user.id, data);
          resettingUsers.add(user.id);
          try {
            const backupDir = join(dataDir, 'backups'); mkdirSync(backupDir, { recursive: true });
            const backupName = `before-demo-reset-${Date.now()}-${randomBytes(4).toString('hex')}.sqlite`;
            // If the backup fails, leave all operational records intact.
            await backup(db, join(backupDir, backupName));
            const generation = generationFor(user.id) + 1;
            db.exec('BEGIN IMMEDIATE');
            let samples, events;
            try {
              samples = db.prepare('DELETE FROM samples WHERE user_id=?').run(user.id).changes;
              events = db.prepare('DELETE FROM events WHERE user_id=?').run(user.id).changes;
              db.prepare('INSERT INTO data_generations(user_id,generation) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET generation=excluded.generation').run(user.id, generation);
              db.exec('COMMIT');
            } catch (error) { db.exec('ROLLBACK'); throw error; }
            stores.delete(user.id);
            for (const key of offline) if (key.startsWith(`${user.id}:`)) offline.delete(key);
            return json(res, { ok: true, generation, backup: backupName, deleted: { samples, events } });
          } finally { resettingUsers.delete(user.id); }
        }
        if (url.pathname === '/api/telemetry' && req.method === 'POST') {
          const data = await body(req); let packet;
          checkGeneration(user.id, data);
          if (data.source != null && data.source !== 'serial') throw new HttpError(400, 'Chỉ hỗ trợ dữ liệu từ trạm bờ USB.');
          // Use the browser's serial line-arrival time when it is plausible (not in the future,
          // at most 60 s old) so history and link-loss timing match what the operator saw.
          const now = Date.now(), lineAt = data.line_at; // must be a JSON integer, no string coercion
          const receivedAt = Number.isSafeInteger(lineAt) && lineAt <= now && now - lineAt <= 60000 ? lineAt : now;
          try { packet = normalizePacket(data.packet, 'serial', receivedAt); } catch (error) { throw new HttpError(400, error.message); }
          const accepted = storeFor(user.id).ingest(packet);
          if (!accepted.accepted) return json(res, { accepted: false, reason: accepted.reason });
          const nodeKey = `${user.id}:${packet.source}:${packet.boat_id}`;
          db.exec('BEGIN');
          try {
            db.prepare('INSERT INTO samples(user_id,source,boat_id,received_at,payload) VALUES (?,?,?,?,?)').run(user.id, packet.source, packet.boat_id, packet.received_at, JSON.stringify(packet));
            if (!accepted.previous) record(user.id, packet, { type: 'session', label: 'Bắt đầu nhận dữ liệu', level: 'info' });
            for (const event of eventChanges(accepted.previous?.packet, packet)) record(user.id, packet, event);
            if (offline.delete(nodeKey)) record(user.id, packet, { type: 'link_restored', label: 'Liên lạc được khôi phục', level: 'info' });
            if (packet.seq % 500 === 0) db.prepare('DELETE FROM samples WHERE id <= (SELECT MAX(id)-200000 FROM samples)').run();
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
          return json(res, { accepted: true, packet });
        }
        if (url.pathname === '/api/link-lost' && req.method === 'POST') {
          const data = await body(req);
          checkGeneration(user.id, data);
          if (data.source != null && data.source !== 'serial') throw new HttpError(400, 'Chỉ hỗ trợ dữ liệu từ trạm bờ USB.');
          const node = storeFor(user.id).get('serial', data.boat_id);
          if (!node || Date.now() - node.packet.received_at < 15000) return json(res, { recorded: false });
          const key = `${user.id}:serial:${data.boat_id}`;
          if (!offline.has(key)) { offline.add(key); record(user.id, { ...node.packet, received_at: Date.now() }, { type: 'link_lost', label: 'Mất liên lạc với tàu', level: 'critical' }); }
          return json(res, { recorded: true });
        }
        if (url.pathname === '/api/events' || url.pathname === '/api/events.csv') {
          const { where, params } = eventFilter(user.id, url);
          if (url.pathname.endsWith('.csv')) {
            const rows = db.prepare(`SELECT * FROM events WHERE ${where} ORDER BY id DESC LIMIT 50000`).all(...params);
            const cell = value => { let s = String(value ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replaceAll('"', '""')}"`; };
            const csv = [['Thời gian', 'Tàu', 'Sự kiện', 'Mức độ', 'Nguồn'], ...rows.map(r => [new Date(r.received_at).toISOString(), r.boat_id, r.label, r.level, r.source])].map(row => row.map(cell).join(',')).join('\r\n');
            res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="BoatSafety-history.csv"', 'Cache-Control': 'no-store' }); return res.end('\uFEFF' + csv);
          }
          const page = Math.max(1, Math.min(100000, Number(url.searchParams.get('page')) || 1)); const limit = 12;
          const stats = db.prepare(`SELECT COUNT(*) AS total, SUM(type='sos') AS sos, SUM(type='high_water') AS high_water, SUM(type='link_lost') AS link_lost FROM events WHERE ${where}`).get(...params);
          const rows = db.prepare(`SELECT * FROM events WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, limit, (page - 1) * limit);
          return json(res, { rows: rows.map(r => ({ ...r, packet: JSON.parse(r.payload), payload: undefined })), stats, page, limit });
        }
        if (url.pathname === '/api/samples') {
          const source = 'serial';
          if (url.searchParams.has('source') && url.searchParams.get('source') !== source) throw new HttpError(400, 'Chỉ hỗ trợ dữ liệu từ trạm bờ USB.');
          const rows = db.prepare('SELECT payload FROM samples WHERE user_id=? AND source=? ORDER BY id DESC LIMIT 180').all(user.id, source);
          const fixes = db.prepare("SELECT payload FROM samples WHERE id IN (SELECT MAX(id) FROM samples WHERE user_id=? AND source=? AND json_extract(payload,'$.gps_valid')=1 GROUP BY boat_id)").all(user.id, source);
          return json(res, { generation: generationFor(user.id), packets: rows.reverse().map(r => JSON.parse(r.payload)), last_fix_packets: fixes.map(r => JSON.parse(r.payload)) });
        }
        throw new HttpError(404, 'Không tìm thấy yêu cầu.');
      }
      const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const publicRoot = resolve(root, 'public'); const file = resolve(publicRoot, '.' + requested);
      if (!file.startsWith(publicRoot + '/') && !file.startsWith(publicRoot + '\\')) throw new HttpError(403, 'Không thể truy cập.');
      if (!existsSync(file) || !statSync(file).isFile()) throw new HttpError(404, 'Không tìm thấy trang.');
      const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };
      res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      if (!error.status) console.error('Request error:', error.message);
      json(res, { error: error.status ? error.message : 'Không thể xử lý yêu cầu. Vui lòng thử lại.' }, error.status ?? 500);
    }
  });
  server.on('close', () => db.close());
  return { server, db, listen: () => new Promise((accept, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => accept(server)); }) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.BOATSAFETY_PORT || 4173);
  const app = createApp({ port, dataDir: process.env.BOATSAFETY_DATA_DIR ? resolve(process.env.BOATSAFETY_DATA_DIR) : undefined });
  app.listen().then(() => console.log(`BoatSafety: http://127.0.0.1:${port}`)).catch(e => { console.error(e.message); process.exit(1); });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.server.close(() => process.exit(0)));
}
