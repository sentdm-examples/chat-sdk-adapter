<p align="center"><picture><source media="(max-width: 600px)" srcset="docs/banner-mobile.svg"><img src="docs/banner.svg" alt="Chat adapter for Sent: a Chat SDK bot on SMS and WhatsApp, with signed webhooks, templates, STOP handling and message history" width="100%"></picture></p>

<h1 align="center">Chat SDK Adapter for SMS and WhatsApp</h1>

<p align="center"><b>An open source adapter that lets a <a href="https://chat-sdk.dev">Vercel Chat SDK</a> bot send and receive SMS and WhatsApp messages on <a href="https://sent.dm">Sent</a>, one thread per phone number and channel.</b></p>

<p align="center"><a href="#try-it"><img src="docs/assets/pill-demo.svg" alt="Run the demo" width="138" height="40"></a>&nbsp;<a href="#add-the-adapter-to-your-bot"><img src="docs/assets/pill-add.svg" alt="Add the adapter" width="154" height="40"></a>&nbsp;<a href="docs/README.md"><img src="docs/assets/pill-docs.svg" alt="Docs" width="76" height="40"></a>&nbsp;<a href="#deploy"><img src="docs/assets/pill-deploy.svg" alt="Deploy" width="90" height="40"></a></p>

<p align="center"><a href="https://github.com/sentdm-examples/chat-sdk-adapter/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/sentdm-examples/chat-sdk-adapter/ci.yml?style=flat-square&labelColor=130f0c&color=266df0&label=CI"></a> <img alt="Node.js 22.13 or later" src="https://img.shields.io/badge/Node-22.13%2B-266df0?style=flat-square&labelColor=130f0c"> <img alt="TypeScript strict mode" src="https://img.shields.io/badge/TypeScript-strict-266df0?style=flat-square&labelColor=130f0c"> <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-266df0?style=flat-square&labelColor=130f0c"> <img alt="Chat SDK 4" src="https://img.shields.io/badge/Chat_SDK-4-266df0?style=flat-square&labelColor=130f0c"> </p>

## What you get

- **Receive** texts as messages in threads, and reply with `thread.post`.
- **Bridge** a closed WhatsApp window with an approved template.
- **Protect** the webhook with a signature check, duplicate keys and STOP handling.

## Add the adapter to your bot

Install it from GitHub (the build runs on install) and give the bot two handlers. The package name follows the pattern Chat SDK sets for community adapters.

```bash
npm install chat chat-adapter-sent@github:sentdm-examples/chat-sdk-adapter \
  @chat-adapter/state-memory
```

```ts
import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat } from 'chat';
import { createSentAdapter } from 'chat-adapter-sent';

export const bot = new Chat({
  userName: 'my-bot',
  adapters: { sent: createSentAdapter() }, // reads the key and the secret from env
  state: createMemoryState(),
  concurrency: 'queue', // a customer who sends two texts in a row gets both answered
});

bot.onNewMention(async (thread, message) => {
  await thread.subscribe();
  await thread.post(`Hi, you said: ${message.text}`);
});

bot.onSubscribedMessage(async (thread, message, context) => {
  for (const m of context?.skipped ?? []) await thread.post(`You said: ${m.text}`);
  await thread.post(`You said: ${message.text}`);
});
```

Without `concurrency: 'queue'`, Chat SDK drops a text that arrives while the handler of its thread is still running, and a customer who sends two texts in a row gets one answer. With it, the handler runs again for the latest text and gets the ones in between as `context.skipped`.

`createSentAdapter()` throws when `SENT_DM_API_KEY` is not set, and it runs when the module that holds the bot is loaded. In Next.js that includes `next build`, which loads each route to collect its data, so set the key (for example in `.env.local`, and in the build environment of your host) before you build, or create the bot on the first request instead of at the top of the module.

Route `POST /webhooks/sent` to `bot.webhooks.sent(request, { waitUntil })`, and register that address with Sent: [How do I receive replies in a Chat SDK bot?](docs/how-do-i-receive-replies-in-a-chat-sdk-bot.md).

**Who it is for.** You are building a bot with Chat SDK and want it on SMS and WhatsApp, or you want to see how a messaging adapter is built on Sent: signature checks over raw bytes, duplicate keys, idempotent sends, the WhatsApp window, consent and history. It includes an echo bot, an FAQ bot and a console page that runs offline against a mock of Sent.


