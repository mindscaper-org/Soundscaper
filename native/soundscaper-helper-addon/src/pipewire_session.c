/* SPDX-License-Identifier: AGPL-3.0-only */

#include "pipewire_session.h"

#include "audio_ring.h"
#include "pipewire_api.h"

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#if SOUNDSCAPER_HAS_PIPEWIRE
#include "pipewire_format.h"
#endif

#define SOUNDSCAPER_PIPEWIRE_MAX_QUANTUM 8192u
/* How long an open waits for the graph to answer the connect it queued. Past
 * this the answer is that there was none, which is a refusal and not a session. */
#define SOUNDSCAPER_PIPEWIRE_NEGOTIATION_MS 2000u
#define SOUNDSCAPER_PIPEWIRE_POLL_MS 2u
#define SOUNDSCAPER_PIPEWIRE_CAPTURE_GRACE_MS 100u
#define SOUNDSCAPER_PIPEWIRE_DEFAULT_SINK "@DEFAULT_SINK@"
#define SOUNDSCAPER_PIPEWIRE_DEFAULT_SOURCE "@DEFAULT_SOURCE@"

struct soundscaper_pipewire_session {
#if SOUNDSCAPER_HAS_PIPEWIRE
	pipewire_api api;
	struct pw_thread_loop *loop;
	struct pw_stream *stream;
	struct spa_hook listener;
	int waiting_for_graph; /* Protected by the thread-loop lock while started. */
#endif
	soundscaper_sample_ring ring;
	soundscaper_device_direction direction;
	uint32_t channel_count;
	uint32_t sample_rate;
	uint32_t capture_wait_ms;
	atomic_uint_least64_t frames;
	atomic_uint_least64_t lost_frames;
	atomic_int lost_device;
	/* Only the loop thread can confirm the requested PCM format. */
	atomic_int negotiated;
	atomic_uint_least64_t refused_geometry;
	atomic_int connected;
	int closed;
};

static void set_text(char *destination, const char *source)
{
	destination[0] = '\0';
	if (source == NULL) return;
	size_t length = strlen(source);
	if (length >= SOUNDSCAPER_AUDIO_MAX_TEXT) length = SOUNDSCAPER_AUDIO_MAX_TEXT - 1u;
	memcpy(destination, source, length);
	destination[length] = '\0';
}

#if SOUNDSCAPER_HAS_PIPEWIRE

static uint64_t monotonic_ms(void)
{
	struct timespec now;
	clock_gettime(CLOCK_MONOTONIC, &now);
	return (uint64_t)now.tv_sec * 1000u + (uint64_t)now.tv_nsec / 1000000u;
}

static int init_session_ring(soundscaper_pipewire_session *session, uint32_t period_frames)
{
	/* A capture quantum can arrive while a partial transport block is still buffered. */
	const uint32_t minimum_frames = session->direction == SOUNDSCAPER_DEVICE_INPUT
		? SOUNDSCAPER_PIPEWIRE_MAX_QUANTUM + period_frames - 1u : 0u;
	return soundscaper_ring_init_with_minimum(&session->ring, period_frames, session->channel_count, minimum_frames);
}

