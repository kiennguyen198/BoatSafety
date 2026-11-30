#include <Arduino.h>
#include "radio_config.h"

#if defined(BOATSAFETY_SHORE) && BOATSAFETY_SHORE
#include "shore_demo.h"
#else
#include <DHT.h>
#include <Wire.h>
#include <Preferences.h>
#include <esp_system.h>
#include <esp_timer.h>
#include "demo_config.h"
#include "demo_protocol.h"
#include "gps_demo.h"
#include "pump_demo.h"

DHT dht(DHT_PIN, DHT11);
constexpr uint8_t MPU_ADDR = 0x68;
bool mpuReady = false;
bool radioReady = false;
uint32_t packetSequence = 0;
boatsafety::DebouncedInput lowInput, highInput, sosInput;
Preferences settings;
bool settingsReady = false;
boatsafety::SosLatch sosLatch;
bool telemetryPending = false;
int lowWetLevel = DEFAULT_LOW_WET_LEVEL, highWetLevel = DEFAULT_HIGH_WET_LEVEL;
uint32_t lastSampleMs = 0, lastTransmitMs = 0, lastRadioRetryMs = 0;
boatsafety::Packet latest;
boatsafety::PumpDemo pump;
boatsafety::AlertEngine alerts;
uint32_t lastImuMs = 0, mpuWakeMs = 0;
float lastAccel[3] = {NAN, NAN, NAN};
bool lastAccelOk = false;
constexpr uint32_t IMU_INTERVAL_MS = 40; // ~25 Hz, faster than the 2 s LoRa rate
bool readMpu(uint8_t reg, uint8_t *data, size_t count);

void applyPumpOutput() {
  digitalWrite(PUMP_PIN, pump.on ? HIGH : LOW);
  telemetryPending = true;
  Serial.printf("PUMP GPIO25=%s | %s (command, not flow feedback)\n",
    pump.on ? "ON" : "OFF", pump.automatic ? "AUTO" : pump.timed ? "1s test" : "manual");
}
void pollPump() {
  const uint32_t now = millis();
  // Allow startup contacts to settle; ordinary changes use existing 30ms debounce.
  if (now < 100 && pump.automatic) return;
  const int lowWater = boatsafety::waterFromContact(lowInput.stable, lowWetLevel);
  const int highWater = boatsafety::waterFromContact(highInput.stable, highWetLevel);
  if (pump.update(now, lowWater, highWater)) applyPumpOutput();
  static int faultBefore = -2;
  const int fault = boatsafety::waterOrderFault(lowWater, highWater);
  if (fault != faultBefore) {
    faultBefore = fault; telemetryPending = true;
    if (fault == 1) Serial.println("WATER FLOAT WARNING: HIGH wet while LOW dry; check floats/wiring/installation");
  }
}

