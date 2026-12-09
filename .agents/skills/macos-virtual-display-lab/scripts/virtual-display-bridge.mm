// Copyright 2022 The Chromium Authors
// Use of this source code is governed by a BSD-style license.
// Adapted from ui/display/mac/test/virtual_display_util_mac.mm.

#include "virtual-display-bridge.h"

#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#include <unistd.h>

@interface CGVirtualDisplay : NSObject
@property(readonly, nonatomic) unsigned int displayID;
- (BOOL)applySettings:(id)settings;
- (id)initWithDescriptor:(id)descriptor;
@end

@interface CGVirtualDisplayDescriptor : NSObject
@property(nonatomic) unsigned int vendorID;
@property(nonatomic) unsigned int productID;
@property(nonatomic) unsigned int serialNum;
@property(nonatomic) unsigned int serialNumber;
@property(strong, nonatomic) NSString* name;
@property(nonatomic) CGSize sizeInMillimeters;
@property(nonatomic) unsigned int maxPixelsWide;
@property(nonatomic) unsigned int maxPixelsHigh;
@property(nonatomic) CGPoint redPrimary;
@property(nonatomic) CGPoint greenPrimary;
@property(nonatomic) CGPoint bluePrimary;
@property(nonatomic) CGPoint whitePoint;
@property(strong, nonatomic) id queue;
@property(copy, nonatomic) id terminationHandler;
@end

@interface CGVirtualDisplayMode : NSObject
- (id)initWithWidth:(unsigned int)width
             height:(unsigned int)height
        refreshRate:(double)refresh_rate;
@end

@interface CGVirtualDisplaySettings : NSObject
@property(strong, nonatomic) NSArray* modes;
@property(nonatomic) unsigned int hiDPI;
@property(nonatomic) unsigned int rotation;
@end

namespace {

// Chromium's VirtualDisplayUtilMac removes a temporary companion display with
// the first requested display. A single first removal is known to time out and
// remain registered with WindowServer (crbug.com/40148077).
bool g_needs_first_removal_workaround = true;

}  // namespace

void* CodexVirtualDisplayCreate(const char* name,
                                uint32_t logical_width,
                                uint32_t logical_height,
                                double refresh_rate,
                                uint32_t pixels_per_inch,
                                uint32_t serial_number) {
  if (!name || !logical_width || !logical_height || refresh_rate <= 0 ||
      !pixels_per_inch || !serial_number) {
    return nullptr;
  }

  Class display_class = NSClassFromString(@"CGVirtualDisplay");
  Class descriptor_class = NSClassFromString(@"CGVirtualDisplayDescriptor");
  Class mode_class = NSClassFromString(@"CGVirtualDisplayMode");
  Class settings_class = NSClassFromString(@"CGVirtualDisplaySettings");
  if (!display_class || !descriptor_class || !mode_class || !settings_class) {
    return nullptr;
  }

  const uint32_t framebuffer_width = logical_width * 2;
  const uint32_t framebuffer_height = logical_height * 2;
  CGVirtualDisplayDescriptor* descriptor = [[descriptor_class alloc] init];
  descriptor.queue = dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0);
  descriptor.name = [NSString stringWithUTF8String:name];
  descriptor.whitePoint = CGPointMake(0.3125, 0.3291);
  descriptor.bluePrimary = CGPointMake(0.1494, 0.0557);
  descriptor.greenPrimary = CGPointMake(0.2559, 0.6983);
  descriptor.redPrimary = CGPointMake(0.6797, 0.3203);
  descriptor.maxPixelsWide = framebuffer_width;
  descriptor.maxPixelsHigh = framebuffer_height;
  descriptor.sizeInMillimeters = CGSizeMake(
      25.4 * framebuffer_width / pixels_per_inch,
      25.4 * framebuffer_height / pixels_per_inch);
  descriptor.vendorID = 0x4344;
  descriptor.productID = 0x101;
  descriptor.serialNum = serial_number;
  descriptor.serialNumber = serial_number;
  descriptor.terminationHandler = nil;

  CGVirtualDisplay* display = [[display_class alloc] initWithDescriptor:descriptor];
  if (!display) {
    return nullptr;
  }

  CGVirtualDisplayMode* mode = [[mode_class alloc] initWithWidth:logical_width
                                                         height:logical_height
                                                    refreshRate:refresh_rate];
  CGVirtualDisplaySettings* settings = [[settings_class alloc] init];
  settings.hiDPI = 1;
  settings.rotation = 0;
  settings.modes = @[ mode ];
  if (![display applySettings:settings]) {
    return nullptr;
  }

  return (__bridge_retained void*)display;
}

uint32_t CodexVirtualDisplayGetDisplayID(void* handle) {
  if (!handle) {
    return 0;
  }
  CGVirtualDisplay* display = (__bridge CGVirtualDisplay*)handle;
  return display.displayID;
}

void CodexVirtualDisplayDestroy(void* handle, uint32_t teardown_helper_serial) {
  if (!handle) {
    return;
  }
  void* teardown_helper = nullptr;
  if (g_needs_first_removal_workaround) {
    g_needs_first_removal_workaround = false;
    // The helper's identity (vendor/product/serial) must be the same every
    // time: root's colorsync.displayservices registers each new identity in
    // the system ColorSync registry forever, and a timestamp-derived serial
    // here leaked one "Teardown Helper" entry per runner process (46 of the
    // 91 stale entries found on 2026-10-20). The caller passes a reserved,
    // locked serial from the same pool as the main display.
    const uint32_t serial_number = teardown_helper_serial ? teardown_helper_serial : 1;
    teardown_helper = CodexVirtualDisplayCreate(
        "Codex Virtual Display Teardown Helper", 800, 600, 60, 96,
        serial_number);
    if (teardown_helper) {
      const uint32_t helper_display_id =
          CodexVirtualDisplayGetDisplayID(teardown_helper);
      // Chromium waits for its temporary companion to be announced before
      // releasing both objects. Releasing before WindowServer observes the
      // helper does not trigger the first-removal workaround reliably.
      for (int attempt = 0;
           attempt < 100 && !CGDisplayIsOnline(helper_display_id); ++attempt) {
        usleep(50 * 1000);
      }
    }
  }
  CFRelease((CFTypeRef)handle);
  if (teardown_helper) {
    CFRelease((CFTypeRef)teardown_helper);
  }
}
