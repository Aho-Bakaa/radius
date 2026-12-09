// colorsync-display-gc — remove stale ColorSync display registrations.
//
// Every virtual display that ever came online (CGVirtualDisplay from solvd,
// virtual-display-run, BetterDisplay, ...) is registered by root's
// colorsync.displayservices in the system device registry and never removed.
// Hundreds of dead "mntr" entries make every profile event expensive: on
// 2026-10-15 a 227-entry registry (224 dead agent displays) turned a
// WindowServer<->displayservices profile loop into a 3-core ColorSync storm.
//
// Usage:
//   colorsync-display-gc                 # dry run: list what would be removed
//   sudo colorsync-display-gc --apply    # unregister offline display entries
//   ... [--keep <substring>]...          # never touch entries whose name contains it
//   ... [--purge-profiles]               # also delete their files in /Library/ColorSync/Profiles/Displays
//
// Entries for displays that are online right now are never touched. Removing
// an offline physical monitor's entry is harmless: macOS re-registers it (and
// regenerates its factory profile) the next time it is connected; only a
// custom profile you assigned to it in System Settings would be forgotten.
// Unregistering needs root: as a normal user ColorSyncUnregisterDevice returns
// true but colorsyncd logs "connection not authorized" and nothing changes.
//
// Build: swiftc -O -framework ColorSync -framework CoreGraphics -o colorsync-display-gc colorsync-display-gc.swift
import Foundation
import ColorSync
import CoreGraphics

@_silgen_name("CGDisplayCreateUUIDFromDisplayID")
func cgDisplayCreateUUID(_ displayID: UInt32) -> Unmanaged<CFUUID>?

_ = CGMainDisplayID()  // initialize CoreGraphics so ColorSync's exit hook does not assert

var apply = false
var purge = false
var keeps: [String] = []
var args = Array(CommandLine.arguments.dropFirst())
while !args.isEmpty {
  let a = args.removeFirst()
  switch a {
  case "--apply": apply = true
  case "--purge-profiles": purge = true
  case "--keep":
    guard !args.isEmpty else { fputs("--keep needs a value\n", stderr); exit(2) }
    keeps.append(args.removeFirst())
  case "-h", "--help":
    print("usage: colorsync-display-gc [--apply] [--purge-profiles] [--keep <substring>]..."); exit(0)
  default: fputs("unknown option \(a)\n", stderr); exit(2)
  }
}

// The online set is the only thing standing between --apply and a connected
// monitor, so any failure to enumerate it aborts before touching the registry.
var online = Set<String>()
var count: UInt32 = 0
var err = CGGetOnlineDisplayList(0, nil, &count)
guard err == .success else { fputs("CGGetOnlineDisplayList (count) failed: \(err.rawValue)\n", stderr); exit(3) }
var ids = [UInt32](repeating: 0, count: Int(count) + 8)
err = CGGetOnlineDisplayList(UInt32(ids.count), &ids, &count)
guard err == .success else { fputs("CGGetOnlineDisplayList failed: \(err.rawValue)\n", stderr); exit(3) }
guard count > 0 else { fputs("no online displays reported; refusing to treat every entry as stale\n", stderr); exit(3) }
for id in ids.prefix(Int(count)) {
  guard let u = cgDisplayCreateUUID(id)?.takeRetainedValue() else {
    fputs("could not read the UUID of online display \(id); aborting\n", stderr); exit(3)
  }
  online.insert(CFUUIDCreateString(nil, u) as String)
}

struct Entry { let cls: String; let uuid: String; let name: String }
var entries: [String: Entry] = [:]
let cb: ColorSyncDeviceProfileIterateCallback = { info, _ in
  guard let info = info as? [String: Any] else { return true }
  let cls = info[kColorSyncDeviceClass.takeUnretainedValue() as String] as? String ?? "?"
  guard cls == (kColorSyncDisplayDeviceClass.takeUnretainedValue() as String) else { return true }
  let name = info[kColorSyncDeviceDescription.takeUnretainedValue() as String] as? String ?? "?"
  var uuidString = "?"
  if let raw = info[kColorSyncDeviceID.takeUnretainedValue() as String] {
    let ref = raw as AnyObject
    if CFGetTypeID(ref) == CFUUIDGetTypeID() {
      uuidString = CFUUIDCreateString(nil, (ref as! CFUUID)) as String
    }
  }
  entries[uuidString] = Entry(cls: cls, uuid: uuidString, name: name)
  return true
}
ColorSyncIterateDeviceProfiles(cb, nil)

let stale = entries.values
  .filter { e in !online.contains(e.uuid) && !keeps.contains(where: { k in e.name.localizedCaseInsensitiveContains(k) }) }
  .sorted { $0.name < $1.name }
let kept = entries.values.filter { online.contains($0.uuid) }

print("registered display devices: \(entries.count)   online (kept): \(kept.count)   stale: \(stale.count)")
for e in kept { print("  keep   \(e.uuid)  \(e.name)") }
for e in stale { print("  \(apply ? "remove" : "would ") \(e.uuid)  \(e.name)") }

guard apply else {
  if !stale.isEmpty { print("dry run; re-run with --apply (as root) to unregister \(stale.count) entries") }
  exit(0)
}
if geteuid() != 0 {
  fputs("warning: not root — colorsyncd will refuse the change (\"connection not authorized\"); run with sudo\n", stderr)
}
var removed = 0
var purgeFailures: [String] = []
let profilesDir = "/Library/ColorSync/Profiles/Displays"
for e in stale {
  let uuid = CFUUIDCreateFromString(nil, e.uuid as CFString)!
  if ColorSyncUnregisterDevice(kColorSyncDisplayDeviceClass.takeUnretainedValue(), uuid) { removed += 1 }
  if purge {
    let path = "\(profilesDir)/\(e.name)-\(e.uuid).icc"
    if FileManager.default.fileExists(atPath: path) {
      do { try FileManager.default.removeItem(atPath: path) }
      catch { purgeFailures.append("\(path): \(error.localizedDescription)") }
    }
  }
}
// Re-read to report what actually happened (the API can return true without effect).
entries.removeAll()
ColorSyncIterateDeviceProfiles(cb, nil)
let remaining = entries.values.filter { !online.contains($0.uuid) }.count
print("unregister calls: \(removed)/\(stale.count)   offline entries remaining: \(remaining)")
if !purgeFailures.isEmpty {
  // Typically a profile pinned with `chflags uchg`; clear the flag and re-run, or leave it.
  fputs("could not delete \(purgeFailures.count) profile file(s):\n", stderr)
  for f in purgeFailures { fputs("  \(f)\n", stderr) }
  exit(1)
}
if remaining > 0 && geteuid() != 0 { print("nothing changed — rerun with sudo"); exit(1) }
