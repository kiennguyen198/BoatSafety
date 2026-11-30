#include "demo_protocol.h"
#include "demo_config.h"
#include "pump_demo.h"
#include <assert.h>
#include <limits.h>
#include <string>
#include <iostream>

using namespace boatsafety;
Packet sample() {
  Packet p;
  strcpy(p.boot, "test-boot-a"); p.seq = 42; p.uptimeMs = 123456;
  p.sampled = true; p.temperatureDeci = 290;
  p.axMg = 500; p.ayMg = 20; p.azMg = 840; p.mqRaw = 245;
  return p;
}
std::string encoded(const Packet &p) {
  char out[RadioCapacity]; assert(encodeRadio(p, out, sizeof(out))); return out;
}
void json(const Packet &p) {
  char radio[RadioCapacity], usb[JsonCapacity]; Packet decoded;
  assert(encodeRadio(p, radio, sizeof(radio)));
  assert(decodeRadio(radio, strlen(radio), decoded));
  assert(encodeUsb(decoded, -34, 9.5f, usb, sizeof(usb)));
  std::cout << usb << '\n';
}
int main(int argc, char **argv) {
  Packet p = sample(), q;
  if (argc == 2 && !strcmp(argv[1], "--json")) {
    // Test fixtures only; never sent to the operating server/USB/database.
    json(p); p.sos = true; ++p.seq; json(p);
    p.waterHigh = 1; p.highRaw = 0; ++p.seq; json(p);
    p.temperatureDeci = p.axMg = p.ayMg = p.azMg = Missing; ++p.seq; json(p);
    p = Packet{}; strcpy(p.boot, "test-boot-b"); json(p);
    p = sample(); p.uptimeMs = UINT64_C(4294967297); p.seq = UINT32_MAX; json(p);
    p = sample(); p.axMg = 0; p.ayMg = 0; p.azMg = 1000; json(p);
    p.ayMg = 707; p.azMg = 707; json(p);
    p.axMg = -707; p.ayMg = 0; json(p);
    p.axMg = 0; p.azMg = -1000; json(p);
    p.azMg = 0; json(p);
    p.axMg = -1000; json(p);
    p = sample(); p.seq = 100; p.gpsStatus = GpsOk; json(p);
    ++p.seq; p.gpsValid = true; p.latE7 = -331234567; p.lonE7 = 1512345678; p.gpsAgeMs = 250; json(p);
    ++p.seq; p.gpsStatus = GpsMissing; p.gpsValid = false;
    p.latE7 = p.lonE7 = NoCoordinate; p.gpsAgeMs = UINT32_MAX; json(p);
    ++p.seq; p.gpsStatus = GpsError; json(p);
    p = sample(); p.pumpCommand = 0; json(p);
    ++p.seq; p.pumpCommand = 1; json(p);
    for (int low = 0; low <= 1; ++low) for (int high = 0; high <= 1; ++high) {
      p = sample(); p.waterLow = int8_t(low); p.waterHigh = int8_t(high);
      p.lowRaw = uint8_t(low); p.highRaw = uint8_t(high);
      p.autoMode = 1; p.pumpCommand = low || high ? 1 : 0; json(p);
    }
    for (int adc : {699, 700, 701, 4095, int(Missing)}) {
      p = sample(); p.mqRaw = adc; json(p);
    }
    const int fireCases[][2] = {{999,450},{1000,449},{1000,450},{1001,500},{1000,Missing},{Missing,500},{700,500}};
    for (const auto &c : fireCases) { p = sample(); p.mqRaw = c[0]; p.temperatureDeci = c[1]; json(p); }
    return 0;
  }
  std::string wire = encoded(p);
  assert(wire.size() < 224);
  assert(decodeRadio(wire.data(), wire.size(), q));
  assert(q.seq == 42 && q.uptimeMs == 123456 && q.temperatureDeci == 290);
  assert(q.waterLow == -1 && q.axMg == 500 && !q.sos);
  assert(MQ_SMOKE_THRESHOLD == 700);
  for (int adc : {699, 700, 701, 4095, int(Missing)}) {
    p = sample(); p.mqRaw = adc;
    const int expected = adc == Missing ? -1 : adc > 700 ? 1 : 0;
    assert(smokeFromAdc(p) == expected);
    const std::string smokeWire = encoded(p);
    assert(decodeRadio(smokeWire.data(), smokeWire.size(), q));
    assert(smokeFromAdc(q) == expected);
  }
  p = Packet{}; assert(smokeFromAdc(p) == -1);
  assert(fireFromSensors(p) == -1);
  assert(MQ_FIRE_THRESHOLD == 1000 && FIRE_TEMPERATURE_DECI_C == 450);
  p = sample(); p.mqRaw = 999; p.temperatureDeci = 500; assert(fireFromSensors(p) == 0);
  p.mqRaw = 1000; p.temperatureDeci = 449; assert(fireFromSensors(p) == 0);
  p.temperatureDeci = 450; assert(fireFromSensors(p) == 1);
  p.temperatureDeci = Missing; assert(fireFromSensors(p) == -1 && smokeFromAdc(p) == 1);
  p.temperatureDeci = 500; p.mqRaw = Missing; assert(fireFromSensors(p) == -1);
  p = sample();
  for (const std::string &bad : {
    std::string("BS1,BOAT01,42,1,1,29.0,1,0.50,0.02,0.84"),
    wire + ",extra", wire + "\n", wire.substr(0, wire.rfind(',')),
    std::string("BS2,BOAT01,boot,0,0,1,1,-1,-1,0,nan,1,2,3,123,1"),
    std::string("BS2,BOAT01,boot,4294967296,0,1,1,-1,-1,0,290,1,2,3,123,1"),
    std::string("BS2,BOAT01,boot,0,9007199254740992,1,1,-1,-1,0,290,1,2,3,123,1"),
    std::string("BS2,BOAT01,boot,0,0,2,1,-1,-1,0,290,1,2,3,123,1"),
    std::string("BS2,BOAT01,boot,0,0,1,1,255,-1,0,290,1,2,3,123,1"),
    std::string("BS2,BOAT01,boot,0,0,1,1,-1,-1,2,290,1,2,3,123,1"),
    std::string("BS2,BOAT01,boot,0,0,1,1,-1,-1,0,290,1,-32768,3,123,1"),
    std::string("BS2,BOAT01,boot,0,0,1,1,-1,-1,0,290,1,2,3,4096,1"),
    std::string("BS2,BOAT01,boot,0,0,1,1,-1,-1,0,290,1,2,3,,1"),
    std::string("BS2,BOAT01,b\"oot,0,0,1,1,-1,-1,0,290,1,2,3,123,1"),
    std::string("BS2,BOAT01,boot,0,0,1,1,-1,-1,0,290,1,2,3,123,0"),
    std::string(224, 'x')
  }) {
    q = sample(); q.seq = 777;
    assert(!decodeRadio(bad.data(), bad.size(), q));
    assert(q.seq == 777);
  }
  std::string nul = wire; nul[20] = '\0'; assert(!decodeRadio(nul.data(), nul.size(), q));
  char small[5]; assert(!encodeRadio(p, small, sizeof(small)));
  assert(!encodeUsb(p, -34, 9.5f, small, sizeof(small)));
  char usb[JsonCapacity]; assert(!encodeUsb(p, -34, float(0.0f/0.0f), usb, sizeof(usb)));
  uint64_t n = 0;
  assert(!unsignedDecimal("9999999999999999999999999999999", UINT64_MAX, n));
  assert(!unsignedDecimal("+2", 10, n));
  int32_t signedN; assert(signedDecimal("-2147483648", signedN) && signedN == INT32_MIN);
  assert(!signedDecimal("-2147483649", signedN));
  assert(waterFromContact(0, -1) == -1 && waterFromContact(0, 0) == 1);
  assert(waterFromContact(1, 0) == 0 && waterFromContact(1, 1) == 1);
  assert(DEFAULT_LOW_WET_LEVEL == 1);
  assert(waterFromContact(1, DEFAULT_LOW_WET_LEVEL) == 1);
  assert(waterFromContact(0, DEFAULT_LOW_WET_LEVEL) == 0);
  assert(DEFAULT_HIGH_WET_LEVEL == 1);
  assert(waterFromContact(0, DEFAULT_HIGH_WET_LEVEL) == 0);
  assert(waterFromContact(1, DEFAULT_HIGH_WET_LEVEL) == 1);
  p = sample(); p.axMg = 0; p.ayMg = 0; p.azMg = 1000;
  assert(inclination(p).rollDeci == 0 && inclination(p).pitchDeci == 0);
  p.ayMg = -707; p.azMg = 707; assert(inclination(p).rollDeci == -450);
  p.axMg = 707; p.ayMg = 0; assert(inclination(p).pitchDeci == -450);
  p.axMg = 0; p.azMg = 0; assert(inclination(p).rollDeci == Missing);
  p.azMg = 2000; assert(inclination(p).pitchDeci == Missing);
  DebouncedInput sos;
  assert(!sos.update(0, 100)); assert(!sos.update(1, 110)); // Bounce ignored.
  assert(!sos.update(0, 1000)); assert(sos.update(0, 1030) && sos.stable == 0);
  SosLatch latch;
  if (sos.stable == 0) assert(latch.press());
  assert(!latch.clear(false));
  assert(!sos.update(1, 1100)); assert(sos.update(1, 1130) && sos.stable == 1);
  assert(latch.active); // Release does not clear the actual shared SOS logic.
  p = sample(); p.sos = latch.active;
  wire = encoded(p); assert(decodeRadio(wire.data(), wire.size(), q) && q.sos);
  assert(!latch.press()); // Repeated press does not require a second NVS write.
  assert(latch.clear(true) && !latch.active);
  DebouncedInput wrapped;
  assert(!wrapped.update(0, UINT32_MAX - 10));
  assert(wrapped.update(0, 25)); // millis rollover.
  p = sample(); p.seq = UINT32_MAX; p.uptimeMs = UINT64_C(4294967297);
  wire = encoded(p); assert(decodeRadio(wire.data(), wire.size(), q));
  assert(q.seq == UINT32_MAX && q.uptimeMs == UINT64_C(4294967297));
  const char *old = "BS2,BOAT01,oldboot,1,2000,0,0,0,0,1,294,850,20,550,0,1";
  assert(decodeRadio(old, strlen(old), q) && q.gpsStatus == GpsUnknown && !q.gpsValid);
  assert(q.pumpCommand == -1);
  const char *bs3 = "BS3,BOAT01,oldboot,1,2000,0,0,0,0,1,294,850,20,550,0,1,1,0,-2147483648,-2147483648,4294967295";
  assert(decodeRadio(bs3, strlen(bs3), q) && q.gpsStatus == GpsOk && q.pumpCommand == -1);
  const std::string bs4 = std::string(bs3).replace(0,3,"BS4") + ",1";
  assert(decodeRadio(bs4.data(), bs4.size(), q) && q.pumpCommand == 1 && q.autoMode == -1);
  p = sample(); p.pumpCommand = 1;
  wire = encoded(p); assert(decodeRadio(wire.data(), wire.size(), q) && q.pumpCommand == 1);
  assert(encodeUsb(q, -34, 9.5f, usb, sizeof(usb)) && strstr(usb, "\"pump_command\":true"));
  wire.back() = '2'; q.seq = 777;
  assert(!decodeRadio(wire.data(), wire.size(), q) && q.seq == 777);
  p.pumpCommand = -2; assert(!valid(p)); p.pumpCommand = 2; assert(!valid(p));
  PumpDemo pump;
  assert(!pump.on && !pump.timed && !pump.update(5000));
  assert(pump.command("pump_test", 100) && pump.on);
  assert(!pump.update(1099) && pump.on);
  assert(pump.update(1100) && !pump.on && !pump.timed);
  assert(pump.command("pump_on", 2000) && pump.on);
  assert(!pump.update(900000) && pump.on); // Manual continuous mode.
  assert(!pump.command("s", 900001) && pump.on); // Preserve sound-only command.
  assert(pump.command("pump_off", 900002) && !pump.on);
  assert(pump.command("pump_test", UINT32_MAX - 500));
  assert(!pump.update(498) && pump.on);
  assert(pump.update(499) && !pump.on); // Timer survives millis wrap.
  assert(pump.command("pump_test", 100));
  assert(pump.command("pump_test", 900)); // Restart the full test interval.
  assert(!pump.update(1100) && pump.on);
  assert(pump.command("pump_off", 1101) && !pump.update(5000) && !pump.on);
  assert(pump.command("pump_test", 6000));
  assert(pump.command("pump_on", 6500) && !pump.timed && !pump.update(8000));
  for (int low = 0; low <= 1; ++low) for (int high = 0; high <= 1; ++high) {
    PumpDemo automatic;
    automatic.update(100, low, high);
    assert(automatic.automatic && automatic.on == bool(low || high));
    assert(waterOrderFault(low, high) == (high == 1 && low == 0 ? 1 : 0));
  }
  PumpDemo automatic;
  assert(automatic.update(100, 1, 0) && automatic.on);
  assert(!automatic.update(200, 1, 1) && automatic.on);
  assert(!automatic.update(300, 0, 1) && automatic.on); // Fault still pumps.
  assert(automatic.update(400, 0, 0) && !automatic.on);
  assert(automatic.command("pump_off", 500) && !automatic.automatic);
  assert(!automatic.update(600, 1, 1) && !automatic.on);
  assert(automatic.command("pump_auto", 700));
  assert(automatic.update(700, 1, 1) && automatic.on);
  assert(automatic.update(800, -1, 0) && !automatic.on);
  assert(automatic.update(900, -1, 1) && automatic.on);
  assert(waterOrderFault(-1, 1) == -1);
  p = sample(); p.gpsStatus = GpsOk; p.gpsValid = true;
  p.latE7 = -900000000; p.lonE7 = -1800000000; p.gpsAgeMs = 5000;
  wire = encoded(p); assert(decodeRadio(wire.data(), wire.size(), q) && q.latE7 == p.latE7);
  assert(encodeUsb(p, -34, 9.5f, usb, sizeof(usb), 123));
  assert(strstr(usb, "\"gps_age_ms\":5123"));
  p.gpsAgeMs = 5001; assert(!valid(p)); p.gpsAgeMs = 1;
  p.latE7 = 900000001; assert(!valid(p)); p.latE7 = 0; p.lonE7 = 0;
  assert(valid(p)); // Real equator/meridian fix is not a missing sentinel.
  p.gpsValid = false; assert(!valid(p));
  p = sample(); p.gpsStatus = 4; assert(!valid(p));
  p = sample(); memset(p.boat, 'B', 16); p.boat[16] = 0;
  memset(p.boot, 'b', 32); p.boot[32] = 0;
  p.seq = UINT32_MAX; p.uptimeMs = UINT64_C(9007199254740991);
  p.gpsStatus = GpsOk; p.gpsValid = true; p.latE7 = -900000000;
  p.lonE7 = -1800000000; p.gpsAgeMs = 5000;
  wire = encoded(p); assert(wire.size() <= 255);
  std::cout << "PASS: BS2/3/4/5 codec, GPS, AUTO truth table/fault/override, manual timer/stop/wrap\n";
}
