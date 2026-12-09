#!/usr/bin/env python3
"""Exercise the real Swift CLI and AVFoundation on macOS without screen capture."""

import json
import os
import pathlib
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest


SCRIPT = pathlib.Path(__file__).with_name("extract-video-frames.swift")
FIXTURE = None  # generated in setUpClass; no binary fixture is committed

# Writes a synthetic 32x32 blue H.264 movie: 60 frames at 30 fps, exactly two
# seconds, no audio and no screen content.
MAKE_FIXTURE = r"""
import AVFoundation
import CoreVideo

let url = URL(fileURLWithPath: CommandLine.arguments[1])
let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
  AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 32, AVVideoHeightKey: 32,
])
let adaptor = AVAssetWriterInputPixelBufferAdaptor(
  assetWriterInput: input,
  sourcePixelBufferAttributes: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
    kCVPixelBufferWidthKey as String: 32, kCVPixelBufferHeightKey as String: 32,
  ])
writer.add(input)
guard writer.startWriting() else { fatalError("\(String(describing: writer.error))") }
writer.startSession(atSourceTime: .zero)
for frame in 0..<60 {
  while !input.isReadyForMoreMediaData { usleep(1000) }
  var buffer: CVPixelBuffer?
  CVPixelBufferCreate(nil, 32, 32, kCVPixelFormatType_32BGRA, nil, &buffer)
  CVPixelBufferLockBaseAddress(buffer!, [])
  let base = CVPixelBufferGetBaseAddress(buffer!)!.assumingMemoryBound(to: UInt8.self)
  let rowBytes = CVPixelBufferGetBytesPerRow(buffer!)
  for y in 0..<32 { for x in 0..<32 {
    let p = base + y * rowBytes + x * 4
    p[0] = 255; p[1] = 0; p[2] = 0; p[3] = 255
  } }
  CVPixelBufferUnlockBaseAddress(buffer!, [])
  adaptor.append(buffer!, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 30))
}
input.markAsFinished()
writer.endSession(atSourceTime: CMTime(value: 60, timescale: 30))
await writer.finishWriting()
guard writer.status == .completed else { fatalError("\(String(describing: writer.error))") }
"""


