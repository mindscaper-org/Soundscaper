/* SPDX-License-Identifier: AGPL-3.0-only */

#include "legacy_audio.h"

#include <math.h>

typedef struct {
	enum AVCodecID codec;
	enum AVSampleFormat sample_format;
} OutputFormat;

/* Ordered with legacy-audio-profile.ts. */
static const OutputFormat formats[] = {
	{ AV_CODEC_ID_EAC3, AV_SAMPLE_FMT_FLTP },
	{ AV_CODEC_ID_MLP, AV_SAMPLE_FMT_S32P },
	{ AV_CODEC_ID_TRUEHD, AV_SAMPLE_FMT_S32P },
	{ AV_CODEC_ID_DTS, AV_SAMPLE_FMT_S32 },
	{ AV_CODEC_ID_APTX, AV_SAMPLE_FMT_S32P },
	{ AV_CODEC_ID_APTX_HD, AV_SAMPLE_FMT_S32P },
	{ AV_CODEC_ID_ADPCM_G722, AV_SAMPLE_FMT_S16 },
	{ AV_CODEC_ID_G723_1, AV_SAMPLE_FMT_S16 },
	{ AV_CODEC_ID_ADPCM_G726, AV_SAMPLE_FMT_S16 },
	{ AV_CODEC_ID_ADPCM_G726LE, AV_SAMPLE_FMT_S16 },
	{ AV_CODEC_ID_MP2, AV_SAMPLE_FMT_S16 },
	{ AV_CODEC_ID_AC3, AV_SAMPLE_FMT_FLTP },
	{ AV_CODEC_ID_AAC, AV_SAMPLE_FMT_FLTP },
};

static AVCodecContext *encoder;
static AVFrame *frame;
static AVPacket *packet;
static int buffered, output_size, finished;
static int64_t next_pts;
static float samples[SCALA_BLOCK_FRAMES * SCALA_CHANNELS];
static unsigned char output[SCALA_PACKET_BYTES];

uintptr_t scala_input_samples(void) { return (uintptr_t)samples; }
uintptr_t scala_output(void) { return (uintptr_t)output; }

void scala_encode_close(void) {
	avcodec_free_context(&encoder);
	av_frame_free(&frame);
	av_packet_free(&packet);
	buffered = output_size = finished = 0;
	next_pts = 0;
}

int scala_encode_open(int id, int rate, int channels, int bits_per_second) {
	if (encoder || id < 1 || id > (int)FF_ARRAY_ELEMS(formats) || rate < 8000 || rate > 96000
		|| channels < 1 || channels > 6 || bits_per_second < 0 || bits_per_second > 768000) return 0;
	const OutputFormat *format = &formats[id - 1];
	av_log_set_level(AV_LOG_QUIET);
	av_max_alloc(16 * SCALA_PACKET_BYTES);
	const AVCodec *codec = avcodec_find_encoder(format->codec);
	if (!codec) return 0;
	encoder = avcodec_alloc_context3(codec);
	frame = av_frame_alloc();
	packet = av_packet_alloc();
	if (!encoder || !frame || !packet) goto fail;
	encoder->sample_rate = rate;
	encoder->time_base = (AVRational){ 1, rate };
	encoder->sample_fmt = format->sample_format;
	encoder->bit_rate = bits_per_second;
	encoder->thread_count = 1;
	encoder->strict_std_compliance = FF_COMPLIANCE_EXPERIMENTAL;
	if (format->codec == AV_CODEC_ID_AAC) encoder->profile = AV_PROFILE_AAC_LOW;
	if (format->codec == AV_CODEC_ID_MLP || format->codec == AV_CODEC_ID_TRUEHD) encoder->bits_per_raw_sample = 24;
	if (channels == 6) {
		const AVChannelLayout surround = AV_CHANNEL_LAYOUT_5POINT1;
		if (av_channel_layout_copy(&encoder->ch_layout, &surround) < 0) goto fail;
	} else av_channel_layout_default(&encoder->ch_layout, channels);
	if (avcodec_open2(encoder, codec, NULL) < 0 || encoder->frame_size < 1 || encoder->frame_size > SCALA_BLOCK_FRAMES) goto fail;
	frame->format = encoder->sample_fmt;
	frame->sample_rate = rate;
	frame->nb_samples = encoder->frame_size;
	if (av_channel_layout_copy(&frame->ch_layout, &encoder->ch_layout) < 0 || av_frame_get_buffer(frame, 0) < 0) goto fail;
	return 1;
fail:
	scala_encode_close();
	return 0;
}

