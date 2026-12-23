# Manual test plan

The steps a person runs with a real Sent account and a phone, after the automated suites pass. Use a phone you own. Everything below sends real texts and costs real money, a few cents each.

## Before you start

- A Sent account with an SMS number that can receive texts, and the API key.
- The adapter running with `npm run console` and a webhook that points at it, registered with `npm run setup:webhook -- <public url> --write-env`. For WhatsApp on a sender profile, register it with `--inheritable` and set `SENT_WHATSAPP_PROFILE_ID`.
- `SENT_SANDBOX` is not `true`.

## Steps

| Step | Do | Expect |
| --- | --- | --- |
| 1 | Text `Hello from my phone` to the SMS number | The console shows the thread `sent:sms:<digits>`, the FAQ bot's greeting, and its status moving to `DELIVERED`. The greeting arrives on the phone |
| 2 | In the console project, call `adapter.postMessage` twice with the same `idempotencyKey` (the console route `POST /api/send` takes `idempotencyKey`) | One text arrives. Sent's conversation list holds one message |
| 3 | Text `STOP` | The thread shows `Opted out: Yes`. The only text the phone receives is Sent's own confirmation. The bot says nothing |
| 4 | Call `POST /api/send` for the thread | `{ ok: false, code: 'BUSINESS_004' }` and no request to Sent |
| 5 | Text `START` | The thread shows `Opted out: No`. A send goes out again. Sent's own confirmation arrives |
| 6 | Text the WhatsApp number | The thread `sent:whatsapp:<digits>:<profile id>` appears, with an open window, and the bot's reply arrives in WhatsApp |
| 7 | Call `adapter.postTemplate` for the WhatsApp thread with an approved template and its variables | The template arrives in WhatsApp, with the window open or closed. As a sender profile, the template must be the profile's own, or `templateScope` must be `organization`. With `windowFallback` set, a post on a thread whose window is closed sends the template instead |
| 8 | Read `GET /api/history` for each thread, and Sent's `GET /v3/conversations` | The same messages, in the same order, with the same ids |
| 9 | Send the webhook a request with a wrong signature, no signature, another secret, and a correct signature that is 15 minutes old | Each answers 401, and nothing is sent |

Steps 1 to 9 are what the live session of the maintainers runs, with a script that opens the console and prompts for each text. The result of the last run is in the [testing record](testing-record.md).
