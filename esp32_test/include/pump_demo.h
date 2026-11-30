#pragma once
#include <stdint.h>
#include <string.h>

namespace boatsafety {
// AUTO uses either wet float. Manual stop overrides AUTO until pump_auto/reboot.
// State is a GPIO command, not flow feedback.
struct PumpDemo {
  bool on = false, timed = false;
  bool automatic = true;
  uint32_t startedMs = 0;
  bool command(const char *line, uint32_t now) {
    if (!strcmp(line, "pump_auto")) { automatic = true; timed = false; return true; }
    if (!strcmp(line, "pump_off")) { on = timed = false; }
    else if (!strcmp(line, "pump_on")) { on = true; timed = false; }
    else if (!strcmp(line, "pump_test")) { on = timed = true; startedMs = now; }
    else return false;
    automatic = false;
    return true;
  }
  bool update(uint32_t now, int waterLow = -1, int waterHigh = -1) {
    if (automatic) {
      const bool next = waterLow == 1 || waterHigh == 1;
      if (on == next) return false;
      on = next; return true;
    }
    if (!on || !timed || uint32_t(now - startedMs) < 1000) return false;
    on = timed = false;
    return true;
  }
};
} // namespace boatsafety
