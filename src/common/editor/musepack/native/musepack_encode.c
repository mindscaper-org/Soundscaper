/* SPDX-License-Identifier: LGPL-2.1-or-later */
#define _GNU_SOURCE
/* Reuse mpcenc's frame analysis, allocation and quantization. The CLI
 * entry point and its file/console code are discarded by the WASM link. */
#define main musepack_unused_cli
#include "mpcenc.c"
#undef main
#include <emscripten/emscripten.h>

#define INPUT_FRAMES 16384
#define OUTPUT_BYTES (256 * 1024)

static mpc_encoder_t encoder;
static PsyModel model;
static PCMDataTyp pcm;
static SubbandFloatTyp subbands[32];
static float input[INPUT_FRAMES * 2];
static unsigned char output[OUTPUT_BYTES];
static size_t output_size;
static unsigned channels, expected_frames, received_frames, coded_frames, pending_frames;
static int output_error;

static ssize_t write_packet(void *cookie, const char *bytes, size_t length) {
    (void) cookie;
    if (length > sizeof output - output_size) {
        output_error = 1;
        /* The upstream FILE writer retries partial writes. */
        return (ssize_t) length;
    }
    memcpy(output + output_size, bytes, length);
    output_size += length;
    return (ssize_t) length;
}

static int track_position(void *cookie, off_t *offset, int whence) {
    (void) cookie;
    if (whence != SEEK_CUR || *offset != 0) return -1;
    *offset = (off_t) (encoder.outputBits / 8);
    return 0;
}

static void set_sample(unsigned index, float left, float right) {
    pcm.L[index] = left;
    pcm.R[index] = right;
    pcm.M[index] = (left + right) * 0.5f;
    pcm.S[index] = (left - right) * 0.5f;
}

static void encode_frame(void) {
    int transient_left[PART_SHORT], transient_right[PART_SHORT], transient[32];
    int band = model.Max_Band;
    if (!coded_frames) {
        for (unsigned i = 0; i < CENTER; i++) set_sample(i, pcm.L[CENTER], pcm.R[CENTER]);
        Analyse_Init(pcm.L[CENTER], pcm.R[CENTER], subbands, band);
    }
    memset(encoder.Res_L, 0, sizeof encoder.Res_L);
    memset(encoder.Res_R, 0, sizeof encoder.Res_R);
    Analyse_Filter(&pcm, subbands, band);
    SMRTyp smr = Psychoakustisches_Modell(&model, 31, &pcm, transient_left, transient_right);
    if (model.minSMR > 0) RaiseSMR(&model, band, &smr);
    if (model.MS_Channelmode > 0) MS_LR_Entscheidung(band, encoder.MS_Flag, &smr, subbands);
    SCF_Extraktion(&model, &encoder, band, subbands);
    TransientenCalc(transient, transient_left, transient_right);
    if (model.NS_Order > 0) NS_Analyse(&model, band, encoder.MS_Flag, smr, transient);
    Allocate(band, encoder.Res_L, subbands[0].L, encoder.SCF_Index_L[0],
             model.SNR_comp_L, smr.L, Power_L, transient, model.PNS);
    Allocate(band, encoder.Res_R, subbands[0].R, encoder.SCF_Index_R[0],
             model.SNR_comp_R, smr.R, Power_R, transient, model.PNS);
    Quantisierung(&model, band, encoder.Res_L, encoder.Res_R, subbands, encoder.Q);
    writeBitstream_SV8(&encoder, band);
    memmove(pcm.L, pcm.L + BLOCK, CENTER * sizeof(float));
    memmove(pcm.R, pcm.R + BLOCK, CENTER * sizeof(float));
    memmove(pcm.M, pcm.M + BLOCK, CENTER * sizeof(float));
    memmove(pcm.S, pcm.S + BLOCK, CENTER * sizeof(float));
    coded_frames += BLOCK;
    pending_frames = 0;
}

static float scale(float sample) {
    return fmaxf(-1.0f, fminf(32767.0f / 32768.0f, sample)) * 32768.0f;
}

