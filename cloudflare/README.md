# Automatic data service

This folder contains the first backend for Coming football transfers.

## What it can do

- Search player profiles and clubs through API-Football.
- Retrieve a player's available season profile and confirmed transfer history.
- Retrieve a club's squad and confirmed transfer history.
- Search transfer-related news through Google News RSS.
- Cache API results in Cloudflare D1 to reduce calls.
- Group very similar headlines as a *possible* duplicate story. This is a first-pass similarity check, not proof that one article copied another.
- Run a scheduled news refresh when a Cloudflare Cron Trigger is enabled.

## What it cannot claim yet

This backend does not calculate calibrated transfer probabilities. It does not have enough labelled historical rumours, contract information, wage data or verified club budgets to do that honestly. The probability/simulation engine must be back-tested before its percentages are presented as reliable predictions.

## Cloudflare setup (free tier)

1. Create a Cloudflare account and open **Workers & Pages**.
2. Create a D1 database named \`cft-data\`.
3. In the D1 console, run the SQL in \`schema.sql\`.
4. Create a Worker named \`coming-football-transfers-api\` and paste in \`worker.js\`.
5. Add a Worker secret named \`API_FOOTBALL_KEY\` with the key from your API-Football free account. Never put this key in GitHub or in the website code.
6. Under Worker **Settings → Bindings**, add a D1 database binding named \`DB\` and select \`cft-data\`.
7. Set a variable named \`SEASON\` to \`2026\` for the January 2027 window.
8. Add a Cron Trigger such as \`0 */3 * * *\` to refresh general transfer-news RSS every three hours.
9. Deploy the Worker. Its API base will be a \`workers.dev\` URL.

The website will then be configured to use that Worker URL. The free API-Football plan currently lists 100 requests/day and may limit available seasons. Use cached searches and avoid repeatedly refreshing the same player.

## Endpoints

- \`GET /api/health\`
- \`GET /api/search?type=player&q=...\`
- \`GET /api/search?type=club&q=...\`
- \`GET /api/player?id=...\`
- \`GET /api/club?id=...\`
- \`GET /api/news?q=...\`

The Google News RSS feed is an initial free news source. It does not guarantee complete coverage or identify the original reporter with certainty. Source history and confirmed transfer outcomes still need to be accumulated and tested.