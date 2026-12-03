[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/betmengojings/makefun-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/betmengojings/makefun-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Launch Radar

Entry for make.fun's Token Launch Radar bounty (token-radar-01, $1,325,
deadline 2026-12-14T10:00:00Z). The radar reads the competition's sealed
DefiLlama snapshot and ranks the protocols that record no token yet by the
value a launch would imply, each with a concrete plan for farming it.

## Running it

Node.js 22.18 or later, standard library only, nothing to install:

```bash
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

`--input` accepts the snapshot file or the directory holding it. With no
flags the program reads `/input/snapshot.json` and writes `/output`, the
grader's own paths. Two runs over the same snapshot write identical bytes.

Outputs:

- `board.json` — the ranked board: 198 rows, every one of the snapshot's
  40 watchlist protocols plus the strongest further launch candidates.
- `data.js` — the board as a script, loaded by the dashboard so the page
  renders from disk with no network.
- `dashboard/` — the static page: board, filters, sorting, detail view.
- `screenshots/` — the board, a detail view and a filtered view.
- `dossier.json` — the judge's dossier, written by `buildDossier` from
  `vendor/makefun-board.ts` over the copied dashboard and screenshots.

## How the board is built (lib/model.ts, model `launchlight-2`)

Eligibility comes first, restating the snapshot's own watchlist rule: a
candidate records no token (no CoinGecko id, no symbol) and is not a
wrapped, staked or bridged product of a token that already trades, not a
centralised exchange, and not a version-marked re-issue. That is what
keeps WBTC and the big exchanges off a launch radar.

Implied value is then a product of snapshot figures only — no protocol
name is special-cased anywhere:

    implied = TVL x category multiple x momentum x maturity x scale

- the category multiple (0.18–0.42) reflects how much of its TVL a launch
  in that family has historically been able to claim;
- momentum maps the seven-day TVL change (−40%…+80%, clamped) to a factor
  of about 0.82–1.36, neutral when unreported;
- maturity rises from 0.72 to 1.0 over three years of being tracked with
  no token, the radar's proxy for a launch that is due;
- scale trims the naive multiple logarithmically above $1B of TVL.

Farm plans are generated per protocol from its own record — first chain,
category family, TVL-sized capital, age-sized patience — five steps each,
every step naming an action with a cost or a duration.

## Layout

    main.ts                  entry point: paths, outputs, self-check
    lib/model.ts             snapshot parsing, eligibility, valuation, plans
    vendor/makefun-board.ts  the kit's dossier library, vendored unchanged
    dashboard/               index.html, app.css, app.js
    screenshots/             1-board.png, 2-detail.png, 3-filtered.png

## License

MIT — see LICENSE (SPDX-License-Identifier: MIT).
