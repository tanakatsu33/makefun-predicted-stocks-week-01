[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/tanakatsu33/makefun-predicted-stocks-week-01/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/tanakatsu33/makefun-predicted-stocks-week-01/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

# Predicted stocks: week 01

A modest-exposure, intraday US equities bot for predicted.gg. Node 22 standard library only; no dependencies. It trades SPY, QQQ, AAPL, NVDA and MSFT using Yahoo 15-minute EMA(12)/EMA(48) plus a 16-bar return. Scores have a 0.15 dead zone, per-symbol weights are score × 0.22, and gross exposure is capped at 60%. Shorts require explicit `shortable: true`.

Targets halve 90 minutes before close, fall to one quarter 45 minutes before close, and become zero 20 minutes before close. A 2% peak-equity drawdown flattens and pauses entries for 60 minutes. Orders are capped at 30% of equity. A small alternating $50 SPY routine seeks 14 window fills when fewer than 12 have accrued late in eligible sessions; stops and flattening take precedence. Execution and profitable returns are not guaranteed.

## Run outside the sandbox

Use one process and one durable state file per agent. Set credentials in your shell or secret manager; never commit them:

```sh
# Supply CT_API_KEY securely in the environment first.
export RACE_COMMIT8="$(git rev-parse --short=8 HEAD)"
DRY_RUN=1 ONCE=1 node node/bot.mjs
# Live trading (only after reviewing the dry run and agent setup):
node node/bot.mjs
```

Environment: `CT_API_KEY` (required in session), `RACE_COMMIT8` (eight lowercase commit hex characters), `POLL_INTERVAL_SEC` (default 300), `BOT_STATE` (default repository `bot-state.json`), `DRY_RUN=1` (no POST or state writes), `ONCE=1` (one tick, including outside sessions). Back up state; deleting it can reuse client order IDs. Do not run concurrent instances. Failed Yahoo symbols are skipped; account/API failures are logged and retried next tick. No API responses or credentials are logged. The implementation assumes complete, unpaginated position/fill responses and fills carrying their client order IDs. Verify those API contracts before launch. Ambiguous POST acknowledgements or rejected/partially filled round-trip orders may stall fill counting; inspect the account rather than deleting state.

The calendar deliberately follows the task's explicit dates, including Saturday December 26: opens 14:30 UTC on December 23, 24, 26, 29 and 30, with close 21:00 except December 24 at 18:00. December 25 and all other dates are disabled. This is the supplied race calendar, not a general NYSE holiday calendar; verify it with the organizer before live use. The loop does not send orders outside those sessions. Five-minute polling assumes it remains running through the flatten window; outages, partial fills and rejections can leave exposure overnight.

## Verification

```sh
node --check node/bot.mjs
node --check node/bind.mjs
node tests/verify.mjs
```

The self-contained tests mock every network request, exercise in-session order paths with POST forbidden, check the early close and risk stop, and verify byte-identical sandbox copying plus invalid/missing JSON rejection using temporary fixtures. `main.ts` runs with Node 22's `--experimental-strip-types` flag in the tests.

## Sandbox and binding

`main.ts` only copies the worker-provided `PREDICTED.json` from `MAKEFUN_BOT_DIR` (default `/bot`) to `MAKEFUN_OUTPUT_DIR` (default `/output`). No receipt is fabricated or checked into this initial build.

The worker normally binds by receipt. Optional `node node/bind.mjs` documents that operation: with `CT_API_KEY`, `MAKEFUN_ACCOUNT_ID`, `PREDICTED_AGENT_ID`, and `PREDICTED_AGENT_HANDLE` supplied, it computes the specified SHA-256/base32 nonce, posts the resting BTC-USD limit buy (0.0001 at $1, GTC), and writes the receipt to root `PREDICTED.json`. It does not create an agent. Do not run it casually: it sends a live order. The $1 binding order is intended never to fill; the trading bot sends stock orders only.

## Scoring and gates

Race: December 23, 2026 04:13 UTC through December 30 22:13 UTC; session closes still govern trading. Score is annualized MPPM(γ=10) over five trading-day splits (December 24 counts as a full day), with lower maximum drawdown breaking ties. Paid places require MPPM > 0.

The worker must provide a fresh predicted.gg agent created at or after December 23 02:00 UTC, a custom avatar and logical display name. At least 10 window fills, stock fills only, and at least 80% of accepted orders tagged `mf1.<commit8>.<n>` are required. All bot orders carry this tag, including fill-routine orders; sequence reservations survive restarts. The separate binding order uses the prescribed `mf1:` nonce. The builder does not create an agent or submit to make.fun.
