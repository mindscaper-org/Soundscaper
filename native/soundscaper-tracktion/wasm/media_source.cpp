// SPDX-License-Identifier: AGPL-3.0-only

#include <emscripten.h>
#include <emscripten/wasmfs.h>
#include <unistd.h>

extern "C" void tracktion_bind_media_source(backend_t backend, int token, double byteLength);

// Called by the browser project worker while staging a worker-owned Edit.
extern "C" EMSCRIPTEN_KEEPALIVE int soundscaper_create_media_source(const char* path, int token, double byteLength)
{
	if (path == nullptr || token <= 0 || byteLength < 44) return 0;
	static const auto backend = wasmfs_create_jsimpl_backend();
	tracktion_bind_media_source(backend, token, byteLength);
	const auto fd = wasmfs_create_file(path, 0444, backend);
	tracktion_bind_media_source(backend, 0, 0);
	return fd >= 0 && close(fd) == 0;
}
