# Site metrics

Who visits your sites, where they came from, roughly where they live, and what they do there. Two Cloud Functions and a bucket, with nothing running when nobody visits.

```
your site ──── docs/m.js ──> site-metrics-collect ──> bucket ──> site-metrics-admin ──> dashboard
                                 (public)              files      (Google sign-in)
```

## Try it locally

```
cd functions
npm ci
npm run local -- --demo     # http://localhost:8080/  no sign-in needed
npm test
```

`--demo` adds made-up visits each time. Delete `functions/.local-data` to start over.

## Deploy

Written so that a coding agent with `gcloud` access can follow it. `gcloud` must be signed in as an owner of the project.

1. Copy `.env.example` to `.env` and take the values from `endlesswips-images/.env`. Keep `REGION=us-central1`: the free storage tier only covers a few US regions.
2. Run `./deploy.sh`. It asks nothing, takes several minutes, and can be run again if a step fails. It creates or updates:
   - a private bucket, `PROJECT_ID-site-metrics`, whose files are deleted after 13 months
   - three service accounts, `site-metrics-collect`, `-admin` and `-build`, each with only the access it needs
   - two functions, `site-metrics-collect` and `site-metrics-admin`
3. Check it. `COLLECT_URL` is printed by the script:
   ```
   curl -i -X POST COLLECT_URL -H 'Origin: https://endlesswips.com' -A 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36' \
     -d '{"s":"endlesswips","m":"ALL_REDUCED","e":[{"t":"view","id":"deploy-test","p":"/deploy-test","n":1}]}'
   gcloud storage ls -r 'gs://PROJECT_ID-site-metrics/raw/**'
   ```
   Expect `204` and one new file. That file is a test visit to `/deploy-test`, so delete it afterwards.
4. First time only, in the Google Cloud console: add the dashboard address (no slash at the end) to the OAuth client's **Authorized JavaScript origins**. Google can take a few minutes to apply it. Until then the sign-in button shows an error.
5. If the script warns that `docs/m.js` has another address, put the new `COLLECT_URL` in its `ENDPOINT` line and push. softball.app's security policy names that address too.
6. First time only: create a budget alert for the project under **Billing → Budgets & alerts**. It emails you, and doesn't stop spending.

If a deploy fails, read the function's logs with `gcloud functions logs read site-metrics-collect --gen2 --region=us-central1`.

### The tracking script

Every site loads `https://thbrown.github.io/endlesswips-analytics/m.js`, which GitHub Pages serves for free from `docs/` on `main`. **Pushing a change to `docs/m.js` changes it on every site** within about 10 minutes, with nothing to deploy.

### Sign-in

Google's button gives the page an ID token. `functions/auth.js` checks that it is genuine, unexpired, meant for this client ID, and from a verified address in `ALLOWED_EMAILS`, then sets a signed cookie that lasts 30 days (`SESSION_DAYS`). The cookie can't be read by scripts, and the address is checked against `ALLOWED_EMAILS` on every request.

`deploy.sh` makes the signing key, `SESSION_SECRET`, and keeps it in `.env`. To sign out every device, delete that line and run `deploy.sh` again.

## Add it to the sites

Do this after deploying. All the existing Google tags use `UA-` IDs, which Google shut down, so replace them.

**endlesswips** (`endlesswips-nextjs/app/layout.tsx`): remove the AdSense and Google Analytics tags and `public/Ads.txt` (no ads are shown), add this, then run `scripts/release.sh`.

```tsx
<Script src="https://thbrown.github.io/endlesswips-analytics/m.js" data-site="endlesswips" data-mode="EU_REDUCED" strategy="afterInteractive" />
```

**softball-scorer**: two files.

- `client/src/index.html`: add `<script async src="https://thbrown.github.io/endlesswips-analytics/m.js" data-site="softball" data-mode="EU_REDUCED"></script>` before `</body>`.
- `server/src/softball-server.ts`, in `contentSecurityPolicy`: add `'https://thbrown.github.io/endlesswips-analytics/m.js'` to `scriptSrc` and `'COLLECT_URL'` to `connectSrc`. Without this the browser blocks the script.

**aoe2-de-rating-charts** (SiegeEngineers): in `components/page.js`, `components/histogram.js` and `components/history-chart.js`, replace the `googletagmanager` script with `<script async src="https://thbrown.github.io/endlesswips-analytics/m.js" data-site="aoe2-ratings" data-mode="ALL_REDUCED"></script>`. Keep the `ga.js` tag, and replace the contents of `public/ga.js` so the existing `gtag("event", ...)` calls keep working:

```js
window.metrics = window.metrics || function () { (window.metrics.q = window.metrics.q || []).push(arguments); };
var lastSelection;
function gtag(type, name, details) {
  if (type !== "event" || name !== "select_content" || !/team_(one|two)=[^&]/.test(location.search)) return;
  // Only that players were compared, not which: people often look up themselves
  if (details.event_label !== lastSelection) window.metrics("Compared players");
  lastSelection = details.event_label;
}
```

**aoe2-de-random-elo** (`index.html`): replace the `googletagmanager` and `ga.js` tags with `<script async src="https://thbrown.github.io/endlesswips-analytics/m.js" data-site="aoe2-random-elo" data-mode="EU_REDUCED"></script>`, delete `public/ga.js`, then `npm run build` and commit `docs/`.

