/* SPDX-License-Identifier: AGPL-3.0-only */

#include "legacy_video_input.h"

#include <libavutil/audio_fifo.h>
#include <libswresample/swresample.h>

static const AVRational audio_clock = {1, 48000};

struct ScvEditingAudio {
	AVFormatContext *output;
	const AVStream *source;
	AVStream *stream;
	AVCodecContext *decoder;
	AVCodecContext *encoder;
	AVAudioFifo *fifo;
	SwrContext *resampler;
	AVFrame *decoded;
	int64_t origin;
	int64_t position;
	int64_t input_start;
	int64_t input_count;
};

void scv_editing_audio_close(ScvEditingAudio *audio) {
	if (!audio) return;
	avcodec_free_context(&audio->encoder);
	avcodec_free_context(&audio->decoder);
	av_frame_free(&audio->decoded);
	av_audio_fifo_free(audio->fifo);
	swr_free(&audio->resampler);
	av_free(audio);
}

ScvEditingAudio *scv_editing_audio_open(AVFormatContext *output, const AVStream *source, int64_t origin) {
	ScvEditingAudio *audio = av_mallocz(sizeof(*audio));
	const AVCodec *opus = avcodec_find_encoder(AV_CODEC_ID_OPUS);
	if (!audio) return NULL;
	audio->output = output;
	audio->source = source;
	audio->origin = origin;
	audio->decoder = scv_editing_decoder(source);
	audio->encoder = avcodec_alloc_context3(opus);
	audio->decoded = av_frame_alloc();
	if (!opus || !audio->decoder || !audio->encoder || !audio->decoded
		|| audio->decoder->sample_rate < 1 || audio->decoder->sample_rate > 192000
		|| !av_channel_layout_check(&audio->decoder->ch_layout)
		|| audio->decoder->ch_layout.nb_channels > 8) goto fail;
	AVCodecContext *encoder = audio->encoder;
	encoder->sample_rate = audio_clock.den;
	encoder->time_base = audio_clock;
	encoder->sample_fmt = AV_SAMPLE_FMT_FLTP;
	encoder->strict_std_compliance = FF_COMPLIANCE_EXPERIMENTAL;
	av_channel_layout_default(&encoder->ch_layout, FFMIN(audio->decoder->ch_layout.nb_channels, 2));
	encoder->bit_rate = encoder->ch_layout.nb_channels == 1 ? 128000 : 192000;
	if (scv_editing_stream(output, encoder, opus, &audio->stream) < 0) goto fail;
	audio->fifo = av_audio_fifo_alloc(encoder->sample_fmt, encoder->ch_layout.nb_channels, encoder->frame_size);
	if (!audio->fifo) goto fail;
	return audio;
fail:
	scv_editing_audio_close(audio);
	return NULL;
}

static AVFrame *audio_frame(AVCodecContext *encoder, int count) {
	AVFrame *frame = av_frame_alloc();
	if (!frame) return NULL;
	frame->format = encoder->sample_fmt;
	frame->nb_samples = count;
	frame->sample_rate = encoder->sample_rate;
	if (av_channel_layout_copy(&frame->ch_layout, &encoder->ch_layout) < 0 || av_frame_get_buffer(frame, 0) < 0) {
		av_frame_free(&frame);
	}
	return frame;
}

static int drain_audio(ScvEditingAudio *audio, int final) {
	const int frame_size = audio->encoder->frame_size;
	for (int buffered = av_audio_fifo_size(audio->fifo); buffered >= frame_size || (final && buffered > 0);
		buffered = av_audio_fifo_size(audio->fifo)) {
		const int count = FFMIN(buffered, frame_size);
		AVFrame *frame = audio_frame(audio->encoder, count);
		if (!frame) return AVERROR(ENOMEM);
		frame->pts = audio->position;
		audio->position += count;
		const int result = av_audio_fifo_read(audio->fifo, (void **)frame->extended_data, count) == count
			? scv_editing_encode(audio->output, audio->encoder, audio->stream, frame) : AVERROR(EIO);
		av_frame_free(&frame);
		if (result < 0) return result;
	}
	return 0;
}