static void capture_graph_buffer(soundscaper_pipewire_session *session, const struct spa_data *data)
{
	const struct spa_chunk *chunk = data->chunk;
	const uint32_t frame_bytes = sizeof(float) * session->channel_count;
	const uint32_t stride = chunk->stride == 0 ? frame_bytes : (uint32_t)chunk->stride;
	if (chunk->stride < 0 || stride < frame_bytes) {
		atomic_store_explicit(&session->lost_device, 1, memory_order_release);
		return;
	}
	const uint32_t maxsize = data->maxsize;
	if (maxsize == 0u) return;
	/* SPA chunks can wrap, with at most one mapped buffer's worth of bytes. */
	const uint32_t offset = chunk->offset < maxsize ? chunk->offset : chunk->offset % maxsize;
	const uint32_t readable = chunk->size < maxsize ? chunk->size : maxsize;
	/* A final audio frame can end before its trailing padding. */
	const uint32_t frames = readable / stride + (readable % stride >= frame_bytes);
	if (frames == 0u) return;
	const int empty = (chunk->flags & SPA_CHUNK_FLAG_EMPTY) != 0;
	uint32_t moved = 0u;
	/* Drain the buffered prefix after a gap without appending later samples. */
	if (!(chunk->flags & SPA_CHUNK_FLAG_CORRUPTED) && (empty || data->data != NULL)
		&& atomic_load_explicit(&session->lost_frames, memory_order_relaxed) == 0u) {
		const uint32_t pcm_end = (frames - 1u) * stride + frame_bytes;
		if (!empty && pcm_end > maxsize - offset) {
			moved = soundscaper_ring_push_interleaved_wrapped(&session->ring, data->data,
				maxsize, offset, frames, stride);
		} else {
			const uint8_t *source = empty ? NULL : (const uint8_t *)data->data + offset;
			moved = soundscaper_ring_push_interleaved(&session->ring, source, frames, stride);
		}
	}
	if (moved < frames) atomic_fetch_add_explicit(&session->lost_frames, frames - moved, memory_order_release);
	atomic_fetch_add_explicit(&session->frames, frames, memory_order_relaxed);
}

/*
 * PipeWire's realtime thread. No allocation, no locks, no syscalls: it moves
 * interleaved samples between the mapped graph buffer and the ring and returns.
 * Starvation is counted rather than concealed — the graph has already consumed
 * that quantum, so the only honest response is to record what was missed.
 */
static void on_process(void *data)
{
	soundscaper_pipewire_session *session = data;
	struct pw_buffer *buffer = session->api.stream_dequeue_buffer(session->stream);
	if (buffer == NULL) return;
	struct spa_data *datas = buffer->buffer->datas;
	float *samples = datas[0].data;
	const int playback = session->direction == SOUNDSCAPER_DEVICE_OUTPUT;
	const int exact = atomic_load_explicit(&session->negotiated, memory_order_acquire) == PIPEWIRE_FORMAT_EXACT;
	if (!exact || datas[0].chunk == NULL || (playback && samples == NULL)) {
		if (playback) {
			buffer->size = 0u;
			if (datas[0].chunk != NULL) {
				datas[0].chunk->size = 0u;
				datas[0].chunk->flags = SPA_CHUNK_FLAG_EMPTY;
			}
		}
		session->api.stream_queue_buffer(session->stream, buffer);
		return;
	}
	if (playback) {
		const uint32_t stride = sizeof(float) * session->channel_count;
		uint32_t frames = datas[0].maxsize / stride;
		if (buffer->requested != 0u && buffer->requested < frames) frames = (uint32_t)buffer->requested;
		const uint32_t wanted = frames * session->channel_count;
		const int lost = atomic_load_explicit(&session->lost_device, memory_order_acquire);
		const uint32_t moved = lost ? 0u : soundscaper_ring_pop(&session->ring, samples, wanted);
		if (lost || atomic_load_explicit(&session->lost_device, memory_order_acquire)) {
			memset(samples, 0, wanted * sizeof(float));
		} else {
			if (moved < wanted) {
				memset(samples + moved, 0, (wanted - moved) * sizeof(float));
				atomic_fetch_add_explicit(&session->lost_frames,
					(wanted - moved) / session->channel_count, memory_order_relaxed);
			}
			atomic_fetch_add_explicit(&session->frames, frames, memory_order_relaxed);
		}
		datas[0].chunk->offset = 0;
		datas[0].chunk->stride = (int32_t)stride;
		datas[0].chunk->size = wanted * sizeof(float);
		datas[0].chunk->flags = SPA_CHUNK_FLAG_NONE;
		buffer->size = frames;
	} else if (!atomic_load_explicit(&session->lost_device, memory_order_acquire)) {
		capture_graph_buffer(session, &datas[0]);
	}
	session->api.stream_queue_buffer(session->stream, buffer);
}

static int awaiting_graph(const void *data)
{
	const soundscaper_pipewire_session *session = data;
	return !atomic_load_explicit(&session->lost_device, memory_order_acquire)
		&& (atomic_load_explicit(&session->negotiated, memory_order_acquire) == PIPEWIRE_FORMAT_PENDING
			|| !atomic_load_explicit(&session->connected, memory_order_acquire));
}

