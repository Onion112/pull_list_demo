# Pull list demo

A clickable demo of a comic shop's own pull list, with real upcoming releases from [Metron](https://metron.cloud).

- `index.html`: the page. Customer lists are saved only in the visitor's browser.
- `metron-sync.mjs`: gets upcoming Marvel, DC and Image issues and saves them to `metron-releases.json`.
- `.github/workflows/daily.yml`: runs the script every day and publishes the page.

## Setup

1. Settings > Pages > Source: **GitHub Actions**.
2. Settings > Secrets and variables > Actions: add `METRON_TOKEN`.
3. Actions > Daily release update > **Run workflow**.

Visitors never call Metron. Most days the script makes about 4 to 6 requests, and once a week 20 to 30 for a full copy.

Comic data: Metron, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Cover images are linked from Metron, are not covered by that licence, and belong to their publishers and creators.
