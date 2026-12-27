# Going live

From the offline demo to a real number.

1. **Key.** Create an API key in the Sent dashboard and set `SENT_DM_API_KEY`. An organization key can use `x-profile-id`. A key of a sender profile cannot.
2. **Numbers.** SMS needs a number with an inbound path. An alphanumeric sender id is send only: no text ever comes back. WhatsApp needs a connected account. If the WhatsApp number belongs to a sender profile, see step 4.
3. **Public address.** Sent needs an https address that reaches `POST /webhooks/sent`. Use your host, or a tunnel while you try it.
4. **Webhook.** `npm run setup:webhook -- https://your-host --write-env` creates the webhook with the events `message` and `contact` and saves the signing secret. Add `--inheritable` when a sender profile owns a number, and then set `acceptProfileEvents` or `profileId`, see [How do I register the webhook and use a sender profile?](how-do-i-register-the-webhook-and-use-a-sender-profile.md).
5. **Template.** Create and get approved at least one template for the case where a WhatsApp reply meets a closed window, and set `windowFallback`. The template needs a value for every variable it declares. A sender profile sees only its own templates: create the template in the profile, or set `templateScope: 'organization'`, see [Why does my template send say Template not found for a sender profile?](why-does-my-template-send-say-template-not-found-for-a-sender-profile.md).
6. **State.** Use a shared state adapter, such as Redis or Postgres, when more than one instance runs or when instances restart. The adapter keeps its claims, message states and consent there.
7. **Check.** Text the number. The console (`npm run console`, which binds to localhost) lists the thread, the reply and its status. Send STOP, then a send from your code: it must throw `SentOptedOutError`. Send START.
8. **Sandbox off.** `SENT_SANDBOX` is not `true`. A sandbox send is accepted with a 202 and delivers nothing.

## Deploy to a host

The README has a button for each host. Both start in sandbox mode, where Sent checks each reply and delivers nothing. Every host takes two steps, because the signing secret of a webhook exists only after the webhook is registered for the public address, and Sent shows it once: deploy, run `npm run setup:webhook -- https://your-address --write-env`, put `SENT_DM_WEBHOOK_SECRET` into the host and deploy again. Until then `POST /webhooks/sent` answers 503.

### Vercel

The bot runs as functions: [`api/webhooks/sent.ts`](../api/webhooks/sent.ts), `api/healthz.ts` and `api/state.ts` for the console page, which is static. [`vercel.json`](../vercel.json) rewrites `/webhooks/sent` and `/healthz` to them, so the address you register is the same as on every other host, and builds the page files with `scripts/vercel-build.ts`. [`.vercelignore`](../.vercelignore) keeps `.env` out of an upload.

Functions share no memory, so the bot needs a database for its state: the duplicate keys, the message states, the consent marks and the threads the console shows. The button adds a Neon Postgres database through the Vercel integration, which sets `POSTGRES_URL`, and `createPostgresState` of `@chat-adapter/state-pg` reads it. Without `POSTGRES_URL` or `DATABASE_URL` the route answers 503 and says so. Redis works the same way through `@chat-adapter/state-redis`.

The console page shows what customers wrote, and a deployed address is public, so `GET /api/state` answers only a request that carries the token in `SENT_CONSOLE_TOKEN`, and numbers in it are masked. Without that variable the page says the console is off. To read it, set `SENT_CONSOLE_TOKEN` to a long random value, deploy again, and open `https://<project>.vercel.app/#token=<the value>`. The page keeps the token for the tab and removes it from the address.

1. Create the project from the button, or with `vercel deploy --prod`, and a Postgres database. Put the database in the same region as the functions (`iad1`).
2. Set `SENT_DM_API_KEY` and `SENT_SANDBOX` in Production, `SENT_CONSOLE_TOKEN` if you want the console page, and `SENT_WHATSAPP_PROFILE_ID` if a sender profile owns the WhatsApp number.
3. Use the production address of the project, not the address of one deployment, which can sit behind a Vercel sign in page that Sent cannot pass.
4. Register the webhook for that address, set `SENT_DM_WEBHOOK_SECRET` and deploy again.

### Render

[`render.yaml`](../render.yaml) is a Blueprint for one Docker web service built from the `Dockerfile`, with `/healthz` as the health check. It asks for `SENT_DM_API_KEY` and `SENT_DM_WEBHOOK_SECRET` and starts with `SENT_SANDBOX` set to `true`. The bot keeps its state in memory, which suits one instance. To share state or keep it over a restart, add a Postgres database and set `DATABASE_URL`: the example bot uses it when it is set.

1. Create the Blueprint from the button and enter the key. Enter any text for the secret.
2. When the service is live, register the webhook for its address (`https://<service>.onrender.com`), then replace the secret in the dashboard and let Render deploy again.

## Run it as a container

```bash
docker build -t chat-sdk-adapter .
docker run -p 3000:3000 -e SENT_DM_API_KEY=... -e SENT_DM_WEBHOOK_SECRET=... chat-sdk-adapter
```

The image runs the example FAQ bot. It serves `POST /webhooks/sent` and `GET /healthz`, runs as the `node` user, and holds no secret. It uses the memory state, so it is for trying the bot and not for several instances.

## Settings

| Setting | What it is |
| --- | --- |
| `SENT_DM_API_KEY` | The API key. Required unless you pass `api` |
| `SENT_DM_WEBHOOK_SECRET` | The signing secret, or several separated by commas while one is rotated |
| `SENT_PROFILE_ID` | Send as this sender profile. Its events are the adapter's own |
| `SENT_ACCOUNT_ID` | The account whose events are the adapter's own. Default: the profile, else the account behind the key |
| `SENT_TEMPLATE_SCOPE` | `profile` (default) or `organization`. Where a template is looked up when sending as a sender profile |
| `SENT_SANDBOX` | `true` makes Sent validate each send and deliver nothing |
| `SENT_BASE_URL` | Another API address, such as the offline mock |
| `POSTGRES_URL` or `DATABASE_URL` | A Postgres database for the state of the example bots. The deployed Vercel bot needs it |
| `SENT_CONSOLE_TOKEN` | Vercel only. The token that opens the console page of a deployment. Without it `/api/state` answers 403 |

The options of `createSentAdapter` are listed in `src/config.ts`: `acceptProfileEvents`, `defaultChannel`, `defaultCountry`, `smsMaxLength`, `whatsappMaxLength`, `windowFallback`, `templateScope`, `refuseWhenOptedOut`, `forwardKeywords`, `keywords`, `replayToleranceSeconds`, `dedupeTtlMs`, `maxRetries`, `maxBackoffMs`, `historyPageSize`, `historyMaxPages`, `userName`, `logger`.