static void signal_graph_completion(soundscaper_pipewire_session *session)
{
	if (session->waiting_for_graph && !awaiting_graph(session)) session->api.thread_loop_signal(session->loop, false);
}

static void on_state_changed(void *data, enum pw_stream_state old, enum pw_stream_state state, const char *error)
{
	(void)old;
	(void)error;
	soundscaper_pipewire_session *session = data;
	/* An errored or unconnected stream is device loss. It is latched rather
	 * than acted on here: this runs on the loop thread, and what to do about a
	 * lost device is the caller's decision about recorded audio. */
	if (state == PW_STREAM_STATE_ERROR || state == PW_STREAM_STATE_UNCONNECTED) {
		atomic_store_explicit(&session->lost_device, 1, memory_order_release);
	} else if (state == PW_STREAM_STATE_PAUSED || state == PW_STREAM_STATE_STREAMING) {
		atomic_store_explicit(&session->connected, 1, memory_order_release);
	} else return;
	signal_graph_completion(session);
}

/*
 * The graph's answer to the format that was asked for. It arrives on the loop
 * thread some time after the connect returned, and it is the only thing that
 * can be reported as granted.
 */
static void on_param_changed(void *data, uint32_t id, const struct spa_pod *param)
{
	soundscaper_pipewire_session *session = data;
	if (id != SPA_PARAM_Format) return;
	const soundscaper_pipewire_format format = soundscaper_pipewire_read_format(param, session->sample_rate, session->channel_count);
	if (format.status != PIPEWIRE_FORMAT_EXACT
		&& atomic_load_explicit(&session->negotiated, memory_order_relaxed) == PIPEWIRE_FORMAT_EXACT) {
		atomic_store_explicit(&session->lost_device, 1, memory_order_release);
	}
	if (format.status == PIPEWIRE_FORMAT_REFUSED) {
		atomic_store_explicit(&session->refused_geometry, format.refused_geometry, memory_order_relaxed);
	}
	atomic_store_explicit(&session->negotiated, format.status, memory_order_release);
	signal_graph_completion(session);
}

static struct pw_properties *stream_properties(const soundscaper_pipewire_session *session,
	const char *device_handle, uint32_t period_frames, uint32_t exclusive_requested, enum pw_stream_flags *flags)
{
	const int capture = session->direction == SOUNDSCAPER_DEVICE_INPUT;
	const char *default_handle = capture ? SOUNDSCAPER_PIPEWIRE_DEFAULT_SOURCE : SOUNDSCAPER_PIPEWIRE_DEFAULT_SINK;
	const int explicit_target = strcmp(device_handle, default_handle) != 0;
	*flags = PW_STREAM_FLAG_AUTOCONNECT | PW_STREAM_FLAG_MAP_BUFFERS | PW_STREAM_FLAG_RT_PROCESS;
	/* Capture ends on source loss. WirePlumber 0.4 also uses this flag to
	 * refuse substitution for a missing named target. */
	if (capture || explicit_target) *flags |= PW_STREAM_FLAG_DONT_RECONNECT;
	/* An exclusive stream must also forbid resampling and remixing. */
	if (exclusive_requested) *flags |= PW_STREAM_FLAG_EXCLUSIVE | PW_STREAM_FLAG_NO_CONVERT;
	char latency[64];
	snprintf(latency, sizeof(latency), "%u/%u", period_frames, session->sample_rate);
	/* The default has no target property. A named target must exist. */
	return session->api.properties_new(
		PW_KEY_MEDIA_TYPE, "Audio",
		PW_KEY_MEDIA_CATEGORY, capture ? "Capture" : "Playback",
		PW_KEY_MEDIA_ROLE, "Production",
		PW_KEY_NODE_NAME, "Soundscaper",
		PW_KEY_NODE_LATENCY, latency,
		explicit_target ? PW_KEY_TARGET_OBJECT : NULL, device_handle,
		"node.dont-fallback", "true",
		NULL);
}

static const struct pw_stream_events STREAM_EVENTS = {
	.version = PW_VERSION_STREAM_EVENTS,
	.state_changed = on_state_changed,
	.param_changed = on_param_changed,
	.process = on_process,
};

