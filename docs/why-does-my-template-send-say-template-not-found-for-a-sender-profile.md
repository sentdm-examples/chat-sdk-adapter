# Why does my template send say Template not found for a sender profile?

A sender profile sees only its own templates. The template you named probably belongs to the organization, and Sent looks it up inside the profile when the request carries `x-profile-id`. The adapter throws `SentTemplateNotFoundError` with Sent's code `RESOURCE_002`.

## What Sent does

Contacts and templates are dedicated to the profile that created them. There is no inheritance and no sharing between profiles: the organization sees the records of every profile beneath it, and a profile never sees the organization's. The profile fields `inherit_templates` and `allow_template_sharing` are still accepted but ignored, and every profile reads them back as `false`, so there is nothing to switch on. This is in Sent's guide to [sender profiles](https://docs.sent.dm/start/concepts/sender-profiles). On an account where the WhatsApp number belongs to a profile, `GET /v3/templates` with `x-profile-id` lists only the templates that profile made, plus its three auto replies (HELP, OPT_IN and OPT_OUT), while the same call without the header lists the organization's.

So `{ template: { name: 'support_follow_up' } }` sent as the profile answers `404 RESOURCE_002: Template not found`, although the template is approved at the organization level and the same send without the header is delivered.

## What the adapter does

```text
SentTemplateNotFoundError: RESOURCE_002: Template "support_follow_up" was not found for the sender profile <id>. A sender profile sees only its own
templates and never the organization's, so create the template in the profile, or set templateScope: 'organization' to send it as the organization.
```

The error carries `template` and `profileId`, and `sentErrorDetails(error)` gives the status and the request id. It is thrown after one request. `windowFallback` meets the same error, because it sends the template with the same call.

## Two ways to fix it

1. **Create the template in the profile.** Make and submit it with `x-profile-id` of the profile (or with the profile's own key), and wait for its approval. This is the right fix when the profile is a business of its own: the template then belongs to the profile, like the rest of its messages.
2. **Send it as the organization.** Set `templateScope: 'organization'` (or `SENT_TEMPLATE_SCOPE=organization`). When the profile does not have the template, the adapter sends the same request again without `x-profile-id`, with the same idempotency key, and logs a warning. The message is then sent in the organization's scope and not the profile's. Use it when one template serves every profile and you accept that the organization sends it.

```ts
createSentAdapter({
  profileId: process.env.SENT_PROFILE_ID,
  templateScope: 'organization',
  windowFallback: { template: { name: 'support_follow_up' }, parameters: () => ({ customer_name: 'there', business_name: 'Juniper Home Services' }) },
});
```

If the organization does not have the template either, the error says so and names no profile. Free text is not affected: it is always sent as the profile of the thread.

## Check it

`GET /v3/templates` with and without `x-profile-id`, and compare the names. `npm run demo` shows the working case, because the mock gives the profile a template of its own, and the tests start a mock whose profile has none.