// User-provided arrangement; preserve pitch order and 187ms sound + 56ms gap.
// Melody: Rahul24-06/Arduino-Coffin-Dance-Theme (MIT).
// Earlier continuation credit: capitanfuturo/arduino-coffin-buzzer (MIT),
// Copyright (c) 2020 Giuseppe Caliendo; current bridge uses Rahul opening.
constexpr unsigned NOTE_G4=392, NOTE_A4=440, NOTE_AS4=466;
constexpr unsigned NOTE_C5=523, NOTE_D5=587, NOTE_A5=880, NOTE_AS5=932;
constexpr unsigned NOTE_F5=698, NOTE_G5=784, NOTE_F4=349;
const unsigned melody[] = {
  NOTE_G4,0,NOTE_G4,NOTE_D5, NOTE_C5,0,NOTE_AS4,0,
  NOTE_A4,0,NOTE_A4,NOTE_A4, NOTE_C5,0,NOTE_AS4,NOTE_A4,
  NOTE_G4,0,NOTE_G4,NOTE_AS5, NOTE_A5,NOTE_AS5,NOTE_A5,NOTE_AS5,
  NOTE_G4,0,NOTE_G4,NOTE_AS5, NOTE_A5,NOTE_AS5,NOTE_A5,NOTE_AS5,
  NOTE_G4,0,NOTE_G4,NOTE_D5, NOTE_C5,0,NOTE_AS4,0,
  NOTE_A4,0,NOTE_A4,NOTE_A4, NOTE_C5,0,NOTE_AS4,NOTE_A4,
  NOTE_G4,0,NOTE_G4,NOTE_AS5, NOTE_A5,NOTE_AS5,NOTE_A5,NOTE_AS5,
  NOTE_G4,0,NOTE_G4,NOTE_AS5, NOTE_A5,NOTE_AS5,NOTE_A5,NOTE_AS5
};
const unsigned continuation[] = {
  NOTE_AS4,NOTE_AS4,NOTE_AS4,NOTE_AS4,
  NOTE_D5,NOTE_D5,NOTE_D5,NOTE_D5,
  NOTE_C5,NOTE_C5,NOTE_C5,NOTE_C5,
  NOTE_F5,NOTE_F5,NOTE_F5,NOTE_F5,
  NOTE_G5,NOTE_G5,NOTE_G5,NOTE_G5,
  NOTE_G5,NOTE_G5,NOTE_G5,NOTE_G5,
  NOTE_G5,NOTE_G5,NOTE_G5,NOTE_G5,
  NOTE_C5,NOTE_AS4,NOTE_A4,NOTE_F4
};
constexpr size_t melodyCount = sizeof(melody)/sizeof(melody[0]);
constexpr size_t bridgeCount = sizeof(continuation)/sizeof(continuation[0]);
constexpr size_t musicCount = 2*melodyCount + bridgeCount;
unsigned musicHz(size_t i) {
  if (i < melodyCount) return melody[i];
  i -= melodyCount;
  if (i < bridgeCount) return continuation[i];
  return melody[i - bridgeCount];
}
bool musicPlaying = false;
bool musicMuted = false; // 's' mutes until the next NEW critical alert or SOS press
bool alarmWanted();
size_t musicIndex = 0;
uint32_t noteStartedMs = 0;
void stopMusic() {
  musicPlaying = false;
  if (BUZZER_OUTPUT_APPROVED) ledcWriteTone(BUZZER_CHANNEL, 0);
}
void startNote() {
  noteStartedMs = millis();
  ledcWriteTone(BUZZER_CHANNEL, musicHz(musicIndex));
}
void startMusic() {
  if (!BUZZER_OUTPUT_APPROVED) return;
  musicPlaying = true;
  musicIndex = 0;
  startNote();
  Serial.println("COFFIN: PLAY (send s to stop)");
}
void pollMusic() {
  if (!musicPlaying) return;
  constexpr uint32_t duration = 187 + 56;
  uint32_t elapsed = millis() - noteStartedMs;
  if (elapsed >= duration) {
    if (++musicIndex >= musicCount) {
      if (alarmWanted() && !musicMuted) { musicIndex = 0; startNote(); } // repeat while danger lasts
      else { stopMusic(); Serial.println("COFFIN: DONE"); }
    } else startNote();
  } else if (elapsed >= 187) {
    ledcWriteTone(BUZZER_CHANNEL, 0);
  }
}

void pollSos() {
  const uint32_t now = millis();
  if (lowInput.update(digitalRead(LOW_PIN), now)) telemetryPending = true;
  if (highInput.update(digitalRead(HIGH_PIN), now)) telemetryPending = true;
  if (sosInput.update(digitalRead(SOS_PIN), now) && sosInput.stable == LOW) {
    sosLatch.press(); // Latched only for this power-on session.
    telemetryPending = true;
    musicMuted = false;
    if (!musicPlaying) startMusic();
    Serial.println("SOS LATCHED: repeats until clear_sos on BOAT USB; release alone does not clear");
  }
  // LED: any boat-side warning or danger (not the normal LOW-water/pump state).
  digitalWrite(ALARM_LED_PIN, (sosLatch.active || alerts.active != 0) ? HIGH : LOW);
}