#endif /* SOUNDSCAPER_HAS_PIPEWIRE */

void soundscaper_pipewire_enumerate(soundscaper_backend_inventory *inventory)
{
	if (inventory == NULL) return;
	memset(inventory, 0, sizeof(*inventory));
#if SOUNDSCAPER_HAS_PIPEWIRE
	pipewire_api api;
	if (!load_pipewire(&api)) {
		inventory->status = SOUNDSCAPER_BACKEND_LIBRARY_ABSENT;
		set_text(inventory->detail, "libpipewire could not be loaded on this system.");
		return;
	}
	api.init(NULL, NULL);
	struct pw_thread_loop *loop = api.thread_loop_new("soundscaper-discovery", NULL);
	if (loop == NULL || api.thread_loop_start(loop) < 0) {
		if (loop != NULL) api.thread_loop_destroy(loop);
		api.deinit();
		dlclose(api.library);
		inventory->status = SOUNDSCAPER_BACKEND_SERVER_ABSENT;
		set_text(inventory->detail, "The PipeWire loop could not be started.");
		return;
	}
	/*
	 * Starting a loop proves nothing: it succeeds with no server anywhere. The
	 * only honest liveness check is connecting a core, so discovery does that
	 * and disconnects again. It never starts a server the user did not ask for.
	 */
	api.thread_loop_lock(loop);
	struct pw_context *context = api.context_new(api.thread_loop_get_loop(loop), NULL, 0u);
	struct pw_core *core = context == NULL ? NULL : api.context_connect(context, NULL, 0u);
	const int connected = core != NULL;
	if (core != NULL) api.core_disconnect(core);
	if (context != NULL) api.context_destroy(context);
	api.thread_loop_unlock(loop);
	api.thread_loop_stop(loop);
	api.thread_loop_destroy(loop);
	api.deinit();
	dlclose(api.library);
	if (!connected) {
		inventory->status = SOUNDSCAPER_BACKEND_SERVER_ABSENT;
		set_text(inventory->detail, "No PipeWire server is running; discovery does not start one.");
		return;
	}
	/*
	 * The session manager owns device naming, and asking the registry for it is
	 * a second async round trip. The default sink and source are the two the
	 * user has actually chosen, so they are published by their well-known names
	 * and the rest is left to the session manager rather than duplicated here.
	 */
	inventory->status = SOUNDSCAPER_BACKEND_AVAILABLE;
	inventory->device_count = 2u;
	set_text(inventory->devices[0].handle, SOUNDSCAPER_PIPEWIRE_DEFAULT_SINK);
	set_text(inventory->devices[0].label, "Default output (PipeWire)");
	inventory->devices[0].direction = SOUNDSCAPER_DEVICE_OUTPUT;
	set_text(inventory->devices[1].handle, SOUNDSCAPER_PIPEWIRE_DEFAULT_SOURCE);
	set_text(inventory->devices[1].label, "Default input (PipeWire)");
	inventory->devices[1].direction = SOUNDSCAPER_DEVICE_INPUT;
#else
	inventory->status = SOUNDSCAPER_BACKEND_UNSUPPORTED_PLATFORM;
	set_text(inventory->detail, "This target does not implement the PipeWire backend.");
#endif
}

