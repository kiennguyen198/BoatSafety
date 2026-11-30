#pragma once
// Boat-side multi-sensor alert logic (portable: compiled for ESP32 and host tests).
// All thresholds are provisional MODEL test values, not ship safety limits.
#include <stdint.h>
#include <math.h>
#include "demo_config.h"

namespace boatsafety {

enum AlertBit : uint16_t {
  AlertSmoke = 1u << 0,           // MQ-2 above threshold (after warm-up, hysteresis)
  AlertFire = 1u << 1,            // MQ-2 high AND DHT11 hot, confirmed twice
  AlertHighTemp = 1u << 2,        // DHT11 hot, confirmed twice
  AlertTilt = 1u << 3,            // filtered incline held to one side
  AlertCapsize = 1u << 4,         // filtered incline very large, held
  AlertHighWater = 1u << 5,       // HIGH float wet, confirmed by LOW or by heel
  AlertWaterFault = 1u << 6,      // HIGH wet, LOW dry while near level
  AlertFloodTilt = 1u << 7,       // high water AND sustained tilt
  AlertWaterNotReceding = 1u << 8 // high water persists while pump commanded on
};
constexpr uint16_t AlertMaskAll = 0x1FF;
constexpr uint16_t AlertCritical = AlertFire | AlertCapsize | AlertHighWater | AlertFloodTilt;

// Thresholds (degrees, ms, ADC, deci-degC). Starting points for model tests.
constexpr float TILT_SET_DEG = 20.0f, TILT_CLEAR_DEG = 15.0f;
constexpr uint32_t TILT_SET_MS = 5000, TILT_CLEAR_MS = 2000;
constexpr float CAPSIZE_SET_DEG = 75.0f, CAPSIZE_CLEAR_DEG = 60.0f;
constexpr uint32_t CAPSIZE_SET_MS = 3000, CAPSIZE_CLEAR_MS = 3000;
constexpr float MAX_LEVEL_OFFSET_DEG = 15.0f; // level_cal refuses larger mounting error
constexpr float LEVEL_FOR_FLOAT_DEG = 10.0f; // below this the boat is "near level"
constexpr uint32_t WATER_SET_MS = 2000, WATER_CLEAR_MS = 2000;
constexpr uint32_t FAULT_SET_MS = 3000, FAULT_CLEAR_MS = 1000;
constexpr uint32_t NOT_RECEDING_MS = 60000;
constexpr int32_t MQ_SMOKE_CLEAR = 650;          // set is > MQ_SMOKE_THRESHOLD (700)
constexpr int32_t MQ_FIRE_CLEAR = 900;           // set is >= MQ_FIRE_THRESHOLD (1000)
constexpr int32_t HOT_CLEAR_DECI_C = 430;        // set is >= FIRE_TEMPERATURE_DECI_C (450)
constexpr uint32_t MQ_WARMUP_MS = 60000;         // MQ-2 heater settling after power-on
constexpr uint32_t CONFIRM_MS = 2000;            // two consecutive 2 s samples

// Condition must hold continuously for setMs to activate; clear condition must
// hold for clearMs to deactivate. Uses unsigned arithmetic (millis wrap safe).
struct Hold {
  bool active = false, pending = false;
  uint32_t since = 0;
  void reset() { active = pending = false; }
  bool update(bool setCond, bool clearCond, uint32_t now, uint32_t setMs, uint32_t clearMs) {
    const bool before = active;
    const bool cond = active ? clearCond : setCond;
    if (!cond) pending = false;
    else {
      if (!pending) { pending = true; since = now; }
      if (uint32_t(now - since) >= (active ? clearMs : setMs)) { active = !active; pending = false; }
    }
    return active != before;
  }
};

// Low-pass gravity vector from accelerometer samples (~25 Hz). Samples whose
// magnitude is far from 1 g (wave/linear acceleration) get a much slower filter.
// This REDUCES, not removes, wave-induced error. No gyro fusion.
struct AttitudeFilter {
  float gx = 0, gy = 0, gz = 1;
  bool primed = false;
  uint32_t lastMs = 0, primedMs = 0, lastGoodMs = 0;
  float rollOffset = 0, pitchOffset = 0; // manual level calibration, degrees
  void reset() { primed = false; }
  void update(float ax, float ay, float az, uint32_t now) {
    const float mag = sqrtf(ax*ax + ay*ay + az*az);
    if (!(mag > 0.5f && mag < 1.5f)) return; // gross outlier, keep previous estimate
    if (!primed || uint32_t(now - lastGoodMs) > 1000) {
      gx = ax; gy = ay; gz = az; primed = true; primedMs = now; lastMs = lastGoodMs = now;
      return;
    }
    float dt = uint32_t(now - lastMs) / 1000.0f;
    if (dt > 0.5f) dt = 0.5f;
    lastMs = lastGoodMs = now;
    const float tau = fabsf(mag - 1.0f) > 0.15f ? 6.0f : 1.5f; // seconds
    const float k = dt / (tau + dt);
    gx += k * (ax - gx); gy += k * (ay - gy); gz += k * (az - gz);
  }
  bool ready(uint32_t now) const {
    return primed && uint32_t(now - primedMs) >= 2000 && uint32_t(now - lastGoodMs) <= 1000;
  }
  static float deg(float r) { return r * 57.29578f; }
  float rawRoll() const { return deg(atan2f(gy, gz)); }
  float rawPitch() const { return deg(atan2f(-gx, sqrtf(gy*gy + gz*gz))); }
  static float wrap180(float a) { while (a > 180) a -= 360; while (a <= -180) a += 360; return a; }
  float roll() const { return wrap180(rawRoll() - rollOffset); }
  float pitch() const { return rawPitch() - pitchOffset; }
  // Angle between boat "up" and vertical, 0..180.
  float incline() const {
    const float r = roll() / 57.29578f, p = pitch() / 57.29578f;
    float c = cosf(r) * cosf(p);
    c = c > 1 ? 1 : (c < -1 ? -1 : c);
    return deg(acosf(c));
  }
  // Heel direction in the deck plane, degrees (-180..180]. Used to require one side.
  float direction() const { return deg(atan2f(pitch(), roll())); }
};

// Angular distance between two directions, 0..180.
inline float angleDiff(float a, float b) {
  float d = fabsf(a - b);
  while (d > 360) d -= 360;
  return d > 180 ? 360 - d : d;
}

struct AlertEngine {
  AttitudeFilter att;
  Hold smoke, fire, hot, tilt, capsize, water, fault, receding;
  float tiltDir = 0;
  bool waterOn = false; // high-water ALERT (water Hold = HIGH float wet, debounced)
  bool floodOn = false; // high water + sustained tilt, confirmed with live data
  uint32_t bootMs = 0;
  uint16_t active = 0, known = 0;