const char *ALERT_NAMES[] = {"smoke", "fire", "high_temperature", "tilt", "capsize",
  "high_water", "water_sensor_fault", "flood_tilt", "water_not_receding"};
void printAlerts() {
  Serial.printf("ALERTS active=0x%03X known=0x%03X |", alerts.active, alerts.known);
  for (unsigned i = 0; i < 9; ++i) if (alerts.active & (1u << i)) Serial.printf(" %s", ALERT_NAMES[i]);
  if (alerts.att.ready(millis()))
    Serial.printf(" | roll=%.1f pitch=%.1f incline=%.1f", alerts.att.roll(), alerts.att.pitch(), alerts.att.incline());
  else Serial.print(" | attitude not ready");
  Serial.println();
}
// Critical alerts (and SOS) play the buzzer, repeating while they last; it stops once none remains.
bool alarmWanted() { return alerts.critical() || sosLatch.active; }
void onAlertChange(uint16_t before) {
  telemetryPending = true;
  printAlerts();
  const uint16_t rising = uint16_t(alerts.active & ~before);
  if (rising & boatsafety::AlertCritical) { musicMuted = false; if (!musicPlaying) startMusic(); }
  if (!alarmWanted() && musicPlaying) stopMusic();
}
void pollAlertsFast() {
  const uint32_t now = millis();
  const uint16_t before = alerts.active;
  const int low = boatsafety::waterFromContact(lowInput.stable, lowWetLevel);
  const int high = boatsafety::waterFromContact(highInput.stable, highWetLevel);
  if (alerts.updateFast(now, low, high, pump.on)) onAlertChange(before);
}
void pollImu() {
  const uint32_t now = millis();
  if (!mpuReady || uint32_t(now - mpuWakeMs) < 100 || uint32_t(now - lastImuMs) < IMU_INTERVAL_MS) return;
  lastImuMs = now;
  uint8_t data[6];
  if (!readMpu(0x3B, data, sizeof(data))) {
    mpuReady = false; lastAccelOk = false;
    alerts.att.reset(); // stop using stale angles at once: pending timers pause, active alerts kept
    Serial.println("MPU: LOI doc gia toc");
    return;
  }
  for (unsigned i = 0; i < 3; ++i) {
    int16_t raw = static_cast<int16_t>((uint16_t(data[2*i]) << 8) | data[2*i+1]);
    lastAccel[i] = raw / 16384.0f;
  }
  lastAccelOk = true;
  alerts.att.update(lastAccel[0], lastAccel[1], lastAccel[2], now);
}