<details><summary>What this covers, in the words people search with</summary>

Looking for: a Chat SDK adapter for SMS and WhatsApp, a community adapter for `chat`, a TypeScript SMS bot, verifying a Standard Webhooks signature in TypeScript, an idempotent send, sending a WhatsApp template when the 24 hour window is closed, handling STOP and START in a bot, splitting a long SMS at 1600 characters without breaking emoji, counting SMS segments, one bot thread per phone number, an inheritable webhook for a sender profile, and testing an SMS bot without real texts.

</details>

## Key Sent integration files

These files hold the adapter, and `src/sent-client.ts` is the only one that calls the Sent SDK.

- [`src/sent-client.ts`](src/sent-client.ts) is the only file that calls the Sent SDK: `POST /v3/messages` with an idempotency key and `x-profile-id`, `GET /v3/conversations`, `GET /v3/me`, with retries for a 429, a 5xx and a lost connection.
- [`src/adapter.ts`](src/adapter.ts) is the `SentAdapter` that Chat SDK holds: the webhook, posting, templates, history, thread status.
- [`src/signature.ts`](src/signature.ts) checks a version 1 or version 2 webhook over the raw bytes, with the replay window and several secrets for rotation.
- [`src/events.ts`](src/events.ts) reads `message.received`, the status events and `contact.opt_out` and `contact.opt_in`, and builds the duplicate key from the signed body.
- [`src/state.ts`](src/state.ts), [`src/window.ts`](src/window.ts) and [`src/split.ts`](src/split.ts) keep message states and consent, decide the WhatsApp window and split long replies.

More detail is in [architecture](docs/architecture.md), [security](docs/security.md), [going live](docs/going-live.md), [limitations](docs/limitations.md) and the [FAQ](docs/faq.md).

## Questions the docs answer

Each page answers one question, in the words a developer asks it.

- [How do I send a text from a Chat SDK bot?](docs/how-do-i-send-a-text-from-a-chat-sdk-bot.md)
- [How do I receive replies in a Chat SDK bot?](docs/how-do-i-receive-replies-in-a-chat-sdk-bot.md)
- [How do I verify a Standard Webhooks signature in TypeScript?](docs/how-do-i-verify-a-standard-webhooks-signature-in-typescript.md)
- [How do I run one bot on SMS and WhatsApp with one thread per phone number?](docs/how-do-i-run-one-bot-on-sms-and-whatsapp-with-one-thread-per-phone-number.md)
- [How do I split a long SMS into 1600 character parts without breaking emoji?](docs/how-do-i-split-a-long-sms-into-1600-character-parts-without-breaking-emoji.md)
- [How do I use WhatsApp templates when the window is closed?](docs/how-do-i-use-whatsapp-templates-when-the-window-is-closed.md)
- [How do I register the webhook and use a sender profile?](docs/how-do-i-register-the-webhook-and-use-a-sender-profile.md)
- [How do I handle STOP and START?](docs/how-do-i-handle-stop-and-start.md)
- [Why does my template send say Template not found for a sender profile?](docs/why-does-my-template-send-say-template-not-found-for-a-sender-profile.md)
- [How do I test a Chat SDK bot without a Sent account?](docs/how-do-i-test-a-chat-sdk-bot-without-a-sent-account.md)

## Try it

Clone it and run the demo. It needs no account, no key and no `.env`.

```bash
git clone https://github.com/sentdm-examples/chat-sdk-adapter.git && cd chat-sdk-adapter
npm install
npm run demo     # then open the address it prints and text the bot (add ?view=present)
npm run check    # typecheck, lint, prose lint, tests, dependency audit
```

Requires Node.js 22.13 or later. `npm run demo` needs no account, no key and no `.env`, and it sends nothing: the mock of Sent simulates Sent and the phone. The adapter, the Sent SDK it calls, the bot, the signed webhooks and the console are the real code. To use a real account, create the webhook with `npm run setup:webhook`, put the key and the secret in `.env`, and follow [going live](docs/going-live.md).

<p align="center"><img src="docs/demo.gif" alt="A recording of the console: a customer asks Juniper Home Services for the opening hours and the price, and the bot answers each with a delivered status, STOP marks the thread as opted out, START turns texts back on, and the bot answers a booking question" width="800"></p>

## How it works

