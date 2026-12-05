/* SPDX-License-Identifier: AGPL-3.0-only */
#define _FILE_OFFSET_BITS 64
#define _POSIX_C_SOURCE 200809L

#include "codec.h"
#include "sd2.h"

#include <errno.h>
#include <inttypes.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#define file_seek _fseeki64
#define file_tell _ftelli64
#else
#define file_seek fseeko
#define file_tell ftello
#endif

enum { packet_frames = 16384, max_channels = 8 };
enum { failed = 1, pcm_header_bytes = 20, import_max_channels = 32 };
static const sf_count_t maximum_pcm_bytes = INT64_C(22118400000);
static const sf_count_t maximum_bound = INT64_C(9007199254740991);

typedef struct {
    FILE *file;
    sf_count_t size;
    sf_count_t bound;
    int failed;
    int bw64;
} File;

static sf_count_t size(void *user) { return ((File *)user)->size; }
static sf_count_t tell(void *user) { return file_tell(((File *)user)->file); }

static sf_count_t seek(sf_count_t offset, int whence, void *user)
{
    File *io = user;
    const sf_count_t position = tell(io);
    const sf_count_t origin = whence == SEEK_SET ? 0
        : whence == SEEK_CUR ? position : whence == SEEK_END ? io->size : -1;
    if (origin < 0 || offset < -origin || offset > io->bound - origin
        || file_seek(io->file, origin + offset, SEEK_SET) != 0) {
        io->failed = 1;
        return -1;
    }
    return origin + offset;
}

static sf_count_t read_bytes(void *bytes, sf_count_t count, void *user)
{
    File *io = user;
    const sf_count_t position = tell(io);
    if (position < 0 || position > io->size || count < 0) {
        io->failed = 1;
        return 0;
    }
    if (count > io->size - position) count = io->size - position;
    if ((uint64_t)count > SIZE_MAX) {
        io->failed = 1;
        return 0;
    }
    const size_t result = fread(bytes, 1, (size_t)count, io->file);
    if (result != (size_t)count) io->failed = 1;
    if (io->bw64 && position < 4) {
        /* BW64 shares RF64's ds64 layout. Keep the original file and metadata untouched. */
        const size_t overlap = (size_t)(4 - position);
        memcpy(bytes, "RF64" + position, result < overlap ? result : overlap);
    }
    return (sf_count_t)result;
}

static sf_count_t write_bytes(const void *bytes, sf_count_t count, void *user)
{
    File *io = user;
    const sf_count_t position = tell(io);
    if (position < 0 || count < 0 || count > io->bound - position || (uint64_t)count > SIZE_MAX) {
        io->failed = 1;
        return 0;
    }
    const size_t result = fwrite(bytes, 1, (size_t)count, io->file);
    if (result != (size_t)count) io->failed = 1;
    if (position + (sf_count_t)result > io->size) io->size = position + (sf_count_t)result;
    return (sf_count_t)result;
}

static SF_VIRTUAL_IO io_methods = {size, seek, read_bytes, write_bytes, tell};

static int open_input(File *input, sf_count_t length, sf_count_t offset)
{
    input->file = fopen("input.pcm", "rb");
    if (!input->file) return 0;
    if (file_seek(input->file, 0, SEEK_END) != 0 || tell(input) != length
        || file_seek(input->file, offset, SEEK_SET) != 0) return 0;
    input->size = length;
    input->bound = length;
    return 1;
}

/* Keep the editor's asymmetric rounding before libsndfile packs the PCM. */
static int quantized_sample(float value, int scale)
{
    const double sample = !isfinite(value) ? 0.0 : value < -1.0 ? -1.0 : value > 1.0 ? 1.0 : value;
    const double scaled = sample * scale;
    const int rounding = (int)floor(scaled + 0.5);
    return rounding < scale ? rounding : scale - 1;
}

static void quantize_pcm(const float *pcm, int *quantized, size_t count, int bit_depth)
{
    const int scale = 1 << (bit_depth - 1);
    const int shift = 1 << (32 - bit_depth);
    for (size_t i = 0; i < count; i++) quantized[i] = quantized_sample(pcm[i], scale) * shift;
}

