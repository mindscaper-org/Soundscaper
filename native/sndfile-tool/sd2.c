/* SPDX-License-Identifier: AGPL-3.0-only */
#include "sd2.h"

#include <sndfile.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum { packet_frames = 16384, max_channels = 32, max_sample_rate = 384000 };
static const sf_count_t maximum_audio_bytes = INT64_C(69793218560); /* 65 GiB */

static const int raw_subtypes[] = {0, SF_FORMAT_PCM_S8, SF_FORMAT_PCM_16, SF_FORMAT_PCM_24, SF_FORMAT_PCM_32};

static int parse_int(const char *text, int maximum)
{
    char *end = NULL;
    const long value = strtol(text, &end, 10);
    if (*text < '0' || *text > '9' || *end != '\0' || value < 1 || value > maximum) return 0;
    return (int)value;
}

static int transfer(const char *input, SF_INFO source, int importing)
{
    SNDFILE *reader = sf_open(input, SFM_READ, &source);
    SNDFILE *writer = NULL;
    int *samples = NULL;
    int result = 1;
    if (!reader || source.frames < 1 || source.channels < 1 || source.channels > max_channels
        || source.samplerate < 1 || source.samplerate > max_sample_rate) goto cleanup;

    const int subtype = source.format & SF_FORMAT_SUBMASK;
    const int container = source.format & SF_FORMAT_TYPEMASK;
    int width = 0;
    for (int i = 1; i <= 4; i++) {
        if (subtype == raw_subtypes[i]) width = i;
    }
    const sf_count_t frame_bytes = source.channels * width;
    if (!width || source.frames > maximum_audio_bytes / frame_bytes) goto cleanup;

    SF_INFO destination = {.samplerate = source.samplerate, .channels = source.channels};
    const char *output;
    if (importing) {
        const int wav_format = source.frames * frame_bytes + 4096 > UINT32_MAX ? SF_FORMAT_RF64 : SF_FORMAT_WAV;
        destination.format = wav_format | (width == 1 ? SF_FORMAT_PCM_U8 : subtype);
        output = "converted.wav";
    } else {
        if ((container != SF_FORMAT_WAV && container != SF_FORMAT_WAVEX && container != SF_FORMAT_RF64)
            || (width != 2 && width != 3)) goto cleanup;
        destination.format = SF_FORMAT_SD2 | subtype;
        output = "converted.sd2";
    }

    writer = sf_open(output, SFM_WRITE, &destination);
    if (!writer) goto cleanup;
    samples = malloc(packet_frames * source.channels * sizeof(int));
    if (!samples) goto cleanup;
    for (sf_count_t left = source.frames; left > 0;) {
        const sf_count_t frames = left < packet_frames ? left : packet_frames;
        if (sf_readf_int(reader, samples, frames) != frames || sf_writef_int(writer, samples, frames) != frames) goto cleanup;
        left -= frames;
    }
    result = 0;
cleanup:
    free(samples);
    if (writer && sf_close(writer) != 0) result = 1;
    if (reader && sf_close(reader) != 0) result = 1;
    return result;
}

int scsnd_sd2_command(int argc, char **argv)
{
    if (argc == 5 && strcmp(argv[1], "sd2-import") == 0) {
        const int rate = parse_int(argv[2], max_sample_rate);
        const int channels = parse_int(argv[3], max_channels);
        const int width = parse_int(argv[4], 4);
        if (!rate || !channels || !width) return 1;
        const SF_INFO raw = {
            .samplerate = rate, .channels = channels, .format = SF_FORMAT_RAW | SF_ENDIAN_BIG | raw_subtypes[width]
        };
        return transfer("source.pcm", raw, 1);
    }
    if (argc == 3 && strcmp(argv[1], "sd2-export") == 0) {
        const SF_INFO automatic = {0};
        return transfer(argv[2], automatic, 0);
    }
    return 1;
}
