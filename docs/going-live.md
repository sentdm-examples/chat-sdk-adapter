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

The options of `createSentAdapter` are listed in `src/config.ts`: `acceptProfileEvents`, `defaultChannel`, `defaultCountry`, `smsMaxLength`, `whatsappMaxLength`, `windowFallback`, `templateScope`, `refuseWhenOptedOut`, `forwardKeywords`, `keywords`, `replayToleranceSeconds`, `dedupeTtlMs`, `maxRetries`, `maxBackoffMs`, `historyPageSize`, `historyMaxPages`, `userName`, `logger`.