**webcam-pwa** (`src/index.html`): add `<script async src="https://thbrown.github.io/endlesswips-analytics/m.js" data-site="camera" data-mode="EU_REDUCED"></script>` before `</body>`, then `npm run build` and commit `docs/`.

**Another site**: add its name and host to `functions/sites.json`, run `deploy.sh`, then add the tag. Several apps can share a host such as `thbrown.github.io`.

Then open each site once with `#metrics-off` at the end of its address, in each browser you use, so your own visits aren't counted. `#metrics-on` undoes it.

## What is collected

Without any extra work: page views (including in-app navigation), time on screen, scroll depth, the page that linked here, `utm_` tags, city, language, device, browser, load time, outbound links, downloads, button clicks and JavaScript errors.

To record something specific: `metrics("Exported video", "mp4")`. To name a button: `<button data-m="Start recording">`.

Known gaps: visits by people with ad blockers and visits made offline are missed. City comes from the IP address, so VPNs and mobile networks can be well off.

### Bounces and paths

A **bounce** is a visit that saw one page, did nothing on it and left within 10 seconds. The time limit keeps single-page sites (camera, random-elo) from counting everyone who only reads or watches. Change it with `BOUNCE_MS` in `functions/report.js`.

**Common paths** are the first five different pages of a visit, in order. A visit covers one site: someone going from endlesswips to the camera app starts a new visit there, with endlesswips.com as the source.

### Privacy

- The IP address is used to look up a city and is not saved in the bucket. Google's own request logs for the function do contain it (kept 30 days by default).
- With full metrics, returning visitors are recognized by a random ID in the browser's `localStorage`, separate for each host.
- Query strings are dropped, and IDs in paths become `:id`. For a site with `"private": true` (softball), button text and error messages are dropped too, and any path part missing from `pathWords` becomes `:id`. **Add new route names there.**
- Everything is deleted after 13 months (a rule on the bucket, set by `deploy.sh`).
- Visitors can opt out with a `<button data-metrics-toggle></button>`. None of the sites has one yet.

### Modes

Each site chooses with `data-mode` on its script tag. A missing or misspelled mode means `ALL_REDUCED`.

| Mode | Who gets full metrics | Who gets reduced metrics |
|---|---|---|
| `FULL` | Everyone | Nobody |
| `EU_REDUCED` | People outside Europe | People in the EU, EEA, UK and Switzerland |
| `ALL_REDUCED` | Nobody | Everyone |

Whatever the mode, browsers sending Global Privacy Control or Do Not Track get reduced metrics.

**Reduced** stores nothing in the browser and has no visitor or visit ID. City, screen width and the exact linking page are dropped, and times are rounded to the hour. Visits, page views, sources, countries, devices, time per page and clicks still work. Visitors, returning visitors, bounce rate, paths, cities and recent visits don't. A "visit" is then a page load that came from somewhere else.

`EU_REDUCED` decides twice. The browser's time zone decides whether to store anything, then the collector checks the country of the IP address and drops the IDs if that says Europe. Someone in Europe with a US time zone would still have had an ID stored in their browser.

This lowers the legal risk in Europe but isn't a guarantee: regulators read "accessing a device" broadly, and some would want consent for any script like this.

## Storage and scale

Each batch of events is written as its own small file in `raw/<day>/`, so writers never wait for each other. The first report after a day ends merges that day into one compressed file, `daily/<day>.ndjson.gz`, and deletes the small ones. Days are UTC. `functions/store.js` has the details.

Reports read the events for the chosen period and the one before it. Measured on a development machine with merged files on local disk, 30-day report:

| Visits a day | Time | Memory |
|---|---|---|
| 2,000 | 3 s | 0.4 GB |
| 10,000 | 21 s | 1.5 GB |
| 40,000 | ran out | over 3.5 GB |

Collecting is limited on purpose, see below. Cloud Storage itself takes about 1,000 new files a second before it needs to scale up.

### Flood protection

Both functions are public addresses, so anyone can send them junk. Each copy of the collector accepts 20 batches a second plus short bursts, and at most 2 copies run. That is about 15 visits every second, far above normal traffic. Anything over is held for 2 seconds and refused, because refused requests are billed too and holding them limits how many can arrive. The dashboard has the same protection at 5 a second and 1 copy.

A nonstop flood would then cost roughly $30 a day at worst, and real visits would be missed while it lasts. To allow more traffic, raise `--max-instances` in `deploy.sh`; the worst case rises with it.

If a flood fills a day with junk, delete that day's files (`raw/<day>/` or `daily/<day>.ndjson.gz`).

**When reports get slow** (a few thousand visits a day), point BigQuery at the merged files. Nothing has to be moved, and collecting doesn't change:

```sql
CREATE EXTERNAL TABLE metrics.events OPTIONS (
  format = 'JSON', compression = 'GZIP', uris = ['gs://PROJECT_ID-site-metrics/daily/*.ndjson.gz']);
```

Then replace `functions/report.js` with queries.

City database: DB-IP City Lite, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Refresh it with `npm install -E @ip-location-db/dbip-city-mmdb@latest` and run `deploy.sh`.
