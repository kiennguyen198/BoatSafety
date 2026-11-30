#pragma once
#include "demo_protocol.h"
#include "demo_config.h"

bool shoreRadioReady = false;
uint32_t shoreRetryMs = 0;
uint32_t shoreRejected = 0;

void setup() {
  Serial.begin(115200);
  // No plaintext startup/status messages on this USB port: every emitted line
  // must be a telemetry JSON. ESP32 ROM reset output may still precede setup().
  shoreRadioReady = beginRadio();
  shoreRetryMs = millis();
}

void loop() {
  if (!shoreRadioReady) {
    if (uint32_t(millis() - shoreRetryMs) >= RADIO_RETRY_MS) {
      shoreRetryMs = millis(); shoreRadioReady = beginRadio();
    }
    delay(2); return;
  }
  const int packetSize = LoRa.parsePacket();
  if (packetSize <= 0) { delay(1); return; }
  char payload[boatsafety::RadioCapacity];
  size_t count = 0;
  bool overflow = packetSize >= int(sizeof(payload));
  while (LoRa.available()) {
    int c = LoRa.read();
    if (count < sizeof(payload) - 1) payload[count++] = char(c);
    else overflow = true;
  }
  payload[count] = '\0';
  boatsafety::Packet p;
  if (overflow || count != size_t(packetSize) ||
      !boatsafety::decodeRadio(payload, count, p) || strcmp(p.boat, "BOAT01")) {
    ++shoreRejected; return; // Includes old BS1; do not fabricate missing metadata.
  }
  char json[boatsafety::JsonCapacity];
  // SF7/BW125k/CR4/5, explicit header/CRC/preamble8, matching radio_config.h.
  // Includes airtime plus local RX processing. USB/browser latency is unmeasured.
  const uint32_t airtimeMs = uint32_t(ceil((20.25 + 5 * ceil((8.0*count+16)/28))*1.024));
  if (boatsafety::encodeUsb(p, LoRa.packetRssi(), LoRa.packetSnr(), json, sizeof(json), airtimeMs)) {
    Serial.println(json);
  } else ++shoreRejected;
}
