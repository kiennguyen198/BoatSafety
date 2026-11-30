#pragma once
// Host-only UART/clock harness. Never part of ESP32 builds.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <math.h>
#include <string>
#include <deque>
using byte = uint8_t;
extern uint64_t hostNow;
inline uint32_t millis() { return uint32_t(hostNow); }
constexpr double TWO_PI = 6.2831853071795864769;
inline double radians(double x) { return x*TWO_PI/360; }
inline double degrees(double x) { return x*360/TWO_PI; }
inline double sq(double x) { return x*x; }
struct HardwareSerial {
  std::deque<char> input;
  explicit HardwareSerial(int) {}
  int available() { return int(input.size()); }
  int read() { char c=input.front(); input.pop_front(); return uint8_t(c); }
  void feed(const std::string &s) { for (char c:s) input.push_back(c); }
  template<class... T> void printf(const char *, T...) {}
};
extern HardwareSerial Serial;