  void set(uint16_t bit, bool on, bool isKnown) {
    if (isKnown) known |= bit; else known &= uint16_t(~bit);
    if (isKnown && on) active |= bit; else active &= uint16_t(~bit);
  }
  bool is(uint16_t bit) const { return (active & bit) != 0; }
  // Input invalid: an ACTIVE alert stays active (only a valid sample may clear it);
  // an inactive one becomes unknown. Pending timers restart.
  void hold(uint16_t bit, Hold &h, bool valid) {
    if (!valid) h.pending = false;
    set(bit, h.active, valid || h.active);
  }

  // Call once per 2 s sensor sample. Returns true if any bit changed.
  bool updateSensors(uint32_t now, int32_t mqRaw, int32_t tempDeci, int32_t missing) {
    const uint16_t activeBefore = active, knownBefore = known;
    const bool mqOk = mqRaw != missing && mqRaw >= 0 && mqRaw <= 4095;
    const bool warm = uint32_t(now - bootMs) >= MQ_WARMUP_MS;
    const bool tOk = tempDeci != missing;
    if (mqOk && warm) smoke.update(mqRaw > MQ_SMOKE_THRESHOLD, mqRaw < MQ_SMOKE_CLEAR, now, CONFIRM_MS, CONFIRM_MS);
    hold(AlertSmoke, smoke, mqOk && warm);
    if (mqOk && warm && tOk)
      fire.update(mqRaw >= MQ_FIRE_THRESHOLD && tempDeci >= FIRE_TEMPERATURE_DECI_C,
                  mqRaw < MQ_FIRE_CLEAR || tempDeci < HOT_CLEAR_DECI_C, now, CONFIRM_MS, CONFIRM_MS);
    hold(AlertFire, fire, mqOk && warm && tOk);
    if (tOk) hot.update(tempDeci >= FIRE_TEMPERATURE_DECI_C, tempDeci < HOT_CLEAR_DECI_C, now, CONFIRM_MS, CONFIRM_MS);
    hold(AlertHighTemp, hot, tOk);
    return active != activeBefore || known != knownBefore;
  }

