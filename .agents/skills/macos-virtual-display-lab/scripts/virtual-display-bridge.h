#ifndef MACOS_VIRTUAL_DISPLAY_LAB_BRIDGE_H_
#define MACOS_VIRTUAL_DISPLAY_LAB_BRIDGE_H_

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void* CodexVirtualDisplayCreate(const char* name,
                                uint32_t logical_width,
                                uint32_t logical_height,
                                double refresh_rate,
                                uint32_t pixels_per_inch,
                                uint32_t serial_number);
uint32_t CodexVirtualDisplayGetDisplayID(void* handle);
// teardown_helper_serial: fixed serial for the first-removal companion display
// (see CodexVirtualDisplayDestroy). Must be stable across runs so the helper
// reuses one ColorSync registry entry instead of leaking one per process.
void CodexVirtualDisplayDestroy(void* handle, uint32_t teardown_helper_serial);

#ifdef __cplusplus
}
#endif

#endif
