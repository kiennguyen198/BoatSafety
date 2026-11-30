import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { createApp } from '../server.mjs';
import { Simulator } from './support/simulator.mjs';

test('Authentication, persistence, history filters and protected export', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'boatsafety-test-'));
  const port = 43500 + Math.floor(Math.random() * 400);
  let app = createApp({ dataDir, port }); await app.listen(); let cookie = '';
  const request = async (path, data, options = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: data ? 'POST' : 'GET', headers: { Connection: 'close', ...(data ? { 'Content-Type': 'application/json', 'X-BoatSafety': '1' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...options.headers }, body: data ? JSON.stringify(data) : undefined });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  };
  const username = 'qa-user', password = 'Temporary-Test-Password!';
  try {
    await t.test('Unauthenticated data and exports are protected', async () => {
      assert.equal((await request('/api/events')).status, 401); assert.equal((await request('/api/events.csv')).status, 401);
      assert.equal((await request('/api/data/reset', { confirm: 'RESET_DATA' })).status, 401);
      const s = await request('/api/auth/status').then(r => r.json()); assert.equal(s.needsSetup, true);
    });
    await t.test('First account has salted password and HttpOnly session, no anonymous signup later', async () => {
      const response = await request('/api/auth/setup', { username, name: 'QA account', password }); assert.equal(response.status, 201);
      assert.match(response.headers.get('set-cookie'), /HttpOnly/); assert.match(response.headers.get('set-cookie'), /SameSite=Strict/);
      const account = app.db.prepare('SELECT * FROM users').get(); assert.notEqual(account.password_hash, password); assert.ok(account.salt.length >= 32);
      assert.equal((await request('/api/auth/setup', { username: 'other', name: 'Other', password })).status, 409);
    });
    await t.test('Cross-origin writes are rejected', async () => {
      assert.equal((await request('/api/telemetry', { packet: {} }, { headers: { Origin: 'https://example.com' } })).status, 403);
    });
    let simPacket;
    await t.test('Simultaneous events persist; missing/invalid packets do not create readings', async () => {
      const sim = new Simulator(() => {}); sim.select('multi'); simPacket = sim.packet();
      let r = await request('/api/telemetry', { packet: simPacket, source: 'serial' }); assert.equal(r.status, 200); assert.equal((await r.json()).accepted, true);
      r = await request('/api/telemetry', { packet: simPacket, source: 'serial' }); assert.equal((await r.json()).reason, 'duplicate');
      assert.equal((await request('/api/telemetry', { packet: { version: 9 }, source: 'serial' })).status, 400);
      const result = await request('/api/events').then(r => r.json()); assert.ok(result.rows.some(e => e.type === 'sos')); assert.ok(result.rows.some(e => e.type === 'high_water')); assert.ok(result.rows.some(e => e.type === 'tilt'));
      const count = app.db.prepare('SELECT COUNT(*) AS n FROM samples').get(); assert.equal(count.n, 1);
    });
    await t.test('Only USB data is accepted; legacy demo records stay stored but are excluded from views and export', async () => {
      assert.equal((await request('/api/telemetry', { packet: simPacket, source: 'simulator' })).status, 400);
      const userId = app.db.prepare('SELECT id FROM users').get().id;
      app.db.prepare('INSERT INTO samples(user_id,source,boat_id,received_at,payload) VALUES (?,?,?,?,?)').run(userId, 'simulator', simPacket.boat_id, Date.now(), JSON.stringify(simPacket));
      app.db.prepare('INSERT INTO events(user_id,source,boat_id,received_at,type,label,level,payload) VALUES (?,?,?,?,?,?,?,?)').run(userId, 'simulator', simPacket.boat_id, Date.now(), 'sos', 'Legacy demo event', 'critical', JSON.stringify(simPacket));
      await request('/api/telemetry', { packet: { ...simPacket, boot_id: 'serial-1' }, source: 'serial' });
      const filtered = await request('/api/events?source=serial&level=critical').then(r => r.json()); assert.ok(filtered.rows.length); assert.ok(filtered.rows.every(r => r.source === 'serial' && r.level === 'critical'));
      const events = await request('/api/events').then(r => r.json()); assert.ok(events.rows.every(r => r.source === 'serial'));
      const samples = await request('/api/samples').then(r => r.json()); assert.equal(samples.packets.length, 2); assert.ok(samples.packets.every(p => p.source === 'serial'));
      assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM samples WHERE source='simulator'").get().n, 1);
      assert.equal((await request('/api/samples?source=simulator')).status, 400);
      assert.equal((await request('/api/events?source=simulator')).status, 400);
      const csv = await request('/api/events.csv'); assert.equal(csv.status, 200); assert.match(csv.headers.get('content-disposition'), /attachment/);
      const body = await csv.text(); assert.match(body, /serial/); assert.doesNotMatch(body, /simulator|Legacy demo event/);
    });
    await t.test('Server restart preserves account, samples and event log', async () => {
      await new Promise(r => app.server.close(r)); app = createApp({ dataDir, port }); await app.listen();
      const events = await request('/api/events').then(r => r.json()); assert.ok(events.stats.total >= 6);
      const samples = await request('/api/samples?source=serial').then(r => r.json()); assert.equal(samples.packets.length, 2);
      assert.equal(samples.last_fix_packets.length, 1); assert.equal(samples.last_fix_packets[0].gps_valid, true);
    });
    await t.test('A last GPS fix remains restorable after more than 180 no-fix samples', async () => {
      const userId = app.db.prepare('SELECT id FROM users').get().id;
      const insert = app.db.prepare('INSERT INTO samples(user_id,source,boat_id,received_at,payload) VALUES (?,?,?,?,?)');
      for (let i = 1; i <= 190; i++) {
        const packet = { ...simPacket, source: 'serial', boot_id: 'serial-1', seq: i, received_at: Date.now() + i, gps_valid: false, lat: null, lon: null, gps_age_ms: null };
        insert.run(userId, 'serial', packet.boat_id, packet.received_at, JSON.stringify(packet));
      }
      const result = await request('/api/samples?source=serial').then(r => r.json());
      assert.equal(result.packets.length, 180); assert.ok(result.packets.every(p => p.gps_valid === false));
      assert.equal(result.last_fix_packets.length, 1); assert.equal(result.last_fix_packets[0].gps_valid, true);
    });
    await t.test('Fresh demo safely backs up and clears only own data, clears GPS/cache, rejects old tabs and survives restart', async () => {
      const account = app.db.prepare('SELECT * FROM users WHERE username=?').get(username);
      const sessionsBefore = app.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
      const beforeSamples = app.db.prepare('SELECT COUNT(*) AS n FROM samples WHERE user_id=?').get(account.id).n;
      const beforeEvents = app.db.prepare('SELECT COUNT(*) AS n FROM events WHERE user_id=?').get(account.id).n;
      assert.equal((await request('/api/data/reset', {})).status, 400);
      assert.equal((await request('/api/data/reset', { confirm: 'RESET_DATA' }, { headers: { Origin: 'https://example.com' } })).status, 403);
      assert.equal((await request('/api/data/reset')).status, 404);
      // Backup failure must not erase anything.
      writeFileSync(join(dataDir, 'backups'), 'blocks directory creation');
      assert.equal((await request('/api/data/reset', { confirm: 'RESET_DATA' })).status, 500);
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM samples WHERE user_id=?').get(account.id).n, beforeSamples);
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM events WHERE user_id=?').get(account.id).n, beforeEvents);
      rmSync(join(dataDir, 'backups'));
      const other = app.db.prepare('INSERT INTO users(username,name,salt,password_hash) VALUES (?,?,?,?)').run('other-user', 'Other', account.salt, account.password_hash).lastInsertRowid;
      app.db.prepare('INSERT INTO samples(user_id,source,boat_id,received_at,payload) VALUES (?,?,?,?,?)').run(other,'serial',simPacket.boat_id,Date.now(),JSON.stringify(simPacket));
      app.db.prepare('INSERT INTO events(user_id,source,boat_id,received_at,type,label,level,payload) VALUES (?,?,?,?,?,?,?,?)').run(other,'serial',simPacket.boat_id,Date.now(),'sos','Other event','critical',JSON.stringify(simPacket));
      const current = { ...simPacket, boot_id: 'before-reset', seq: 500 };
      assert.equal((await request('/api/telemetry', { packet: current, source: 'serial' }).then(r => r.json())).accepted, true);
      const result = await request('/api/data/reset', { confirm: 'RESET_DATA', generation: 0 }).then(r => r.json());
      assert.equal(result.ok, true); assert.equal(result.generation, 1);
      const backupPath = join(dataDir, 'backups', result.backup); assert.ok(existsSync(backupPath));
      const snapshot = new DatabaseSync(backupPath, { readOnly: true });
      assert.equal(snapshot.prepare('SELECT COUNT(*) AS n FROM samples WHERE user_id=?').get(account.id).n, beforeSamples+1);
      assert.equal(snapshot.prepare('SELECT password_hash FROM users WHERE id=?').get(account.id).password_hash, account.password_hash);
      snapshot.close();
      let samples = await request('/api/samples').then(r => r.json());
      assert.equal(samples.generation, 1); assert.deepEqual(samples.packets, []); assert.deepEqual(samples.last_fix_packets, []);
      assert.equal((await request('/api/events').then(r => r.json())).stats.total, 0);
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM samples WHERE user_id=?').get(other).n, 1);
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM events WHERE user_id=?').get(other).n, 1);
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, sessionsBefore);
      assert.equal(app.db.prepare('SELECT password_hash FROM users WHERE id=?').get(account.id).password_hash, account.password_hash);
      assert.equal((await request('/api/telemetry', { packet: current, source: 'serial', generation: 0 })).status, 409);
      assert.equal((await request('/api/link-lost', { boat_id: current.boat_id, generation: 0 })).status, 409);
      assert.equal((await request('/api/data/reset', { confirm: 'RESET_DATA', generation: 0 })).status, 409);
      const fresh = { ...current, gps_valid: false, lat: null, lon: null, gps_age_ms: null };
      assert.equal((await request('/api/telemetry', { packet: fresh, source: 'serial', generation: 1 }).then(r => r.json())).accepted, true);
      samples = await request('/api/samples').then(r => r.json());
      assert.deepEqual(samples.last_fix_packets, []); assert.equal(samples.packets.length, 1);
      await new Promise(r => app.server.close(r)); app = createApp({ dataDir, port }); await app.listen();
      assert.equal((await request('/api/samples').then(r => r.json())).generation, 1);
      assert.equal((await request('/api/telemetry', { packet: current })).status, 409);
    });
    await t.test('Serial line_at is used only when plausible (<= now, <= 60 s old)', async () => {
      const generation = (await request('/api/samples?source=serial').then(r => r.json())).generation ?? 0;
      const at = Date.now() - 3000;
      let r = await request('/api/telemetry', { packet: { ...simPacket, boot_id: 'line-at', seq: 1 }, source: 'serial', generation, line_at: at }).then(r => r.json());
      assert.equal(r.packet.received_at, at);
      const t0 = Date.now();
      r = await request('/api/telemetry', { packet: { ...simPacket, boot_id: 'line-at', seq: 2 }, source: 'serial', generation, line_at: t0 + 60000 }).then(r => r.json());
      assert.ok(r.packet.received_at >= t0 && r.packet.received_at <= Date.now()); // future ignored
      r = await request('/api/telemetry', { packet: { ...simPacket, boot_id: 'line-at', seq: 3 }, source: 'serial', generation, line_at: t0 - 120000 }).then(r => r.json());
      assert.ok(r.packet.received_at >= t0); // too old ignored
      r = await request('/api/telemetry', { packet: { ...simPacket, boot_id: 'line-at', seq: 4 }, source: 'serial', generation, line_at: 'x' }).then(r => r.json());
      assert.ok(r.packet.received_at >= t0);
    });
    await t.test('Password change invalidates old password and logout invalidates the cookie', async () => {
      const newPassword = 'Another-Temporary-Test-Password!';
      assert.equal((await request('/api/account', { currentPassword: password, newPassword })).status, 200);
      const oldCookie = cookie;
      assert.equal((await request('/api/auth/logout', {})).status, 200); cookie = oldCookie;
      assert.equal((await request('/api/events')).status, 401); cookie = '';
      assert.equal((await request('/api/auth/login', { username, password })).status, 401);
      assert.equal((await request('/api/auth/login', { username, password: newPassword })).status, 200);
    });
  } finally {
    await new Promise(r => app.server.close(r));
    const target = resolve(dataDir), parent = resolve(tmpdir());
    if (!target.startsWith(parent + '\\') && !target.startsWith(parent + '/')) throw Error('Unexpected test output location');
    if (!basename(target).startsWith('boatsafety-test-')) throw Error('Unexpected test folder');
    rmSync(target, { recursive: true, force: true });
  }
});