soundscaper_audio_open_status soundscaper_pipewire_open(
	const char *device_handle,
	soundscaper_device_direction direction,
	uint32_t exclusive_requested,
	uint32_t sample_rate,
	uint32_t period_frames,
	uint32_t channel_count,
	soundscaper_pipewire_session **out_session,
	soundscaper_audio_granted *granted)
{
	if (out_session == NULL || granted == NULL) return SOUNDSCAPER_AUDIO_OPEN_INVALID_REQUEST;
	*out_session = NULL;
	memset(granted, 0, sizeof(*granted));
	if (device_handle == NULL || device_handle[0] == '\0'
		|| channel_count == 0u || channel_count > SOUNDSCAPER_AUDIO_MAX_CHANNELS
		|| period_frames == 0u || period_frames > SOUNDSCAPER_PIPEWIRE_MAX_QUANTUM
		|| sample_rate < 8000u || sample_rate > 768000u
		|| direction == SOUNDSCAPER_DEVICE_DUPLEX) {
		set_text(granted->detail, "The open request is outside the admitted bounds, or asks for duplex.");
		return SOUNDSCAPER_AUDIO_OPEN_INVALID_REQUEST;
	}
#if SOUNDSCAPER_HAS_PIPEWIRE
	soundscaper_pipewire_session *session = calloc(1u, sizeof(*session));
	if (session == NULL) return SOUNDSCAPER_AUDIO_OPEN_INVALID_REQUEST;
	if (!load_pipewire(&session->api)) {
		free(session);
		set_text(granted->detail, "libpipewire could not be loaded on this system.");
		return SOUNDSCAPER_AUDIO_OPEN_BACKEND_UNAVAILABLE;
	}
	session->direction = direction;
	session->channel_count = channel_count;
	session->sample_rate = sample_rate;
	atomic_init(&session->frames, 0u);
	atomic_init(&session->lost_frames, 0u);
	atomic_init(&session->lost_device, 0);
	atomic_init(&session->negotiated, PIPEWIRE_FORMAT_PENDING);
	atomic_init(&session->refused_geometry, 0u);
	atomic_init(&session->connected, 0);
	if (!init_session_ring(session, period_frames)) {
		dlclose(session->api.library);
		free(session);
		return SOUNDSCAPER_AUDIO_OPEN_INVALID_REQUEST;
	}

	session->api.init(NULL, NULL);
	session->loop = session->api.thread_loop_new("soundscaper-audio", NULL);
	if (session->loop == NULL) {
		soundscaper_pipewire_close(session);
		set_text(granted->detail, "No PipeWire server is running.");
		return SOUNDSCAPER_AUDIO_OPEN_DEVICE_UNAVAILABLE;
	}
	enum pw_stream_flags flags;
	struct pw_properties *properties = stream_properties(session, device_handle, period_frames, exclusive_requested, &flags);
	session->stream = session->api.stream_new_simple(
		session->api.thread_loop_get_loop(session->loop), "Soundscaper", properties, &STREAM_EVENTS, session);
	if (session->stream == NULL) {
		soundscaper_pipewire_close(session);
		set_text(granted->detail, "The PipeWire stream could not be created.");
		return SOUNDSCAPER_AUDIO_OPEN_DEVICE_UNAVAILABLE;
	}

	uint8_t pod_buffer[1024];
	struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(pod_buffer, sizeof(pod_buffer));
	struct spa_audio_info_raw info = {
		.format = SPA_AUDIO_FORMAT_F32,
		.rate = sample_rate,
		.channels = channel_count,
	};
	const struct spa_pod *params[1] = {
		spa_format_audio_raw_build(&builder, SPA_PARAM_EnumFormat, &info),
	};
	const int connected = session->api.stream_connect(
		session->stream,
		direction == SOUNDSCAPER_DEVICE_OUTPUT ? PW_DIRECTION_OUTPUT : PW_DIRECTION_INPUT,
		PW_ID_ANY, flags, params, 1u);
	if (connected < 0) {
		soundscaper_pipewire_close(session);
		set_text(granted->detail, exclusive_requested
			? "PipeWire refused exclusive access to that node."
			: "PipeWire refused the requested audio format.");
		return exclusive_requested ? SOUNDSCAPER_AUDIO_OPEN_MODE_REFUSED : SOUNDSCAPER_AUDIO_OPEN_FORMAT_REFUSED;
	}
	if (session->api.thread_loop_start(session->loop) < 0) {
		soundscaper_pipewire_close(session);
		set_text(granted->detail, "The PipeWire loop could not be started.");
		return SOUNDSCAPER_AUDIO_OPEN_DEVICE_UNAVAILABLE;
	}
	/* `pw_stream_connect` only queues the request: whether a node exists, and
	 * what format it took, arrives later on the loop thread. Reporting the
	 * request as the outcome here is what turns a refusal into a session that
	 * fails much later as device loss, with the backup candidate never tried. */
	wait_for_pipewire_graph(&session->api, session->loop, awaiting_graph, session, &session->waiting_for_graph,
		SOUNDSCAPER_PIPEWIRE_NEGOTIATION_MS, SOUNDSCAPER_PIPEWIRE_POLL_MS);
	if (atomic_load_explicit(&session->lost_device, memory_order_acquire)) {
		soundscaper_pipewire_close(session);
		set_text(granted->detail, "The PipeWire node failed while the stream was being negotiated.");
		return SOUNDSCAPER_AUDIO_OPEN_DEVICE_UNAVAILABLE;
	}
	const int negotiated = atomic_load_explicit(&session->negotiated, memory_order_acquire);
	if (negotiated == PIPEWIRE_FORMAT_PENDING
		|| !atomic_load_explicit(&session->connected, memory_order_acquire)) {
		soundscaper_pipewire_close(session);
		set_text(granted->detail, "The PipeWire graph did not finish negotiating this stream.");
		return SOUNDSCAPER_AUDIO_OPEN_DEVICE_UNAVAILABLE;
	}
	if (negotiated != PIPEWIRE_FORMAT_EXACT) {
		const uint64_t offered = atomic_load_explicit(&session->refused_geometry, memory_order_relaxed);
		soundscaper_pipewire_format_refusal_detail(granted->detail, offered, sample_rate, channel_count);
		soundscaper_pipewire_close(session);
		return SOUNDSCAPER_AUDIO_OPEN_FORMAT_REFUSED;
	}
	/* The graph can run with a larger quantum than the transport packet. */
	session->capture_wait_ms = SOUNDSCAPER_PIPEWIRE_CAPTURE_GRACE_MS
		+ (SOUNDSCAPER_PIPEWIRE_MAX_QUANTUM * 1000u + sample_rate - 1u) / sample_rate;
	granted->sample_rate = sample_rate;
	granted->period_frames = period_frames;
	granted->channel_count = channel_count;
	/* NO_CONVERT accompanies an exclusive request, so a format that came back
	 * unchanged is the graph saying it put nothing in the path. */
	granted->exclusive = exclusive_requested ? 1u : 0u;
	set_text(granted->device_name, device_handle);
	/* The quantum is a request until the graph runs. Callers that need the
	 * granted value read it back from the session after the first block. */
	set_text(granted->detail, "The quantum is negotiated by the graph; the granted value is observed, not assumed.");
	*out_session = session;
	return SOUNDSCAPER_AUDIO_OPEN_OK;
#else
	(void)exclusive_requested;
	set_text(granted->detail, "This target does not implement the PipeWire backend.");
	return SOUNDSCAPER_AUDIO_OPEN_NOT_IMPLEMENTED;
#endif
}

