/* SPDX-License-Identifier: AGPL-3.0-only */
#include <emscripten/emscripten.h>
#include <mpc/mpcdec.h>

__attribute__((import_module("env"), import_name("scape_musepack_read")))
extern int scape_musepack_read(int offset, void *target, int bytes);

#define PCM_FRAMES 16384
static mpc_demux *demux;
static mpc_streaminfo info;
static int size, offset, failed;
static unsigned decoded, expected;
static float samples[MPC_DECODER_BUFFER_LENGTH];
static float packet[PCM_FRAMES * 2];

static mpc_int32_t read_range(mpc_reader *reader, void *target, mpc_int32_t bytes) {
    (void) reader;
    if (bytes < 0 || bytes > 65536) {
        failed = 1;
        return 0;
    }
    if (bytes > size - offset) bytes = size - offset;
    if (bytes == 0) return 0;
    if (scape_musepack_read(offset, target, bytes) != bytes) {
        failed = 1;
        return 0;
    }
    offset += bytes;
    return bytes;
}

static mpc_bool_t seek_range(mpc_reader *reader, mpc_int32_t position) {
    (void) reader;
    if (position < 0 || position > size) return MPC_FALSE;
    offset = position;
    return MPC_TRUE;
}

static mpc_int32_t tell(mpc_reader *reader) { (void) reader; return offset; }
static mpc_int32_t get_size(mpc_reader *reader) { (void) reader; return size; }
static mpc_bool_t can_seek(mpc_reader *reader) { (void) reader; return MPC_TRUE; }
static mpc_reader source = { read_range, seek_range, tell, get_size, can_seek, 0 };

EMSCRIPTEN_KEEPALIVE void mpc_decode_close(void) {
    if (demux) mpc_demux_exit(demux);
    demux = 0;
}

EMSCRIPTEN_KEEPALIVE int mpc_decode_open(int bytes) {
    if (demux || bytes < 4 || bytes > 1000000000) return 0;
    size = bytes;
    offset = failed = decoded = 0;
    demux = mpc_demux_init(&source);
    if (!demux || failed) return 0;
    mpc_demux_get_info(demux, &info);
    expected = (unsigned) (info.samples - info.beg_silence);
    return 1;
}

EMSCRIPTEN_KEEPALIVE int mpc_decode_read(void) {
    if (!demux || failed) return -1;
    unsigned frames = 0;
    while (frames + MPC_FRAME_LENGTH <= PCM_FRAMES && decoded < expected) {
        mpc_frame_info frame = { .buffer = samples };
        if (mpc_demux_decode(demux, &frame) != MPC_STATUS_OK || frame.bits < 0 || failed
            || frame.samples > MPC_FRAME_LENGTH || frame.samples > expected - decoded) return -1;
        for (unsigned i = 0; i < frame.samples * info.channels; i++) packet[frames * info.channels + i] = samples[i];
        decoded += frame.samples;
        frames += frame.samples;
    }
    return (int) frames;
}

EMSCRIPTEN_KEEPALIVE unsigned mpc_decode_rate(void) { return info.sample_freq; }
EMSCRIPTEN_KEEPALIVE unsigned mpc_decode_channels(void) { return info.channels; }
EMSCRIPTEN_KEEPALIVE unsigned mpc_decode_frames(void) { return expected; }
EMSCRIPTEN_KEEPALIVE const float *mpc_decode_output(void) { return packet; }
