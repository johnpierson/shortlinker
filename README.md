# jtp.fyi

A personal short-link site for `jtp.fyi`, deployed as a Cloudflare Worker. The source code remains public on GitHub; the Worker and KV namespace are Cloudflare account resources.

## Deploy to Cloudflare

1. In Cloudflare KV, create a namespace named `SHORTLINKS`.
2. Connect this repository to the `shortlinker` Worker through Workers Builds, or deploy with Wrangler.
3. In **Workers & Pages → shortlinker → Settings → Bindings**, add a KV namespace binding named `SHORTLINKS` and select that namespace.
4. In **Workers & Pages → shortlinker → Settings → Domains & Routes**, add `jtp.fyi` as a custom domain.

The Worker serves the landing page as static assets, then checks KV for short links. It falls back to the starter links in `worker.mjs` until KV has been populated.

## Add a KV link

In **Storage & Databases → KV → SHORTLINKS**, create a key using the short path (for example, `bio`) and use JSON as the value:

```json
{"url":"https://bio.link/johntpierson","label":"Bio"}
```

KV entries take precedence over the starter links, so they are ready for a future protected admin interface.

## Admin prototype (branch only)

The `codex/admin-panel` branch adds `/admin` plus a KV API at `/api/admin/links`. Protect both paths with Cloudflare Access before deploying the branch. The landing page remains a static asset; only the API is handled by the Worker.

## Security

Site files live in `public/`, which is the only directory served as static assets, so `.git`, `worker.mjs`, the Wrangler configs and this README are not public.

The Worker verifies the Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`) on `/admin`, `/admin.html`, `/admin.js` and `/api/admin/*`, checking the RS256 signature against the team certs plus `iss`, `aud` and `exp`. It fails closed with 401. The team domain and application AUD come from the `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` vars in `wrangler.jsonc`. Set `ADMIN_EMAILS` (comma-separated) to restrict access to specific emails. State-changing admin requests must send `Origin: https://jtp.fyi`. As defense in depth, keep `jtp.fyi/admin*` and `jtp.fyi/api/admin/*` covered by the Cloudflare Access application.