@unittest.skipUnless(sys.platform == "darwin", "requires macOS AVFoundation")
class ExtractVideoFramesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.build = tempfile.TemporaryDirectory(prefix="frame-extractor-build-")
        cls.addClassCleanup(cls.build.cleanup)
        cls.executable = pathlib.Path(cls.build.name) / "extract-frames"
        subprocess.run(
            ["xcrun", "swiftc", str(SCRIPT), "-o", str(cls.executable)],
            check=True, capture_output=True, text=True, timeout=120,
        )
        global FIXTURE
        build = pathlib.Path(cls.build.name)
        (build / "main.swift").write_text(MAKE_FIXTURE)
        subprocess.run(
            ["xcrun", "swiftc", str(build / "main.swift"), "-o", str(build / "make-fixture")],
            check=True, capture_output=True, text=True, timeout=120,
        )
        FIXTURE = build / "two-seconds.mov"
        subprocess.run([str(build / "make-fixture"), str(FIXTURE)], check=True, timeout=60)

    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory(prefix="frame-extractor-test-")
        self.addCleanup(self.scratch.cleanup)
        self.directory = pathlib.Path(self.scratch.name)
        self.output = self.directory / "frames"

    def invoke(self, *times, source=None):
        source = source or FIXTURE
        return subprocess.run(
            [str(self.executable), str(source), str(self.output), *times],
            capture_output=True, text=True, timeout=30,
        )

    def assert_error(self, result, code, message):
        self.assertEqual(result.returncode, code, result.stderr)
        self.assertIn(message, result.stderr)
        self.assertNotIn("Fatal error", result.stderr)
        self.assertEqual(result.stdout, "")

    def test_extracts_pngs_for_valid_timestamps(self):
        result = self.invoke("0", "1.5", "1.9")
        self.assertEqual(result.returncode, 0, result.stderr)
        names = ["frame-000.00.png", "frame-001.50.png", "frame-001.90.png"]
        self.assertEqual(result.stdout.splitlines(), [str(self.output / name) for name in names])
        for name in names:
            data = (self.output / name).read_bytes()
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
            self.assertEqual(struct.unpack(">II", data[16:24]), (32, 32))

    def test_rejects_invalid_numbers_before_creating_output(self):
        for value in ["bad", "nan", "inf", "-inf", "1e309", "-0.5"]:
            with self.subTest(value=value):
                self.assert_error(self.invoke("1.5", value), 2, "invalid timestamp")
                self.assertFalse(self.output.exists())

    def test_rejects_end_and_later_timestamps_before_writing_valid_frames(self):
        for value in ["2", "2.10", "7", "11", "1e300"]:
            with self.subTest(value=value):
                self.assert_error(self.invoke("1.5", value), 2, "outside video duration")
                self.assertFalse(self.output.exists())

    def test_rejects_timestamps_that_would_share_a_filename(self):
        self.assert_error(self.invoke("1.001", "1.004"), 2, "both map to frame-001.00.png")
        self.assertFalse(self.output.exists())

    def test_timestamp_just_before_the_end_remains_valid(self):
        result = self.invoke("1.9999")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(list(self.output.glob("*.png"))), 1)

    def test_invalid_request_does_not_change_existing_output(self):
        self.output.mkdir()
        sentinel = self.output / "frame-001.50.png"
        sentinel.write_bytes(b"previous review")
        self.assert_error(self.invoke("1.5", "2.10"), 2, "outside video duration")
        self.assertEqual(sentinel.read_bytes(), b"previous review")
        self.assertEqual(list(self.output.iterdir()), [sentinel])

    def test_missing_and_invalid_media_exit_cleanly(self):
        invalid = self.directory / "invalid.mov"
        invalid.write_bytes(b"not a movie")
        for source in [self.directory / "missing.mov", invalid]:
            with self.subTest(source=source.name):
                self.assert_error(self.invoke("0", source=source), 1, "error:")
                self.assertFalse(self.output.exists())

    def test_decode_failure_is_caught_for_an_in_range_timestamp(self):
        # Retain the valid movie header and duration, but destroy encoded samples.
        data = bytearray(FIXTURE.read_bytes())
        offset = 0
        while offset + 8 <= len(data):
            size, kind = struct.unpack_from(">I4s", data, offset)
            if kind == b"mdat":
                data[offset + 8:offset + size] = bytes(size - 8)
                break
            self.assertGreaterEqual(size, 8)
            offset += size
        else:
            self.fail("fixture contains no media data")
        corrupt = self.directory / "corrupt-samples.mov"
        corrupt.write_bytes(data)
        self.assert_error(self.invoke("0.5", source=corrupt), 1, "could not extract frame at 0.5s")

    def test_output_directory_failure_is_caught(self):
        self.output.write_text("not a directory")
        self.assert_error(self.invoke("0"), 1, "error:")

    def test_png_write_failure_is_caught(self):
        (self.output / "frame-000.00.png").mkdir(parents=True)
        self.assert_error(self.invoke("0"), 1, "could not extract frame at 0s")

    def test_missing_arguments_print_usage(self):
        result = subprocess.run(
            [str(self.executable)], capture_output=True, text=True, timeout=30,
        )
        self.assert_error(result, 2, "usage:")

    def make_capture(self, valid=True, segments=1, written=None):
        capture = self.directory / "capture.noindex"
        (capture / "video").mkdir(parents=True)
        for index in range(segments if written is None else written):
            shutil.copyfile(FIXTURE, capture / f"video/segment-{index:03d}.mov")
        (capture / "manifest.json").write_text(json.dumps({
            "valid": valid,
            "failureReasons": [],
            "deliveredFrameCount": 60,
            "visuallyUniqueFrameCount": 1,
            "segments": [{"frameCount": 60}] * segments,
        }))
        return capture

    def validate_capture(self, capture, env=None):
        return subprocess.run(
            ["zsh", str(SCRIPT.with_name("validate-capture.sh")), str(capture)],
            capture_output=True, text=True, timeout=60, env=env,
        )

    def test_valid_capture_does_not_require_spotlight_metadata(self):
        capture = self.make_capture()
        fake_bin = self.directory / "bin"
        fake_bin.mkdir()
        mdls = fake_bin / "mdls"
        mdls.write_text("#!/bin/sh\nprintf '(null)\\n'\n")
        mdls.chmod(0o755)
        env = dict(os.environ, PATH=str(fake_bin) + os.pathsep + os.environ["PATH"])
        result = self.validate_capture(capture, env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("duration_seconds=2.0", result.stdout)
        self.assertIn("resolution=32x32", result.stdout)

    def test_capture_validator_checks_every_segment(self):
        result = self.validate_capture(self.make_capture(segments=2))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.count("PASS video="), 2)

    def test_capture_validator_rejects_a_missing_later_segment(self):
        result = self.validate_capture(self.make_capture(segments=2, written=1))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("segment-001.mov", result.stderr)

    def test_capture_validator_rejects_invalid_movie(self):
        capture = self.make_capture()
        (capture / "video/segment-000.mov").write_bytes(b"not a movie")
        result = self.validate_capture(capture)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("could not inspect video", result.stderr)
        self.assertNotIn("Fatal error", result.stderr)

    def test_capture_validator_still_rejects_failed_recordings(self):
        result = self.validate_capture(self.make_capture(valid=False))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("FAIL valid", result.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
