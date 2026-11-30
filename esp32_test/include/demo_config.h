#pragma once
#include <stdint.h>

// Preserve the breadboard GPIO. No INA219. AUTO: either wet float starts pump.
constexpr int LOW_PIN = 34, HIGH_PIN = 35, SOS_PIN = 39;
constexpr int DHT_PIN = 27, MQ_PIN = 36, ALARM_LED_PIN = 33;
constexpr int PUMP_PIN = 25, BUZZER_PIN = 13, BUZZER_CHANNEL = 0;
constexpr uint32_t TELEMETRY_INTERVAL_MS = 2000;
constexpr uint32_t RADIO_RETRY_MS = 5000;
// User-selected demo threshold on the divided AO ADC shown on the web (not ppm).
constexpr int32_t MQ_SMOKE_THRESHOLD = 700; // Strictly greater than 700.
constexpr int32_t MQ_FIRE_THRESHOLD = 1000; // At least 1000 AND hot DHT11.
constexpr int32_t FIRE_TEMPERATURE_DECI_C = 450; // Provisional demo: 45.0 C.
constexpr int GPS_RX_PIN = 16;
constexpr uint32_t GPS_BAUD = 9600;
constexpr uint32_t GPS_TIMEOUT_MS = 5000;

// User confirmed BOTH installed floats open when water lifts them (2026-10-27).
// External pull-up -> raw HIGH(1) = wet; raw LOW(0) = dry.
constexpr int8_t DEFAULT_LOW_WET_LEVEL = 1;
constexpr int8_t DEFAULT_HIGH_WET_LEVEL = 1;

// User explicitly requested enabling the existing buzzer on 2026-10-27.
// This enables firmware output only; the reported direct 16.8-ohm load
// remains electrically unverified and may overload GPIO13.
constexpr bool BUZZER_OUTPUT_APPROVED = true;
