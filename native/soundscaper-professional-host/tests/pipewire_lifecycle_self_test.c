/* SPDX-License-Identifier: AGPL-3.0-only */

/* Use the production callbacks with a mapped graph buffer and no running server. */
#include "pipewire_session.c"

#define REQUIRE(condition) do { if (!(condition)) { fprintf(stderr, "PipeWire lifecycle check failed at %d\n", __LINE__); return 1; } } while (0)

static const float waveform[4] = { 0.125f, -0.5f, 0.75f, -0.25f };
static const float *const planes[] = { waveform, waveform };
static struct pw_buffer callback_buffer;

static struct pw_buffer *dequeue(struct pw_stream *stream) { (void)stream; return &callback_buffer; }
static int queue(struct pw_stream *stream, struct pw_buffer *buffer) { (void)stream; (void)buffer; return 0; }

static int setup(soundscaper_pipewire_session *session, soundscaper_device_direction direction)
{
	session->sample_rate = 48000u;
	session->channel_count = 2u;
	session->direction = direction;
	session->api.stream_dequeue_buffer = dequeue;
	session->api.stream_queue_buffer = queue;
	on_state_changed(session, PW_STREAM_STATE_CONNECTING, PW_STREAM_STATE_STREAMING, NULL);
	return soundscaper_ring_init(&session->ring, 4u, 2u);
}

static void negotiate(soundscaper_pipewire_session *session, enum spa_audio_format format, uint32_t rate, uint32_t channels)
{
	uint8_t storage[1024];
	struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(storage, sizeof(storage));
	struct spa_audio_info_raw info = { .format = format, .rate = rate, .channels = channels };
	on_param_changed(session, SPA_PARAM_Format, spa_format_audio_raw_build(&builder, SPA_PARAM_Format, &info));
}

static int checkNegotiation(struct spa_chunk *chunk)
{
	soundscaper_pipewire_session session = {0};
	REQUIRE(setup(&session, SOUNDSCAPER_DEVICE_OUTPUT));
	negotiate(&session, SPA_AUDIO_FORMAT_S16, 48000u, 2u);
	REQUIRE(atomic_load(&session.negotiated) == PIPEWIRE_FORMAT_REFUSED);
	REQUIRE(!atomic_load(&session.lost_device));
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

int main(void)
{
	float graph[8] = {0};
	struct spa_chunk chunk = {0};
	struct spa_data data = { .data = graph, .chunk = &chunk, .maxsize = sizeof(graph) };
	struct spa_buffer buffer = { .n_datas = 1u, .datas = &data };
	callback_buffer.buffer = &buffer;
	callback_buffer.requested = 4;
	return checkNegotiation(&chunk)
		|| checkReconfiguration(&chunk, SPA_AUDIO_FORMAT_S16, 48000u, 2u)
		|| checkReconfiguration(&chunk, SPA_AUDIO_FORMAT_F32, 44100u, 2u)
		|| checkReconfiguration(&chunk, SPA_AUDIO_FORMAT_F32, 48000u, 1u)
		|| checkTerminalPlayback(graph, &chunk) || checkTerminalCapture();
}