static int append_packet(void) {
	if (packet->size < 1 || packet->size > SCALA_PACKET_BYTES - output_size) return -1;
	if (encoder->codec_id == AV_CODEC_ID_AAC) {
		const int length = packet->size + 7;
		const int channels = encoder->ch_layout.nb_channels;
		const int rate_index = encoder->sample_rate == 48000 ? 3 : encoder->sample_rate == 44100 ? 4 : 5;
		if (length > 8191 || length > SCALA_PACKET_BYTES - output_size) return -1;
		uint8_t *header = output + output_size;
		header[0] = 0xff;
		header[1] = 0xf1;
		header[2] = 0x40 | (rate_index << 2) | (channels >> 2);
		header[3] = (channels << 6) | (length >> 11);
		header[4] = length >> 3;
		header[5] = (length << 5) | 0x1f;
		header[6] = 0xfc;
		output_size += 7;
	}
	memcpy(output + output_size, packet->data, packet->size);
	output_size += packet->size;
	return 0;
}

static int drain(int end) {
	for (;;) {
		const int result = avcodec_receive_packet(encoder, packet);
		if (result == AVERROR(EAGAIN) && !end) return 0;
		if (result == AVERROR_EOF && end) return 0;
		if (result < 0) return -1;
		const int written = append_packet();
		av_packet_unref(packet);
		if (written < 0) return -1;
	}
}

static void write_sample(int index, int channel, float sample) {
	const int planar = av_sample_fmt_is_planar(frame->format);
	uint8_t *data = frame->extended_data[planar ? channel : 0];
	const int sample_index = planar ? index : index * frame->ch_layout.nb_channels + channel;
	const float clipped = FFMIN(1.0f, FFMAX(-1.0f, sample));
	switch (av_get_packed_sample_fmt(frame->format)) {
	case AV_SAMPLE_FMT_FLT: ((float *)data)[sample_index] = clipped; break;
	case AV_SAMPLE_FMT_S16: ((int16_t *)data)[sample_index] = (int16_t)(clipped * (clipped < 0 ? 32768.0f : 32767.0f)); break;
	case AV_SAMPLE_FMT_S32: {
		/* Preserve signed 24-bit precision, including the negative full-scale sample. */
		const int32_t value = (int32_t)round((double)clipped * (clipped < 0 ? 8388608.0 : 8388607.0));
		((int32_t *)data)[sample_index] = value * 256;
		break;
	}
	default: break;
	}
}

static int send_frame(void) {
	frame->pts = next_pts;
	next_pts += frame->nb_samples;
	buffered = 0;
	return (avcodec_send_frame(encoder, frame) < 0 || drain(0) < 0) ? -1 : 0;
}

int scala_encode_write(int frames) {
	if (!encoder || finished || frames < 1 || frames > SCALA_BLOCK_FRAMES) return -1;
	const int channels = encoder->ch_layout.nb_channels;
	output_size = 0;
	for (int index = 0; index < frames; ++index) {
		if (!buffered && av_frame_make_writable(frame) < 0) return -1;
		for (int channel = 0; channel < channels; ++channel) {
			write_sample(buffered, channel, samples[index * channels + channel]);
		}
		if (++buffered == encoder->frame_size && send_frame() < 0) return -1;
	}
	return output_size;
}

int scala_encode_finish(void) {
	if (!encoder || finished) return -1;
	output_size = 0;
	if (encoder->codec_id == AV_CODEC_ID_AC3 || encoder->codec_id == AV_CODEC_ID_EAC3) {
		int remaining = encoder->initial_padding;
		while (remaining > 0) {
			const int padding = FFMIN(remaining, encoder->frame_size - buffered);
			if ((!buffered && av_frame_make_writable(frame) < 0)
				|| av_samples_set_silence(frame->extended_data, buffered, padding,
					encoder->ch_layout.nb_channels, frame->format) < 0) return -1;
			buffered += padding;
			remaining -= padding;
			if (buffered == encoder->frame_size && send_frame() < 0) return -1;
		}
	}
	if (buffered) {
		if (encoder->codec->capabilities & AV_CODEC_CAP_SMALL_LAST_FRAME) frame->nb_samples = buffered;
		else if (av_samples_set_silence(frame->extended_data, buffered, encoder->frame_size - buffered,
			encoder->ch_layout.nb_channels, frame->format) < 0) return -1;
		if (send_frame() < 0) return -1;
	}
	finished = 1;
	if (avcodec_send_frame(encoder, NULL) < 0 || drain(1) < 0) return -1;
	return output_size;
}
