# AGENTS.md

This repository is an open source example: `chat-adapter-sent`, an adapter that lets a [Chat SDK](https://chat-sdk.dev) bot send and receive SMS and WhatsApp messages on Sent, in TypeScript (Node 22.13 or newer), with example bots and a console page. The first screen of the README is the best summary.

## Run it

- `npm install`
- `npm run demo` runs everything offline: the console, the example FAQ bot, the adapter and a mock of Sent in one process, with a simulated customer phone. It needs no account, no key and no `.env`, and it sends nothing. Ctrl+C stops it. `npm run demo -- --echo` runs the echo bot.
- `npm test` runs the unit and integration tests. `npx tsx --test tests/<file>.test.ts` runs one file.
- `npx playwright install chromium` once, then `npm run e2e` runs Playwright on Chrome against the offline demo. `npx playwright install firefox webkit` and `E2E_GROUP=engines npm run e2e` run the Firefox and WebKit smoke subset.
- `npm run typecheck`, `npm run lint`, `npm run lint:prose`, `npm run build`, `npm run check` (typecheck, lint, prose lint, tests and `npm audit`).

## Rules a change must keep

- `src/sent-client.ts` is the only file in `src/` that imports `@sentdm/sentdm`. The adapter talks to the `SentApi` interface, so tests can hand it a fake and the mock of Sent can stand in by changing the base address.
- The adapter verifies every webhook over the raw bytes before it reads anything, with the secrets of its own configuration, and a missing header, a bad signature and an old timestamp get the same answer. Nothing is acknowledged before it is verified.
- A duplicate is decided by a key built from fields inside the signed body (`src/events.ts`, `dedupeKey`), never by a header the signature does not cover.
- A failure while applying an event releases the claim and answers 500, so that Sent's retry is applied. An event of another account is acknowledged and ignored.
- A thread is one number on one channel. Thread ids are built and parsed in `src/thread-id.ts` only.
- Free text on WhatsApp goes out only while the 24 hour window is known open or unknown. A closed window is refused without calling Sent, or bridged by `windowFallback`. SMS follows Sent's own rule, which Sent decides.
- A contact who opted out is refused by the adapter with Sent's code `BUSINESS_004`, without a call to Sent. Sent's consent engine answers STOP, START and HELP, so those texts are not passed to the bot.
- Every send carries an idempotency key, the same one on every retry of that send. A key that Sent would silently ignore is refused before the send.
- Field names come from Sent's docs and OpenAPI document, never from memory. Event names and payload fields are in `src/events.ts`.
- Docs and UI text are plain sentences. `npm run lint:prose` rejects dashes, stock phrases, placeholder names and bold label bullets. A page in `docs/` may be titled with a question on its first line.
- Use fictional people and `+1 212 555 01xx` numbers in code, tests, docs and screenshots. Never commit a real phone number, an id from a live run, or a secret. Tests build secrets at run time, because a contiguous `whsec_` literal trips secret scanners. Check with `git grep -n -E 'whsec_[A-Za-z0-9+/=]{8,}'`, which must print nothing.
- Say what is simulated. The demo, the unit tests and the browser tests run against a mock of Sent. Do not describe them as a test against real Sent.
- The deploy files go together: `render.yaml`, `vercel.json`, `.vercelignore`, `api/`, `.env.example`, the two buttons of the README and `docs/going-live.md`. `tests/deploy.test.ts` pins them. A variable named in a button must be in `.env.example` and in the blueprint, the Vercel bot must refuse to run without a database, and a route under `api/` is one function with no state of its own.
- The adapter is written against the `chat` package as published on npm (`chat@4.49`), not against the head of its repository.

## Where things are

`README.md` has the layout. `docs/architecture.md` says which file decides what. `scripts/mock-sent.ts` is the offline stand in for Sent. `docs/testing-record.md` is the dated record of what ran.