static int resample(ScvEditingAudio *audio, const AVFrame *input) {
	const int count = input ? input->nb_samples : 0;
	const int capacity = swr_get_out_samples(audio->resampler, count);
	if (capacity <= 0) return capacity;
	if (capacity > 65536) return AVERROR_INVALIDDATA;
	AVFrame *converted = audio_frame(audio->encoder, capacity);
	if (!converted) return AVERROR(ENOMEM);
	const int produced = swr_convert(audio->resampler, converted->extended_data, capacity,
		input ? (const uint8_t **)input->extended_data : NULL, count);
	int result = produced;
	if (produced > 0) {
		// Trim samples before picture time zero. Opus takes planar float samples.
		const int skip = (int)FFMIN(produced, FFMAX(0, -audio->position));
		audio->position += skip;
		void *planes[2] = {0};
		for (int channel = 0; channel < audio->encoder->ch_layout.nb_channels; channel++) {
			planes[channel] = converted->extended_data[channel] + skip * sizeof(float);
		}
		if (av_audio_fifo_write(audio->fifo, planes, produced - skip) != produced - skip) result = AVERROR(EIO);
	}
	av_frame_free(&converted);
	if (result < 0) return result;
	const int written = drain_audio(audio, 0);
	return written < 0 ? written : result;
}

static int receive_audio(ScvEditingAudio *audio, const AVFrame *frame) {
	const int64_t pts = frame->best_effort_timestamp == AV_NOPTS_VALUE ? AV_NOPTS_VALUE
		: av_rescale_q(frame->best_effort_timestamp, audio->source->time_base, audio_clock);
	if (!audio->resampler) {
		const int64_t start = audio->source->start_time == AV_NOPTS_VALUE ? audio->origin
			: av_rescale_q(audio->source->start_time, audio->source->time_base, audio_clock);
		audio->input_start = pts == AV_NOPTS_VALUE ? start : pts;
		audio->position = av_sat_sub64(audio->input_start, audio->origin);
		if (audio->position < -60LL * audio_clock.den || audio->position > 3600LL * audio_clock.den) return AVERROR_INVALIDDATA;
		int result = swr_alloc_set_opts2(&audio->resampler, &audio->encoder->ch_layout, audio->encoder->sample_fmt,
			audio_clock.den, &frame->ch_layout, frame->format, frame->sample_rate, 0, NULL);
		if (result < 0) return result;
		result = swr_init(audio->resampler);
		if (result < 0) return result;
	}
	if (frame->sample_rate != audio->decoder->sample_rate || frame->format != audio->decoder->sample_fmt
		|| av_channel_layout_compare(&frame->ch_layout, &audio->decoder->ch_layout)) return AVERROR_INVALIDDATA;
	const int64_t expected = av_sat_add64(audio->input_start,
		av_rescale_q(audio->input_count, (AVRational){1, audio->decoder->sample_rate}, audio_clock));
	const int64_t delta = pts == AV_NOPTS_VALUE ? 0 : av_sat_sub64(pts, expected);
	if (delta < -2400 || delta > 2400 || audio->input_count > 3600LL * audio->decoder->sample_rate) return AVERROR_INVALIDDATA;
	audio->input_count += frame->nb_samples;
	const int result = resample(audio, frame);
	return result < 0 ? result : 0;
}

int scv_editing_audio_decode(ScvEditingAudio *audio, const AVPacket *packet) {
	int result = avcodec_send_packet(audio->decoder, packet);
	if (result < 0) return result;
	while ((result = avcodec_receive_frame(audio->decoder, audio->decoded)) >= 0) {
		result = receive_audio(audio, audio->decoded);
		av_frame_unref(audio->decoded);
		if (result < 0) return result;
	}
	if (result != AVERROR(EAGAIN) && result != AVERROR_EOF) return result;
	if (packet) return 0;
	if (!audio->resampler) return AVERROR_INVALIDDATA;
	do { result = resample(audio, NULL); } while (result > 0);
	if (result < 0) return result;
	result = drain_audio(audio, 1);
	return result < 0 ? result : scv_editing_encode(audio->output, audio->encoder, audio->stream, NULL);
}
