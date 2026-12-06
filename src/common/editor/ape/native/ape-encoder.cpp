/* SPDX-License-Identifier: AGPL-3.0-only */

#include "All.h"
#include "APECompressCreate.h"
#include "IAPEIO.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <memory>

namespace {
using namespace APE;

constexpr int packet_frames = 16384;
constexpr int ape_frame_samples = 73728;
constexpr int sample_bytes = 3;
constexpr int max_file_bytes = 1000000000;
constexpr int max_prefix_bytes = 65536;
constexpr int max_packet_bytes = 3 * 1024 * 1024;

// MACLib appends encoded frames, then reads and rewrites its descriptor and seek table.
class Output final : public IAPEIO {
public:
    int Open(const str_utfn *, bool) override { return APE_ERROR_IO_READ; }
    int Close() override { return APE_ERROR_SUCCESS; }
    int Create(const str_utfn *) override { return APE_ERROR_IO_WRITE; }
    int Delete() override { return APE_ERROR_IO_WRITE; }
    int SetEOF() override { return APE_ERROR_IO_WRITE; }
    unsigned char *GetBuffer(int *) override { return nullptr; }
    int64 GetPosition() override { return position; }
    int64 GetSize() override { return length; }

    int Read(void *data, int64 count, int64 *read) override {
        if (count < 0 || count > std::min(length, prefix_length) - position) return APE_ERROR_IO_READ;
        std::memcpy(data, prefix.data() + position, count);
        position += count;
        if (read) *read = count;
        return APE_ERROR_SUCCESS;
    }

    int Write(const void *data, int64 count, int64 *written) override {
        if (count < 0 || count > max_file_bytes - position) return APE_ERROR_IO_WRITE;
        if (position < prefix_length) {
            if (count > prefix_length - position) return APE_ERROR_IO_WRITE;
            std::memcpy(prefix.data() + position, data, count);
        } else {
            if (position != length || count > max_packet_bytes - pending_length) return APE_ERROR_IO_WRITE;
            std::memcpy(pending.data() + pending_length, data, count);
            pending_length += count;
        }
        position += count;
        length = std::max(length, position);
        if (written) *written = count;
        return APE_ERROR_SUCCESS;
    }

    int Seek(int64 offset, SeekMethod method) override {
        if (offset != 0 || method != SeekFileBegin) return APE_ERROR_IO_READ;
        position = 0;
        return APE_ERROR_SUCCESS;
    }

    int64 position = 0, length = 0, prefix_length = 0;
    int pending_length = 0;
    std::array<unsigned char, max_prefix_bytes> prefix{};
    std::array<unsigned char, max_packet_bytes> pending{};
};

Output output;
std::unique_ptr<CAPECompressCreate> encoder;
std::array<float, packet_frames * 2> input{};
std::array<unsigned char, ape_frame_samples * 2 * sample_bytes> pcm{};
int channels = 0, buffered = 0, remaining = 0;
bool finished = false;

int flush() {
    if (encoder->EncodeFrame(pcm.data(), buffered * channels * sample_bytes) != APE_ERROR_SUCCESS) return 0;
    buffered = 0;
    return 1;
}
} // namespace

extern "C" {

int scape_ape_open(int frames, int rate, int channel_count) {
    if (encoder || frames < 1 || rate < 8000 || rate > 192000 || frames > rate * 3600
        || channel_count < 1 || channel_count > 2) return 0;
    channels = channel_count;
    buffered = 0;
    remaining = frames;
    finished = false;
    output.position = output.length = 0;
    output.pending_length = 0;
    output.prefix_length = sizeof(APE_DESCRIPTOR) + sizeof(APE_HEADER) + 4 * ((frames - 1) / ape_frame_samples + 1);
    if (output.prefix_length > max_prefix_bytes) return 0;
    WAVEFORMATEX format{};
    format.wFormatTag = WAVE_FORMAT_PCM;
    format.nSamplesPerSec = rate;
    format.nChannels = channels;
    format.wBitsPerSample = 24;
    format.nBlockAlign = channels * sample_bytes;
    format.nAvgBytesPerSec = rate * format.nBlockAlign;
    encoder.reset(new CAPECompressCreate());
    if (encoder->Start(&output, 1, &format, static_cast<int64>(frames) * format.nBlockAlign,
        APE_COMPRESSION_LEVEL_NORMAL) != APE_ERROR_SUCCESS || output.length != output.prefix_length) {
        encoder.reset();
        return 0;
    }
    std::memcpy(output.pending.data(), output.prefix.data(), output.prefix_length);
    output.pending_length = output.prefix_length;
    return 1;
}

float *scape_ape_input() { return input.data(); }
const unsigned char *scape_ape_output() { return output.pending.data(); }
const unsigned char *scape_ape_prefix() { return output.prefix.data(); }
int scape_ape_take() { const int bytes = output.pending_length; output.pending_length = 0; return bytes; }

int scape_ape_write(int frames) {
    if (!encoder || finished || frames < 1 || frames > packet_frames || frames > remaining) return 0;
    for (int frame = 0; frame < frames; ++frame) {
        for (int channel = 0; channel < channels; ++channel) {
            const float sample = input[frame * channels + channel];
            if (!std::isfinite(sample)) return 0;
            const double rounded = std::round(static_cast<double>(sample) * 8388608.0);
            const auto value = static_cast<uint32>(static_cast<int>(std::clamp(rounded, -8388608.0, 8388607.0)));
            auto *target = pcm.data() + (buffered * channels + channel) * sample_bytes;
            target[0] = value;
            target[1] = value >> 8;
            target[2] = value >> 16;
        }
        if (++buffered == ape_frame_samples && !flush()) return 0;
    }
    remaining -= frames;
    return 1;
}

int scape_ape_finish() {
    if (!encoder || finished || remaining != 0 || (buffered && !flush())) return 0;
    if (encoder->Finish(nullptr, 0, 0) != APE_ERROR_SUCCESS || output.position != output.prefix_length) return 0;
    finished = true;
    return output.prefix_length;
}

void scape_ape_close() { encoder.reset(); }

}
