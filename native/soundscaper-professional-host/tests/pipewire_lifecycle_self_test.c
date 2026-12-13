/* SPDX-License-Identifier: AGPL-3.0-only */

/* Use the production callbacks with a mapped graph buffer and no running server. */
#include "pipewire_session.c"

#include <stdarg.h>

#define REQUIRE(condition) do { if (!(condition)) { fprintf(stderr, "PipeWire lifecycle check failed at %d\n", __LINE__); return 1; } } while (0)

static const float waveform[4] = { 0.125f, -0.5f, 0.75f, -0.25f };
static const float *const planes[] = { waveform, waveform };
static struct pw_buffer callback_buffer;
static const char *target_object;
static const char *dont_fallback;

static struct pw_buffer *dequeue(struct pw_stream *stream) { (void)stream; return &callback_buffer; }
static int queue(struct pw_stream *stream, struct pw_buffer *buffer) { (void)stream; (void)buffer; return 0; }

static struct pw_properties *observeStreamProperties(const char *key, ...)
{
	target_object = NULL;
	dont_fallback = NULL;
	va_list arguments;
	va_start(arguments, key);
	while (key != NULL) {
		const char *value = va_arg(arguments, const char *);
		if (strcmp(key, PW_KEY_TARGET_OBJECT) == 0) target_object = value;
		if (strcmp(key, "node.dont-fallback") == 0) dont_fallback = value;
		key = va_arg(arguments, const char *);
	}
	va_end(arguments);
	return NULL;
}

static int checkStreamRoute(soundscaper_device_direction direction, const char *handle,
	int explicit_target, uint32_t exclusive)
{
	soundscaper_pipewire_session session = {0};
	session.direction = direction;
	session.sample_rate = 48000u;
	session.api.properties_new = observeStreamProperties;
	enum pw_stream_flags flags;
	stream_properties(&session, handle, 256u, exclusive, &flags);
	if (explicit_target) {
		REQUIRE(target_object != NULL && strcmp(target_object, handle) == 0);
		REQUIRE(dont_fallback != NULL && strcmp(dont_fallback, "true") == 0);
	} else {
		REQUIRE(target_object == NULL && dont_fallback == NULL);
	}
	enum pw_stream_flags expected = PW_STREAM_FLAG_AUTOCONNECT | PW_STREAM_FLAG_MAP_BUFFERS | PW_STREAM_FLAG_RT_PROCESS;
	if (direction == SOUNDSCAPER_DEVICE_INPUT || explicit_target) expected |= PW_STREAM_FLAG_DONT_RECONNECT;
	if (exclusive) expected |= PW_STREAM_FLAG_EXCLUSIVE | PW_STREAM_FLAG_NO_CONVERT;
	REQUIRE(flags == expected);
	return 0;
}

static void setupCallbacks(soundscaper_pipewire_session *session, soundscaper_device_direction direction)
{
	session->sample_rate = 48000u;
	session->channel_count = 2u;
	session->direction = direction;
	session->api.stream_dequeue_buffer = dequeue;
	session->api.stream_queue_buffer = queue;
	on_state_changed(session, PW_STREAM_STATE_CONNECTING, PW_STREAM_STATE_STREAMING, NULL);
}

static int setup(soundscaper_pipewire_session *session, soundscaper_device_direction direction)
{
	setupCallbacks(session, direction);
	return soundscaper_ring_init(&session->ring, 4u, 2u);
}

static void negotiate(soundscaper_pipewire_session *session, enum spa_audio_format format, uint32_t rate, uint32_t channels)
{
	uint8_t storage[1024];
	struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(storage, sizeof(storage));
	struct spa_audio_info_raw info = { .format = format, .rate = rate, .channels = channels };
	on_param_changed(session, SPA_PARAM_Format, spa_format_audio_raw_build(&builder, SPA_PARAM_Format, &info));
}

struct pw_thread_loop {
	unsigned int wakeups;
};

static void recordGraphSignal(struct pw_thread_loop *loop, bool wait_for_accept)
{
	if (wait_for_accept) abort();
	++loop->wakeups;
}

