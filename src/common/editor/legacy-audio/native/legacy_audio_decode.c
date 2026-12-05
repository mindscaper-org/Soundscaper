/* SPDX-License-Identifier: AGPL-3.0-only */

#include "legacy_audio.h"

#include <stdio.h>
#include <string.h>
#include <libavformat/avformat.h>
#include <libavutil/opt.h>

__attribute__((import_module("env"), import_name("scala_input")))
extern int read_input(int offset, unsigned char *output, int length);

/* APE's largest frames can contain over a million 24-bit stereo samples. */
#define SCALA_APE_PACKET_BYTES (8 * SCALA_PACKET_BYTES)

typedef struct {
	const char *demuxer;
	enum AVCodecID codecs[7];
} InputFormat;

/* Ordered with legacy-audio-profile.ts. Each demuxer has an explicit codec allowlist. */
static const InputFormat formats[] = {
	{ "aac", { AV_CODEC_ID_AAC } },
	{ "amr", { AV_CODEC_ID_AMR_NB, AV_CODEC_ID_AMR_WB } },
	{ "ac3", { AV_CODEC_ID_AC3 } },
	{ "eac3", { AV_CODEC_ID_EAC3 } },
	{ "dts", { AV_CODEC_ID_DTS } },
	{ "mlp", { AV_CODEC_ID_MLP } },
	{ "truehd", { AV_CODEC_ID_TRUEHD } },
	{ "mp3", { AV_CODEC_ID_MP1, AV_CODEC_ID_MP2, AV_CODEC_ID_MP3 } },
	{ "aea", { AV_CODEC_ID_ATRAC1 } },
	{ "wav", { AV_CODEC_ID_ATRAC3, AV_CODEC_ID_ATRAC3P } },
	{ "oma", { AV_CODEC_ID_ATRAC3, AV_CODEC_ID_ATRAC3P } },
	{ "aptx", { AV_CODEC_ID_APTX } },
	{ "aptx_hd", { AV_CODEC_ID_APTX_HD } },
	{ "g722", { AV_CODEC_ID_ADPCM_G722 } },
	{ "g723_1", { AV_CODEC_ID_G723_1 } },
	{ "g726", { AV_CODEC_ID_ADPCM_G726 } },
	{ "g726le", { AV_CODEC_ID_ADPCM_G726LE } },
	{ "g729", { AV_CODEC_ID_G729 } },
	{ "asf", { AV_CODEC_ID_WMAPRO } },
	{ "wav", { AV_CODEC_ID_PCM_ALAW, AV_CODEC_ID_PCM_MULAW, AV_CODEC_ID_ADPCM_G722, AV_CODEC_ID_G723_1,
		AV_CODEC_ID_ADPCM_G726, AV_CODEC_ID_ADPCM_G726LE, AV_CODEC_ID_G729 } },
	{ "ape", { AV_CODEC_ID_APE } },
};

static AVFormatContext *input;
static AVIOContext *io;
static AVCodecContext *decoder;
static AVPacket *packet;
static AVFrame *frame;
static AVChannelLayout layout;
static int size, offset, draining, stream_index, rate, channels, raw_g726;
static int64_t ape_frames_remaining;
static float samples[SCALA_PACKET_BYTES / sizeof(float)];

static int read_bytes(void *opaque, uint8_t *bytes, int length) {
	(void)opaque;
	if (offset >= size) return AVERROR_EOF;
	length = FFMIN3(length, size - offset, SCALA_PACKET_BYTES);
	if (length < 1 || read_input(offset, bytes, length) != length) return AVERROR(EIO);
	offset += length;
	return length;
}

static int64_t seek_input(void *opaque, int64_t value, int mode) {
	(void)opaque;
	if (mode == AVSEEK_SIZE) return size;
	mode &= ~AVSEEK_FORCE;
	if (value < -size || value > size) return AVERROR(EINVAL);
	if (mode == SEEK_CUR) value += offset;
	else if (mode == SEEK_END) value += size;
	else if (mode != SEEK_SET) return AVERROR(EINVAL);
	if (value < 0 || value > size) return AVERROR(EINVAL);
	offset = (int)value;
	return value;
}

