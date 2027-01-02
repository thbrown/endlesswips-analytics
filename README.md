# Site metrics

Small, self-hosted website analytics: who visits, where they came from, roughly where they live, and what they do. It runs on two Cloud Functions and a storage bucket, so nothing runs, and almost nothing is billed, when nobody visits.

```
website ── docs/m.js ──> collect function ──> bucket ──> admin function ──> dashboard
                             (public)          files     (Google sign-in)
```

## What it does

- **Counts** visits, visitors, page views (including in-app navigation), time on screen, scroll depth and load time
- **Shows** sources, `utm_` campaigns, countries, cities, devices, browsers and languages
- **Records actions**: button clicks, outbound links, downloads, JavaScript errors, and anything you send yourself
- **Follows visits**: bounce rate, first pages, common paths, and recent visits step by step
- **Covers many sites** in one dashboard, and filters out bots
- **Has privacy modes** that store nothing in the browser and keep no visitor IDs

It misses visitors with ad blockers and visits made offline. Cities come from the IP address, so they can be well off.

## Add it to a website

1. Add the site to `functions/sites.json` and run `./deploy.sh`:
   ```json
   "my-site": { "hosts": ["example.com"] }
   ```
2. Add the script to its pages:
   ```html
   <script async src="https://thbrown.github.io/endlesswips-analytics/m.js" data-site="my-site" data-mode="EU_REDUCED"></script>
   ```
3. If the site has a content security policy, allow that script in `script-src` and the collect function's address in `connect-src`.
4. Open the site once with `#metrics-off` at the end of its address, in each browser you use, so that your own visits aren't counted. `#metrics-on` undoes it.

Optional:

| To | Do |
|---|---|
| Record your own action | `metrics("Exported video", "mp4")` |
| Name a button | `<button data-m="Start recording">` |
| Skip button clicks, such as a game's controls | `data-no-clicks` on the script tag. Buttons with `data-m` still count |
| Let visitors opt out | `<button data-metrics-toggle></button>` |
| Leave out button text and error messages | `"private": true` in `sites.json` |
| Keep only known words in paths, and turn the rest into `:id` | `"pathWords": ["teams", "stats"]` in `sites.json` |

### Modes

`data-mode` sets how much is collected. A missing or misspelled mode means `ALL_REDUCED`.

| Mode | Full metrics | Reduced metrics |
|---|---|---|
| `FULL` | Everyone | Nobody |
| `EU_REDUCED` | People outside Europe | EU, EEA, UK and Switzerland |
| `ALL_REDUCED` | Nobody | Everyone |

**Reduced** stores nothing in the browser and has no visitor or visit ID. Times are rounded to the hour. Visits, page views, sources, countries, devices, time per page and actions still work. Visitors, bounce rate, paths, cities and recent visits don't. Browsers that ask not to be tracked always get it.

This lowers the legal risk in Europe, but isn't a guarantee of compliance.

### Data kept

IP addresses are used to look up a place and aren't saved, though Google's own request logs keep them for 30 days. Query strings are dropped, and parts of a path that look like IDs become `:id`. Everything is deleted after 13 months.

## Run it locally

```
cd functions
npm ci
npm run local -- --demo     # made-up visits, at http://localhost:8080/
npm test
```

## Deploy

Needs `gcloud`, signed in as an owner of the project.

1. Copy `.env.example` to `.env` and fill it in. The free storage tier only covers a few US regions, including `us-central1`.
2. Run `./deploy.sh`. It asks nothing and is safe to run again. The first run adds a `SESSION_SECRET` to `.env`, which has to stay there.

The first time, also:

3. Add the dashboard address it prints to the OAuth client's **Authorized JavaScript origins**.
4. If it warns about `docs/m.js`, put the address it gives in that file's `ENDPOINT` line and push.
5. Turn on GitHub Pages for `docs/` on `main`, and set a budget alert in Google Cloud.

**`docs/m.js` is served straight from `main`**, so pushing a change to it changes every site within about 10 minutes.

Sign-in lasts 30 days, for the addresses in `ALLOWED_EMAILS`. To sign out every device, delete `SESSION_SECRET` from `.env` and deploy again.

## Storage and limits

Each batch of events becomes its own file in `raw/<day>/`. The first time the dashboard is opened after a day ends (UTC), that day is merged into `daily/<day>.ndjson.gz`.

A 30-day report took 3 seconds at 2,000 visits a day on a development machine, and 21 seconds at 10,000. Beyond that, the daily files can be queried from BigQuery without moving them.

To cap what a flood of junk could cost, the collector accepts about 15 visits a second in total and refuses the rest. That limits the worst case to roughly $30 a day. Raise `--max-instances` in `deploy.sh` for more traffic, which raises the worst case too.

## Credits

[IP Geolocation by DB-IP](https://db-ip.com), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). To refresh it, run `npm install -E @ip-location-db/dbip-city-mmdb@latest` in `functions/` and deploy.