static int checkNegotiationSignals(void)
{
	soundscaper_pipewire_session session = { .sample_rate = 48000u, .channel_count = 2u };
	struct pw_thread_loop loop = {0};
	session.loop = &loop;
	session.api.thread_loop_signal = recordGraphSignal;
	session.waiting_for_graph = 1;
	on_state_changed(&session, PW_STREAM_STATE_UNCONNECTED, PW_STREAM_STATE_CONNECTING, NULL);
	REQUIRE(loop.wakeups == 0u);
	on_state_changed(&session, PW_STREAM_STATE_CONNECTING, PW_STREAM_STATE_PAUSED, NULL);
	REQUIRE(loop.wakeups == 0u && awaiting_graph(&session));
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	REQUIRE(loop.wakeups == 1u && !awaiting_graph(&session));
	session.waiting_for_graph = 0;
	on_state_changed(&session, PW_STREAM_STATE_PAUSED, PW_STREAM_STATE_STREAMING, NULL);
	REQUIRE(loop.wakeups == 1u);
	atomic_store(&session.connected, 0);
	session.waiting_for_graph = 1;
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	REQUIRE(loop.wakeups == 1u && awaiting_graph(&session));
	on_state_changed(&session, PW_STREAM_STATE_CONNECTING, PW_STREAM_STATE_ERROR, "device unavailable");
	REQUIRE(loop.wakeups == 2u && !awaiting_graph(&session));
	return 0;
}

