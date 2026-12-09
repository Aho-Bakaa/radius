#!/usr/bin/env swift

import AppKit
import CoreGraphics
import Foundation

struct ModeInfo: Codable, Hashable {
  let logicalWidth: Int
  let logicalHeight: Int
  let pixelWidth: Int
  let pixelHeight: Int
  let refreshHz: Double
}

struct DisplayInfo: Codable {
  let name: String
  let displayID: UInt32
  let isMain: Bool
  let frameX: Double
  let frameY: Double
  let frameWidth: Double
  let frameHeight: Double
  let currentRefreshHz: Double
  let modes: [ModeInfo]
}

let displays = NSScreen.screens.map { screen -> DisplayInfo in
  let numberKey = NSDeviceDescriptionKey("NSScreenNumber")
  let displayID = (screen.deviceDescription[numberKey] as? NSNumber)?.uint32Value ?? 0
  let currentMode = CGDisplayCopyDisplayMode(displayID)
  let allModes = (CGDisplayCopyAllDisplayModes(displayID, nil) as? [CGDisplayMode] ?? [])
  var seen = Set<ModeInfo>()
  let modes = allModes.compactMap { mode -> ModeInfo? in
    let info = ModeInfo(
      logicalWidth: Int(mode.width),
      logicalHeight: Int(mode.height),
      pixelWidth: mode.pixelWidth,
      pixelHeight: mode.pixelHeight,
      refreshHz: mode.refreshRate
    )
    return seen.insert(info).inserted ? info : nil
  }.sorted {
    if $0.refreshHz != $1.refreshHz { return $0.refreshHz > $1.refreshHz }
    if $0.pixelWidth != $1.pixelWidth { return $0.pixelWidth > $1.pixelWidth }
    return $0.pixelHeight > $1.pixelHeight
  }
  return DisplayInfo(
    name: screen.localizedName,
    displayID: displayID,
    isMain: displayID == CGMainDisplayID(),
    frameX: screen.frame.origin.x,
    frameY: screen.frame.origin.y,
    frameWidth: screen.frame.width,
    frameHeight: screen.frame.height,
    currentRefreshHz: currentMode?.refreshRate ?? 0,
    modes: modes
  )
}

let encoder = JSONEncoder()
encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
let data = try encoder.encode(displays)
FileHandle.standardOutput.write(data)
FileHandle.standardOutput.write(Data("\n".utf8))
