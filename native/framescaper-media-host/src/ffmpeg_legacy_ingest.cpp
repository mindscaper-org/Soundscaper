// SPDX-License-Identifier: AGPL-3.0-only

#include "ffmpeg_legacy_ingest.hpp"
#include "ffmpeg_decode_session.hpp"
#include "ffmpeg_media_output.hpp"
#include "ffmpeg_ingest_deinterlace.hpp"
#include "ffmpeg_encoded_packet_drain.hpp"
#include "sha256.hpp"

extern "C" {
#include <libavutil/audio_fifo.h>
#include <libavutil/channel_layout.h>
#include <libavutil/common.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>
}

#include <algorithm>
#include <array>
#include <memory>
#include <string_view>

namespace framescaper::media {
namespace {

constexpr AVRational picture_clock{1, 1000};
constexpr AVRational audio_clock{1, 48'000};

void require(const int status, const std::string_view action) {
	if (status >= 0) return;
	std::array<char, AV_ERROR_MAX_STRING_SIZE> message{};
	av_strerror(status, message.data(), message.size());
	throw media_failure("legacy-ingest-failed", std::string{action} + ": " + message.data());
}

void check_cancelled() {
	if (media_cancellation_requested()) throw media_failure("cancelled", "Legacy video import was cancelled.", 75);
}

[[noreturn]] void reject(const char* detail) {
	throw media_failure("unsupported-legacy-ingest", detail, 65);
}

struct frame_deleter final {
	void operator()(AVFrame* frame) const noexcept { av_frame_free(&frame); }
};
using frame_ptr = std::unique_ptr<AVFrame, frame_deleter>;

[[nodiscard]] frame_ptr frame() {
	frame_ptr result{av_frame_alloc()};
	if (!result) require(AVERROR(ENOMEM), "Allocate an ingest frame");
	return result;
}

struct codec_deleter final {
	void operator()(AVCodecContext* codec) const noexcept { avcodec_free_context(&codec); }
};
using codec_ptr = std::unique_ptr<AVCodecContext, codec_deleter>;

[[nodiscard]] codec_ptr context(const AVCodec* codec) {
	if (codec == nullptr) reject("The selected ingest stream has no available codec.");
	codec_ptr result{avcodec_alloc_context3(codec)};
	if (!result) require(AVERROR(ENOMEM), "Allocate an ingest codec");
	result->thread_count = 1;
	return result;
}

struct mux final {
	AVFormatContext* format{};
	AVIOContext* io{};
	~mux() {
		if (io != nullptr) {
			av_freep(&io->buffer);
			avio_context_free(&io);
		}
		avformat_free_context(format);
	}

	void open(exclusive_output& bytes) {
		require(avformat_alloc_output_context2(&format, nullptr, "webm", nullptr), "Open the editing WebM muxer");
		constexpr int buffer_size = 64 * 1024;
		auto* buffer = static_cast<std::uint8_t*>(av_malloc(buffer_size));
		if (buffer == nullptr) require(AVERROR(ENOMEM), "Allocate the ingest output buffer");
		io = avio_alloc_context(buffer, buffer_size, 1, &bytes, nullptr,
			[](void* user, const std::uint8_t* data, int length) {
				return static_cast<exclusive_output*>(user)->try_write(data, static_cast<std::size_t>(length))
					? length : AVERROR(ENOSPC);
			},
			[](void* user, std::int64_t offset, int mode) {
				return static_cast<exclusive_output*>(user)->seek(offset, mode);
			});
		if (io == nullptr) {
			av_free(buffer);
			require(AVERROR(ENOMEM), "Allocate the ingest output context");
		}
		format->pb = io;
		format->flags |= AVFMT_FLAG_CUSTOM_IO;
		format->max_interleave_delta = AV_TIME_BASE;
	}
};

[[nodiscard]] AVStream* open_encoder(
	AVFormatContext& output, AVCodecContext& codec, const AVCodec* implementation
) {
	if ((output.oformat->flags & AVFMT_GLOBALHEADER) != 0) codec.flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
	require(avcodec_open2(&codec, implementation, nullptr), "Open the editing encoder");
	auto* stream = avformat_new_stream(&output, nullptr);
	if (stream == nullptr) require(AVERROR(ENOMEM), "Allocate the editing stream");
	stream->time_base = codec.time_base;
	stream->avg_frame_rate = codec.framerate;
	require(avcodec_parameters_from_context(stream->codecpar, &codec), "Copy the editing stream parameters");
	return stream;
}

void encode(AVFormatContext& format, AVStream& stream, AVCodecContext& codec, AVFrame* value) {
	require(avcodec_send_frame(&codec, value), "Send an editing frame");
	drain_encoded_packets(codec, stream, format, check_cancelled, require,
		[] { require(AVERROR(ENOMEM), "Allocate an editing packet"); },
		"Receive an editing packet", "Write an editing packet");
}

[[nodiscard]] bool elementary(const std::string_view name) {
	return name == "h261" || name == "h263" || name == "h264" || name == "mpegvideo";
}

[[nodiscard]] AVRational source_rate(ffmpeg_decode_session& input, AVStream& stream, const std::string_view format) {
	if (format == "h261" || format == "h263") return {30'000, 1'001};
	const auto rate = av_guess_frame_rate(input.format, &stream, nullptr);
	if (rate.num <= 0 || rate.den <= 0 || av_q2d(rate) < 1 || av_q2d(rate) > 240) {
		if (elementary(format)) return {25, 1};
		reject("The source does not report a supported picture cadence.");
	}
	return rate;
}

void admit_source(ffmpeg_decode_session& input, const std::string_view format) {
	if (!elementary(format) && format != "mpeg" && format != "mpegts" && format != "avi"
		&& format != "mov,mp4,m4a,3gp,3g2,mj2" && format != "matroska,webm") {
		reject("The selected file is outside the H.26x and MPEG-2 ingest formats.");
	}
	const auto codec = input.codec->codec_id;
	if (codec != AV_CODEC_ID_H261 && codec != AV_CODEC_ID_H263 && codec != AV_CODEC_ID_H263P
		&& codec != AV_CODEC_ID_H263I && codec != AV_CODEC_ID_H264 && codec != AV_CODEC_ID_MPEG2VIDEO) {
		reject("The selected picture is outside the H.26x and MPEG-2 codec set.");
	}
	const auto width = input.codec->width;
	const auto height = input.codec->height;
	if (width <= 0 || height <= 0 || width > 4096 || height > 4096
		|| static_cast<std::int64_t>(width) * height > 4096 * 2160) {
		reject("The selected picture exceeds the editing ingest dimensions.");
	}
	if (input.codec->color_trc == AVCOL_TRC_SMPTE2084 || input.codec->color_trc == AVCOL_TRC_ARIB_STD_B67) {
		reject("The legacy editing ingest requires SDR picture.");
	}
}

struct picture final {
	AVFormatContext& output;
	codec_ptr coder;
	AVStream* stream{};
	frame_ptr scaled{frame()};
	SwsContext* scaler{};
	ingest_deinterlace deinterlace;
	bool filter_active{};
	AVRational rate;
	AVRational input_clock;
	std::int64_t origin;
	std::int64_t ordinal{};
	std::int64_t last_pts{-1};
	bool raw;

	picture(AVFormatContext& target, ffmpeg_decode_session& source, AVStream& input,
		const AVRational nominal_rate, const bool raw_input)
		: output{target}, rate{nominal_rate}, input_clock{input.time_base},
		origin{input.start_time == AV_NOPTS_VALUE ? 0 : input.start_time}, raw{raw_input} {
		const auto* implementation = avcodec_find_encoder_by_name("libvpx-vp9");
		coder = context(implementation);
		coder->width = source.codec->width;
		coder->height = source.codec->height;
		coder->pix_fmt = AV_PIX_FMT_YUV420P;
		coder->time_base = picture_clock;
		coder->framerate = rate;
		coder->gop_size = 30;
		coder->sample_aspect_ratio = av_guess_sample_aspect_ratio(source.format, &input, nullptr);
		coder->color_primaries = source.codec->color_primaries;
		coder->color_trc = source.codec->color_trc;
		coder->colorspace = source.codec->colorspace;
		coder->color_range = AVCOL_RANGE_MPEG;
		require(av_opt_set(coder->priv_data, "lossless", "1", 0), "Select lossless editing compression");
		require(av_opt_set(coder->priv_data, "lag-in-frames", "0", 0), "Bound ingest latency");
		require(av_opt_set(coder->priv_data, "cpu-used", "4", 0), "Select bounded VP9 effort");
		stream = open_encoder(output, *coder, implementation);
		stream->sample_aspect_ratio = coder->sample_aspect_ratio;
		scaled->format = coder->pix_fmt;
		scaled->width = coder->width;
		scaled->height = coder->height;
		require(av_frame_get_buffer(scaled.get(), 32), "Allocate the editing picture");
	}

	~picture() { sws_freeContext(scaler); }

	void write(AVFrame& input) {
		check_cancelled();
		if (input.width != coder->width || input.height != coder->height) {
			reject("The source changes picture size within the stream.");
		}
		const auto cadence = av_inv_q(rate);
		const auto nominal_pts = av_rescale_q(ordinal, cadence, picture_clock);
		const auto nominal_next = av_rescale_q(ordinal + 1, cadence, picture_clock);
		const auto timestamp = raw || input.best_effort_timestamp == AV_NOPTS_VALUE ? nominal_pts
			: av_rescale_q(av_sat_sub64(input.best_effort_timestamp, origin), input_clock, picture_clock);
		if (timestamp < 0 || timestamp <= last_pts) reject("The picture lacks strictly ordered presentation timestamps.");
		input.pts = timestamp;
		input.duration = !raw && input.duration > 0
			? std::max<std::int64_t>(1, av_rescale_q(input.duration, input_clock, picture_clock))
			: nominal_next - nominal_pts;
		if (input.flags & AV_FRAME_FLAG_INTERLACED) filter_active = true;
		if (filter_active) submit_filtered(&input);
		else encode_picture(input);
		last_pts = timestamp;
		++ordinal;
	}

	void submit_filtered(AVFrame* value) {
		deinterlace.submit(value, picture_clock, require, [&](AVFrame& progressive) { encode_picture(progressive); });
	}

	void finish() {
		if (filter_active) submit_filtered(nullptr);
		encode(output, *stream, *coder, nullptr);
	}

	void encode_picture(AVFrame& input) {
		require(av_frame_make_writable(scaled.get()), "Prepare the editing picture");
		scaler = sws_getCachedContext(scaler, input.width, input.height, static_cast<AVPixelFormat>(input.format),
			coder->width, coder->height, coder->pix_fmt, SWS_BICUBIC, nullptr, nullptr, nullptr);
		if (scaler == nullptr) require(AVERROR(ENOMEM), "Initialize editing picture conversion");
		const auto* coefficients = sws_getCoefficients(input.colorspace == AVCOL_SPC_UNSPECIFIED
			? SWS_CS_DEFAULT : static_cast<int>(input.colorspace));
		require(sws_setColorspaceDetails(scaler, coefficients, input.color_range == AVCOL_RANGE_JPEG,
			coefficients, 0, 0, 1 << 16, 1 << 16), "Normalize editing picture levels");
		require(sws_scale(scaler, input.data, input.linesize, 0, input.height,
			scaled->data, scaled->linesize), "Convert the editing picture");
		scaled->pts = input.pts;
		scaled->duration = input.duration;
		encode(output, *stream, *coder, scaled.get());
	}
};

struct sound final {
	AVFormatContext& output;
	AVStream& source;
	codec_ptr decoder;
	codec_ptr encoder;
	AVStream* stream{};
	frame_ptr decoded{frame()};
	SwrContext* resampler{};
	AVAudioFifo* fifo{};
	std::int64_t video_origin;
	std::int64_t position{AV_NOPTS_VALUE};
	std::int64_t first_source_timestamp{AV_NOPTS_VALUE};
	std::int64_t source_samples{};

	sound(AVFormatContext& target, AVStream& input, const std::int64_t picture_start)
		: output{target}, source{input}, video_origin{picture_start} {
		const auto* implementation = avcodec_find_decoder(input.codecpar->codec_id);
		decoder = context(implementation);
		require(avcodec_parameters_to_context(decoder.get(), input.codecpar), "Copy the input audio parameters");
		decoder->pkt_timebase = input.time_base;
		require(avcodec_open2(decoder.get(), implementation, nullptr), "Open the input audio decoder");
		if (decoder->sample_rate < 1 || !av_channel_layout_check(&decoder->ch_layout)) {
			reject("The input audio has no supported sample rate or channel layout.");
		}
		const auto* opus = avcodec_find_encoder_by_name("libopus");
		encoder = context(opus);
		encoder->sample_rate = audio_clock.den;
		encoder->time_base = audio_clock;
		encoder->sample_fmt = AV_SAMPLE_FMT_FLT;
		encoder->bit_rate = 160'000;
		av_channel_layout_default(&encoder->ch_layout, std::min(decoder->ch_layout.nb_channels, 2));
		stream = open_encoder(output, *encoder, opus);
	}

	~sound() {
		swr_free(&resampler);
		av_audio_fifo_free(fifo);
	}

	[[nodiscard]] frame_ptr allocate(const int count) const {
		auto value = frame();
		value->nb_samples = count;
		value->format = encoder->sample_fmt;
		value->sample_rate = encoder->sample_rate;
		require(av_channel_layout_copy(&value->ch_layout, &encoder->ch_layout), "Copy editing audio layout");
		require(av_frame_get_buffer(value.get(), 0), "Allocate editing samples");
		return value;
	}

	void flush_frames(const bool final) {
		while (av_audio_fifo_size(fifo) >= encoder->frame_size || (final && av_audio_fifo_size(fifo) > 0)) {
			check_cancelled();
			const int count = std::min(encoder->frame_size, av_audio_fifo_size(fifo));
			auto value = allocate(count);
			if (av_audio_fifo_read(fifo, reinterpret_cast<void**>(value->data), count) != count) {
				reject("The editing audio FIFO was incomplete.");
			}
			value->pts = position;
			position += count;
			encode(output, *stream, *encoder, value.get());
		}
	}

	int convert(AVFrame* value) {
		const auto capacity = swr_get_out_samples(resampler, value == nullptr ? 0 : value->nb_samples);
		require(capacity, "Bound the editing audio conversion");
		if (capacity == 0) return 0;
		auto converted = allocate(capacity);
		const auto** samples = value == nullptr ? nullptr : const_cast<const std::uint8_t**>(value->extended_data);
		const int count = swr_convert(resampler, converted->data, capacity, samples,
			value == nullptr ? 0 : value->nb_samples);
		require(count, "Convert the editing audio");
		const auto skip = static_cast<int>(std::min<std::int64_t>(count, std::max<std::int64_t>(0, -position)));
		position += skip;
		converted->data[0] += skip * encoder->ch_layout.nb_channels * sizeof(float);
		if (av_audio_fifo_write(fifo, reinterpret_cast<void**>(converted->data), count - skip) != count - skip) {
			reject("The editing audio could not be buffered.");
		}
		flush_frames(false);
		return count;
	}

	void receive(AVFrame& value) {
		const auto timestamp = value.best_effort_timestamp == AV_NOPTS_VALUE ? AV_NOPTS_VALUE
			: av_rescale_q(value.best_effort_timestamp, source.time_base, audio_clock);
		if (resampler == nullptr) {
			const auto audio_start = source.start_time == AV_NOPTS_VALUE ? video_origin
				: av_rescale_q(source.start_time, source.time_base, audio_clock);
			first_source_timestamp = timestamp == AV_NOPTS_VALUE ? audio_start : timestamp;
			position = av_sat_sub64(first_source_timestamp, video_origin);
			if (position < -48'000 * 60LL || position > 48'000 * 60LL * 60LL * 3LL) {
				reject("The selected audio starts outside the editing time domain.");
			}
			require(swr_alloc_set_opts2(&resampler, &encoder->ch_layout, encoder->sample_fmt, encoder->sample_rate,
				&value.ch_layout, static_cast<AVSampleFormat>(value.format), value.sample_rate, 0, nullptr),
				"Create the editing audio conversion");
			require(swr_init(resampler), "Initialize the editing audio conversion");
			fifo = av_audio_fifo_alloc(encoder->sample_fmt, encoder->ch_layout.nb_channels, encoder->frame_size);
			if (fifo == nullptr) require(AVERROR(ENOMEM), "Allocate the editing audio FIFO");
		}
		const auto expected = av_sat_add64(first_source_timestamp,
			av_rescale_q(source_samples, {1, decoder->sample_rate}, audio_clock));
		const auto delta = timestamp == AV_NOPTS_VALUE ? 0 : av_sat_sub64(timestamp, expected);
		if (value.sample_rate != decoder->sample_rate
			|| delta > 2'400 || delta < -2'400) {
			reject("The selected audio changes sample rate or has discontinuous timestamps.");
		}
		source_samples += value.nb_samples;
		static_cast<void>(convert(&value));
	}

	void send(const AVPacket* packet) {
		if (packet != nullptr && packet->stream_index != source.index) return;
		check_cancelled();
		require(avcodec_send_packet(decoder.get(), packet), "Decode an input audio packet");
		while (true) {
			const auto status = avcodec_receive_frame(decoder.get(), decoded.get());
			if (status == AVERROR(EAGAIN) || status == AVERROR_EOF) break;
			require(status, "Receive decoded input audio");
			receive(*decoded);
			av_frame_unref(decoded.get());
		}
	}

	void finish() {
		send(nullptr);
		if (fifo == nullptr) reject("The selected audio stream contains no decodable samples.");
		while (convert(nullptr) > 0) check_cancelled();
		flush_frames(true);
		encode(output, *stream, *encoder, nullptr);
	}
};

} // namespace

engine_result execute_legacy_ingest(const invocation& job) {
	const auto& path = job.sources.front();
	auto input = ffmpeg_decode_session::open(path, "native-cpu", [](void*) {
		return media_cancellation_requested() ? 1 : 0;
	});
	const std::string_view input_format{input.format->iformat->name};
	admit_source(input, input_format);
	auto& video = *input.format->streams[input.stream_index];
	const auto rate = source_rate(input, video, input_format);
	exclusive_output bytes{job.decode_output, job.maximum_output_bytes};
	mux output;
	output.open(bytes);
	picture picture_encoder{*output.format, input, video, rate, elementary(input_format)};
	std::unique_ptr<sound> audio_encoder;
	const auto audio_index = av_find_best_stream(input.format, AVMEDIA_TYPE_AUDIO, -1, input.stream_index, nullptr, 0);
	if (audio_index >= 0) {
		const auto origin = av_rescale_q(picture_encoder.origin, video.time_base, audio_clock);
		audio_encoder = std::make_unique<sound>(*output.format, *input.format->streams[audio_index], origin);
	}
	require(avformat_write_header(output.format, nullptr), "Write the editing WebM header");
	input.decode_all([&](AVFrame* value) { picture_encoder.write(*value); },
		[&](const AVPacket* packet) { if (audio_encoder) audio_encoder->send(packet); });
	if (picture_encoder.ordinal == 0) reject("The selected stream contains no decodable pictures.");
	picture_encoder.finish();
	if (audio_encoder) audio_encoder->finish();
	require(av_write_trailer(output.format), "Finish the editing WebM");
	check_cancelled();
	if (sha256_file(path) != job.source_sha256.front()) reject("The source changed during legacy video ingest.");
	auto result = "{\"contractVersion\":1,\"operation\":\"media-ingest\",\"byteLength\":"
		+ std::to_string(bytes.byte_length()) + "}";
	bytes.commit();
	return {0, std::move(result)};
}

} // namespace framescaper::media
