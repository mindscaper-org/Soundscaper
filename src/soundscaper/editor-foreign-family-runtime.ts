/* SPDX-License-Identifier: AGPL-3.0-only */

import type * as Transfer from '../common/transfer/transfer-page-entry.ts';

export const mountTransferPageFromLocation: typeof Transfer.mountTransferPageFromLocation = async () => {
	throw new Error('Live peer-product transfer is unavailable in Soundscaper desktop.');
};