void pollCommands() {
  static char line[40];
  static size_t used = 0;
  static bool dropping = false;
  while (Serial.available()) {
    const char c = char(Serial.read());
    if (c == '\r') continue;
    if (c != '\n') {
      if (used < sizeof(line) - 1 && !dropping) line[used++] = c;
      else dropping = true;
      continue;
    }
    line[used] = '\0';
    if (!dropping) {
      if (!strcmp(line, "s")) { stopMusic(); musicMuted = true; Serial.println("Sound muted until a new critical alert/SOS; alerts unchanged"); }
      else if (pump.command(line, millis())) { pollPump(); applyPumpOutput(); }
      else if (!strcmp(line, "pump_status")) {
        Serial.printf("PUMP GPIO25=%s | timed=%d | AUTO=%d\n", pump.on ? "ON" : "OFF", pump.timed, pump.automatic);
      }
      else if (!strcmp(line, "gps_raw")) { gpsRawEnabled = true; gpsRawUntilMs = millis() + 15000; }
      else if (!strcmp(line, "alerts")) printAlerts();
      else if (!strcmp(line, "level_cal")) {
        // Boat must be resting level and still. Saves current filtered angles as zero.
        const float rr = alerts.att.rawRoll(), rp = alerts.att.rawPitch();
        const float mag = sqrtf(lastAccel[0]*lastAccel[0] + lastAccel[1]*lastAccel[1] + lastAccel[2]*lastAccel[2]);
        // Instant vs filtered roll/pitch close => boat is still (not rocking).
        const float ir = atan2f(lastAccel[1], lastAccel[2]) * 57.29578f;
        const float ip = atan2f(-lastAccel[0], sqrtf(lastAccel[1]*lastAccel[1] + lastAccel[2]*lastAccel[2])) * 57.29578f;
        const bool still = lastAccelOk && fabsf(mag - 1) < 0.05f && fabsf(ir - rr) < 2 && fabsf(ip - rp) < 2;
        if (!alerts.att.ready(millis())) Serial.println("LEVEL CAL refused: IMU not ready (wait 2 s, check MPU)");
        else if (!still) Serial.println("LEVEL CAL refused: boat moving; hold still and retry");
        else if (fabsf(rr) > boatsafety::MAX_LEVEL_OFFSET_DEG || fabsf(rp) > boatsafety::MAX_LEVEL_OFFSET_DEG)
          Serial.printf("LEVEL CAL refused: |roll|=%.1f or |pitch|=%.1f > %.0f deg; remount MPU flatter\n", rr, rp, boatsafety::MAX_LEVEL_OFFSET_DEG);
        else {
          alerts.att.rollOffset = rr; alerts.att.pitchOffset = rp;
          // Both offsets in ONE record so a partial write can never pair new roll with old pitch.
          const float pair[2] = {rr, rp};
          const bool saved = settingsReady && settings.putBytes("level_off", pair, sizeof(pair)) == sizeof(pair);
          Serial.printf("LEVEL CAL %s: roll_off=%.1f pitch_off=%.1f\n", saved ? "saved to NVS" : "applied but NOT saved (lost on reboot)", rr, rp);
        }
        telemetryPending = true;
      } else if (!strcmp(line, "level_reset")) {
        alerts.att.rollOffset = alerts.att.pitchOffset = 0;
        const bool removed = !settingsReady || !settings.isKey("level_off") || settings.remove("level_off");
        Serial.println(removed ? "LEVEL CAL cleared (offsets = 0)" : "LEVEL CAL cleared in RAM, but NVS remove FAILED (returns after reboot)");
        telemetryPending = true;
      }
      else if (!strcmp(line, "clear_sos")) {
        // Require the actual pin released, not just an older debounced reading.
        if (sosLatch.clear(digitalRead(SOS_PIN) == HIGH && sosInput.stable == HIGH && sosInput.candidate == HIGH)) {
          if (!alerts.critical()) stopMusic();
          telemetryPending = true;
          Serial.println("SOS cleared locally on BOAT");
        } else Serial.println("Release SOS before clear_sos");
      } else if (!strncmp(line, "low_wet=", 8) || !strncmp(line, "high_wet=", 9)) {
        const bool isLow = line[0] == 'l';
        const char *arg = line + (isLow ? 8 : 9);
        int level = !strcmp(arg, "0") ? 0 : !strcmp(arg, "1") ? 1 : !strcmp(arg, "?") ? -1 : -2;
        if (level != -2) {
          (isLow ? lowWetLevel : highWetLevel) = level;
          if (settingsReady) settings.putChar(isLow ? "low_wet" : "high_wet", int8_t(level));
          telemetryPending = true;
        } else Serial.println("Use low_wet=0/1/? or high_wet=0/1/? after verifying wet orientation");
      } else if (*line && strcmp(line, "status")) Serial.println("Commands: status, alerts, level_cal, level_reset, s, clear_sos, gps_raw, pump_auto, pump_test, pump_on, pump_off, pump_status, low_wet=0/1/?, high_wet=0/1/? (newline)");
      Serial.printf("CONTACT low=%u high=%u | wet levels low=%d high=%d | SOS=%d | buzzer=%s\n",
        lowInput.stable, highInput.stable, lowWetLevel, highWetLevel, sosLatch.active,
        BUZZER_OUTPUT_APPROVED ? "enabled" : "disabled");
    }
    used = 0; dropping = false;
  }
}

