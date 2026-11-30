#pragma once
#include <stdint.h>
extern uint64_t hostNow;
inline int64_t esp_timer_get_time() { return int64_t(hostNow*1000); }
