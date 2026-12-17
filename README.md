# Share-Backed Loan Portals

Three Node.js web portals for a co-operative bank that lends against shares: record the pledged shares, price them every day, and watch the loan-to-value position.

> Portfolio copy. Names, addresses and identifiers are replaced, and all screenshots show sample data.

| Portal | Folder | Port | What it does |
|---|---|---|---|
| Share Security Entry | `share-security-portal/` | 3080 | Maker-checker entry of pledged shares, audit view |
| Share Value & Margin | `share-value-portal/` | 3090 | Daily price upload, LTV and margin reports (PDF / Excel) |
| Market Watch | `market-watch-portal/` | 3100 | Share prices, market and news, no sign-in |

## Screenshots
| Share Security Entry | Share Value & Margin |
|---|---|
| ![Account lookup](docs/screenshots/security-account.png) | ![Account report](docs/screenshots/value-account.png) |

![Market Watch](docs/screenshots/market-watch-shares.png)

## Architecture
```mermaid
flowchart LR
  F[Daily price file] --> V[Share Value portal]
  S[Share Security portal] <--> DB[(SQL Server)]
  V <--> DB
  CB[(Core banking, read only)] --> DB
  DB --> M[Market Watch]
  I[Public market and news sources] --> M
```

## Tech stack
Node.js, Express, Microsoft SQL Server, plain JavaScript front end, Server-Sent Events, Excel import and export, PDF reports.

## Highlights
- Maker-checker authorization with an append-only history
- Parameterised SQL, bcrypt passwords, failed-sign-in lockout, Content Security Policy
- Open pages update themselves when the database changes
- A demo mode for Market Watch that needs no database

## Try it
Market Watch runs on sample data:
```bash
cd market-watch-portal
npm ci
npm run demo
```
The other two need SQL Server and core banking tables. Copy `.env.example` to `.env`, review the scripts in `sql/`, then `npm ci` and `npm start`. The SQL scripts are reference copies with renamed objects and have not been run against a fresh server.

## Tests
`npm test` in each folder. The tests use a stand-in database.

## Documentation
[Full documentation and GitHub guide (PDF)](docs/Portal_Documentation_and_GitHub_Guide.pdf)

## Rights
All rights reserved. Published for portfolio viewing only.
