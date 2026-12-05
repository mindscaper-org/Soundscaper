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

EM_JS(int, write_output, (const void *bytes, int length, double offset), {
    return Module['writeOutput'](HEAPU8.subarray(bytes, bytes + length), offset);
});

typedef struct {
    sf_count_t size;
    sf_count_t position;
    sf_count_t limit;
    int failed;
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
    if (origin < 0 || offset < -origin || offset > file->limit - origin) return -1;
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

static sf_count_t output_write(const void *bytes, sf_count_t length, void *user)
{
    Source *file = user;
    if (length < 0 || length > 0x7fffffff || length > file->limit - file->position
        || write_output(bytes, (int)length, (double)file->position) != length) {
        file->failed = 1;
        return 0;
    }
    file->position += length;
    if (file->position > file->size) file->size = file->position;
    return length;
}

static sf_count_t output_read(void *bytes, sf_count_t length, void *user)
{
    (void)bytes;
    (void)length;
    (void)user;
    return 0;
}

static SF_VIRTUAL_IO output_io = {file_size, seek, output_read, output_write, tell};

static int admitted_input(int format)
{
    const int container = format & SF_FORMAT_TYPEMASK;
    const int subtype = format & SF_FORMAT_SUBMASK;
    if (container == SF_FORMAT_SD2 || container == SF_FORMAT_MPEG || container == SF_FORMAT_OGG
        || container == SF_FORMAT_FLAC) return 0;
    /* Preserve the editor's existing G.711 WAV decoder and metadata path. */
    if (container == SF_FORMAT_WAV)
        return subtype != SF_FORMAT_ALAW && subtype != SF_FORMAT_ULAW;
    return 1;
}

static int valid_geometry(SF_INFO *geometry)
{
    return geometry->channels >= 1 && geometry->channels <= MAX_CHANNELS
        && geometry->samplerate > 0 && geometry->frames > 0;
}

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
    source = (Source){.size = (sf_count_t)byte_length, .limit = (sf_count_t)byte_length};
    info = (SF_INFO){0};
    decoder = sf_open_virtual(&io, SFM_READ, &info, &source);
    if (!decoder) return 0;
    if (!admitted_input(info.format) || !valid_geometry(&info)
        || info.frames > INT64_C(22118400000) / (info.channels * 4)) {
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

EMSCRIPTEN_KEEPALIVE double scsnd_transcode(double byte_length, int input_format, int input_rate,
    int input_channels, int output_format, double maximum_output)
{
    if (decoder || !isfinite(byte_length) || byte_length < 1 || byte_length > 9007199254740991.0
        || !isfinite(maximum_output) || maximum_output < 1 || maximum_output > 9007199254740991.0
        || (input_format && (input_format & SF_FORMAT_TYPEMASK) != SF_FORMAT_RAW)
        || (output_format & SF_FORMAT_TYPEMASK) == SF_FORMAT_SD2) return 0;

    Source input = {.size = (sf_count_t)byte_length, .limit = (sf_count_t)byte_length};
    Source output = {.limit = (sf_count_t)maximum_output};
    SF_INFO input_info = {.format = input_format, .samplerate = input_rate, .channels = input_channels};
    if (input_format && (input_channels < 1 || input_channels > MAX_CHANNELS || input_rate < 1
        || !sf_format_check(&input_info))) return 0;
    SNDFILE *source_file = sf_open_virtual(&io, SFM_READ, &input_info, &input);
    if (!source_file) return 0;
    SNDFILE *destination_file = NULL;
    float *buffer = NULL;
    int complete = 0;
    if (!valid_geometry(&input_info) || !admitted_input(input_info.format)) goto cleanup;
    SF_INFO output_info = {.format = output_format, .samplerate = input_info.samplerate, .channels = input_info.channels};
    if (!sf_format_check(&output_info)) goto cleanup;
    destination_file = sf_open_virtual(&output_io, SFM_WRITE, &output_info, &output);
    if (!destination_file) goto cleanup;
    sf_command(destination_file, SFC_SET_CLIPPING, NULL, SF_TRUE);
    buffer = malloc(MAX_FRAMES * (size_t)input_info.channels * sizeof(float));
    if (!buffer) goto cleanup;
    for (sf_count_t remaining = input_info.frames; remaining > 0;) {
        const sf_count_t wanted = remaining < MAX_FRAMES ? remaining : MAX_FRAMES;
        const sf_count_t count = sf_readf_float(source_file, buffer, wanted);
        if (count != wanted) goto cleanup;
        for (sf_count_t sample = 0; sample < count * input_info.channels; sample++) {
            if (!isfinite(buffer[sample])) buffer[sample] = 0;
        }
        if (sf_writef_float(destination_file, buffer, count) != count || output.failed) goto cleanup;
        remaining -= count;
    }
    complete = 1;

cleanup:
    free(buffer);
    if (destination_file && sf_close(destination_file) != 0) complete = 0;
    sf_close(source_file);
    return complete && !output.failed ? (double)output.size : 0;
}
