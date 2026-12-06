#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

import { resolve } from 'node:path';

import { requireCoverageProfiles } from './lib/quality-coverage-profiles.ts';
import { scoreQualityCoverage } from './lib/quality-score-coverage.ts';

const root = resolve(import.meta.dirname, '..');
const shardDirectory = process.argv[2] ?? 'coverage/shards';

// c8 reports an empty temp directory as 0% — or, with --merge-async, as a yargs
// usage dump with a TypeError buried in it. Either way a shard that never handed
// its coverage over reads as a catastrophic regression rather than the missing
// artifact it is, so say so plainly before the thresholds are applied.
const { readModuleExecutionPlan } = await import('./lib/check-module-repository.ts');
const plan = process.env.SCAPE_MODULE_PLAN ? readModuleExecutionPlan(root, process.env.SCAPE_MODULE_PLAN) : null;
requireCoverageProfiles(shardDirectory, plan, process.env.SCAPE_QUALITY_DESKTOP_FIXTURE === '1');

// Partitioned runs qualify the tests and hand matching profiles to Shared.
process.exitCode = plan?.qualityPartition || scoreQualityCoverage(root, shardDirectory, plan) ? 0 : 1;