  // Call every loop (fast). low/high: 1 wet, 0 dry, -1 unknown.
  bool updateFast(uint32_t now, int low, int high, bool pumpOn) {
    const uint16_t activeBefore = active, knownBefore = known;
    const bool attOk = att.ready(now);
    const float inc = attOk ? att.incline() : 0;
    if (attOk) {
      // Restart the tilt timer if the heel swings to another side (> 90 deg away).
      const float dir = att.direction();
      if (!tilt.active && (!tilt.pending || angleDiff(dir, tiltDir) > 90)) { tilt.pending = false; tiltDir = dir; }
      tilt.update(inc >= TILT_SET_DEG, inc < TILT_CLEAR_DEG, now, TILT_SET_MS, TILT_CLEAR_MS);
      capsize.update(inc >= CAPSIZE_SET_DEG, inc < CAPSIZE_CLEAR_DEG, now, CAPSIZE_SET_MS, CAPSIZE_CLEAR_MS);
    }
    hold(AlertTilt, tilt, attOk);
    hold(AlertCapsize, capsize, attOk);

    // HIGH float is evaluated on its own; LOW and attitude only CONFIRM or REFUTE it.
    const bool highOk = high >= 0;
    const bool levelKnown = attOk && inc < LEVEL_FOR_FLOAT_DEG; // confirmed near level
    const bool split = high == 1 && low == 0;                   // HIGH wet, LOW (known) dry
    const bool refuted = split && levelKnown;                   // level boat cannot have this
    const bool faultBefore = fault.active;
    if (highOk) {
      // `water` = "HIGH float wet" (2 s on / 2 s off). It becomes the high-water ALERT
      // unless refuted, in which case the float fault takes over (see waterOn below).
      water.update(high == 1, high == 0, now, WATER_SET_MS, WATER_CLEAR_MS);
      // Fault: refuted for 3 s. Clears (1 s) as soon as it is no longer refuted: contacts agree,
      // LOW unknown, boat heels, or attitude lost (no level confirmation -> HIGH wins, safer).
      fault.update(refuted, !refuted, now, FAULT_SET_MS, FAULT_CLEAR_MS);
    }
    // High-water alert with a gap-free, overlap-free hand-over to/from the float fault:
    // fault on -> alert off in the same tick; fault cleared while HIGH still wet -> alert on at once.
    const bool handBack = faultBefore && !fault.active && high == 1;
    if (fault.active || !water.active) waterOn = false;
    else if (!waterOn) waterOn = high == 1 && (handBack || !refuted); // never (re)start on a drying float
    if (highOk && waterOn) receding.update(pumpOn, !pumpOn, now, NOT_RECEDING_MS, 0);
    if (!waterOn || !pumpOn) receding.reset(); // pump OFF clears it even if HIGH went unknown
    set(AlertHighWater, waterOn, highOk || waterOn);
    hold(AlertWaterFault, fault, highOk);
    hold(AlertWaterNotReceding, receding, highOk || !pumpOn);
    // Combined alert: may only START while both inputs are currently valid (never from a held,
    // stale flag); once on it is kept through data loss like the others, and ends with either part.
    if (!(waterOn && tilt.active)) floodOn = false;
    else if (!floodOn) floodOn = highOk && attOk;
    set(AlertFloodTilt, floodOn, (highOk && attOk) || floodOn);
    return active != activeBefore || known != knownBefore;
  }
  bool critical() const { return (active & AlertCritical) != 0; }
};
} // namespace boatsafety