// Register definitions cross-checked against Adafruit_MPU6050.h.
bool readMpu(uint8_t reg, uint8_t *data, size_t count) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(static_cast<uint16_t>(MPU_ADDR), count, true) != count) {
    while (Wire.available()) Wire.read();
    return false;
  }
  for (size_t i = 0; i < count; ++i) data[i] = Wire.read();
  return true;
}

bool writeMpu(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

bool initMpu() {
  uint8_t id = 0;
  if (!readMpu(0x75, &id, 1)) {
    Serial.println("MPU: khong doc duoc WHO_AM_I");
    return false;
  }
  Serial.printf("MPU WHO_AM_I: 0x%02X\n", id);
  if (id != 0x68) {
    Serial.println("MPU: ID khac du kien, chua khoi tao");
    return false;
  }
  // Wake (PLL clock), +-2 g, on-chip DLPF ~44 Hz (0x1A=3) to cut vibration noise.
  if (!writeMpu(0x6B, 0x01) || !writeMpu(0x1C, 0x00) || !writeMpu(0x1A, 0x03)) return false;
  mpuWakeMs = millis(); // pollImu waits 100 ms after wake before reading (non-blocking).
  alerts.att.reset();
  return true;
}

void scanI2C() {
  unsigned found = 0;
  Serial.println("Quet I2C: SDA=D21, SCL=D22");
  for (uint8_t address = 1; address < 127; ++address) {
    Wire.beginTransmission(address);
    uint8_t result = Wire.endTransmission();
    if (result == 0) {
      Serial.printf("Tim thay thiet bi tai 0x%02X\n", address);
      ++found;
    } else if (result == 5) {
      Serial.println("I2C timeout: kiem tra SDA/SCL va nguon.");
      break;
    }
    delay(1);
  }
  Serial.printf("Ket thuc quet: %u thiet bi.\n", found);
}

void setup() {
  // Command OFF before serial/GPS/sensor initialization. Not persisted in NVS.
  digitalWrite(PUMP_PIN, LOW);
  pinMode(PUMP_PIN, OUTPUT);
  Serial.begin(115200);
  gpsSerial.setRxBufferSize(1024);
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, -1);
  gpsRawUntilMs = millis() + 15000;
  digitalWrite(BUZZER_PIN, LOW);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(ALARM_LED_PIN, OUTPUT);
  digitalWrite(ALARM_LED_PIN, LOW);
  if (BUZZER_OUTPUT_APPROVED) {
    ledcSetup(BUZZER_CHANNEL, 2000, 8);
    ledcAttachPin(BUZZER_PIN, BUZZER_CHANNEL);
    ledcWrite(BUZZER_CHANNEL, 0);
  }
  analogReadResolution(12);
  analogSetPinAttenuation(MQ_PIN, ADC_11db);
  dht.begin();

  // D34 dùng điện trở kéo lên 10k bên ngoài
  pinMode(LOW_PIN, INPUT);
  // D35 cũng dùng điện trở kéo lên 10k riêng bên ngoài
  pinMode(HIGH_PIN, INPUT);
  pinMode(SOS_PIN, INPUT);
  // Start floats from actual contact levels, avoiding the default HIGH
  // being briefly interpreted as water on a dry input at startup.
  lowInput.stable = lowInput.candidate = digitalRead(LOW_PIN);
  highInput.stable = highInput.candidate = digitalRead(HIGH_PIN);
  // SOS keeps its released initial state: holding SOS at boot is detected
  // as a fresh press after the normal 30ms debounce.
  sosLatch.active = false;

  settingsReady = settings.begin("bs-demo", false);
  if (settingsReady) {
    lowWetLevel = settings.getChar("low_wet", DEFAULT_LOW_WET_LEVEL);
    highWetLevel = settings.getChar("high_wet", DEFAULT_HIGH_WET_LEVEL);
    // Migration: discard the SOS latch saved by older firmware. Keep mapping.
    if (settings.isKey("sos")) settings.remove("sos");
    float pair[2] = {0, 0};
    if (settings.isKey("level_off") && settings.getBytesLength("level_off") == sizeof(pair) &&
        settings.getBytes("level_off", pair, sizeof(pair)) == sizeof(pair)) {
      alerts.att.rollOffset = pair[0]; alerts.att.pitchOffset = pair[1];
    }
    if (!(fabsf(alerts.att.rollOffset) <= boatsafety::MAX_LEVEL_OFFSET_DEG) ||
        !(fabsf(alerts.att.pitchOffset) <= boatsafety::MAX_LEVEL_OFFSET_DEG)) {
      alerts.att.rollOffset = alerts.att.pitchOffset = 0; // corrupt/NaN: ignore
      Serial.println("LEVEL offsets in NVS invalid; using 0");
    }
  } else Serial.println("NVS unavailable: float configuration cannot be persisted");
  if (lowWetLevel != 0 && lowWetLevel != 1) lowWetLevel = -1;
  if (highWetLevel != 0 && highWetLevel != 1) highWetLevel = -1;
  snprintf(latest.boot, sizeof(latest.boot), "%08lx%08lx",
    static_cast<unsigned long>(esp_random()), static_cast<unsigned long>(esp_random()));
  Serial.printf("BOAT USB DEMO BS5 GPS/AUTO PUMP | boot=%s | GPIO unchanged | buzzer muted=%d\n",
    latest.boot, !BUZZER_OUTPUT_APPROVED);
  if (Wire.begin(21, 22, 100000)) {
    Wire.setTimeOut(20);
    mpuReady = initMpu();
  } else {
    Serial.println("LOI: Khong khoi tao duoc I2C");
  }
  radioReady = beginRadio();
  lastRadioRetryMs = millis();
  Serial.println(radioReady ? "BOAT: LORA OK - 433MHz" : "BOAT: LORA INIT FAIL");
  Serial.printf("FLOAT mapping: LOW wet=%d HIGH wet=%d (-1=unknown)\n", lowWetLevel, highWetLevel);
  Serial.println("SOS starts clear at boot; latches until clear_sos or restart. Held button triggers a new SOS.");
  Serial.println("PUMP AUTO: either wet float -> ON, both dry -> OFF. pump_off disables AUTO; pump_auto restores. pump_test ends manual OFF.");
  alerts.bootMs = millis();
  Serial.printf("BS6 ALERTS: smoke >%ld (clear <%ld, MQ warm-up %lus), fire >=%ld & >=%.1fC x2, tilt >=%.0f deg %lus (clear <%.0f), capsize >=%.0f deg %lus\n",
    long(MQ_SMOKE_THRESHOLD), long(boatsafety::MQ_SMOKE_CLEAR), (unsigned long)(boatsafety::MQ_WARMUP_MS / 1000),
    long(MQ_FIRE_THRESHOLD), FIRE_TEMPERATURE_DECI_C / 10.0, boatsafety::TILT_SET_DEG,
    (unsigned long)(boatsafety::TILT_SET_MS / 1000), boatsafety::TILT_CLEAR_DEG, boatsafety::CAPSIZE_SET_DEG,
    (unsigned long)(boatsafety::CAPSIZE_SET_MS / 1000));
  Serial.printf("LEVEL offsets roll=%.1f pitch=%.1f (send level_cal with boat level)\n",
    alerts.att.rollOffset, alerts.att.pitchOffset);
}

