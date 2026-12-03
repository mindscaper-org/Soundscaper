/* SPDX-License-Identifier: AGPL-3.0-only */
#include "codec.h"

#include <emscripten.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#define MAX_FRAMES 65536
#define MAX_CHANNELS 32

/* One selected Blob per worker. The host supplies only the requested bytes. */
EM_JS(int, read_source, (void *destination, int length, double offset), {
    return Module['readSource'](HEAPU8.subarray(destination, destination + length), offset);
});

typedef struct {
    sf_count_t size;
    sf_count_t position;
} Source;

static Source source;
static SNDFILE *decoder;
static SF_INFO info;
static float *samples;

static sf_count_t file_size(void *user) { return ((Source *)user)->size; }
static sf_count_t tell(void *user) { return ((Source *)user)->position; }

static sf_count_t seek(sf_count_t offset, int whence, void *user)
{
    Source *file = user;
    const sf_count_t origin = whence == SEEK_SET ? 0
        : whence == SEEK_CUR ? file->position : whence == SEEK_END ? file->size : -1;
    if (origin < 0 || offset < -origin || offset > file->size - origin) return -1;
    return file->position = origin + offset;
}

static sf_count_t read_bytes(void *bytes, sf_count_t length, void *user)
{
    Source *file = user;
    if (length <= 0) return 0;
    if (length > file->size - file->position) length = file->size - file->position;
    if (length > 0x7fffffff) return 0;
    const int count = read_source(bytes, (int)length, (double)file->position);
    if (count < 0 || count > length) return 0;
    file->position += count;
    return count;
}

static sf_count_t discard_write(const void *bytes, sf_count_t length, void *user)
{
    (void)bytes;
    (void)length;
    (void)user;
    return 0;
}

static SF_VIRTUAL_IO io = {file_size, seek, read_bytes, discard_write, tell};

EMSCRIPTEN_KEEPALIVE void scsnd_close(void)
{
    if (decoder) sf_close(decoder);
    decoder = NULL;
    free(samples);
    samples = NULL;
}

EMSCRIPTEN_KEEPALIVE int scsnd_open(double byte_length)
{
    if (decoder || !isfinite(byte_length) || byte_length < 12 || byte_length > 9007199254740991.0) return 0;
    source = (Source){.size = (sf_count_t)byte_length};
    info = (SF_INFO){0};
    decoder = sf_open_virtual(&io, SFM_READ, &info, &source);
    if (!decoder) return 0;
    if (!scsnd_is_linear_pcm(info.format) || info.channels < 1 || info.channels > MAX_CHANNELS
        || info.samplerate < 1 || info.frames < 1 || info.frames > source.size / info.channels) {
        scsnd_close();
        return 0;
    }
    samples = malloc(MAX_FRAMES * (size_t)info.channels * sizeof(float));
    if (!samples) { scsnd_close(); return 0; }
    return 1;
}

EMSCRIPTEN_KEEPALIVE int scsnd_channels(void) { return info.channels; }
EMSCRIPTEN_KEEPALIVE int scsnd_rate(void) { return info.samplerate; }
EMSCRIPTEN_KEEPALIVE double scsnd_frames(void) { return (double)info.frames; }
EMSCRIPTEN_KEEPALIVE const float *scsnd_samples(void) { return samples; }

EMSCRIPTEN_KEEPALIVE int scsnd_read(int frames)
{
    if (!decoder || frames < 1 || frames > MAX_FRAMES) return -1;
    const sf_count_t count = sf_readf_float(decoder, samples, frames);
    if (count != frames) return -1;
    const int sample_count = frames * info.channels;
    for (int i = 0; i < sample_count; i++) {
        if (!isfinite(samples[i])) samples[i] = 0;
    }
    return frames;
}