static int restore_aiff_chunk_length(File *output, sf_count_t pcm_bytes)
{
    if (!(pcm_bytes & 1)) return 1;
    /* libsndfile counts the alignment byte in SSND. Keep the editor's
     * canonical chunk length while retaining the alignment byte itself. */
    const uint32_t length = (uint32_t)pcm_bytes + 8;
    const unsigned char header[4] = {length >> 24, length >> 16, length >> 8, length};
    return seek(42, SEEK_SET, output) == 42 && write_bytes(header, sizeof(header), output) == sizeof(header);
}

static int encode(int profile, int rate, int channels, int bit_depth,
    sf_count_t frame_count, sf_count_t cap)
{
    int result = failed;
    File input = {0};
    File output = {.bound = cap};
    SNDFILE *encoder = NULL;
    float *pcm = NULL;
    int *quantized = NULL;
    if (!open_input(&input, frame_count * channels * (sf_count_t)sizeof(float), 0)) goto cleanup;
    output.file = fopen("output.audio", "wbx");
    if (!output.file) goto cleanup;
    encoder = scsnd_encoder(&io_methods, &output, profile, rate, channels, bit_depth);
    if (!encoder) goto cleanup;
    pcm = malloc(packet_frames * channels * sizeof(float));
    quantized = malloc(packet_frames * channels * sizeof(int));
    if (!pcm || !quantized) goto cleanup;
    for (sf_count_t written = 0; written < frame_count;) {
        const sf_count_t frames = frame_count - written < packet_frames ? frame_count - written : packet_frames;
        const size_t samples = (size_t)frames * channels;
        if (fread(pcm, sizeof(float), samples, input.file) != samples) goto cleanup;
        quantize_pcm(pcm, quantized, samples, bit_depth);
        if (sf_writef_int(encoder, quantized, frames) != frames || output.failed) goto cleanup;
        written += frames;
    }
    result = 0;
cleanup:
    free(quantized);
    free(pcm);
    if (encoder && sf_close(encoder) != 0) result = failed;
    if (result == 0 && profile == 2 && !restore_aiff_chunk_length(&output, frame_count * channels * (bit_depth / 8))) {
        result = failed;
    }
    if (output.file && fclose(output.file) != 0) result = failed;
    if (input.file) fclose(input.file);
    return output.failed || output.size < 1 ? failed : result;
}

static int decode_vox(int rate, sf_count_t bytes, sf_count_t cap)
{
    File input = {0};
    File output = {.bound = cap};
    SNDFILE *decoder = NULL;
    SNDFILE *encoder = NULL;
    int result = failed;
    if (!open_input(&input, bytes, 0)) goto cleanup;
    decoder = scsnd_vox_decoder(&io_methods, &input, rate);
    if (!decoder || input.failed) goto cleanup;
    output.file = fopen("output.audio", "wbx");
    if (!output.file) goto cleanup;
    encoder = scsnd_encoder(&io_methods, &output, 1, rate, 1, 16);
    if (!encoder) goto cleanup;
    short pcm[packet_frames];
    const sf_count_t total = bytes * 2;
    for (sf_count_t written = 0; written < total;) {
        const sf_count_t frames = total - written < packet_frames ? total - written : packet_frames;
        if (sf_readf_short(decoder, pcm, frames) != frames || input.failed
            || sf_writef_short(encoder, pcm, frames) != frames || output.failed) goto cleanup;
        written += frames;
    }
    result = 0;
cleanup:
    if (decoder && sf_close(decoder) != 0) result = failed;
    if (encoder && sf_close(encoder) != 0) result = failed;
    if (output.file && fclose(output.file) != 0) result = failed;
    if (input.file) fclose(input.file);
    return output.failed || output.size < 1 ? failed : result;
}

static void put_u32le(unsigned char *bytes, uint32_t value)
{
    for (int i = 0; i < 4; i++) bytes[i] = (unsigned char)(value >> (i * 8));
}