static int checkNegotiation(struct spa_chunk *chunk)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setup(&session, SOUNDSCAPER_DEVICE_OUTPUT));
	on_param_changed(&session, SPA_PARAM_Format, NULL);
	REQUIRE(atomic_load(&session.negotiated) == PIPEWIRE_FORMAT_PENDING);
	REQUIRE(!atomic_load(&session.lost_device));
	negotiate(&session, SPA_AUDIO_FORMAT_S16, 48000u, 2u);
	REQUIRE(atomic_load(&session.negotiated) == PIPEWIRE_FORMAT_REFUSED);
	REQUIRE(!atomic_load(&session.lost_device));
	char detail[SOUNDSCAPER_AUDIO_MAX_TEXT];
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 44100u, 1u);
	soundscaper_pipewire_format_refusal_detail(detail, atomic_load(&session.refused_geometry), 48000u, 2u);
	REQUIRE(strstr(detail, "offered 44100 Hz with a 1-channel layout") != NULL);
	REQUIRE(strstr(detail, "requires interleaved Float32 at 48000 Hz with a 2-channel layout") != NULL);
	const struct spa_pod malformed = { .size = 0u, .type = SPA_TYPE_Int };
	on_param_changed(&session, SPA_PARAM_Format, &malformed);
	REQUIRE(atomic_load(&session.negotiated) == PIPEWIRE_FORMAT_REFUSED);
	soundscaper_pipewire_format_refusal_detail(detail, atomic_load(&session.refused_geometry), 48000u, 2u);
	REQUIRE(strstr(detail, "refused interleaved Float32 at the requested rate and channel count") != NULL);
	REQUIRE(strstr(detail, "44100") == NULL);
	chunk->size = 8u * sizeof(float);
	on_process(&session);
	REQUIRE(chunk->size == 0u);
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	REQUIRE(atomic_load(&session.negotiated) == PIPEWIRE_FORMAT_EXACT);
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkInvalidatedFormat(float *graph, struct spa_chunk *chunk, const struct spa_pod *format)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setup(&session, SOUNDSCAPER_DEVICE_OUTPUT));
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	on_param_changed(&session, SPA_PARAM_Props, NULL);
	REQUIRE(atomic_load(&session.negotiated) == PIPEWIRE_FORMAT_EXACT);
	on_param_changed(&session, SPA_PARAM_Format, format);
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_DEVICE_LOST);
	chunk->size = 8u * sizeof(float);
	on_process(&session);
	REQUIRE(chunk->size == 0u && chunk->flags == SPA_CHUNK_FLAG_EMPTY && callback_buffer.size == 0u);
	REQUIRE(soundscaper_ring_available(&session.ring) == 8u);
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	on_process(&session);
	for (uint32_t sample = 0u; sample < 8u; ++sample) REQUIRE(graph[sample] == 0.0f);
	REQUIRE(soundscaper_ring_available(&session.ring) == 8u);
	REQUIRE(soundscaper_pipewire_frames(&session) == 0u);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkReconfiguration(struct spa_chunk *chunk, enum spa_audio_format format, uint32_t rate, uint32_t channels)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setup(&session, SOUNDSCAPER_DEVICE_OUTPUT));
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	negotiate(&session, format, rate, channels);
	REQUIRE(atomic_load(&session.negotiated) == PIPEWIRE_FORMAT_REFUSED);
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_DEVICE_LOST);
	chunk->size = 8u * sizeof(float);
	on_process(&session);
	REQUIRE(chunk->size == 0u);
	REQUIRE(soundscaper_ring_available(&session.ring) == 8u);
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_DEVICE_LOST);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkTerminalPlayback(float *graph, struct spa_chunk *chunk)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setup(&session, SOUNDSCAPER_DEVICE_OUTPUT));
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	on_process(&session);
	REQUIRE(soundscaper_pipewire_frames(&session) == 4u);
	REQUIRE(chunk->size == 8u * sizeof(float));
	for (uint32_t sample = 0u; sample < 8u; ++sample) REQUIRE(graph[sample] == waveform[sample / 2u]);

	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	on_state_changed(&session, PW_STREAM_STATE_STREAMING, PW_STREAM_STATE_ERROR, "device unavailable");
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_DEVICE_LOST);
	REQUIRE(soundscaper_ring_available(&session.ring) == 8u);
	on_process(&session);
	for (uint32_t sample = 0u; sample < 8u; ++sample) REQUIRE(graph[sample] == 0.0f);
	REQUIRE(soundscaper_pipewire_frames(&session) == 4u);
	REQUIRE(soundscaper_ring_available(&session.ring) == 8u);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkPlaybackChunkFlags(float *graph, struct spa_chunk *chunk, int32_t previousFlags)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setup(&session, SOUNDSCAPER_DEVICE_OUTPUT));
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	chunk->flags = previousFlags;
	on_process(&session);
	REQUIRE(chunk->size == 8u * sizeof(float));
	for (uint32_t sample = 0u; sample < 8u; ++sample) REQUIRE(graph[sample] == waveform[sample / 2u]);
	REQUIRE(chunk->flags == SPA_CHUNK_FLAG_NONE);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkPlaybackQueuedFrames(struct spa_chunk *chunk)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setup(&session, SOUNDSCAPER_DEVICE_OUTPUT));
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	REQUIRE(soundscaper_pipewire_write(&session, planes, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	callback_buffer.size = 0u;
	callback_buffer.requested = 2u;
	on_process(&session);
	REQUIRE(chunk->size == 4u * sizeof(float));
	REQUIRE(soundscaper_ring_available(&session.ring) == 4u);
	REQUIRE(callback_buffer.size == 2u);

	callback_buffer.requested = 0u;
	on_process(&session);
	REQUIRE(chunk->size == 8u * sizeof(float));
	REQUIRE(callback_buffer.size == 4u);
	REQUIRE(soundscaper_pipewire_frames(&session) == 6u);
	REQUIRE(soundscaper_pipewire_lost_frames(&session) == 2u);

	negotiate(&session, SPA_AUDIO_FORMAT_S16, 48000u, 2u);
	on_process(&session);
	REQUIRE(chunk->size == 0u);
	REQUIRE(chunk->flags == SPA_CHUNK_FLAG_EMPTY);
	REQUIRE(callback_buffer.size == 0u);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkTerminalCapture(void)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setup(&session, SOUNDSCAPER_DEVICE_INPUT));
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	on_state_changed(&session, PW_STREAM_STATE_STREAMING, PW_STREAM_STATE_ERROR, "device unavailable");
	on_process(&session);
	REQUIRE(soundscaper_ring_available(&session.ring) == 0u);
	REQUIRE(soundscaper_pipewire_frames(&session) == 0u);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int setupCapture(soundscaper_pipewire_session *session)
{
	if (!setup(session, SOUNDSCAPER_DEVICE_INPUT)) return 0;
	negotiate(session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);
	return 1;
}

static void captureChunk(soundscaper_pipewire_session *session, void *samples,
	uint32_t mappedBytes, struct spa_chunk *chunk)
{
	struct spa_data data = { .data = samples, .chunk = chunk, .maxsize = mappedBytes };
	struct spa_buffer buffer = { .n_datas = 1u, .datas = &data };
	callback_buffer.buffer = &buffer;
	callback_buffer.requested = 0u;
	on_process(session);
	callback_buffer.buffer = NULL;
}

static int checkMaximumCaptureQuantum(void)
{
	enum { period = 255u, quantum = SOUNDSCAPER_PIPEWIRE_MAX_QUANTUM };
	soundscaper_pipewire_session session = {0};
	setupCallbacks(&session, SOUNDSCAPER_DEVICE_INPUT);
	REQUIRE(init_session_ring(&session, period));
	negotiate(&session, SPA_AUDIO_FORMAT_F32, 48000u, 2u);

	float graph[2u * quantum];
	float left[period], right[period];
	float *destination[] = {left, right};
	struct spa_chunk chunk = { .size = sizeof(graph), .stride = 2u * sizeof(float) };
	uint32_t consumed = 0u;
	for (uint32_t callback = 0u; callback < 2u; ++callback) {
		for (uint32_t frame = 0u; frame < quantum; ++frame) {
			const float sample = (float)(callback * quantum + frame + 1u) / 32768.0f;
			graph[2u * frame] = sample;
			graph[2u * frame + 1u] = -sample;
		}
		captureChunk(&session, graph, sizeof(graph), &chunk);
		REQUIRE(soundscaper_pipewire_lost_frames(&session) == 0u);
		const uint32_t produced = (callback + 1u) * quantum;
		while (produced - consumed >= period) {
			uint64_t lost = 1u;
			REQUIRE(soundscaper_pipewire_read(&session, destination, period, &lost) == SOUNDSCAPER_AUDIO_IO_OK);
			REQUIRE(lost == 0u);
			for (uint32_t frame = 0u; frame < period; ++frame) {
				const float sample = (float)(consumed + frame + 1u) / 32768.0f;
				REQUIRE(left[frame] == sample && right[frame] == -sample);
			}
			consumed += period;
		}
		REQUIRE(soundscaper_ring_available(&session.ring) == 2u * (produced - consumed));
	}
	REQUIRE(soundscaper_pipewire_frames(&session) == 2u * quantum);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkPlaybackReserve(void)
{
	soundscaper_pipewire_session session = {0};
	setupCallbacks(&session, SOUNDSCAPER_DEVICE_OUTPUT);
	REQUIRE(init_session_ring(&session, 32u));
	REQUIRE(session.ring.capacity == 2048u);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkEmptyCapture(void)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setupCapture(&session));
	float stale[] = {0.125f, -0.125f, 0.25f, -0.25f};
	struct spa_chunk chunk = { .size = sizeof(stale), .stride = 8, .flags = SPA_CHUNK_FLAG_EMPTY };
	captureChunk(&session, stale, sizeof(stale), &chunk);
	captureChunk(&session, NULL, sizeof(stale), &chunk);
	float left[4] = {1, 1, 1, 1}, right[4] = {1, 1, 1, 1};
	float *destination[] = {left, right};
	REQUIRE(soundscaper_pipewire_read(&session, destination, 4u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	for (uint32_t frame = 0u; frame < 4u; ++frame) REQUIRE(left[frame] == 0.0f && right[frame] == 0.0f);
	REQUIRE(atomic_load(&session.lost_frames) == 0u);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkCorruptedCapture(uint32_t requestedFrames)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setupCapture(&session));
	float supplied[] = {0.125f, -0.125f, 0.25f, -0.25f};
	struct spa_chunk chunk = { .size = sizeof(supplied), .stride = 8 };
	captureChunk(&session, supplied, sizeof(supplied), &chunk);
	float left[4] = {0}, right[4] = {0};
	float *destination[] = {left, right};
	uint64_t lost = 0u;
	REQUIRE(soundscaper_pipewire_read(&session, destination, 4u, &lost) == SOUNDSCAPER_AUDIO_IO_RECOVERED);
	REQUIRE(lost == 4u && left[0] == 0.0f && right[0] == 0.0f);
	REQUIRE(soundscaper_ring_available(&session.ring) == 4u);
	chunk.flags = SPA_CHUNK_FLAG_CORRUPTED;
	captureChunk(&session, supplied, sizeof(supplied), &chunk);
	REQUIRE(atomic_load(&session.lost_frames) == 2u);
	chunk.flags = SPA_CHUNK_FLAG_NONE;
	captureChunk(&session, supplied, sizeof(supplied), &chunk);
	REQUIRE(atomic_load(&session.lost_frames) == 4u);
	REQUIRE(soundscaper_pipewire_frames(&session) == 6u);
	const soundscaper_audio_io_status status = requestedFrames == 2u
		? SOUNDSCAPER_AUDIO_IO_OK : SOUNDSCAPER_AUDIO_IO_RECOVERED;
	REQUIRE(soundscaper_pipewire_read(&session, destination, requestedFrames, &lost) == status);
	REQUIRE(lost == requestedFrames - 2u);
	REQUIRE(left[0] == supplied[0] && right[0] == supplied[1] && left[1] == supplied[2] && right[1] == supplied[3]);
	REQUIRE(left[2] == 0.0f && right[2] == 0.0f && left[3] == 0.0f && right[3] == 0.0f);
	REQUIRE(soundscaper_ring_available(&session.ring) == 0u);
	REQUIRE(soundscaper_pipewire_read(&session, destination, 2u, &lost) == SOUNDSCAPER_AUDIO_IO_RECOVERED && lost == 2u);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkPaddedCapture(uint32_t readableBytes, uint32_t bufferCycles)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setupCapture(&session));
	/* A nonzero offset and an unaligned base also exercise byte-wise PCM copying. */
	float samples[] = {0.125f, -0.125f, 7.0f, -7.0f, 0.25f, -0.25f, 8.0f, -8.0f};
	uint8_t storage[sizeof(samples) + 1u];
	memcpy(storage + 1u, samples, readableBytes);
	const uint32_t mappedBytes = readableBytes + 1u;
	struct spa_chunk chunk = { .offset = bufferCycles * mappedBytes + 1u, .size = sizeof(storage), .stride = 16 };
	captureChunk(&session, storage, mappedBytes, &chunk);
	REQUIRE(soundscaper_pipewire_frames(&session) == 2u);
	float left[2] = {0}, right[2] = {0};
	float *destination[] = {left, right};
	REQUIRE(soundscaper_pipewire_read(&session, destination, 2u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	REQUIRE(left[0] == samples[0] && right[0] == samples[1] && left[1] == samples[4] && right[1] == samples[5]);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkUnmappedCapture(void)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setupCapture(&session));
	struct spa_chunk chunk = { .offset = UINT32_MAX, .size = 32u, .stride = 8, .flags = SPA_CHUNK_FLAG_EMPTY };
	captureChunk(&session, NULL, 0u, &chunk);
	REQUIRE(soundscaper_pipewire_frames(&session) == 0u);
	REQUIRE(soundscaper_pipewire_lost_frames(&session) == 0u);
	REQUIRE(soundscaper_ring_available(&session.ring) == 0u);
	soundscaper_ring_release(&session.ring);
	return 0;
}

static int checkWrappedCapture(uint32_t offset, uint32_t stride, uint32_t publishedBytes)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setupCapture(&session));
	const float samples[] = {0.125f, -0.125f, 0.25f, -0.25f, 0.5f, -0.5f};
	const uint32_t frameBytes = 2u * sizeof(float);
	const uint32_t readableBytes = 2u * stride + frameBytes;
	uint8_t storage[40];
	const uint8_t *pcm = (const uint8_t *)samples;
	memset(storage, 0xff, sizeof(storage));
	for (uint32_t frame = 0u; frame < 3u; ++frame) {
		for (uint32_t byte = 0u; byte < frameBytes; ++byte) {
			storage[(offset + frame * stride + byte) % readableBytes] = pcm[frame * frameBytes + byte];
		}
	}
	atomic_store(&session.ring.read, session.ring.capacity - 2u);
	atomic_store(&session.ring.write, session.ring.capacity - 2u);
	struct spa_chunk chunk = {
		.offset = 2u * readableBytes + offset,
		.size = publishedBytes,
		.stride = (int32_t)stride,
	};
	captureChunk(&session, storage, readableBytes, &chunk);
	REQUIRE(soundscaper_pipewire_frames(&session) == 3u);
	REQUIRE(soundscaper_pipewire_lost_frames(&session) == 0u);
	float left[3] = {0}, right[3] = {0};
	float *destination[] = {left, right};
	REQUIRE(soundscaper_pipewire_read(&session, destination, 3u, NULL) == SOUNDSCAPER_AUDIO_IO_OK);
	for (uint32_t frame = 0u; frame < 3u; ++frame) {
		REQUIRE(left[frame] == samples[2u * frame] && right[frame] == samples[2u * frame + 1u]);
	}
	soundscaper_ring_release(&session.ring);
	return 0;
}

