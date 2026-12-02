/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_WMA_H
#define SOUNDSCAPER_WMA_H

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>

#define SCW_PACKET_FRAMES 16384
#define SCW_BYTES (1024 * 1024)
#define SCW_IO_BYTES (32 * 1024)

void scw_free_io(AVIOContext **io);

#endif