void sampleSensors() {
  latest.sampled = true;
  latest.temperatureDeci = boatsafety::Missing;
  const float temperature = dht.readTemperature();
  if (isfinite(temperature) && temperature >= -55 && temperature <= 125)
    latest.temperatureDeci = int32_t(lroundf(temperature * 10));
  pollSos();
  if (!mpuReady) mpuReady = initMpu();
  latest.axMg = latest.ayMg = latest.azMg = boatsafety::Missing;
  if (mpuReady && lastAccelOk) { // latest raw sample from the 25 Hz loop
    latest.axMg = int32_t(lroundf(lastAccel[0] * 1000));
    latest.ayMg = int32_t(lroundf(lastAccel[1] * 1000));
    latest.azMg = int32_t(lroundf(lastAccel[2] * 1000));
  }
  pollSos();
  uint32_t mqSum = 0;
  for (unsigned i = 0; i < 16; ++i) mqSum += analogRead(MQ_PIN);
  latest.mqRaw = int32_t(mqSum / 16);
  const uint16_t before = alerts.active;
  if (alerts.updateSensors(millis(), latest.mqRaw, latest.temperatureDeci, boatsafety::Missing))
    onAlertChange(before);
  pollSos();
  Serial.printf("SENSOR: LOWraw=%u HIGHraw=%u TEMPdeci=%ld AXmg=%ld AYmg=%ld AZmg=%ld MQ=%ld SOS=%u\n",
    lowInput.stable, highInput.stable, long(latest.temperatureDeci), long(latest.axMg),
    long(latest.ayMg), long(latest.azMg), long(latest.mqRaw), unsigned(sosLatch.active));
  telemetryPending = true;
  reportGps();
}