A person texts a number of your Sent account. Sent posts a signed `message.received` event to your webhook. The adapter checks it, and Chat SDK runs your handler in the thread `sent:sms:<number>`. Your handler posts a reply, and the adapter sends it with `POST /v3/messages`, on the channel of the thread. Sent reports each step of the delivery as a webhook, and the adapter keeps the status of every message it sent.

<p align="center"><picture><source media="(max-width: 600px)" srcset="docs/flow-mobile.svg"><img src="docs/flow.svg" alt="A swimlane diagram with four lanes: the customer phone sends a text, Sent posts a signed webhook, the adapter verifies it and runs your bot, your bot answers, the adapter sends the reply through Sent, Sent delivers it to the phone and reports the status to the adapter, which tells your bot" width="100%"></picture></p>

1. `handleWebhook` verifies the signature over the raw bytes and the five minute window, then claims the event with a key built from the signed body, so a retry is a no-op.
2. A text becomes a `Message` in the thread of its number and channel. WhatsApp texts of a sender profile arrive through an inheritable webhook, and the thread id carries the profile.
3. STOP, START and HELP are answered by Sent. The adapter marks the thread through `contact.opt_out` and `contact.opt_in`, and refuses to send to an opted out contact with Sent's code `BUSINESS_004`.
4. A reply is split to fit the channel, sent with an idempotency key, and pinned to the channel of the thread. On WhatsApp a closed 24 hour window is refused, or bridged by the approved template you name.
5. The status events `QUEUED`, `ROUTED`, `SENT`, `DELIVERED`, `FAILED`, `BLOCKED` and `FILTERED` move the state of the message forward. A late event never moves it back.

## Screenshots

Four views of the offline demo, with a fictional customer. `npm run cards` redraws them from `docs/screenshots/`.

<p align="center"><img src="docs/cards/conversation-sms.png" alt="The customer asks for the hours and the price. Each bot answer carries a delivered status." width="49%"> <img src="docs/cards/whatsapp-open.png" alt="WhatsApp is a thread of its own. The thread card shows the 24 hour window open, with a countdown." width="49%"></p>
<p align="center"><img src="docs/cards/whatsapp-template.png" alt="The window has closed, so the reply goes out as the approved template and the card says closed." width="49%"> <img src="docs/cards/opted-out.png" alt="The customer texts STOP. The bot says nothing more, and the thread card reads Opted out: Yes." width="49%"></p>

## Configuration

Only the key and the secret are required. Everything else has a default.

| Setting | What it is |
| --- | --- |
| `SENT_DM_API_KEY` | The Sent API key. Server only. |
| `SENT_DM_WEBHOOK_SECRET` | The signing secret of the webhook. Several, separated by commas, while one is rotated. |
| `SENT_PROFILE_ID` | Optional. Send as this sender profile (`x-profile-id`). Its events are the adapter's own. |
| `SENT_ACCOUNT_ID` | Optional. The account whose events are the adapter's own. Default: the profile, else the account behind the key. |
| `SENT_SANDBOX` | Optional. `true` makes Sent validate each send and deliver nothing. |
| `SENT_BASE_URL` | Optional. Another API address, such as the offline mock. |

`createSentAdapter` also takes `acceptProfileEvents`, `windowFallback`, `defaultChannel`, `defaultCountry`, `smsMaxLength`, `whatsappMaxLength`, `refuseWhenOptedOut`, `forwardKeywords`, `keywords`, `maxRetries` and more, listed in [going live](docs/going-live.md).

## What is in the box

The repository holds the adapter, two bots to copy from, and what you need to try it offline.

- `chat-adapter-sent`: the adapter, with the factory `createSentAdapter`, `postTemplate`, `getThreadStatus`, `onMessageStatus`, `onConsentChange`, `splitText`, `smsSegments` and `normalizePhone`.
- Two example bots, an echo bot and an FAQ bot that uses `onNewMention` and `onSubscribedMessage`, and a console page that shows a conversation, the status of each reply and the thread state, with a developer view that adds test controls and what the adapter did. It runs against the mock of Sent with a simulated customer phone, or against your real account.
- An offline mock of Sent with the v3 shapes, Sent's conversation rules and signed webhooks, and `npm run demo`. `npm run setup:webhook` creates the real webhook, inheritable when you ask, and saves the secret.
- A Dockerfile for the FAQ bot, docs for each question a developer asks, a manual test plan, limitations and a testing record.

## Deploy

Deploy the FAQ bot to Render or Vercel, or run the Docker image anywhere.

