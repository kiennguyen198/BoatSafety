#pragma once

// Portable codec: the exact same functions are compiled for ESP32 and host tests.
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <inttypes.h>
#include <math.h>
#include "demo_config.h"
#include "alert_engine.h"

namespace boatsafety {
constexpr int32_t Missing = -32768;
constexpr size_t RadioCapacity = 256; // Includes NUL; SX127x payload limit is 255.
constexpr size_t JsonCapacity = 1280;
constexpr int32_t NoCoordinate = INT32_MIN;
enum GpsStatus : uint8_t { GpsUnknown, GpsOk, GpsMissing, GpsError };

struct Packet {
  char boat[17] = "BOAT01";
  char boot[33] = {};
  uint32_t seq = 0;
  uint64_t uptimeMs = 0; // BOAT clock, never the receiver's uptime.
  uint8_t lowRaw = 1, highRaw = 1;
  int8_t waterLow = -1, waterHigh = -1; // -1 = orientation not confirmed.
  bool sos = false;
  bool sampled = false;
  int32_t temperatureDeci = Missing;
  int32_t axMg = Missing, ayMg = Missing, azMg = Missing;
  int32_t mqRaw = Missing;
  uint8_t gpsStatus = GpsUnknown;
  bool gpsValid = false;
  int32_t latE7 = NoCoordinate, lonE7 = NoCoordinate;
  uint32_t gpsAgeMs = UINT32_MAX;
  int8_t pumpCommand = -1; // GPIO command only; -1 = older/unknown firmware.
  int8_t autoMode = -1;
  // BS6: boat-side filtered/calibrated attitude and multi-sensor alert bits
  // (see alert_engine.h). Older packets leave boatAlerts false.
  bool boatAlerts = false;
  int32_t rollDeci = Missing, pitchDeci = Missing;
  uint16_t alertMask = 0, alertKnown = 0;
};
constexpr uint16_t AlertBitsAll = 0x1FF;

inline int waterOrderFault(int low, int high) {
  return low < 0 || high < 0 ? -1 : (high == 1 && low == 0 ? 1 : 0);
}

inline int smokeFromAdc(const Packet &p) {
  if (!p.sampled || p.mqRaw < 0 || p.mqRaw > 4095) return -1;
  return p.mqRaw > MQ_SMOKE_THRESHOLD ? 1 : 0;
}

inline int fireFromSensors(const Packet &p) {
  if (smokeFromAdc(p) < 0 || p.temperatureDeci == Missing) return -1;
  return p.mqRaw >= MQ_FIRE_THRESHOLD && p.temperatureDeci >= FIRE_TEMPERATURE_DECI_C ? 1 : 0;
}

inline bool identifier(const char *s, size_t capacity) {
  size_t n = 0;
  for (; n < capacity && s[n]; ++n) {
    char c = s[n];
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.')) return false;
  }
  return n > 0 && n < capacity;
}
inline bool rangeOrMissing(int32_t n, int32_t lo, int32_t hi) {
  return n == Missing || (n >= lo && n <= hi);
}
inline bool valid(const Packet &p) {
  const bool allAccelMissing = p.axMg == Missing && p.ayMg == Missing && p.azMg == Missing;
  const bool allAccelPresent = p.axMg != Missing && p.ayMg != Missing && p.azMg != Missing;
  const bool gpsOk = p.gpsStatus <= GpsError && (p.gpsValid ?
    (p.gpsStatus == GpsOk && p.latE7 >= -900000000 && p.latE7 <= 900000000 &&
     p.lonE7 >= -1800000000 && p.lonE7 <= 1800000000 && p.gpsAgeMs <= 5000) :
    (p.latE7 == NoCoordinate && p.lonE7 == NoCoordinate && p.gpsAgeMs == UINT32_MAX));
  const bool alertsOk = p.boatAlerts ?
    (p.alertMask <= AlertBitsAll && p.alertKnown <= AlertBitsAll && (p.alertMask & ~p.alertKnown) == 0 &&
     rangeOrMissing(p.rollDeci, -1800, 1800) && rangeOrMissing(p.pitchDeci, -900, 900) &&
     ((p.rollDeci == Missing) == (p.pitchDeci == Missing))) :
    (p.alertMask == 0 && p.alertKnown == 0 && p.rollDeci == Missing && p.pitchDeci == Missing);
  return gpsOk && alertsOk && p.pumpCommand >= -1 && p.pumpCommand <= 1 &&
    p.autoMode >= -1 && p.autoMode <= 1 &&
    identifier(p.boat, sizeof(p.boat)) && identifier(p.boot, sizeof(p.boot)) &&
    p.uptimeMs <= UINT64_C(9007199254740991) && p.lowRaw <= 1 && p.highRaw <= 1 &&
    p.waterLow >= -1 && p.waterLow <= 1 && p.waterHigh >= -1 && p.waterHigh <= 1 &&
    rangeOrMissing(p.temperatureDeci, -550, 1250) &&
    rangeOrMissing(p.axMg, -2000, 2000) && rangeOrMissing(p.ayMg, -2000, 2000) &&
    rangeOrMissing(p.azMg, -2000, 2000) && (allAccelMissing || allAccelPresent) &&
    rangeOrMissing(p.mqRaw, 0, 4095) &&
    (p.sampled || (p.temperatureDeci == Missing && allAccelMissing && p.mqRaw == Missing));
}

inline bool encodeRadio(const Packet &p, char *out, size_t cap) {
  if (!valid(p) || !out || cap == 0) return false;
  int n = snprintf(out, cap,
    "%s,%s,%s,%" PRIu32 ",%" PRIu64 ",%u,%u,%d,%d,%u,%ld,%ld,%ld,%ld,%ld,%u,%u,%u,%ld,%ld,%" PRIu32 ",%d,%d",
    p.boatAlerts ? "BS6" : "BS5",
    p.boat, p.boot, p.seq, p.uptimeMs, unsigned(p.lowRaw), unsigned(p.highRaw),
    int(p.waterLow), int(p.waterHigh), unsigned(p.sos), long(p.temperatureDeci),
    long(p.axMg), long(p.ayMg), long(p.azMg), long(p.mqRaw), unsigned(p.sampled),
    unsigned(p.gpsStatus), unsigned(p.gpsValid), long(p.latE7), long(p.lonE7), p.gpsAgeMs, int(p.pumpCommand), int(p.autoMode));
  if (n > 0 && p.boatAlerts && size_t(n) < cap)
    n += snprintf(out + n, cap - size_t(n), ",%ld,%ld,%u,%u",
      long(p.rollDeci), long(p.pitchDeci), unsigned(p.alertMask), unsigned(p.alertKnown));
  return n > 0 && size_t(n) < cap && size_t(n) < RadioCapacity;
}

inline bool unsignedDecimal(const char *s, uint64_t limit, uint64_t &out) {
  if (!s || !*s) return false;
  uint64_t n = 0;
  for (; *s; ++s) {
    if (*s < '0' || *s > '9') return false;
    unsigned digit = unsigned(*s - '0');
    if (digit > limit || n > (limit - digit) / 10) return false;
    n = n * 10 + digit;
  }
  out = n;
  return true;
}
inline bool signedDecimal(const char *s, int32_t &out) {
  if (!s || !*s) return false;
  bool negative = *s == '-';
  if (negative) ++s;
  uint64_t n = 0;
  if (!unsignedDecimal(s, negative ? UINT64_C(2147483648) : UINT64_C(2147483647), n)) return false;
  out = int32_t(negative ? -int64_t(n) : int64_t(n));
  return true;
}

inline bool decodeRadio(const char *data, size_t length, Packet &out) {
  if (!data || !length || length >= RadioCapacity || memchr(data, '\0', length)) return false;
  char buffer[RadioCapacity];
  memcpy(buffer, data, length);
  buffer[length] = '\0';
  char *fields[27] = {buffer};
  size_t count = 1;
  for (size_t i = 0; i < length; ++i) {
    if (buffer[i] == ',') {
      if (count == 27) return false;
      buffer[i] = '\0'; fields[count++] = buffer + i + 1;
    }
  }
  const bool alertVersion = count == 27 && !strcmp(fields[0], "BS6");
  const bool autoVersion = alertVersion || (count == 23 && !strcmp(fields[0], "BS5"));
  const bool pumpVersion = autoVersion || (count == 22 && !strcmp(fields[0], "BS4"));
  const bool gpsVersion = pumpVersion || (count == 21 && !strcmp(fields[0], "BS3"));
  if ((!gpsVersion && (count != 16 || strcmp(fields[0], "BS2"))) ||
      strlen(fields[1]) >= sizeof(out.boat) || strlen(fields[2]) >= sizeof(out.boot)) return false;
  Packet p;
  strcpy(p.boat, fields[1]); strcpy(p.boot, fields[2]);
  uint64_t n;
  if (!unsignedDecimal(fields[3], UINT32_MAX, n)) return false;
  p.seq = uint32_t(n);
  if (!unsignedDecimal(fields[4], UINT64_C(9007199254740991), p.uptimeMs)) return false;
  if (!unsignedDecimal(fields[5], 1, n)) return false;
  p.lowRaw = uint8_t(n);
  if (!unsignedDecimal(fields[6], 1, n)) return false;
  p.highRaw = uint8_t(n);
  int32_t state;
  if (!signedDecimal(fields[7], state) || state < -1 || state > 1) return false;
  p.waterLow = int8_t(state);
  if (!signedDecimal(fields[8], state) || state < -1 || state > 1) return false;
  p.waterHigh = int8_t(state);
  if (!unsignedDecimal(fields[9], 1, n)) return false;
  p.sos = n == 1;
  if (!signedDecimal(fields[10], p.temperatureDeci) || !signedDecimal(fields[11], p.axMg) ||
      !signedDecimal(fields[12], p.ayMg) || !signedDecimal(fields[13], p.azMg) ||
      !signedDecimal(fields[14], p.mqRaw)) return false;
  if (!unsignedDecimal(fields[15], 1, n)) return false;
  p.sampled = n == 1;
  if (gpsVersion) {
    if (!unsignedDecimal(fields[16], GpsError, n)) return false;
    p.gpsStatus = uint8_t(n);
    if (!unsignedDecimal(fields[17], 1, n)) return false;
    p.gpsValid = n == 1;
    if (!signedDecimal(fields[18], p.latE7) || !signedDecimal(fields[19], p.lonE7) ||
        !unsignedDecimal(fields[20], UINT32_MAX, n)) return false;
    p.gpsAgeMs = uint32_t(n);
  }
  if (pumpVersion) {
    if (!signedDecimal(fields[21], state) || state < -1 || state > 1) return false;
    p.pumpCommand = int8_t(state);
  }
  if (autoVersion) {
    if (!signedDecimal(fields[22], state) || state < -1 || state > 1) return false;
    p.autoMode = int8_t(state);
  }
  if (alertVersion) {
    p.boatAlerts = true;
    if (!signedDecimal(fields[23], p.rollDeci) || !signedDecimal(fields[24], p.pitchDeci)) return false;
    if (!unsignedDecimal(fields[25], AlertBitsAll, n)) return false;
    p.alertMask = uint16_t(n);
    if (!unsignedDecimal(fields[26], AlertBitsAll, n)) return false;
    p.alertKnown = uint16_t(n);
  }
  if (!valid(p)) return false;
  out = p; // Never partially overwrite the last good packet on parse failure.
  return true;
}

inline const char *tri(int state) { return state < 0 ? "null" : state ? "true" : "false"; }
inline const char *scaled(int32_t value, int divisor, unsigned decimals, char *out, size_t cap) {
  if (value == Missing) return "null";
  snprintf(out, cap, "%.*f", int(decimals), double(value) / divisor);
  return out;
}
// Quasi-static estimate in SENSOR axes, not a calibrated boat attitude.
// No boot auto-zero, gyro fusion or tilt/capsize alarm is implied.
struct Inclination { int32_t rollDeci = Missing, pitchDeci = Missing; };
inline Inclination inclination(const Packet &p) {
  Inclination a;
  if (!p.sampled || p.axMg == Missing || p.ayMg == Missing || p.azMg == Missing) return a;
  const double x = p.axMg, y = p.ayMg, z = p.azMg;
  const double yz = sqrt(y*y + z*z), magnitude = sqrt(x*x + y*y + z*z);
  // Provisional plausibility gate, NOT proof of absence of linear acceleration.
  if (magnitude < 500 || magnitude > 1500) return a;
  constexpr double DeciDegrees = 572.9577951308232;
  a.pitchDeci = int32_t(lround(atan2(-x, yz) * DeciDegrees));
  // Roll cannot be observed when the sensor X axis aligns with gravity.
  if (yz >= 1) a.rollDeci = int32_t(lround(atan2(y, z) * DeciDegrees));
  return a;
}
inline bool encodeUsb(const Packet &p, int rssiDbm, float snrDb, char *out, size_t cap,
                      uint32_t transportAgeMs = 0) {
  if (!valid(p) || !out || cap == 0 || rssiDbm < -200 || rssiDbm > 20 ||
      !(snrDb >= -100 && snrDb <= 100)) return false; // Also rejects NaN.
  char t[20], ax[20], ay[20], az[20], mq[16], roll[20], pitch[20];
  Inclination angle = inclination(p);
  if (p.boatAlerts) { angle.rollDeci = p.rollDeci; angle.pitchDeci = p.pitchDeci; }
  // BS6: alerts decided on the boat. Older packets: legacy shore derivation.
  auto alertTri = [&](uint16_t b) -> const char * {
    return !(p.alertKnown & b) ? "null" : (p.alertMask & b) ? "true" : "false";
  };
  const char *aHigh = p.boatAlerts ? alertTri(AlertHighWater) : tri(p.waterHigh);
  const char *aFault = p.boatAlerts ? alertTri(AlertWaterFault) : tri(waterOrderFault(p.waterLow, p.waterHigh));
  const char *aSmoke = p.boatAlerts ? alertTri(AlertSmoke) : tri(smokeFromAdc(p));
  const char *aFire = p.boatAlerts ? alertTri(AlertFire) : tri(fireFromSensors(p));
  const char *aTilt = p.boatAlerts ? alertTri(AlertTilt) : "null";
  const char *aCapsize = p.boatAlerts ? alertTri(AlertCapsize) : "null";
  const char *aHot = p.boatAlerts ? alertTri(AlertHighTemp) : "null";
  const char *aFlood = p.boatAlerts ? alertTri(AlertFloodTilt) : "null";
  const char *aRecede = p.boatAlerts ? alertTri(AlertWaterNotReceding) : "null";
  const bool imuOk = p.axMg != Missing;
  char lat[24], lon[24], age[24];
  const char *gpsStates[] = {"unknown", "ok", "missing", "error"};
  snprintf(lat, sizeof(lat), "%.7f", double(p.latE7) / 10000000);
  snprintf(lon, sizeof(lon), "%.7f", double(p.lonE7) / 10000000);
  snprintf(age, sizeof(age), "%" PRIu64, uint64_t(p.gpsAgeMs) + transportAgeMs);
  int n = snprintf(out, cap,
    "{\"version\":1,\"boat_id\":\"%s\",\"boot_id\":\"%s\",\"seq\":%" PRIu32
    ",\"uptime_ms\":%" PRIu64
    ",\"alert_source\":\"%s\""
    ",\"alerts\":{\"sos\":%s,\"high_water\":%s,\"water_sensor_fault\":%s,\"tilt\":%s,\"capsize\":%s,\"smoke\":%s,\"fire\":%s,\"high_temperature\":%s,\"flood_tilt\":%s,\"water_not_receding\":%s}"
    ",\"water_low\":%s,\"water_high\":%s,\"auto_mode\":%s,\"pump_command\":%s"
    ",\"roll_deg\":%s,\"pitch_deg\":%s,\"smoke_raw\":%s,\"temperature_c\":%s"
    ",\"gps_valid\":%s,\"lat\":%s,\"lon\":%s,\"gps_age_ms\":%s"
    ",\"sensor_status\":{\"imu\":\"%s\",\"water_low\":\"%s\",\"water_high\":\"%s\",\"smoke\":\"%s\",\"temperature\":\"%s\",\"gps\":\"%s\"}"
    ",\"rssi_dbm\":%d,\"snr_db\":%.2f"
    ",\"contact_raw\":{\"low\":%u,\"high\":%u},\"acceleration_g\":{\"x\":%s,\"y\":%s,\"z\":%s}}",
    p.boat, p.boot, p.seq, p.uptimeMs, p.boatAlerts ? "boat" : "shore",
    tri(p.sos), aHigh, aFault, aTilt, aCapsize, aSmoke, aFire, aHot, aFlood, aRecede,
    tri(p.waterLow), tri(p.waterHigh), tri(p.autoMode), tri(p.pumpCommand),
    scaled(angle.rollDeci, 10, 1, roll, sizeof(roll)),
    scaled(angle.pitchDeci, 10, 1, pitch, sizeof(pitch)),
    scaled(p.mqRaw, 1, 0, mq, sizeof(mq)),
    scaled(p.temperatureDeci, 10, 1, t, sizeof(t)),
    p.gpsStatus == GpsOk ? tri(p.gpsValid) : "null",
    p.gpsValid ? lat : "null", p.gpsValid ? lon : "null", p.gpsValid ? age : "null",
    !imuOk ? (p.sampled ? "error" : "unknown") : (p.boatAlerts && p.rollDeci == Missing) ? "unknown" : "ok",
    p.waterLow < 0 ? "unknown" : "ok", p.waterHigh < 0 ? "unknown" : "ok",
    p.mqRaw == Missing ? "unknown" : "ok", p.temperatureDeci == Missing ? (p.sampled ? "error" : "unknown") : "ok",
    gpsStates[p.gpsStatus], rssiDbm, double(snrDb), unsigned(p.lowRaw), unsigned(p.highRaw),
    scaled(p.axMg, 1000, 3, ax, sizeof(ax)), scaled(p.ayMg, 1000, 3, ay, sizeof(ay)),
    scaled(p.azMg, 1000, 3, az, sizeof(az)));
  return n > 0 && size_t(n) < cap;
}

// Raw is electrical contact state. No water meaning until wetLevel is confirmed.
inline int8_t waterFromContact(uint8_t raw, int wetLevel) {
  return wetLevel == 0 || wetLevel == 1 ? int8_t(raw == wetLevel) : int8_t(-1);
}
struct DebouncedInput {
  uint8_t stable = 1, candidate = 1;
  uint32_t changedMs = 0;
  bool update(uint8_t raw, uint32_t now) {
    if (candidate != raw) { candidate = raw; changedMs = now; }
    if (candidate != stable && uint32_t(now - changedMs) >= 30) {
      stable = candidate; return true;
    }
    return false;
  }
};
struct SosLatch {
  bool active = false;
  bool press() { const bool changed = !active; active = true; return changed; }
  bool clear(bool released) {
    if (!released) return false;
    active = false; return true;
  }
};
} // namespace boatsafety