void sendTelemetry() {
  latest.seq = packetSequence;
  latest.uptimeMs = uint64_t(esp_timer_get_time()) / 1000;
  latest.lowRaw = lowInput.stable; latest.highRaw = highInput.stable;
  latest.waterLow = boatsafety::waterFromContact(latest.lowRaw, lowWetLevel);
  latest.waterHigh = boatsafety::waterFromContact(latest.highRaw, highWetLevel);
  latest.sos = sosLatch.active;
  latest.pumpCommand = pump.on ? 1 : 0;
  latest.autoMode = pump.automatic ? 1 : 0;
  latest.boatAlerts = true;
  latest.alertMask = alerts.active; latest.alertKnown = alerts.known;
  latest.rollDeci = latest.pitchDeci = boatsafety::Missing;
  if (alerts.att.ready(millis())) {
    const long r = lroundf(alerts.att.roll() * 10), pt = lroundf(alerts.att.pitch() * 10);
    // Out-of-codec angles become null so the packet (SOS, alerts) is never dropped.
    if (r >= -1800 && r <= 1800 && pt >= -900 && pt <= 900) {
      latest.rollDeci = int32_t(r); latest.pitchDeci = int32_t(pt);
    }
  }
  pollGps();
  snapshotGps(latest);
  char payload[boatsafety::RadioCapacity];
  if (!boatsafety::encodeRadio(latest, payload, sizeof(payload))) {
    Serial.println("TX rejected: invalid packet"); return;
  }
  // LoRa 0.8.0 checks its private isTransmitting() inside beginPacket().
  if (!LoRa.beginPacket()) return;
  LoRa.write(reinterpret_cast<const uint8_t *>(payload), strlen(payload));
  if (LoRa.endPacket(true) == 1) {
    ++packetSequence; telemetryPending = false; lastTransmitMs = millis();
    Serial.printf("TX queued (not ACK): %s\n", payload);
  }
}

void loop() {
  pollGps();
  pollSos();
  pollCommands();
  pollPump();
  pollImu();
  pollAlertsFast();
  pollMusic();
  if (uint32_t(millis() - lastSampleMs) >= TELEMETRY_INTERVAL_MS) {
    lastSampleMs = millis(); sampleSensors(); pollSos();
  }
  pollPump(); // Also service the timer after bounded sensor reads.
  if (!radioReady && uint32_t(millis() - lastRadioRetryMs) >= RADIO_RETRY_MS) {
    lastRadioRetryMs = millis(); radioReady = beginRadio();
  }
  if (radioReady && (telemetryPending || uint32_t(millis() - lastTransmitMs) >= TELEMETRY_INTERVAL_MS))
    sendTelemetry();
  delay(2);
}
#endif