<p align="center">
  <a href="https://render.com/deploy?repo=https://github.com/sentdm-examples/chat-sdk-adapter"><img src="https://render.com/images/deploy-to-render-button.svg" alt="Deploy to Render" height="32"></a>&nbsp;
  <a href="https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fsentdm-examples%2Fchat-sdk-adapter&env=SENT_DM_API_KEY%2CSENT_SANDBOX&envDescription=The%20Sent%20API%20key%2C%20and%20true%20to%20start%20in%20sandbox%20mode%2C%20where%20Sent%20checks%20each%20reply%20and%20delivers%20nothing.&envLink=https%3A%2F%2Fgithub.com%2Fsentdm-examples%2Fchat-sdk-adapter%2Fblob%2Fmain%2Fdocs%2Fgoing-live.md%23vercel&project-name=chat-sdk-adapter&repository-name=chat-sdk-adapter&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%7D%5D"><img src="https://vercel.com/button" alt="Deploy with Vercel" height="32"></a>
</p>

**`SENT_SANDBOX` is `true` in the Render blueprint and in the Vercel button, so a first deploy delivers nothing: Sent checks each reply and reports it as simulated. Set it to `false` when you are ready.**

- Render builds the [`Dockerfile`](Dockerfile) as one always on web service that runs the FAQ bot, checks `/healthz`, and asks for the Sent key and the webhook secret. [`render.yaml`](render.yaml) holds the choices. The bot keeps its state in memory, which suits one instance. Add a Postgres database and set `DATABASE_URL` to share state or keep it over a restart.
- Vercel runs the bot as functions: `POST /webhooks/sent` and `GET /healthz`, with the console page as static files. Functions share no memory, so the button adds a Neon Postgres database through the Vercel integration, and the bot keeps its duplicate keys, message states, consent and the console's threads there. Without a database the route answers 503 and says why. The console page shows what customers wrote, so it is locked: set `SENT_CONSOLE_TOKEN` to a long random value and open `https://<project>.vercel.app/#token=<value>`. [`vercel.json`](vercel.json) holds the region, the rewrites and the security headers.
- Docker runs anywhere:

```bash
docker build -t chat-sdk-adapter .
docker run -p 3000:3000 -e SENT_DM_API_KEY=... -e SENT_DM_WEBHOOK_SECRET=... \
  chat-sdk-adapter
```

In your own app, call `bot.webhooks.sent(request, { waitUntil })` from a route handler on any host that runs Node 22. The steps from key to first text are in [going live](docs/going-live.md).

### The webhook comes second

Sent shows a webhook's signing secret once, when the webhook is created, and the webhook needs the public address, which a host gives you only after the first deploy. So every host takes two steps:

1. Deploy. The page loads, and `POST /webhooks/sent` answers `503` until the secret is set.
2. From a machine that has the key, register the webhook for the address and save the secret: `npm run setup:webhook -- https://your-address --write-env`. Put `SENT_DM_WEBHOOK_SECRET` from the output into the host and redeploy. On Render, replace the placeholder of the blueprint. On Vercel, use the production address of the project.

## Project layout

Every folder and every file of `src/` is listed, with what it holds.

