# How do I register the webhook and use a sender profile?

Create one webhook for `https://<your host>/webhooks/sent` with the events `message` and `contact`. Make it inheritable when the numbers belong to sender profiles, for example one profile per customer of a multi-tenant bot, and tell the adapter which profile's events to hear.

## Register the webhook

```bash
npm run setup:webhook -- https://bot.example.com --write-env
npm run setup:webhook -- https://bot.example.com --inheritable --write-env   # also the events of sender profiles
```

The script reads `SENT_DM_API_KEY`, lists the webhooks, refuses to create a second one for the same address, and creates the webhook with `message` and `contact` events. Sent shows the signing secret once, at creation, so `--write-env` saves it to `.env` as `SENT_DM_WEBHOOK_SECRET`. Without the flag it prints the secret once. You can also create the webhook in the Sent dashboard and copy the secret there. Rotating the secret with Sent keeps the old one valid for 24 hours on a version 2 webhook: set both, separated by a comma, in `SENT_DM_WEBHOOK_SECRET` until the new one is live.

## Why a sender profile needs an inheritable webhook

A sender profile owns its numbers and records their messages inside the profile. On an account where the WhatsApp number belongs to a child profile, a text to that number is not a message of the organization: an organization webhook receives it only when the webhook is inheritable. Nothing is copied: an inheritable webhook of the organization delivers each profile's events to the same address, signed with the same secret, and `payload.account_id` names the profile. Without `is_inheritable`, the adapter hears the SMS number of the organization and never the profile's WhatsApp number.

## Tell the adapter whose events are its own

| Setup | Options | What the adapter hears and how it replies |
| --- | --- | --- |
| The organization's own numbers | none | Events with the account of the key (read once with `GET /v3/me`). Replies without a header |
| One profile owns the numbers | `profileId: '<profile id>'` | The profile's events only. Every request carries `x-profile-id`, and the thread ids have no profile part |
| An organization bot that also serves profiles | `acceptProfileEvents: ['<profile id>']`, or `true` for every profile | Its own events and those of the listed profiles. A profile's thread id ends with the profile id, and a reply to it carries `x-profile-id` of that profile |

An event of an account that is not accepted is acknowledged with 200 and ignored, so Sent does not retry it and the bot never answers a stranger. The `x-profile-id` header works with organization keys only, and the profile must belong to the organization.

```ts
createSentAdapter({
  accountId: undefined,                       // default: the account behind the key
  acceptProfileEvents: [process.env.SENT_PROFILE_ID!],
});
```

Templates belong to an account too: a profile sees only its own, see [Why does my template send say Template not found for a sender profile?](why-does-my-template-send-say-template-not-found-for-a-sender-profile.md). Consent and the WhatsApp window belong to an account: a contact who sent STOP to the organization's number has not opted out of the profile's, because Sent keeps a contact per account.

## Check it

1. `GET /v3/webhooks` shows the webhook with `is_inheritable: true` when profiles are needed.
2. Text the number. The console (`npm run console`) lists the thread, and the adapter log shows `Text received`.
3. A request that is not signed is refused: `curl -i -X POST https://bot.example.com/webhooks/sent -d '{}'` answers 401.
