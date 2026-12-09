import AVFoundation
import Foundation

func fail(_ message: String, code: Int32 = 1) -> Never {
  FileHandle.standardError.write(Data("error: \(message)\n".utf8))
  exit(code)
}

guard CommandLine.arguments.count == 2 else {
  fail("usage: inspect-video.swift <video>", code: 2)
}

do {
  let asset = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
  let duration = CMTimeGetSeconds(try await asset.load(.duration))
  guard duration.isFinite, duration > 0 else {
    fail("video has no finite, positive duration")
  }
  guard let track = try await asset.loadTracks(withMediaType: .video).first else {
    fail("movie contains no video track")
  }
  let naturalSize = try await track.load(.naturalSize)
  let transform = try await track.load(.preferredTransform)
  let size = CGRect(origin: .zero, size: naturalSize).applying(transform).size
  guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0 else {
    fail("video has invalid dimensions")
  }
  print("duration_seconds=\(duration)")
  print(String(format: "resolution=%.0fx%.0f", size.width, size.height))
} catch {
  fail("could not inspect video: \(error)")
}