```text
chat-sdk-adapter/
├── .github/                                 CI, CodeQL, dependency review, Dependabot
├── api/                                     Vercel functions: webhook, health, state
├── docs/                                    Guides, reference, the testing record
│   ├── how-*.md, why-*.md                   Pages that answer one question each
│   ├── architecture.md, security.md         Which file decides what, the checks
│   ├── going-live.md, faq.md                Real numbers, common questions
│   ├── limitations.md, testing-record.md    What it does not do, test results
│   ├── manual-test-plan.md                  Steps for a person with a phone
│   ├── banner*.svg, flow*.svg               README images
│   ├── demo.gif, social-preview.*           Demo recording, social preview
│   └── assets/, cards/, src/, screenshots/  Pills, cards, banner source, shots
├── e2e/                                     Playwright suite and the recorders
├── examples/                                Bots and the console
│   ├── echo-bot/, faq-bot/                  The smallest bot, and an FAQ bot
│   ├── console/                             The page, its server, the observed adapter
│   ├── vercel/                              The bot that the Vercel functions run
│   ├── serve.ts, state.ts                   Node http bridge, memory or Postgres state
├── public/                                  The Inter font of the console
├── scripts/                                 Offline demo, tools, the README design
│   ├── mock-sent.ts, demo.ts                Offline stand in for Sent, npm run demo
│   ├── setup.ts, env-file.ts                Creates the webhook, saves its secret
│   ├── lint-prose.ts, check-counts.ts       Prose lint, README counts
│   ├── make-*.mjs, design.config.json       Draw the README images
│   └── lib/, fonts/, verify-readme.mjs      Shared code, fonts, README render check
├── src/                                     The adapter
│   ├── adapter.ts, sent-client.ts           SentAdapter, the only Sent SDK import
│   ├── signature.ts, events.ts              Signature check, bodies, duplicate key
│   ├── state.ts, window.ts                  Claims, states, consent, 24 hour window
│   ├── thread-id.ts, split.ts               Thread ids, splitting, SMS segments
│   ├── format.ts, history.ts                Markdown to text, message history
│   ├── keywords.ts, phone.ts                STOP keywords, E.164
│   ├── errors.ts, config.ts                 Errors and settings
│   └── types.ts, index.ts                   Types and the public exports
├── tests/                                   Unit and integration tests
├── AGENTS.md, CONTRIBUTING.md               For people and tools that change the code
├── SECURITY.md, LICENSE                     Reporting a problem, MIT license
├── Dockerfile, render.yaml, vercel.json     The image, the Render and Vercel settings
├── biome.json, .vercelignore                Lint settings, what an upload leaves out
├── package.json, tsconfig.json, .env.example  Scripts, compiler settings, settings
└── README.md                                This file
```

## Testing

Run the tests without an account. The browser suite drives the console against the offline demo.

```bash
npm test                        # unit and integration tests against the mock of Sent
npm run check                   # typecheck, lint, prose lint, tests, dependency audit
npx playwright install chromium # once, so that the browser suite has a browser
npm run e2e                     # Playwright on Chrome against the offline demo
```

- `npm test`: 486 unit and integration tests pass. They run the real adapter with Chat SDK, the Sent SDK and signed webhooks against the mock of Sent: signature vectors, replay and duplicates, out of order statuses, thread ids, the 24 hour window, templates, STOP, profile headers, error mapping, idempotency, 429 backoff, splitting at 1600 characters with emoji, and E.164, plus guards that fail on a secret, a key or a real number in the tree. They also cover texts that arrive together, including one that is parked just as the handler finishes, a console that another site cannot drive, and the lock on the console of a deployment.
- Playwright on Chrome: 48 tests pass in CI, at desktop width and at 390 by 844 with touch, with an axe scan of every page and state (no rule switched off), keyboard checks, the error states of the page and checks that a contact's text stays text. Firefox, WebKit and WebKit with an iPhone 13 profile run a 5 test smoke subset in CI, with no retries. The whole browser suite also runs on Firefox, and on WebKit with its phone spec on the iPhone 13 profile, each in a job of its own with no retries.
- Live sessions through Sent with one handset covered an inbound text and the bot's reply, idempotent sends with delivery receipts, STOP and START, WhatsApp as a sender profile through an inheritable webhook, a template through the adapter as a sender profile and as the organization, message history, and forged and replayed webhooks. A deploy to Vercel with a shared Postgres state answered signed, forged, unsigned and duplicate webhooks as expected and served the console.
- CI: `build`, `e2e (chrome)`, `e2e (firefox)`, `e2e (webkit)`, `e2e (firefox and webkit smoke)`, `docker (amd64)`, `CodeQL` and `Dependency review` pass, and code scanning has 0 open alerts.

Every run, date, count, price and duration is in [docs/testing-record.md](docs/testing-record.md). [AGENTS.md](AGENTS.md) says how to add a test, and the [manual test plan](docs/manual-test-plan.md) has the steps for a person.

## Security

Details are in [docs/security.md](docs/security.md). [SECURITY.md](SECURITY.md) says how to report a problem.

- A webhook is read only after its signature matches over the raw bytes with a configured secret and its timestamp is within five minutes. Every failure gets the same 401.
- The duplicate key comes from the signed body, never from a header the signature does not cover.
- An event of another account is acknowledged and ignored, so the bot never answers a stranger.
- A contact's text is plain text and is never read as Markdown or markup.
- The key and the secret stay in the environment and never reach a log or a page.

## FAQ

Short answers to the questions people ask first.

**What is Chat SDK Adapter for Sent?**

