// Host test for boat-side multi-sensor alerts and the BS6 codec.
#include "demo_protocol.h"
#include <assert.h>
#include <string.h>
#include <math.h>
#include <iostream>
using namespace boatsafety;

// Feed a constant tilt (roll deg) at 25 Hz for durationMs.
static void feed(AlertEngine &e, uint32_t &t, float rollDeg, uint32_t durationMs, int low = 0, int high = 0, bool pump = false) {
  const float r = rollDeg / 57.29578f;
  for (uint32_t end = t + durationMs; t < end; t += 40) {
    e.att.update(0, sinf(r), cosf(r), t);
    e.updateFast(t, low, high, pump);
  }
}
// Wave: roll oscillates +/-amp with period periodMs (mean 0).
static void wave(AlertEngine &e, uint32_t &t, float amp, uint32_t periodMs, uint32_t durationMs) {
  for (uint32_t end = t + durationMs; t < end; t += 40) {
    const float r = amp * sinf(2 * 3.14159f * float(t % periodMs) / periodMs) / 57.29578f;
    e.att.update(0, sinf(r), cosf(r), t);
    e.updateFast(t, 0, 0, false);
  }
}

int main() {
  // Hold basics + wrap.
  Hold h;
  assert(!h.update(true, false, UINT32_MAX - 100, 1000, 500));
  assert(h.update(true, false, 900, 1000, 500) && h.active);  // across millis wrap
  assert(!h.update(false, true, 1000, 1000, 500));
  assert(h.update(false, true, 1500, 1000, 500) && !h.active);

  // Level boat: attitude ready after 2 s, no alerts.
  AlertEngine e; uint32_t t = 0;
  feed(e, t, 0, 3000);
  assert(e.att.ready(t) && (e.known & AlertTilt) && !e.is(AlertTilt));
  assert(fabsf(e.att.roll()) < 0.5f && e.att.incline() < 0.5f);

  // Wave +/-30 deg, 4 s period, 30 s: mean ~0 -> no tilt alarm.
  wave(e, t, 30, 4000, 30000);
  assert(!e.is(AlertTilt) && !e.is(AlertCapsize));

  // Sustained 25 deg: not yet at 4 s, alarm before ~5 s + filter lag.
  feed(e, t, 25, 4000);
  assert(!e.is(AlertTilt));
  feed(e, t, 25, 6000);
  assert(e.is(AlertTilt) && !e.is(AlertCapsize));
  // Hysteresis: 17 deg keeps alarm; < 15 deg for 2 s clears.
  feed(e, t, 17, 8000);
  assert(e.is(AlertTilt));
  feed(e, t, 5, 8000);
  assert(!e.is(AlertTilt));

  // Side flip resets the pending timer: 25 deg left 3.5 s then right 3.5 s, repeated.
  for (int i = 0; i < 4; ++i) { feed(e, t, 25, 3500); feed(e, t, -25, 3500); }
  // (low-pass + side reset: should not alarm on slow alternating heel)
  assert(!e.is(AlertTilt));
  feed(e, t, 0, 8000);

  // Capsize: 90 deg held.
  feed(e, t, 90, 12000);
  assert(e.is(AlertCapsize) && e.is(AlertTilt) && e.critical());
  feed(e, t, 0, 15000);
  assert(!e.is(AlertCapsize) && !e.is(AlertTilt));

  // Upside down (180) is capsize too.
  feed(e, t, 179, 15000);
  assert(e.is(AlertCapsize));
  feed(e, t, 0, 15000);
  assert(!e.is(AlertCapsize));

  // Calibration offset: mounted 7 deg off, after offset boat reads ~0.
  AlertEngine c; uint32_t tc = 0;
  feed(c, tc, 7, 5000);
  c.att.rollOffset = c.att.rawRoll();
  feed(c, tc, 7, 1000);
  assert(fabsf(c.att.roll()) < 0.5f);

  // Water: LOW wet only -> no alert (normal pumping, not an alert).
  AlertEngine w; uint32_t tw = 0;
  feed(w, tw, 0, 3000, 1, 0, true);
  assert((w.known & AlertHighWater) && w.active == 0);
  // Both wet for 1 s -> not yet; 2 s -> high water.
  feed(w, tw, 0, 1000, 1, 1, true);
  assert(!w.is(AlertHighWater));
  feed(w, tw, 0, 1500, 1, 1, true);
  assert(w.is(AlertHighWater) && !w.is(AlertWaterFault));
  // Persisting 60 s with pump on -> not receding.
  feed(w, tw, 0, 58000, 1, 1, true);
  assert(!w.is(AlertWaterNotReceding)); // ~58.5 s since high water
  feed(w, tw, 0, 2000, 1, 1, true);
  assert(w.is(AlertWaterNotReceding));
  // High water + sustained tilt -> flood_tilt.
  feed(w, tw, 25, 10000, 1, 1, true);
  assert(w.is(AlertFloodTilt) && w.critical());
  // Dry again -> clears.
  feed(w, tw, 0, 12000, 0, 0, false);
  assert(!w.is(AlertHighWater) && !w.is(AlertFloodTilt) && !w.is(AlertWaterNotReceding));

  // HIGH wet + LOW dry while level -> fault after 3 s, not high water.
  feed(w, tw, 0, 3500, 0, 1, true);
  assert(w.is(AlertWaterFault) && !w.is(AlertHighWater));
  feed(w, tw, 0, 2000, 0, 0, false);
  assert(!w.is(AlertWaterFault));
  // Same contacts while heeled >= 10 deg -> water sloshed: high water, no fault.
  feed(w, tw, 15, 6000, 0, 0, false);
  feed(w, tw, 15, 3000, 0, 1, true);
  assert(w.is(AlertHighWater) && !w.is(AlertWaterFault));
  // Unknown float mapping: an ACTIVE high-water alert is kept (only valid data clears it).
  feed(w, tw, 0, 1000, -1, 1, true);
  assert((w.known & AlertHighWater) && w.is(AlertHighWater));
  feed(w, tw, 0, 3000, 0, 0, false);
  assert(!w.is(AlertHighWater));
  // ...while an inactive one becomes unknown (HIGH float mapping unknown).
  feed(w, tw, 0, 1000, 0, -1, false);
  assert(!(w.known & AlertHighWater) && !w.is(AlertHighWater));
  // HIGH wet with LOW mapping unknown, boat level: still high water (HIGH judged on its own).
  feed(w, tw, 0, 3000, -1, 1, true);
  assert(w.is(AlertHighWater) && !w.is(AlertWaterFault));
  feed(w, tw, 0, 3000, -1, 0, false);
  assert(!w.is(AlertHighWater));

  // No IMU set high water from HIGH wet/LOW dry; IMU then confirms level -> refuted:
  // high water clears and the float fault takes over (no contradictory pair).
  AlertEngine r; uint32_t tr = 0;
  for (; tr < 3000; tr += 40) r.updateFast(tr, 0, 1, true);
  assert(r.is(AlertHighWater));
  // Hand-over without gap: at every tick one of the two flags is on.
  for (uint32_t end = tr + 6000; tr < end; tr += 40) {
    r.att.update(0, 0, 1, tr); r.updateFast(tr, 0, 1, true);
    assert(r.is(AlertHighWater) || r.is(AlertWaterFault));
    assert(!(r.is(AlertHighWater) && r.is(AlertWaterFault)));
  }
  assert(!r.is(AlertHighWater) && r.is(AlertWaterFault));
  // Reverse hand-over: LOW becomes wet -> fault -> high water, no gap/overlap at any tick.
  for (uint32_t end = tr + 4000; tr < end; tr += 40) {
    r.att.update(0, 0, 1, tr); r.updateFast(tr, 1, 1, true);
    assert(r.is(AlertHighWater) != r.is(AlertWaterFault));
  }
  assert(r.is(AlertHighWater) && !r.is(AlertWaterFault));
  // Back to fault, then LOW goes UNKNOWN: fault must hand back to high water (not block it).
  for (uint32_t end = tr + 5000; tr < end; tr += 40) {
    r.att.update(0, 0, 1, tr); r.updateFast(tr, 0, 1, true);
    assert(r.is(AlertHighWater) != r.is(AlertWaterFault));
  }
  assert(r.is(AlertWaterFault));
  for (uint32_t end = tr + 3000; tr < end; tr += 40) {
    r.att.update(0, 0, 1, tr); r.updateFast(tr, -1, 1, true);
    assert(r.is(AlertHighWater) != r.is(AlertWaterFault));
  }
  assert(r.is(AlertHighWater));
  // Fault active, then IMU lost (no level confirmation): hand back to high water, every tick one flag.
  for (uint32_t end = tr + 5000; tr < end; tr += 40) { r.att.update(0, 0, 1, tr); r.updateFast(tr, 0, 1, true); }
  assert(r.is(AlertWaterFault));
  r.att.reset();
  for (uint32_t end = tr + 3000; tr < end; tr += 40) {
    r.updateFast(tr, 0, 1, true);
    assert(r.is(AlertHighWater) != r.is(AlertWaterFault));
  }
  assert(r.is(AlertHighWater) && !r.is(AlertWaterFault));
  // HIGH dries while in fault: no spurious high water appears (IMU re-primes ~2 s, fault 3 s).
  for (uint32_t end = tr + 7000; tr < end; tr += 40) {
    r.att.update(0, 0, 1, tr); r.updateFast(tr, 0, 1, true);
  }
  assert(r.is(AlertWaterFault));
  for (uint32_t end = tr + 4000; tr < end; tr += 40) {
    r.att.update(0, 0, 1, tr); r.updateFast(tr, 0, 0, false);
    assert(!r.is(AlertHighWater));
  }
  assert(!r.is(AlertWaterFault));

  // flood_tilt must not START from a held (stale) tilt after the IMU is lost.
  {
    AlertEngine f; uint32_t tf = 0;
    feed(f, tf, 30, 10000, 0, 0, false);
    assert(f.is(AlertTilt) && !f.is(AlertFloodTilt));
    f.att.reset();
    for (uint32_t end = tf + 4000; tf < end; tf += 40) f.updateFast(tf, 1, 1, true);
    assert(f.is(AlertTilt) && f.is(AlertHighWater) && !f.is(AlertFloodTilt));
    // With live data it starts, and it is then kept through an IMU loss.
    feed(f, tf, 30, 10000, 1, 1, true);
    assert(f.is(AlertFloodTilt));
    f.att.reset();
    for (uint32_t end = tf + 2000; tf < end; tf += 40) f.updateFast(tf, 1, 1, true);
    assert(f.is(AlertFloodTilt));
  }

  // Randomised invariants over many float / attitude / pump sequences:
  //  (a) high water and float fault are never on together;
  //  (b) after inputs are constant for 7 s with HIGH known wet, exactly one of them is on;
  //  (c) after 7 s constant with HIGH known dry, neither is on.
  {
    uint32_t seed = 12345;
    auto rnd = [&](uint32_t n) { seed = seed * 1103515245u + 12345u; return (seed >> 16) % n; };
    for (int run = 0; run < 300; ++run) {
      AlertEngine z; uint32_t tz = 0;
      for (int seg = 0; seg < 12; ++seg) {
        const int low = int(rnd(3)) - 1, high = int(rnd(3)) - 1, att = int(rnd(3)); // 0 none, 1 level, 2 heeled
        const bool pump = rnd(2);
        const uint32_t len = rnd(2) ? 7000 : 40 * (1 + rnd(60));
        const float roll = att == 2 ? 15.0f : 0.0f;
        for (uint32_t end = tz + len; tz < end; tz += 40) {
          if (att) { const float rr = roll / 57.29578f; z.att.update(0, sinf(rr), cosf(rr), tz); }
          else if (seg && (tz % 1000) == 0) z.att.reset();
          z.updateFast(tz, low, high, pump);
          assert(!(z.is(AlertHighWater) && z.is(AlertWaterFault)));
        }
        if (len == 7000 && att != 0 && high == 1) assert(z.is(AlertHighWater) != z.is(AlertWaterFault));
        if (len == 7000 && high == 0) assert(!z.is(AlertHighWater) && !z.is(AlertWaterFault));
      }
    }
  }

  // "Not receding" clears when the pump is turned OFF even if HIGH became unknown.
  AlertEngine pr; uint32_t tp = 0;
  feed(pr, tp, 0, 64000, 1, 1, true);
  assert(pr.is(AlertWaterNotReceding));
  feed(pr, tp, 0, 200, 1, -1, true);
  assert(pr.is(AlertWaterNotReceding)); // kept on data loss while pump still ON
  feed(pr, tp, 0, 200, 1, -1, false);
  assert(!pr.is(AlertWaterNotReceding) && (pr.known & AlertWaterNotReceding));

  // MPU read error mid-hold: pending capsize timer must not complete on stale angles.
  AlertEngine qe; uint32_t tq = 0;
  feed(qe, tq, 0, 3000);
  feed(qe, tq, 90, 4200); // filter lag + ~2.x s held: not yet capsize
  const bool before = qe.is(AlertCapsize);
  qe.att.reset(); // what pollImu() does on an I2C error
  for (uint32_t end = tq + 3000; tq < end; tq += 40) qe.updateFast(tq, 0, 0, false);
  assert(qe.is(AlertCapsize) == before && !qe.capsize.pending);

  // IMU stops: active tilt/capsize are KEPT (buzzer must not stop on data loss).
  AlertEngine s; uint32_t ts = 0;
  feed(s, ts, 30, 10000);
  assert(s.is(AlertTilt));
  ts += 1500; s.updateFast(ts, 0, 0, false);
  assert(s.is(AlertTilt) && (s.known & AlertTilt));
  // Inactive capsize becomes unknown.
  assert(!(s.known & AlertCapsize));
  // Valid level data again clears it.
  feed(s, ts, 0, 8000);
  assert(!s.is(AlertTilt) && (s.known & AlertCapsize));

  // No IMU + HIGH wet + LOW dry: treated as high water (safer), not a float fault.
  AlertEngine n; uint32_t tn = 0;
  for (; tn < 3000; tn += 40) n.updateFast(tn, 0, 1, true);
  assert(n.is(AlertHighWater) && !n.is(AlertWaterFault));
  // Pump off -> "not receding" cannot be active.
  for (; tn < 70000; tn += 40) n.updateFast(tn, 0, 1, false);
  assert(!n.is(AlertWaterNotReceding));

  // Diagonal heel ~45 deg between axes still alarms (direction, not dominant axis).
  AlertEngine d; uint32_t td = 0;
  for (; td < 12000; td += 40) {
    const float r = 16 / 57.29578f, pp = 16 / 57.29578f;
    // roll 16, pitch 16 -> incline ~22.5 deg, direction ~45 deg
    const float gx = -sinf(pp), gy = sinf(r) * cosf(pp), gz = cosf(r) * cosf(pp);
    d.att.update(gx + ((td / 40) % 2 ? 0.003f : -0.003f), gy, gz, td);
    d.updateFast(td, 0, 0, false);
  }
  assert(d.is(AlertTilt));

  // Sensors: smoke warm-up, confirm twice, hysteresis; fire; high temp.
  AlertEngine m; m.bootMs = 0;
  assert(!m.updateSensors(10000, 900, 300, Missing) || true);
  assert(!(m.known & AlertSmoke)); // warming up -> unknown
  uint32_t tm = MQ_WARMUP_MS;
  m.updateSensors(tm, 750, 300, Missing); assert(!m.is(AlertSmoke));
  tm += 2000; m.updateSensors(tm, 750, 300, Missing); assert(m.is(AlertSmoke));
  tm += 2000; m.updateSensors(tm, 680, 300, Missing); assert(m.is(AlertSmoke)); // between 650 and 700
  tm += 2000; m.updateSensors(tm, 600, 300, Missing); assert(m.is(AlertSmoke));
  tm += 2000; m.updateSensors(tm, 600, 300, Missing); assert(!m.is(AlertSmoke));
  // Single noisy sample does not set.
  tm += 2000; m.updateSensors(tm, 900, 300, Missing);
  tm += 2000; m.updateSensors(tm, 600, 300, Missing); assert(!m.is(AlertSmoke));
  // Fire: two samples >=1000 & >=45 C.
  tm += 2000; m.updateSensors(tm, 1100, 460, Missing); assert(!m.is(AlertFire));
  tm += 2000; m.updateSensors(tm, 1100, 460, Missing);
  assert(m.is(AlertFire) && m.is(AlertSmoke) && m.is(AlertHighTemp) && m.critical());
  // Temperature missing while fire active -> fire KEPT (not cleared by data loss).
  tm += 2000; m.updateSensors(tm, 1100, Missing, Missing);
  assert(m.is(AlertFire) && m.is(AlertHighTemp) && (m.known & AlertSmoke));
  // Valid cool readings clear it after two samples.
  tm += 2000; m.updateSensors(tm, 200, 300, Missing);
  tm += 2000; m.updateSensors(tm, 200, 300, Missing);
  assert(!m.is(AlertFire) && !m.is(AlertHighTemp));
  tm += 2000; m.updateSensors(tm, 200, Missing, Missing);
  assert(!(m.known & AlertFire) && !(m.known & AlertHighTemp));
  // Hot without smoke -> high temperature only.
  AlertEngine hot; hot.bootMs = 0; uint32_t th = MQ_WARMUP_MS;
  hot.updateSensors(th, 200, 470, Missing); th += 2000; hot.updateSensors(th, 200, 470, Missing);
  assert(hot.is(AlertHighTemp) && !hot.is(AlertFire) && !hot.is(AlertSmoke));

  // BS6 codec round trip + JSON.
  Packet p; strcpy(p.boot, "test-boot-6"); p.seq = 7; p.uptimeMs = 5000; p.sampled = true;
  p.temperatureDeci = 300; p.axMg = 0; p.ayMg = 422; p.azMg = 906; p.mqRaw = 300;
  p.boatAlerts = true; p.rollDeci = 250; p.pitchDeci = -12;
  p.alertMask = AlertTilt; p.alertKnown = AlertMaskAll & ~AlertSmoke;
  char radio[RadioCapacity], usb[JsonCapacity]; Packet q;
  assert(encodeRadio(p, radio, sizeof(radio)) && !strncmp(radio, "BS6,", 4));
  assert(decodeRadio(radio, strlen(radio), q) && q.boatAlerts && q.rollDeci == 250 && q.alertMask == AlertTilt);
  assert(encodeUsb(q, -60, 8.0f, usb, sizeof(usb)));
  assert(strstr(usb, "\"alert_source\":\"boat\""));
  assert(strstr(usb, "\"tilt\":true") && strstr(usb, "\"smoke\":null") && strstr(usb, "\"capsize\":false"));
  assert(strstr(usb, "\"roll_deg\":25.0") && strstr(usb, "\"flood_tilt\":false"));
  // Mask outside known is invalid.
  p.alertKnown = 0; assert(!valid(p));
  // Worst-case BS6 length still fits the SX127x payload.
  p = Packet{}; memset(p.boat, 'B', 16); p.boat[16] = 0; memset(p.boot, 'b', 32); p.boot[32] = 0;
  p.seq = UINT32_MAX; p.uptimeMs = UINT64_C(9007199254740991); p.sampled = true;
  p.temperatureDeci = -550; p.axMg = p.ayMg = p.azMg = -2000; p.mqRaw = 4095;
  p.gpsStatus = GpsOk; p.gpsValid = true; p.latE7 = -900000000; p.lonE7 = -1800000000; p.gpsAgeMs = 5000;
  p.pumpCommand = 1; p.autoMode = 1; p.boatAlerts = true; p.rollDeci = -1800; p.pitchDeci = -900;
  p.alertMask = p.alertKnown = AlertMaskAll;
  assert(encodeRadio(p, radio, sizeof(radio)) && strlen(radio) <= 255);
  assert(decodeRadio(radio, strlen(radio), q) && q.alertMask == AlertMaskAll);
  // Legacy BS5 still decodes, shore-derived alerts.
  p.boatAlerts = false; p.rollDeci = p.pitchDeci = Missing; p.alertMask = p.alertKnown = 0;
  assert(encodeRadio(p, radio, sizeof(radio)) && !strncmp(radio, "BS5,", 4));
  assert(decodeRadio(radio, strlen(radio), q) && !q.boatAlerts);
  assert(encodeUsb(q, -60, 8.0f, usb, sizeof(usb)) && strstr(usb, "\"alert_source\":\"shore\""));
  std::cout << "PASS: alert engine (wave/tilt/capsize/hysteresis/calibration/water/smoke/fire) + BS6 codec, max len "
            << strlen(radio) << "\n";
}
