# Lightscaper and Motionscaper web deployment

| Pages project | Production branch | Canonical origin | Wrangler configuration |
| --- | --- | --- | --- |
| `lightscaper` | `main` | `https://lightscaper.org` | `config/pages/lightscaper/wrangler.jsonc` |
| `motionscaper` | `main` | `https://motionscaper.org` | `config/pages/motionscaper/wrangler.jsonc` |

Each project serves its own localized editor, install manifest, and root service
worker. The upload uses that project's Wrangler directory, outside the
repository's Soundscaper Pages Functions and D1 configuration. All four Editors
menus link to the other products' canonical domains. Each editor has its own
browser storage.

## Provision and publish

1. In the account that will own the Pages projects, add both apex zones and
   update the registrar nameservers. Both zones use a four-hour Browser Cache
   TTL. The live audit accepts the four-hour response for logos and install
   icons. It checks the emitted cache policies for documents, manifests, the
   service worker, and content-hashed bundles.
2. With the production account selected and a token that can edit Cloudflare
   Pages, create each missing Direct Upload project. Confirm the project names,
   production branches and assigned Pages hostnames in the dashboard.

   ```sh
   npm exec -- wrangler pages project create lightscaper --production-branch=main
   npm exec -- wrangler pages project create motionscaper --production-branch=main
   ```

3. Use the reviewed deployment checkout with its locked dependencies installed.
   Run the first deploy for one product at a time because `dist` is shared.
   When the canonical origin has never served an editor and returns no HTTP
   response, explicitly declare a cold start. Verify the upload against its
   Pages hostname while the custom domain is being attached.

   ```sh
   SCAPE_PAGES_COLD_START=1 SCAPE_DEPLOY_VERIFY_ORIGIN=https://lightscaper.pages.dev npm run deploy -- --product=lightscaper
   ```

   ```sh
   SCAPE_PAGES_COLD_START=1 SCAPE_DEPLOY_VERIFY_ORIGIN=https://motionscaper.pages.dev npm run deploy -- --product=motionscaper
   ```

   If the apex answers before the editor goes live, use the product's own
   Pages hostname in `SCAPE_DEPLOY_AUDIT_ORIGIN` to audit its predecessor.
   A cold start requires that this audit host return no HTTP response.
4. Attach the apex under the matching Pages project's **Custom domains**.
   Once active, verify the deployed bytes and route policies on the apex using
   the `dist` from that product's upload. Complete this check before building
   the next product. For example, after deploying Lightscaper:

   ```sh
   SCAPE_PRODUCT=lightscaper SCAPE_DEPLOY_EXPECTED_OFFLINE_SHELL=dist/offline-shell.json npm run verify:pages
   ```

5. On each new origin, open `/en/` and `/embed/en/` and check that they load
   the expected editor. Open the Editors menus on Soundscaper and Framescaper
   and confirm that the new links open the corresponding apex domains.

For later direct deployments, run `npm run deploy -- --product=lightscaper` or
`npm run deploy -- --product=motionscaper` with both host overrides and the cold
start declaration unset. The [Motionscaper stable release](motionscaper-release.md)
uses its own tag, qualification and exact artifact for automatic publication.

## Motionscaper handbook

The existing Motionscaper handbook is served independently at `/docs/`. With
the Motionscaper zone active, use credentials with account Workers Scripts and
zone Workers Routes edit permissions:

```sh
SCAPE_PRODUCT=motionscaper npm run docs:check
SCAPE_PRODUCT=motionscaper node scripts/prepare-handbook-deploy.mjs
npm exec -- wrangler deploy --config wrangler.handbook.jsonc --env motionscaper
SCAPE_PRODUCT=motionscaper node scripts/verify-handbook-deploy.mjs
```

See Cloudflare's [Direct Upload guide](https://developers.cloudflare.com/pages/get-started/direct-upload/)
and [apex custom domain setup](https://developers.cloudflare.com/pages/configuration/custom-domains/).