void soundscaper_pipewire_close(soundscaper_pipewire_session *session)
{
	if (session == NULL || session->closed) return;
	session->closed = 1;
#if SOUNDSCAPER_HAS_PIPEWIRE
	/* Stop the loop before destroying the stream: the realtime callback holds
	 * the ring, and tearing that out from under it is a use-after-free. */
	if (session->loop != NULL) session->api.thread_loop_stop(session->loop);
	if (session->stream != NULL) session->api.stream_destroy(session->stream);
	if (session->loop != NULL) session->api.thread_loop_destroy(session->loop);
	if (session->api.library != NULL) {
		session->api.deinit();
		dlclose(session->api.library);
	}
#endif
	soundscaper_ring_release(&session->ring);
	free(session);
}

static soundscaper_audio_io_status transfer_status(
	soundscaper_pipewire_session *session,
	uint32_t wanted,
	uint32_t moved,
	uint64_t *out_lost_frames)
{
	if (atomic_load_explicit(&session->lost_device, memory_order_acquire)) {
		return SOUNDSCAPER_AUDIO_IO_DEVICE_LOST;
	}
	if (moved < wanted) {
		if (out_lost_frames != NULL) *out_lost_frames = wanted - moved;
		return SOUNDSCAPER_AUDIO_IO_RECOVERED;
	}
	return SOUNDSCAPER_AUDIO_IO_OK;
}