EMSCRIPTEN_KEEPALIVE void mpc_encode_close(void) {
    if (encoder.outputFile) fclose(encoder.outputFile);
    mpc_encoder_exit(&encoder);
    memset(&encoder, 0, sizeof encoder);
}

EMSCRIPTEN_KEEPALIVE int mpc_encode_open(unsigned rate, unsigned count, unsigned frames) {
    if (encoder.outputFile || (count != 1 && count != 2) || !frames || frames > rate * 3600u
        || (rate != 32000 && rate != 37800 && rate != 44100 && rate != 48000)) return -1;
    channels = count;
    expected_frames = frames;
    received_frames = coded_frames = pending_frames = output_size = output_error = 0;
    memset(&model, 0, sizeof model);
    model.SCF_Index_L = (int *) encoder.SCF_Index_L;
    model.SCF_Index_R = (int *) encoder.SCF_Index_R;
    Init_Psychoakustik(&model);
    Init_FPU();
    model.SampleFreq = rate;
    SetQualityParams(&model, 5.0);
    Init_Psychoakustiktabellen(&model);
    /* Four codec frames per AP packet keep memory and each emitted block bounded. */
    mpc_encoder_init(&encoder, frames, 2, 5);
    cookie_io_functions_t callbacks = { .write = write_packet, .seek = track_position };
    encoder.outputFile = fopencookie(NULL, "w", callbacks);
    if (!encoder.buffer || !encoder.seek_table || !encoder.outputFile) {
        mpc_encode_close();
        return -1;
    }
    setvbuf(encoder.outputFile, NULL, _IONBF, 0);
    encoder.MS_Channelmode = model.MS_Channelmode;
    writeMagic(&encoder);
    writeStreamInfo(&encoder, model.Max_Band, model.MS_Channelmode > 0, frames, 0, rate, count);
    writeBlock(&encoder, "SH", MPC_TRUE, 0);
    writeGainInfo(&encoder, 0, 0, 0, 0);
    writeBlock(&encoder, "RG", MPC_FALSE, 0);
    writeEncoderInfo(&encoder, model.FullQual, model.PNS > 0, MPCENC_MAJOR, MPCENC_MINOR, MPCENC_BUILD);
    writeBlock(&encoder, "EI", MPC_FALSE, 0);
    return output_error ? -1 : (int) output_size;
}

EMSCRIPTEN_KEEPALIVE int mpc_encode_write(unsigned frames) {
    if (!encoder.outputFile || !frames || frames > INPUT_FRAMES || frames > expected_frames - received_frames) return -1;
    output_size = 0;
    for (unsigned i = 0; i < frames; i++) {
        float left = scale(input[i * channels]);
        float right = channels == 1 ? left : scale(input[i * channels + 1]);
        set_sample(CENTER + pending_frames, left + MPPENC_DENORMAL_FIX_LEFT, right + MPPENC_DENORMAL_FIX_RIGHT);
        if (++pending_frames == BLOCK) encode_frame();
    }
    received_frames += frames;
    return output_error ? -1 : (int) output_size;
}

EMSCRIPTEN_KEEPALIVE int mpc_encode_finish(void) {
    if (!encoder.outputFile || received_frames != expected_frames) return -1;
    output_size = 0;
    while (coded_frames < expected_frames + DECODER_DELAY) {
        const unsigned last = CENTER + pending_frames - 1;
        for (unsigned i = pending_frames; i < BLOCK; i++) set_sample(CENTER + i, pcm.L[last], pcm.R[last]);
        encode_frame();
    }
    if (encoder.framesInBlock) writeBlock(&encoder, "AP", MPC_FALSE, 0);
    writeBlock(&encoder, "SE", MPC_FALSE, 0);
    return output_error ? -1 : (int) output_size;
}

EMSCRIPTEN_KEEPALIVE float *mpc_encode_input(void) { return input; }
EMSCRIPTEN_KEEPALIVE unsigned char *mpc_encode_output(void) { return output; }