static int allowed(const InputFormat *format, enum AVCodecID id) {
	if (id == AV_CODEC_ID_NONE) return 0;
	for (size_t i = 0; i < FF_ARRAY_ELEMS(format->codecs); ++i) {
		if (format->codecs[i] == id) return 1;
	}
	return 0;
}

void scala_decode_close(void) {
	avformat_close_input(&input);
	if (io) av_freep(&io->buffer);
	avio_context_free(&io);
	avcodec_free_context(&decoder);
	av_packet_free(&packet);
	av_frame_free(&frame);
	av_channel_layout_uninit(&layout);
	size = offset = draining = rate = channels = raw_g726 = 0;
	ape_frames_remaining = 0;
}

static int receive(void) {
	for (;;) {
		const int result = avcodec_receive_frame(decoder, frame);
		if (result != AVERROR(EAGAIN)) return result;
		if (draining) return AVERROR_INVALIDDATA;
		int next = av_read_frame(input, packet);
		if (next == AVERROR_EOF) {
			draining = 1;
			next = avcodec_send_packet(decoder, NULL);
		} else if (next == 0) {
			if (packet->stream_index != stream_index) {
				av_packet_unref(packet);
				continue;
			}
			const int bad_aac = decoder->codec_id == AV_CODEC_ID_AAC &&
				(packet->size < 7 || packet->data[0] != 0xff || (packet->data[1] & 0xf6) != 0xf0
				 || packet->data[2] >> 6 != 1);
			/* The raw G.726 demuxer requests blocks of 1020 bytes. Its final short
			 * read is valid: at 32 kb/s each byte holds two complete samples. */
			const int short_g726 = raw_g726 && packet->pos >= 0 && packet->pos + packet->size == size;
			const int corrupt = (packet->flags & AV_PKT_FLAG_CORRUPT) && !short_g726;
			const int packet_limit = decoder->codec_id == AV_CODEC_ID_APE ? SCALA_APE_PACKET_BYTES : SCALA_PACKET_BYTES;
			next = packet->size > packet_limit || corrupt || bad_aac
				? AVERROR_INVALIDDATA : avcodec_send_packet(decoder, packet);
			av_packet_unref(packet);
		}
		if (next < 0) return next;
	}
}

int scala_decode_open(int id, int file_size) {
	if (input || id < 1 || id > (int)FF_ARRAY_ELEMS(formats) || file_size < 1 || file_size > 1000000000) return 0;
	const InputFormat *profile = &formats[id - 1];
	av_log_set_level(AV_LOG_QUIET);
	av_max_alloc(16 * SCALA_PACKET_BYTES);
	size = file_size;
	input = avformat_alloc_context();
	packet = av_packet_alloc();
	frame = av_frame_alloc();
	const AVInputFormat *format = av_find_input_format(profile->demuxer);
	if (!input || !packet || !frame || !format) goto fail;
	uint8_t *buffer = av_malloc(32768);
	if (!buffer) goto fail;
	io = avio_alloc_context(buffer, 32768, 0, NULL, read_bytes, NULL, seek_input);
	if (!io) { av_free(buffer); goto fail; }
	input->pb = io;
	input->flags |= AVFMT_FLAG_CUSTOM_IO;
	input->max_streams = 8;
	input->probesize = SCALA_PACKET_BYTES;
	const int is_asf = !strcmp(profile->demuxer, "asf");
	raw_g726 = !strcmp(profile->demuxer, "g726") || !strcmp(profile->demuxer, "g726le");
	if (avformat_open_input(&input, NULL, format, NULL) < 0
		|| (is_asf && (input->nb_streams != 1 || av_dict_get(input->metadata, "encryption", NULL, 0)))) goto fail;
	const AVCodecParameters *params = NULL;
	for (unsigned i = 0; i < input->nb_streams; ++i) {
		const AVCodecParameters *candidate = input->streams[i]->codecpar;
		/* The MPEG Audio demuxer starts with Layer III and identifies the actual layer in its parser. */
		if (candidate->codec_type != AVMEDIA_TYPE_AUDIO || !allowed(profile, candidate->codec_id)) continue;
		if (params) goto fail;
		params = candidate;
		stream_index = (int)i;
	}
	if (!params) goto fail;
	const AVCodec *codec = avcodec_find_decoder(params->codec_id);
	if (!codec) goto fail;
	decoder = avcodec_alloc_context3(codec);
	if (!decoder || avcodec_parameters_to_context(decoder, params) < 0) goto fail;
	decoder->thread_count = 1;
	decoder->max_samples = SCALA_PACKET_BYTES / sizeof(float);
	decoder->err_recognition = AV_EF_EXPLODE;
	if (decoder->codec_id == AV_CODEC_ID_APE) {
		ape_frames_remaining = input->streams[stream_index]->duration;
		if (ape_frames_remaining < 1 || params->ch_layout.nb_channels < 1 || params->ch_layout.nb_channels > 2) goto fail;
		decoder->err_recognition |= AV_EF_CRCCHECK;
	}
	if (decoder->codec_id == AV_CODEC_ID_DTS && av_opt_set_int(decoder->priv_data, "core_only", 1, 0) < 0) goto fail;
	if ((decoder->codec_id == AV_CODEC_ID_AC3 || decoder->codec_id == AV_CODEC_ID_EAC3)
		&& av_opt_set_double(decoder->priv_data, "drc_scale", 0, 0) < 0) goto fail;
	if (avcodec_open2(decoder, codec, NULL) < 0 || receive() < 0) goto fail;
	rate = frame->sample_rate;
	channels = frame->ch_layout.nb_channels;
	if (rate < 8000 || rate > 192000 || channels < 1 || channels > SCALA_CHANNELS
		|| av_channel_layout_copy(&layout, &frame->ch_layout) < 0) goto fail;
	return 1;
fail:
	scala_decode_close();
	return 0;
}

