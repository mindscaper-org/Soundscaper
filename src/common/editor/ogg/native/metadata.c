/* SPDX-License-Identifier: AGPL-3.0-only */

#include <limits.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <ogg/ogg.h>

static ogg_stream_state comments;
static int comments_open;

int scogg_verify_page(const unsigned char *bytes, int length) {
    ogg_sync_state sync;
    ogg_page page;
    if (ogg_sync_init(&sync) != 0) return 0;
    char *buffer = ogg_sync_buffer(&sync, length);
    int valid = 0;
    if (buffer) {
        memcpy(buffer, bytes, length);
        if (ogg_sync_wrote(&sync, length) == 0) {
            valid = ogg_sync_pageseek(&sync, &page) == length;
        }
    }
    ogg_sync_clear(&sync);
    return valid;
}

void scogg_checksum(unsigned char *bytes, int header_length, int length) {
    ogg_page page = {bytes, header_length, bytes + header_length, length - header_length};
    ogg_page_checksum_set(&page);
}

int scogg_begin_comments(int serial, unsigned char *packet, int length) {
    if (comments_open || ogg_stream_init(&comments, serial) != 0) return 0;
    comments_open = 1;

    /* The existing BOS identification page is retained as page zero. */
    comments.b_o_s = 1;
    comments.pageno = 1;
    ogg_packet tags = {packet, length, 0, 0, 0, 1};
    return ogg_stream_packetin(&comments, &tags) == 0;
}

int scogg_flush_comments(unsigned char *output) {
    ogg_page page;
    if (!comments_open || !ogg_stream_flush_fill(&comments, &page, INT_MAX)) return 0;
    memcpy(output, page.header, page.header_len);
    memcpy(output + page.header_len, page.body, page.body_len);
    return page.header_len + page.body_len;
}

void scogg_end_comments(void) {
    if (comments_open) ogg_stream_clear(&comments);
    comments_open = 0;
}
