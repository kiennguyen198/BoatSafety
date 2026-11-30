#pragma once
#include <Arduino.h>
#include <SPI.h>
#include <LoRa.h>

// Same wiring/configuration for both radios. Intended for 433MHz SX1278 modules.
constexpr long RADIO_HZ = 433000000;
constexpr int RADIO_CS = 26, RADIO_RST = 14, RADIO_DIO0 = 4;

inline bool beginRadio() {
  SPI.begin(18, 19, 23, RADIO_CS);
  LoRa.setPins(RADIO_CS, RADIO_RST, RADIO_DIO0);
  LoRa.setSPIFrequency(1000000);
  if (!LoRa.begin(RADIO_HZ)) return false;
  LoRa.setSpreadingFactor(7);
  LoRa.setSignalBandwidth(125000);
  LoRa.setCodingRate4(5);
  LoRa.setPreambleLength(8);
  LoRa.setSyncWord(0x12);
  LoRa.enableCrc();
  LoRa.setTxPower(2); // Low power for tabletop test; antenna required.
  return true;
}