int scala_decode_rate(void) { return rate; }
int scala_decode_channels(void) { return channels; }
uintptr_t scala_samples(void) { return (uintptr_t)samples; }

static float sample_at(const uint8_t *data, enum AVSampleFormat format, int index) {
	switch (format) {
	case AV_SAMPLE_FMT_FLT: return ((const float *)data)[index];
	case AV_SAMPLE_FMT_DBL: return (float)((const double *)data)[index];
	case AV_SAMPLE_FMT_U8: return (data[index] - 128) / 128.0f;
	case AV_SAMPLE_FMT_S16: return ((const int16_t *)data)[index] / 32768.0f;
	case AV_SAMPLE_FMT_S32: return ((const int32_t *)data)[index] / 2147483648.0f;
	default: return 0.0f;
	}
}

int scala_decode_read(void) {
	if (!decoder) return -1;
	if (!frame->nb_samples) {
		const int result = receive();
		if (result == AVERROR_EOF) return ape_frames_remaining == 0 ? 0 : -1;
		if (result < 0) return -1;
	}
	const int frames = frame->nb_samples;
	const int planar = av_sample_fmt_is_planar(frame->format);
	const enum AVSampleFormat format = av_get_packed_sample_fmt(frame->format);
	if (av_channel_layout_compare(&frame->ch_layout, &layout) || frame->sample_rate != rate || frame->decode_error_flags
		|| frames < 1 || frames > (int)FF_ARRAY_ELEMS(samples) / channels
		|| (decoder->codec_id == AV_CODEC_ID_AAC && decoder->profile != AV_PROFILE_AAC_LOW)
		|| (format != AV_SAMPLE_FMT_FLT && format != AV_SAMPLE_FMT_DBL
			&& format != AV_SAMPLE_FMT_U8 && format != AV_SAMPLE_FMT_S16 && format != AV_SAMPLE_FMT_S32)) return -1;
	if (decoder->codec_id == AV_CODEC_ID_APE) {
		if (frames > ape_frames_remaining) return -1;
		ape_frames_remaining -= frames;
	}
	if (format == AV_SAMPLE_FMT_FLT && (!planar || channels == 1)) {
		memcpy(samples, frame->extended_data[0], frames * channels * sizeof(float));
	} else {
		for (int channel = 0; channel < channels; ++channel) {
			const uint8_t *plane = frame->extended_data[planar ? channel : 0];
			const int input_start = planar ? 0 : channel;
			const int input_stride = planar ? 1 : channels;
			for (int index = 0; index < frames; ++index) {
				samples[index * channels + channel] = sample_at(plane, format, input_start + index * input_stride);
			}
		}
	}
	av_frame_unref(frame);
	return frames;
}
