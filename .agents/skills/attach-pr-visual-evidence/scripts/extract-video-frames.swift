import AVFoundation
import AppKit

struct ExtractionError: Error, CustomStringConvertible {
  let description: String
  let exitCode: Int32

  init(_ description: String, exitCode: Int32 = 1) {
    self.description = description
    self.exitCode = exitCode
  }
}

func extractFrames() async throws {
  let arguments = CommandLine.arguments
  guard arguments.count >= 4 else {
    throw ExtractionError(
      "usage: extract-video-frames.swift <video> <output-dir> <seconds...>", exitCode: 2)
  }

  let timestamps = try arguments.dropFirst(3).map { value -> (String, Double) in
    guard let seconds = Double(value), seconds.isFinite, seconds >= 0 else {
      throw ExtractionError("invalid timestamp '\(value)': expected finite, nonnegative seconds", exitCode: 2)
    }
    return (value, seconds)
  }

  let videoURL = URL(fileURLWithPath: arguments[1])
  let outputURL = URL(fileURLWithPath: arguments[2], isDirectory: true)
  let asset = AVURLAsset(url: videoURL)
  let duration = try await asset.load(.duration)
  let durationSeconds = CMTimeGetSeconds(duration)
  guard durationSeconds.isFinite, durationSeconds > 0 else {
    throw ExtractionError("video has no finite, positive duration: \(videoURL.path)")
  }

  // Validate the whole request before creating output or writing any frames.
  for (value, seconds) in timestamps {
    guard seconds < durationSeconds else {
      throw ExtractionError(
        "timestamp \(value)s is outside video duration \(durationSeconds)s; choose a time before the end",
        exitCode: 2)
    }
  }

  // Names keep two decimals, so two close timestamps would share a file and
  // the later frame would silently replace the earlier one.
  let frameName = { (seconds: Double) in String(format: "frame-%06.2f.png", seconds) }
  var requestedNames: [String: String] = [:]
  for (value, seconds) in timestamps {
    let name = frameName(seconds)
    if let earlier = requestedNames[name] {
      throw ExtractionError(
        "timestamps \(earlier)s and \(value)s both map to \(name); request times at least 0.01s apart",
        exitCode: 2)
    }
    requestedNames[name] = value
  }

  try FileManager.default.createDirectory(at: outputURL, withIntermediateDirectories: true)
  let generator = AVAssetImageGenerator(asset: asset)
  generator.appliesPreferredTrackTransform = true
  generator.requestedTimeToleranceBefore = .zero
  generator.requestedTimeToleranceAfter = .zero

  for (value, seconds) in timestamps {
    do {
      let time = CMTime(seconds: seconds, preferredTimescale: 600)
      let result = try await generator.image(at: time)
      let bitmap = NSBitmapImageRep(cgImage: result.image)
      guard let data = bitmap.representation(using: .png, properties: [:]) else {
        throw ExtractionError("could not encode PNG")
      }
      let name = frameName(seconds)
      let destination = outputURL.appendingPathComponent(name)
      try data.write(to: destination)
      print(destination.path)
    } catch {
      throw ExtractionError("could not extract frame at \(value)s: \(error)")
    }
  }
}

do {
  try await extractFrames()
} catch {
  FileHandle.standardError.write(Data("error: \(error)\n".utf8))
  exit((error as? ExtractionError)?.exitCode ?? 1)
}
