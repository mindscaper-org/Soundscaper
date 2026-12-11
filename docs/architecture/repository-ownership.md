# Repository ownership

The product repositories were split from Soundscaper commit
`0f67b4b8ba`. Soundscaper retains the history before the split, including the
ancestors of the Lightscaper and Motionscaper feature branches.

| Repository | Canonical changes |
| --- | --- |
| [Soundscaper](https://github.com/mindscaper-org/Soundscaper) | Soundscaper editor, native components, handbook, and releases |
| [Framescaper](https://github.com/mindscaper-org/Framescaper) | Framescaper editor and successor, media and OpenFX hosts, CorridorKey assets, and Framescaper releases |
| [Lightscaper](https://github.com/mindscaper-org/Lightscaper) | Lightscaper editor, catalog, RAW and photo-native services, and desktop qualification |
| [Motionscaper](https://github.com/mindscaper-org/Motionscaper) | Motionscaper editor, After Effects bridge, media host, and Motionscaper releases |
| [common](https://github.com/mindscaper-org/common) | Shared source, dependencies, tooling, translation catalogs, and cross-product qualification |

`config/module-policy.json` identifies the product-owned `src/`, `desktop/`,
and `native/` paths. Edit product-specific tests, build inputs, and workflows in
that product’s repository. Product files under `src/common/editor/ui/` follow the
same policy. Shared source and tooling changes start in `common`.

Each repository checks in its build dependencies at their original paths.
Those paths include shared code and compatibility sources for reading other
products’ project files, cross-product transfers, and common desktop services.
The checked-in copies keep fresh checkouts and corresponding-source archives
self-contained. Public Soundscaper builds use the copies already in its public
tree. Keep later private source changes out of that tree unless they are meant
for public distribution.

Bring in dependency updates as separate commits. Import the relevant paths from
an exact upstream commit, record that SHA in the commit message, and run the
receiving product’s qualification. Include the lockfile with dependency changes,
any affected native payload manifests, and their notices. The `common`
integration checkout carries product snapshots and uses those exact revisions
for cross-product testing.

Product Quality runs in the owning repository. Shared tests, reciprocal browser
handoffs, and the multi-editor desktop test artifact run in `common`. The
Soundscaper receiver preflight still verifies the live Framescaper route before
publishing Soundscaper. Framescaper app and handbook publication use the
`FRAMESCAPER_ENABLE_DEPLOY` repository variable and require Cloudflare secrets in
Framescaper. Model, asset, and release workflows use the credentials configured
in the repository that runs them.

The workflow files under `evidence/repository-split/workflows/` are the public
pre-split definitions at the source revision above. The native producer register
and production evidence can refer to these files when the live workflow is in a
different repository. The active workflow lives under `.github/workflows/` in
its owning repository.