An open source adapter, in TypeScript, that lets a bot built with Chat SDK send and receive SMS and WhatsApp messages on Sent. It implements the Chat SDK adapter interface, so `onNewMention`, `onSubscribedMessage` and `thread.post` work over text.

**Who is it for?**

Developers who build a bot with Chat SDK and want it on SMS and WhatsApp, and teams that want a reference for a messaging adapter: signature checks, duplicate keys, idempotent sends, the WhatsApp window, consent and history.

**Do I need a Sent account to try it?**

No. `npm run demo` runs the console, the bot, the adapter and a mock of Sent in one process, with no key and no `.env`. Sent and the phone are simulated there, which the page says in its footer. For real texts you need an account, an API key and a webhook.

**How does a text become a thread?**

A thread is one phone number on one channel, such as `sent:sms:12125550142`. A person on SMS and on WhatsApp has two threads, and a reply never changes channel. A number of a sender profile adds the profile id at the end.

**Does every text reach `onNewMention`?**

The first one does, because a text thread is a direct message. After `thread.subscribe()` the next ones reach `onSubscribedMessage`.

**What happens when a WhatsApp window is closed?**

`postMessage` throws `SentWindowClosedError` without calling Sent, or sends the approved template you set as `windowFallback`. `postTemplate` sends a template whenever you ask.

**How do I send once when my code retries?**

Pass `idempotencyKey` to `adapter.postMessage`. Sent returns the first answer again, so a retry is one message. Without a key, two posts are two messages.

**How are texts billed?**

Sent bills per message, and an SMS per segment. `smsSegments` counts the segments of a text before you send it, and `splitText` keeps each part within the segment limit. A send the adapter refuses, for an opted out contact or a closed WhatsApp window, never reaches Sent. With `SENT_SANDBOX=true` Sent validates each send and delivers nothing. Check current rates in the Sent dashboard.

**How do I secure the webhook?**

The adapter reads an event only after its signature matches over the raw bytes with a configured secret and its timestamp is within five minutes, and every failure gets the same 401. The duplicate key comes from the signed body. Keep the key and the secret in the environment. [docs/security.md](docs/security.md) has the details.

**How do I deploy it?**

Mount `bot.webhooks.sent` in a route on the host you already use, or run the Dockerfile. The [Deploy](#deploy) section and [going live](docs/going-live.md) list the steps.

**How do I test my bot without real texts?**

Point `SENT_BASE_URL` at the mock in `scripts/mock-sent.ts`, which answers the v3 shapes the adapter uses and posts signed webhooks. The tests in `tests/` show the pattern, and [How do I test a Chat SDK bot without a Sent account?](docs/how-do-i-test-a-chat-sdk-bot-without-a-sent-account.md) walks through it.

**Can I change the console page?**

Yes. It is plain HTML, CSS and one script in `examples/console/`, with no build step. `?view=present` shows the business view and the default view adds test controls and the adapter log.

**What runs where?**

Your bot and the adapter run in your process or container. Sent carries the texts and posts the signed events to your webhook. The console and the mock run only in the example, and the adapter calls Sent only through `src/sent-client.ts`.

More answers are in [docs/faq.md](docs/faq.md).

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the guidelines, and [AGENTS.md](AGENTS.md) says how to add a test. Run `npm run check` before you open a pull request. Report a security problem as [SECURITY.md](SECURITY.md) says, not in a public issue.

## Related examples

More Sent examples that share the ideas used here.

- [multi-tenant-messaging-starter](https://github.com/sentdm-examples/multi-tenant-messaging-starter): one app for many customers, each with a sender profile, which is the model the inheritable webhook here serves.
- [shared-team-inbox](https://github.com/sentdm-examples/shared-team-inbox): a shared inbox for SMS, WhatsApp and RCS, with the same window and consent rules.
- [ai-support-agent](https://github.com/sentdm-examples/ai-support-agent): an AI agent that answers over SMS and WhatsApp.
- [webhook-receivers](https://github.com/sentdm-examples/webhook-receivers): webhook receiver starters with signature checks.

## License

MIT, held by Sent. See [LICENSE](LICENSE).

<p align="center"><a href="docs/README.md">Docs</a> &nbsp;·&nbsp; <a href="https://github.com/sentdm-examples/chat-sdk-adapter/issues">Issues</a> &nbsp;·&nbsp; <a href="https://sent.dm">Sent</a><br><sub>Released under the <a href="LICENSE">MIT license</a>.</sub></p>
