#include <Arduino.h>
uint64_t hostNow = 0;
HardwareSerial Serial(0);
#include "gps_demo.h"
#include <assert.h>
#include <iostream>
std::string sentence(const std::string &body) {
  unsigned checksum = 0; for(char c:body) checksum ^= uint8_t(c);
  char end[8]; snprintf(end,sizeof(end),"*%02X\r\n",checksum);
  return "$"+body+end;
}
void feed(const std::string &body) {
  gpsSerial.feed(sentence(body)); while(gpsSerial.available()) pollGps();
}
int main() {
  boatsafety::Packet p;
  snapshotGps(p); assert(p.gpsStatus == boatsafety::GpsUnknown && !p.gpsValid);
  hostNow=6000; snapshotGps(p); assert(p.gpsStatus == boatsafety::GpsMissing);
  feed("GPRMC,120000.00,V,,,,,,,281026,,,N"); snapshotGps(p);
  assert(p.gpsStatus == boatsafety::GpsOk && !p.gpsValid && p.latE7 == boatsafety::NoCoordinate);
  hostNow=7000; feed("GPRMC,120001.00,A,4807.038,N,01131.000,E,0.0,0.0,281026,,,A"); snapshotGps(p);
  assert(p.gpsValid && p.latE7 == 481173000 && p.lonE7 == 115166667);
  hostNow=7250; snapshotGps(p); assert(p.gpsAgeMs == 250);
  feed("GPGGA,120002.00,,,,,0,00,99.9,,,,,,"); snapshotGps(p); assert(!p.gpsValid);
  hostNow=8000; feed("GNGGA,120003.00,3456.000,S,15112.000,E,1,08,0.9,0.0,M,0.0,M,,");
  snapshotGps(p); assert(p.gpsValid && p.latE7 < 0 && p.lonE7 > 0);
  gpsSerial.feed("$GPRMC,120004.00,V,,,,,,,281026,,,N*00\r\n");
  while(gpsSerial.available()) pollGps();
  snapshotGps(p); assert(p.gpsValid); // Bad checksum cannot alter fix.
  feed("GNRMC,120005.00,A,,S,,E,0.0,0.0,281026,,,A"); snapshotGps(p);
  assert(!p.gpsValid); // Claimed fix with missing coordinates must not reuse old ones.
  hostNow=9000; feed("GNRMC,120006.00,A,0000.000,N,00000.000,E,0.0,0.0,281026,,,A");
  snapshotGps(p); assert(p.gpsValid && p.latE7 == 0 && p.lonE7 == 0);
  hostNow=15001; snapshotGps(p); assert(!p.gpsValid && p.gpsStatus == boatsafety::GpsMissing);
  gpsSerial.feed("noise"); pollGps(); snapshotGps(p); assert(p.gpsStatus == boatsafety::GpsError);
  feed("GPRMC,120007.00,V,,,,,,,281026,,,N"); snapshotGps(p);
  assert(p.gpsStatus == boatsafety::GpsOk && !p.gpsValid);
  hostNow=UINT64_C(4294967300);
  feed("GPRMC,120008.00,A,4807.038,N,01131.000,E,0.0,0.0,281026,,,A");
  hostNow+=123; snapshotGps(p); assert(p.gpsValid && p.gpsAgeMs == 123);
  assert(!gpsCoordinateTerms("$GPRMC,0,A,4899.000,N,01131.000,E*00"));
  assert(!gpsCoordinateTerms("$GPRMC,0,A,9100.000,N,01131.000,E*00"));
  std::cout << "PASS: actual TinyGPS++ parser + boat GPS logic, checksum/no-fix/loss/recovery/64-bit clock\n";
}
