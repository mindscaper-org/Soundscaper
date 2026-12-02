/* SPDX-License-Identifier: AGPL-3.0-only */
#include <stdint.h>
#include <string.h>
#include "interf_enc.h"
#include "interf_dec.h"
#include "dec_if.h"
#include "enc_if.h"

static void *state;
static int wideband;
static int encoding;
static int16_t pcm[320];
/* Decoders may inspect padding within the fixed-size input area. */
static uint8_t packet[64];

int scamr_pcm(void) { return (int)(uintptr_t)pcm; }
int scamr_packet(void) { return (int)(uintptr_t)packet; }

void scamr_close(void)
{
	if (!state) return;
	if (wideband) {
		if (encoding) E_IF_exit(state);
		else D_IF_exit(state);
	} else {
		if (encoding) Encoder_Interface_exit(state);
		else Decoder_Interface_exit(state);
	}
	state = 0;
}

int scamr_open(int wb, int encode)
{
	scamr_close();
	wideband = wb;
	encoding = encode;
	if (wb) state = encode ? E_IF_init() : D_IF_init();
	else state = encode ? Encoder_Interface_init(0) : Decoder_Interface_init();
	return state != 0;
}

int scamr_encode(int mode)
{
	if (!state || !encoding || mode < 0 || mode > (wideband ? 8 : 7)) return 0;
	return wideband ? E_IF_encode(state, mode, pcm, packet, 0)
		: Encoder_Interface_Encode(state, (enum Mode)mode, pcm, packet, 1);
}

int scamr_decode(int size)
{
	if (!state || encoding || size < 1 || size > 61) return 0;
	memset(packet + size, 0, sizeof(packet) - (size_t)size);
	int bad = !(packet[0] & 4);
	if (wideband) D_IF_decode(state, packet, pcm, bad);
	else Decoder_Interface_Decode(state, packet, pcm, bad);
	return wideband ? 320 : 160;
}