int main(void)
{
	float graph[8] = {0};
	struct spa_chunk chunk = {0};
	struct spa_data data = { .data = graph, .chunk = &chunk, .maxsize = sizeof(graph) };
	struct spa_buffer buffer = { .n_datas = 1u, .datas = &data };
	callback_buffer.buffer = &buffer;
	callback_buffer.requested = 4;
	const int lifecycle = checkNegotiationSignals() || checkNegotiation(&chunk)
		|| checkReconfiguration(&chunk, SPA_AUDIO_FORMAT_S16, 48000u, 2u)
		|| checkReconfiguration(&chunk, SPA_AUDIO_FORMAT_F32, 44100u, 2u)
		|| checkReconfiguration(&chunk, SPA_AUDIO_FORMAT_F32, 48000u, 1u)
		|| checkTerminalPlayback(graph, &chunk) || checkTerminalCapture();
	const struct spa_pod unsupported = { .type = SPA_TYPE_None };
	const int withdrawnFormat = checkInvalidatedFormat(graph, &chunk, NULL);
	const int malformedFormat = checkInvalidatedFormat(graph, &chunk, &unsupported);
	const int cleanPlayback = checkPlaybackChunkFlags(graph, &chunk, SPA_CHUNK_FLAG_NONE);
	const int emptyPlayback = checkPlaybackChunkFlags(graph, &chunk, SPA_CHUNK_FLAG_EMPTY);
	const int corruptPlayback = checkPlaybackChunkFlags(graph, &chunk, SPA_CHUNK_FLAG_CORRUPTED);
	const int queuedFrames = checkPlaybackQueuedFrames(&chunk);
	const int captureQuantum = checkMaximumCaptureQuantum();
	const int playbackReserve = checkPlaybackReserve();
	const int empty = checkEmptyCapture();
	const int corrupt = checkCorruptedCapture(2u) || checkCorruptedCapture(4u);
	const int padded = checkPaddedCapture(32u, 0u);
	const int truncatedPadding = checkPaddedCapture(24u, 0u);
	const int wrappedOffset = checkPaddedCapture(24u, 2u);
	const int unmapped = checkUnmappedCapture();
	const int wrappedFrames = checkWrappedCapture(16u, 8u, 24u);
	const int splitFrame = checkWrappedCapture(15u, 8u, UINT32_MAX);
	const int wrappedPadding = checkWrappedCapture(25u, 16u, 40u);
	const int routes = checkStreamRoute(SOUNDSCAPER_DEVICE_INPUT, "@DEFAULT_SOURCE@", 0, 0u)
		|| checkStreamRoute(SOUNDSCAPER_DEVICE_OUTPUT, "@DEFAULT_SINK@", 0, 0u)
		|| checkStreamRoute(SOUNDSCAPER_DEVICE_INPUT, "fixture.source", 1, 0u)
		|| checkStreamRoute(SOUNDSCAPER_DEVICE_OUTPUT, "fixture.sink", 1, 0u)
		|| checkStreamRoute(SOUNDSCAPER_DEVICE_OUTPUT, "1234", 1, 1u);
	return lifecycle || withdrawnFormat || malformedFormat || cleanPlayback || emptyPlayback || corruptPlayback || queuedFrames
		|| captureQuantum || playbackReserve || empty || corrupt || padded || truncatedPadding || wrappedOffset || unmapped
		|| wrappedFrames || splitFrame || wrappedPadding || routes;
}
