/* SPDX-License-Identifier: AGPL-3.0-only */

// The read-only bridge uses raw PCM and the qualified slice table from the pinned decoder.
#include "velociloops.cpp"

extern "C" {
VLFileImpl* rex_open(const char* data, size_t size)
{
    auto file = std::make_unique<VLFileImpl>();
    if (!file->loadFromBuffer(data, size))
        return nullptr;
    return file.release();
}

void rex_close(VLFileImpl* loop) { delete loop; }
const int32_t* rex_pcm(const VLFileImpl* loop) { return loop->pcm.data(); }

void rex_info(const VLFileImpl* loop, int32_t* out)
{
    out[0] = loop->info.channels;
    out[1] = loop->info.sample_rate;
    out[2] = loop->info.bit_depth;
    out[3] = loop->totalFrames;
    out[4] = loop->loopStart;
    out[5] = loop->loopEnd;
    out[6] = loop->info.tempo;
    out[7] = loop->info.ppq_length;
    out[8] = loop->info.slice_count;
}

void rex_slice(const VLFileImpl* loop, int32_t index, int32_t* out)
{
    const auto& slice = loop->slices[index];
    out[0] = slice.sample_start;
    out[1] = slice.sample_length;
    out[2] = slice.ppq_pos;
    out[3] = slice.synthetic_leading;
}
}
