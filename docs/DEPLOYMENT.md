# Deploy the synthetic sandbox

LastOnShelf serves the PWA and API on one origin. Use the free Render and Neon setup below for a hackathon link, or deploy with Docker Compose on a host with persistent storage and an HTTPS reverse proxy. Neither setup is a real-store deployment: demo workspaces expire automatically, checkout assumes trusted browser profiles, and a destroyed terminal can lose its unuploaded receipts. See [the trust model](SECURITY.md).

## Free hosted demo: Render + Neon

1. In [Neon](https://console.neon.tech/), create a dedicated **Free** project in **AWS Asia Pacific (Singapore)** and select PostgreSQL 18. In **Connect**, turn connection pooling off and copy the direct database URL. For this Node PostgreSQL driver, change `sslmode=require` to `sslmode=verify-full` in the URL and keep the other parameters. Treat the whole URL as a password.
2. Push the release source, including `render.yaml`, to a GitHub repository accessible to you. In the [Render Dashboard](https://dashboard.render.com/), choose **New → Blueprint** and connect that repository. Check that the only service is a **Free** Docker web service in **Singapore**.
3. Paste the Neon URL directly into Render's `DATABASE_URL` field and deploy. Render generates `APP_SECRET`; the Blueprint sets `LASTONSHELF_PUBLIC_DEMO=1` and `AI_PROVIDER=off`. Keep `GROQ_API_KEY` and `OPENAI_API_KEY` out of the public service. The demo flag prevents model activation and enables the free Render public-edge rate-limit identity. Startup runs `node apps/api/src/start.ts`: it uses Render's HTTPS URL as `APP_ORIGIN` when that variable is unset, applies migrations, then serves requests. Later updates use **Manual Deploy** after CI passes. If a Blueprint change does not appear, use **Manual sync** on the Blueprint, then deploy.
4. Open the assigned `onrender.com` URL to wake the service, then run [the acceptance checks below](#acceptance-on-the-hosted-url). Finish with the full offline checkout walkthrough in two separate browser profiles on that URL. The public sandbox stays keyless. Live GPT answers need a local setup of this repository and a server-side API key; follow the [README AI section](../README.md#ai-features).

[Render Free](https://render.com/docs/free) sleeps after 15 idle minutes and takes about a minute to wake. Without a payment method, exceeding included usage can suspend the service or block new builds instead of billing. The [Neon Free plan](https://neon.com/pricing) has monthly compute and transfer limits, but does not expire after 30 days like Render's free database. The Blueprint uses `/healthz` for routine platform probes to avoid polling Neon; `/readyz` is still checked by the deployment smoke test. Keep a local recording as a backup for judging.

## Docker Compose deployment

1. Copy the verified source release onto the host. Install Docker Engine with Compose v2 and point a hostname you control at the host. Keep PostgreSQL private; the Compose stack publishes only the app's loopback port.
2. Set `APP_ORIGIN` to the exact public HTTPS origin (without a path). Set `APP_SECRET` and `POSTGRES_PASSWORD` to different values generated with `openssl rand -hex 32`. Save them in a dedicated ignored `.env.deploy` or use the host's runtime secret store. Use a reserved local `PORT` if port 3000 is already in use.

   ```dotenv
   APP_ORIGIN=https://inventory.example.com
   APP_SECRET=<first-generated-hex-secret>
   POSTGRES_PASSWORD=<second-generated-hex-secret>
   PORT=3000
   LASTONSHELF_PUBLIC_DEMO=1
   ```

   For an unrestricted public judge link, keep the public demo flag enabled and leave GPT keys unset. The app explains recorded inventory in verified-facts mode. For a private live recording or controlled demo, set `LASTONSHELF_PUBLIC_DEMO=0`, `AI_PROVIDER=groq` and `GROQ_API_KEY` on the server only. Run `corepack pnpm test:ai` against that provider before judging. Do not copy your local `.env` into a source archive or image.
3. Validate the configuration without printing runtime secrets, then start the stack:

   ```sh
   docker compose --env-file .env.deploy config --quiet
   docker compose --env-file .env.deploy up --build --detach
   ```

   The one-shot `migrate` service must finish successfully before the app starts. The `inventory` volume holds PostgreSQL data; keep it across deploys. Never use `docker compose down --volumes` on a deployment you intend to retain.
4. Configure the reverse proxy to terminate TLS and route the entire public origin to `127.0.0.1:3000` (or your configured port). For example, with Caddy running on the host:

   ```caddyfile
   inventory.example.com {
       reverse_proxy 127.0.0.1:3000
   }
   ```

   Use the same hostname in the proxy, browser URL and `APP_ORIGIN`. Preserve browser `Origin` headers and avoid caching API routes or the service worker at the proxy. The browser needs HTTPS for offline service workers outside localhost. If enabling GPT, allow at least 50 seconds for an investigation request through the proxy.

## Acceptance on the hosted URL

Run this using Node.js 22.18+ from the source directory; the smoke script does not need installed application dependencies or a provider key:

```sh
node scripts/smoke-deployment.ts https://inventory.example.com --workspace
```

The check verifies readiness, the three shell routes and their content policies, the service worker, anonymous API isolation, rejection of foreign origins, and admission of one synthetic single-unit workspace with a Secure and HttpOnly cookie. Omit `--workspace` on recurring checks to avoid creating more workspaces. Then run the two browser acceptance flows against the deployed synthetic sandbox from the repository with dependencies and Chromium installed:

```sh
E2E_BASE_URL=https://lastonshelf.onrender.com corepack pnpm test:e2e --grep 'isolated counters and racing tabs|forecast approval retries'
```

These tests create new synthetic workspaces, isolate enrolled browser profiles, intercept acknowledgments in the test browser and verify actual committed effects on the deployed API. The test configuration skips the local server when `E2E_BASE_URL` is set. Use the [judge walkthrough](JUDGE_DEMO.md) for the equivalent manual demonstration.

If readiness fails, check `docker compose --env-file .env.deploy ps` and `docker compose --env-file .env.deploy logs db migrate app`. Keep HTTP request logs and monitor `/readyz`. A valid older application image may not start against a newer database migration manifest: test the migration and recovery path on a disposable database before updating a deployment. To preserve active demo data across a schema change, retain a pre-upgrade backup and verify a recovery procedure before the change.
