/* SPDX-License-Identifier: AGPL-3.0-only */
#include <stdio.h>
#include <stdlib.h>
#include "amr_plus.h"
#include "wbplus3gplib.h"

static _Noreturn void reject_container(void)
{
	fputs("This AMR-WB+ build supports raw files. Specify -ff raw.\n", stderr);
	exit(EXIT_FAILURE);
}

int Create3GPAMRWBPlus(void) { reject_container(); }
int Create3GPAMRWB(void) { reject_container(); }
int WriteSamplesAMRWBPlus(EncoderConfig conf, void *serial, int length) { reject_container(); }
int Close3GP(char *filename) { reject_container(); }

int Open3GP(short *tfi, int *bfi, char *filename, int verbose, DecoderConfig *conf)
{
	reject_container();
}

int GetNextFrame3GP(short *tfi, int *bfi, short *extension, short *mode,
	short *st_mode, short *fst, void *serial, int init)
{
	reject_container();
}