soundscaper_audio_io_status soundscaper_pipewire_write(
	soundscaper_pipewire_session *session,
	const float *const *channels,
	uint32_t frame_count,
	uint64_t *out_lost_frames)
{
	if (out_lost_frames != NULL) *out_lost_frames = 0u;
	if (session == NULL || session->closed) return SOUNDSCAPER_AUDIO_IO_CLOSED;
	if (session->direction != SOUNDSCAPER_DEVICE_OUTPUT) return SOUNDSCAPER_AUDIO_IO_WRONG_DIRECTION;
	if (channels == NULL || frame_count == 0u || frame_count > SOUNDSCAPER_PIPEWIRE_MAX_QUANTUM) {
		return SOUNDSCAPER_AUDIO_IO_INVALID_BLOCK;
	}
	for (uint32_t channel = 0u; channel < session->channel_count; channel += 1u) {
		if (channels[channel] == NULL) return SOUNDSCAPER_AUDIO_IO_INVALID_BLOCK;
	}
	if (atomic_load_explicit(&session->lost_device, memory_order_acquire)) return SOUNDSCAPER_AUDIO_IO_DEVICE_LOST;
	const uint32_t moved = soundscaper_ring_push_planar(&session->ring, channels, frame_count);
	return transfer_status(session, frame_count, moved, out_lost_frames);
}

soundscaper_audio_io_status soundscaper_pipewire_read(
	soundscaper_pipewire_session *session,
	float *const *channels,
	uint32_t frame_count,
	uint64_t *out_lost_frames)
{
	if (out_lost_frames != NULL) *out_lost_frames = 0u;
	if (session == NULL || session->closed) return SOUNDSCAPER_AUDIO_IO_CLOSED;
	if (session->direction != SOUNDSCAPER_DEVICE_INPUT) return SOUNDSCAPER_AUDIO_IO_WRONG_DIRECTION;
	if (channels == NULL || frame_count == 0u || frame_count > SOUNDSCAPER_PIPEWIRE_MAX_QUANTUM) {
		return SOUNDSCAPER_AUDIO_IO_INVALID_BLOCK;
	}
	for (uint32_t channel = 0u; channel < session->channel_count; channel += 1u) {
		if (channels[channel] == NULL) return SOUNDSCAPER_AUDIO_IO_INVALID_BLOCK;
	}
#if SOUNDSCAPER_HAS_PIPEWIRE
	const uint32_t wanted = frame_count * session->channel_count;
	/* A burst of capture credits can arrive between graph callbacks. Wait on
	 * the job thread for a full block before consuming any of its samples. */
	if (soundscaper_ring_available(&session->ring) < wanted && wanted <= session->ring.capacity) {
		const uint64_t deadline = monotonic_ms() + session->capture_wait_ms;
		const struct timespec delay = { .tv_nsec = SOUNDSCAPER_PIPEWIRE_POLL_MS * 1000000L };
		while (!atomic_load_explicit(&session->lost_device, memory_order_acquire)
			&& atomic_load_explicit(&session->lost_frames, memory_order_acquire) == 0u
			&& soundscaper_ring_available(&session->ring) < wanted && monotonic_ms() < deadline) {
			nanosleep(&delay, NULL);
		}
	}
#endif
	if (atomic_load_explicit(&session->lost_device, memory_order_acquire)) return SOUNDSCAPER_AUDIO_IO_DEVICE_LOST;
	uint32_t moved = soundscaper_ring_pop_planar(&session->ring, channels, frame_count);
	if (moved == 0u && atomic_load_explicit(&session->lost_frames, memory_order_acquire) != 0u) {
		/* The producer has stopped appending. Return the final valid prefix. */
		const uint32_t available = soundscaper_ring_available(&session->ring) / session->channel_count;
		const uint32_t prefix = available < frame_count ? available : frame_count;
		if (prefix != 0u) moved = soundscaper_ring_pop_planar(&session->ring, channels, prefix);
	}
	return transfer_status(session, frame_count, moved, out_lost_frames);
}

uint64_t soundscaper_pipewire_frames(const soundscaper_pipewire_session *session)
{
	return session == NULL ? 0u : atomic_load_explicit(&session->frames, memory_order_relaxed);
}

uint64_t soundscaper_pipewire_lost_frames(const soundscaper_pipewire_session *session)
{
	return session == NULL ? 0u : atomic_load_explicit(&session->lost_frames, memory_order_relaxed);
}
