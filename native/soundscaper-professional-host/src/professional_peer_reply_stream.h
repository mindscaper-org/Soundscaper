/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_PROFESSIONAL_PEER_REPLY_STREAM_H
#define SOUNDSCAPER_PROFESSIONAL_PEER_REPLY_STREAM_H

#include <cstdio>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <windows.h>
#include <io.h>
#else
#include <unistd.h>
#endif

namespace soundscaper::professional {

inline std::FILE *protectReplyStream()
{
	// Vendor CRTs and native console writes may use stdout. Retain a private
	// reply handle before redirecting the process's ordinary stdout to stderr.
	if (std::fflush(stdout) != 0) return nullptr;
#if defined(_WIN32)
	const int descriptor = _dup(_fileno(stdout));
	if (descriptor < 0) return nullptr;
	std::FILE *output = _fdopen(descriptor, "wb");
	if (output == nullptr) { _close(descriptor); return nullptr; }
	if (_dup2(_fileno(stderr), _fileno(stdout)) != 0
		|| !SetStdHandle(STD_OUTPUT_HANDLE, GetStdHandle(STD_ERROR_HANDLE))) {
#else
	const int descriptor = dup(fileno(stdout));
	if (descriptor < 0) return nullptr;
	std::FILE *output = fdopen(descriptor, "wb");
	if (output == nullptr) { close(descriptor); return nullptr; }
	if (dup2(fileno(stderr), fileno(stdout)) < 0) {
#endif
		std::fclose(output);
		return nullptr;
	}
	return output;
}

} // namespace soundscaper::professional

#endif
