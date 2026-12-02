# Native media fixtures

`keyed-alpha-1280x720-4fps-4frames.webm` is repository-owned synthetic media:
four red 1280 × 720 frames at 4 fps, without audio. Alpha is 255 for x < 400,
128 for 400 ≤ x < 800, and 0 otherwise. The native regression decodes every
frame through the production libvpx session and RGBA scaler and checks every
alpha byte, including fractional coverage.

It was generated from RGBA with FFmpeg 7.0.2, using the production keying
encoder's separate color/alpha conversion:

```text
-f rawvideo -pixel_format rgba -video_size 1280x720 -framerate 4 -i pipe:0 -an
-vf split=2[c][a];[c]format=yuv420p[y];[a]alphaextract[alpha];[y][alpha]alphamerge
-c:v libvpx-vp9 -pix_fmt yuva420p -lossless 1 -auto-alt-ref 0 -b:v 0 -crf 0
-row-mt 1 -deadline good -cpu-used 4 -frames:v 4
```

`chrome-vp8-alpha-64x32-4frames.webm` is repository-owned synthetic media
recorded with Chromium `MediaRecorder` using `video/webm;codecs=vp8`. A
64 × 32 canvas was cleared before each frame, then painted opaque for x < 16
and half-opaque red for 16 ≤ x < 40. Its zero-rate capture track requested
four frames about 60 ms apart. The fixture checks all three alpha levels.

The ProRes fixture beside it is likewise synthetic and contains four 64 × 36
frames at 24 fps; it is stored as base64 for portable source fixtures.

`interlaced-64x64-25fps-12frames.m2v.b64` is a synthetic MPEG-2 elementary
stream generated using the pinned FFmpeg 9.0.1 `mpeg2video` encoder. It uses
64 × 64 8-bit 4:2:0 frames at 25 fps, a target of 800 kbit/s, interlaced DCT
and motion estimation, and top-field-first picture flags. Even luma rows are
50 plus the frame ordinal, odd rows are 200 minus the ordinal, and both
chroma planes are 128.