static int decode_pcm(sf_count_t bytes, sf_count_t cap)
{
    File input = {0};
    File output = {.bound = cap};
    SF_INFO info = {0};
    SNDFILE *decoder = NULL;
    float *pcm = NULL;
    int result = failed;
    if (!open_input(&input, bytes, 0)) goto cleanup;
    unsigned char signature[12];
    if (read_bytes(signature, sizeof(signature), &input) != sizeof(signature)
        || seek(0, SEEK_SET, &input) < 0) goto cleanup;
    input.bw64 = memcmp(signature, "BW64", 4) == 0 && memcmp(signature + 8, "WAVE", 4) == 0;
    decoder = sf_open_virtual(&io_methods, SFM_READ, &info, &input);
    output.file = fopen("output.audio", "wbx");
    if (!output.file) goto cleanup;
    if (!decoder || input.failed || !scsnd_is_linear_pcm(info.format)
        || info.samplerate < 1 || info.channels < 1 || info.channels > import_max_channels
        || info.frames < 1 || info.frames > (cap - pcm_header_bytes) / (info.channels * 4)) {
        /* A declined source continues through the editor's existing import routes. */
        const unsigned char declined = 0;
        if (write_bytes(&declined, 1, &output) == 1) result = 0;
        goto cleanup;
    }
    unsigned char header[pcm_header_bytes] = {'S', 'C', 'P', 'M'};
    put_u32le(header + 4, (uint32_t)info.samplerate);
    put_u32le(header + 8, (uint32_t)info.channels);
    put_u32le(header + 12, (uint32_t)info.frames);
    put_u32le(header + 16, (uint32_t)((uint64_t)info.frames >> 32));
    if (write_bytes(header, sizeof(header), &output) != sizeof(header)) goto cleanup;
    pcm = malloc(packet_frames * info.channels * sizeof(float));
    if (!pcm) goto cleanup;
    for (sf_count_t decoded = 0; decoded < info.frames;) {
        const sf_count_t frames = info.frames - decoded < packet_frames ? info.frames - decoded : packet_frames;
        const size_t count = (size_t)frames * info.channels;
        if (sf_readf_float(decoder, pcm, frames) != frames || input.failed) goto cleanup;
        for (size_t i = 0; i < count; i++) {
            if (!isfinite(pcm[i])) pcm[i] = 0;
        }
        /* All maintained desktop targets are little-endian IEEE 754. */
        if (write_bytes(pcm, count * sizeof(float), &output) != (sf_count_t)(count * sizeof(float))) goto cleanup;
        decoded += frames;
    }
    result = 0;
cleanup:
    if (decoder && sf_close(decoder) != 0) result = failed;
    if (output.file && fclose(output.file) != 0) result = failed;
    free(pcm);
    if (input.file) fclose(input.file);
    return output.failed ? failed : result;
}

static sf_count_t integer(const char *text, sf_count_t maximum)
{
    char *end = NULL;
    if (*text < '0' || *text > '9') return -1;
    errno = 0;
    const intmax_t value = strtoimax(text, &end, 10);
    if (errno || *end != '\0' || value < 0 || value > maximum) return -1;
    return (sf_count_t)value;
}

int main(int argc, char **argv)
{
    if (argc == 2 && strcmp(argv[1], "version") == 0) {
        printf("soundscaper-sndfile-tool 3 %s\n", sf_version_string());
        return 0;
    }
    if (argc == 5 && strcmp(argv[1], "vox") == 0) {
        const int rate = (int)integer(argv[2], 192000);
        const sf_count_t bytes = integer(argv[3], 256 * 1024 * 1024);
        const sf_count_t cap = integer(argv[4], maximum_bound);
        if (rate < 1000 || bytes < 1 || cap < 44 || bytes > (cap - 44) / 4) return failed;
        return decode_vox(rate, bytes, cap);
    }
    if (argc == 4 && strcmp(argv[1], "decode") == 0) {
        const sf_count_t bytes = integer(argv[2], maximum_pcm_bytes);
        const sf_count_t cap = integer(argv[3], maximum_pcm_bytes + pcm_header_bytes);
        if (bytes < 12 || cap < pcm_header_bytes + 4 || cap > bytes * 4 + pcm_header_bytes) return failed;
        return decode_pcm(bytes, cap);
    }
    if (argc == 8 && strcmp(argv[1], "encode") == 0) {
        const int profile = (int)integer(argv[2], 2);
        const int rate = (int)integer(argv[3], 192000);
        const int channels = (int)integer(argv[4], max_channels);
        const int bit_depth = (int)integer(argv[5], 24);
        const sf_count_t frames = integer(argv[6], (sf_count_t)rate * 3600);
        const sf_count_t cap = integer(argv[7], maximum_bound);
        if (profile < 1 || rate < 8000 || channels < 1 || (bit_depth != 16 && bit_depth != 24)
            || frames < 1 || cap < 1) return failed;
        return encode(profile, rate, channels, bit_depth, frames, cap);
    }
    return scsnd_sd2_command(argc, argv);
}
