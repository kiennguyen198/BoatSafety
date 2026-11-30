#pragma once
#include <TinyGPS++.h>
#include <esp_timer.h>
#include "demo_config.h"
#include "demo_protocol.h"
#include <stdlib.h>

// Reject incomplete coordinate terms even if the sentence claims a fix.
// TinyGPS++ can otherwise retain a previous coordinate for an empty term.
inline bool gpsCoordinateTerms(const char *line) {
  char copy[128];
  if (strlen(line) >= sizeof(copy)) return false;
  strcpy(copy, line);
  char *f[16] = {copy}; unsigned n = 1;
  for (char *c = copy; *c; ++c) if (*c == ',' || *c == '*') {
    *c = 0; if (n < 16) f[n++] = c+1;
  }
  const bool rmc = !strcmp(f[0], "$GPRMC") || !strcmp(f[0], "$GNRMC");
  const bool gga = !strcmp(f[0], "$GPGGA") || !strcmp(f[0], "$GNGGA");
  const unsigned i = rmc ? 3 : 2;
  if ((!rmc && !gga) || n <= i+3 || strlen(f[i+1]) != 1 || strlen(f[i+3]) != 1 ||
      (f[i+1][0] != 'N' && f[i+1][0] != 'S') ||
      (f[i+3][0] != 'E' && f[i+3][0] != 'W')) return false;
  for (unsigned axis = 0; axis < 2; ++axis) {
    const char *s = f[i+2*axis];
    unsigned digits = 0, dots = 0;
    for (const char *c = s; *c; ++c) {
      if (*c == '.') { if (++dots > 1) return false; }
      else if (*c < '0' || *c > '9') return false;
      else if (!dots) ++digits;
    }
    if (digits != (axis == 0 ? 4U : 5U)) return false;
    const double value = strtod(s, nullptr);
    const double degrees = floor(value/100), minutes = value - 100*degrees;
    const double limit = axis == 0 ? 90 : 180;
    if (minutes >= 60 || degrees > limit || (degrees == limit && minutes != 0)) return false;
  }
  return true;
}

// UART2 RX only; GPS RX is unconnected. No commands are sent to the module.
HardwareSerial gpsSerial(2);
TinyGPSPlus gps;
TinyGPSCustom gpsRmc(gps, "GPRMC", 2), gpsGnRmc(gps, "GNRMC", 2);
TinyGPSCustom gpsGga(gps, "GPGGA", 6), gpsGnGga(gps, "GNGGA", 6);
bool gpsSeenByte = false, gpsSeenSentence = false, gpsFix = false;
uint64_t gpsLastByteMs = 0, gpsLastSentenceMs = 0, gpsFixMs = 0;
double gpsLat = 0, gpsLon = 0; // Never exported unless a real current fix exists.
bool gpsRawEnabled = true;
uint32_t gpsRawUntilMs = 0;

void pollGps() {
  static char raw[128];
  static size_t used = 0;
  static bool overflow = false;
  if (gpsRawEnabled && int32_t(millis() - gpsRawUntilMs) >= 0) gpsRawEnabled = false;
  // Bound work so a noisy UART cannot starve SOS, music or LoRa.
  for (unsigned count = 0; count < 256 && gpsSerial.available(); ++count) {
    const char c = char(gpsSerial.read());
    const uint64_t now = uint64_t(esp_timer_get_time()) / 1000;
    gpsSeenByte = true; gpsLastByteMs = now;
    if (c == '$') { used = 0; overflow = false; }
    if (c == '\n') {
      raw[used] = 0;
      if (gpsRawEnabled && used && !overflow) Serial.printf("NMEA RAW: %s\n", raw);
      // Keep sentence until the next '$', including for LF-only input.
    } else if (c != '\r') {
      if (used < sizeof(raw)-1) raw[used++] = c;
      else overflow = true;
    }
    if (!gps.encode(c)) continue; // Checksum must pass before trusting data.
    gpsSeenSentence = true; gpsLastSentenceMs = now;
    TinyGPSCustom *fields[] = {&gpsRmc, &gpsGnRmc, &gpsGga, &gpsGnGga};
    bool reportsFix = false, reportsNoFix = false;
    for (unsigned i = 0; i < 4; ++i) {
      if (!fields[i]->isUpdated()) continue;
      const char *v = fields[i]->value();
      const bool fix = i < 2 ? !strcmp(v, "A") : (v[0] >= '1' && v[0] <= '5' && !v[1]);
      reportsFix |= fix; reportsNoFix |= !fix;
    }
    if (reportsNoFix) gpsFix = false; // TinyGPS++ otherwise keeps old valid location.
    if (gps.location.isUpdated()) {
      const double lat = gps.location.lat(), lon = gps.location.lng();
      raw[used] = 0;
      if (reportsFix && !reportsNoFix && !overflow && gpsCoordinateTerms(raw) && isfinite(lat) && isfinite(lon) &&
          lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        gpsLat = lat; gpsLon = lon; gpsFixMs = now; gpsFix = true;
      } else if (reportsFix) gpsFix = false;
    }
  }
}

void snapshotGps(boatsafety::Packet &p) {
  const uint64_t now = uint64_t(esp_timer_get_time()) / 1000;
  p.gpsStatus = !gpsSeenByte ? (now <= GPS_TIMEOUT_MS ? boatsafety::GpsUnknown : boatsafety::GpsMissing) :
    now-gpsLastByteMs > GPS_TIMEOUT_MS ? boatsafety::GpsMissing :
    !gpsSeenSentence || now-gpsLastSentenceMs > GPS_TIMEOUT_MS ? boatsafety::GpsError : boatsafety::GpsOk;
  p.gpsValid = p.gpsStatus == boatsafety::GpsOk && gpsFix && now-gpsFixMs <= GPS_TIMEOUT_MS;
  p.latE7 = p.lonE7 = boatsafety::NoCoordinate;
  p.gpsAgeMs = UINT32_MAX;
  if (p.gpsValid) {
    p.latE7 = int32_t(lround(gpsLat * 10000000));
    p.lonE7 = int32_t(lround(gpsLon * 10000000));
    p.gpsAgeMs = uint32_t(now-gpsFixMs);
  }
}

void reportGps() {
  const uint64_t now = uint64_t(esp_timer_get_time()) / 1000;
  const bool live = gpsSeenSentence && now - gpsLastSentenceMs <= GPS_TIMEOUT_MS;
  Serial.printf("GPS: chars=%lu checksum_ok=%lu checksum_fail=%lu | %s\n",
    gps.charsProcessed(), gps.passedChecksum(), gps.failedChecksum(),
    !gpsSeenByte || now-gpsLastByteMs > GPS_TIMEOUT_MS ? "NO UART DATA" :
    !live ? "NO RECENT VALID NMEA" :
    gpsFix && now-gpsFixMs <= GPS_TIMEOUT_MS ? "FIX" : "NO FIX - chua co vi tri");
}
