// SPDX-License-Identifier: AGPL-3.0-only

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavfilter/avfilter.h>
#include <libavformat/avformat.h>
#include <libavutil/dict.h>
#include <libavutil/frame.h>
#include <libavutil/pixfmt.h>
#include <libavutil/mem.h>
}

#include <algorithm>
#include <array>
#include <cstdint>
#include <iostream>

namespace {

[[nodiscard]] bool aac_decoder_admits_config(const std::array<std::uint8_t, 4>& config) {
	const auto* codec = avcodec_find_decoder_by_name("aac");
	auto* context = codec ? avcodec_alloc_context3(codec) : nullptr;
	if (context == nullptr) return false;
	context->extradata = static_cast<std::uint8_t*>(
		av_mallocz(config.size() + AV_INPUT_BUFFER_PADDING_SIZE));
	if (context->extradata == nullptr) {
		avcodec_free_context(&context);
		return false;
	}
	std::copy(config.begin(), config.end(), context->extradata);
	context->extradata_size = static_cast<int>(config.size());
	const bool opened = avcodec_open2(context, codec, nullptr) == 0;
	avcodec_free_context(&context);
	return opened;
}

[[nodiscard]] bool aac_profiles_are_restricted() {
	// AudioSpecificConfig object types 2, 5, 1, 4, 29 and 42.
	const bool restricted = aac_decoder_admits_config({0x11, 0x90})
		&& aac_decoder_admits_config({0x2b, 0x11, 0x88})
		&& !aac_decoder_admits_config({0x09, 0x90})
		&& !aac_decoder_admits_config({0x21, 0x90})
		&& !aac_decoder_admits_config({0xeb, 0x09, 0x88})
		&& !aac_decoder_admits_config({0xf9, 0x46, 0x40});
	if (!restricted) std::cerr << "unexpected AAC decoder profile admission\n";
	return restricted;
}

[[nodiscard]] bool closed_component_set_is_present() {
	bool present = true;
	for (const auto* name : {
		"h264", "hevc", "vp8", "vp9", "libvpx", "libvpx-vp9", "av1", "prores", "dnxhd", "png", "tiff", "exr",
		"h261", "h263", "h263i", "h263p", "mpeg2video", "mp2", "mp3", "ac3", "eac3", "aac", "pcm_s16le", "pcm_dvd", "pcm_bluray",
	}) if (avcodec_find_decoder_by_name(name) == nullptr) {
		std::cerr << "missing decoder " << name << '\n'; present = false;
	}
	for (const auto* name : {
		"libx264", "libx265", "libvpx", "libvpx-vp9", "libsvtav1", "prores_ks", "dnxhd", "ffv1", "png",
		"tiff", "exr", "aac", "libopus", "pcm_s16le", "flac", "h261", "h263", "mpeg2video", "mp2",
	}) if (avcodec_find_encoder_by_name(name) == nullptr) {
		std::cerr << "missing encoder " << name << '\n'; present = false;
	}
	for (const auto* name : {"mov", "matroska", "mxf", "image2", "h261", "h263", "h264", "mpegvideo", "mpeg", "mpegts", "avi"}) {
		if (av_find_input_format(name) == nullptr) {
			std::cerr << "missing demuxer " << name << '\n'; present = false;
		}
	}
	for (const auto* name : {"mp4", "webm", "mov", "mxf", "matroska", "image2", "h261", "h263", "h264", "mpeg2video", "vob", "mpegts"}) {
		if (av_guess_format(name, nullptr, nullptr) == nullptr) {
			std::cerr << "missing muxer " << name << '\n'; present = false;
		}
	}
	for (const auto* name : {"scale", "format", "aresample", "buffer", "buffersink", "yadif"}) {
		if (avfilter_get_by_name(name) == nullptr) {
			std::cerr << "missing filter " << name << '\n'; present = false;
		}
	}
	for (const auto codec : {
		AV_CODEC_ID_H261, AV_CODEC_ID_H263, AV_CODEC_ID_MPEG2VIDEO, AV_CODEC_ID_MP2, AV_CODEC_ID_AC3, AV_CODEC_ID_AAC,
		AV_CODEC_ID_H264, AV_CODEC_ID_HEVC, AV_CODEC_ID_VP8, AV_CODEC_ID_VP9, AV_CODEC_ID_AV1, AV_CODEC_ID_PNG,
	}) {
		auto* parser = av_parser_init(codec);
		if (parser == nullptr) {
			std::cerr << "missing parser " << static_cast<int>(codec) << '\n'; present = false;
		} else av_parser_close(parser);
	}
	return present;
}

[[nodiscard]] bool encode_one_main10_frame() {
	const auto* codec = avcodec_find_encoder_by_name("libx265");
	if (codec == nullptr) return false;
	auto* context = avcodec_alloc_context3(codec);
	auto* frame = av_frame_alloc();
	auto* packet = av_packet_alloc();
	AVDictionary* options = nullptr;
	if (context == nullptr || frame == nullptr || packet == nullptr) {
		avcodec_free_context(&context);
		av_frame_free(&frame);
		av_packet_free(&packet);
		return false;
	}
	context->width = 64;
	context->height = 64;
	context->time_base = {1, 24};
	context->framerate = {24, 1};
	context->pix_fmt = AV_PIX_FMT_YUV420P10LE;
	context->gop_size = 1;
	context->max_b_frames = 0;
	av_dict_set(&options, "preset", "ultrafast", 0);
	av_dict_set(&options, "tune", "zerolatency", 0);
	av_dict_set(&options, "profile", "main10", 0);
	av_dict_set(&options, "x265-params", "log-level=error", 0);
	bool encoded = false;
	if (avcodec_open2(context, codec, &options) >= 0 && av_dict_count(options) == 0) {
		frame->format = context->pix_fmt;
		frame->width = context->width;
		frame->height = context->height;
		frame->pts = 0;
		if (av_frame_get_buffer(frame, 32) >= 0 && av_frame_make_writable(frame) >= 0) {
			for (int plane = 0; plane < 3; ++plane) {
				const int height = plane == 0 ? frame->height : frame->height / 2;
				const int width = plane == 0 ? frame->width : frame->width / 2;
				const std::uint16_t value = plane == 0 ? 64U : 512U;
				for (int row = 0; row < height; ++row) {
					auto* samples = reinterpret_cast<std::uint16_t*>(
						frame->data[plane] + row * frame->linesize[plane]
					);
					for (int column = 0; column < width; ++column) samples[column] = value;
				}
			}
			if (avcodec_send_frame(context, frame) >= 0) {
				while (avcodec_receive_packet(context, packet) >= 0) {
					encoded = encoded || packet->size > 0;
					av_packet_unref(packet);
				}
				if (avcodec_send_frame(context, nullptr) >= 0) {
					while (avcodec_receive_packet(context, packet) >= 0) {
						encoded = encoded || packet->size > 0;
						av_packet_unref(packet);
					}
				}
			}
		}
	}
	av_dict_free(&options);
	av_packet_free(&packet);
	av_frame_free(&frame);
	avcodec_free_context(&context);
	return encoded;
}

} // namespace

int main() {
	const bool components = closed_component_set_is_present() && aac_profiles_are_restricted();
	const bool main10 = encode_one_main10_frame();
	std::cout << "{\"components\":" << (components ? "true" : "false")
		<< ",\"x265Main10\":" << (main10 ? "true" : "false") << "}\n";
	return components && main10 ? 0 : 1;
}
