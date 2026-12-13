/* SPDX-License-Identifier: AGPL-3.0-only */

import { readSessionSnapshots, sessionSnapshotLogicalSourceId } from '../common/editor/session-snapshots.ts';
import { remapProjectSourceReferences } from '../common/editor/project-source-reference-remap.ts';
import { remapProjectFeatureRequirementSourceIds, type ProjectFeatureRequirementsManifest } from '../common/editor/project-feature-requirements.ts';

type SourceRecord = Record<string, unknown>;

/** Rebind each alternative against the archive's shared source inventory, preserving scoped identities. */
export function rebindSessionSnapshotSourceIdentities(
	project: Record<string, unknown>, sourceIdMap: ReadonlyMap<string, string>,
	rebindProduct: (project: Record<string, unknown>, sourceIdMap: ReadonlyMap<string, string>) => void,
): void {
	const snapshots = readSessionSnapshots(project);
	if (snapshots.length === 0) return;
	const changed = new Set<string>();
	for (const [sourceId, replacement] of sourceIdMap) {
		if (sourceId !== replacement) changed.add(sourceId);
	}
	const plans = snapshots.flatMap(snapshot => {
		const metadata = snapshot.state.metadata as Readonly<Record<string, unknown>>;
		const assistanceAssets = snapshot.state.assistanceAssets;
		// ADM uses storage keys as well as IDs. Leave those snapshots and assistance normalization on the full path.
		const unchanged = metadata.adm == null && Array.isArray(assistanceAssets) && !assistanceAssets.length
			&& !Object.keys(snapshot.sourceBindings ?? {}).length
			&& (!changed.size || !snapshot.sourceIds.some(id => changed.has(id)));
		if (unchanged) {
			(snapshot as unknown as Record<string, unknown>).sourceBindings = {};
			return [];
		}
		const inventory = new Set<string>();
		const mapping = new Map<string, string>();
		for (const id of snapshot.sourceIds) {
			const imported = sourceIdMap.get(id) ?? id;
			inventory.add(imported);
			mapping.set(sessionSnapshotLogicalSourceId(snapshot, id), imported);
		}
		return [{ snapshot, inventory, mapping, sources: [] as SourceRecord[] }];
	});
	if (!plans.length) return;
	const sources = project.sources as SourceRecord[];
	if (plans.length === 1) {
		const plan = plans[0]!;
		plan.sources = sources.filter(source => plan.inventory.has(String(source.id)));
	} else {
		const inventories = new Map<string, SourceRecord[][]>();
		for (const plan of plans) {
			for (const id of plan.inventory) {
				const destinations = inventories.get(id);
				if (destinations) destinations.push(plan.sources);
				else inventories.set(id, [plan.sources]);
			}
		}
		// Append in archive order so each snapshot keeps the original descriptor order.
		for (const source of sources) {
			const destinations = inventories.get(String(source.id));
			if (!destinations) continue;
			for (const destination of destinations) destination.push(source);
		}
	}
	for (const { snapshot, inventory, mapping, sources: snapshotSources } of plans) {
		const view: Record<string, unknown> = { ...snapshot.state, id: project.id, title: project.title,
			revision: project.revision, createdAt: project.createdAt, updatedAt: project.updatedAt,
			sources: snapshotSources };
		remapProjectSourceReferences(view, mapping);
		rebindProduct(view, mapping);
		view.featureRequirements = remapProjectFeatureRequirementSourceIds(view.featureRequirements as ProjectFeatureRequirementsManifest, mapping, view as never);
		const mutable = snapshot as unknown as Record<string, unknown>;
		mutable.state = Object.fromEntries(Object.keys(snapshot.state).map(key => [key, view[key]]));
		mutable.sourceIds = [...inventory];
		mutable.sourceBindings = {};
	}
}
