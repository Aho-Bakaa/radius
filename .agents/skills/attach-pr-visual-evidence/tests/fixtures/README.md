# Video fixture

`two-seconds.mov` is a synthetic 32x32 blue H.264 movie with 60 frames at
30 frames per second. It contains no screen capture or audio. Its duration is
exactly two seconds, so tests can exercise timestamps at and beyond the end.

Generated with:

```sh
ffmpeg -v error -f lavfi -i color=c=blue:s=32x32:r=30:d=2 \
  -an -c:v libx264 -pix_fmt yuv420p -movflags +faststart two-seconds.mov
```

Running the tests does not require ffmpeg.
