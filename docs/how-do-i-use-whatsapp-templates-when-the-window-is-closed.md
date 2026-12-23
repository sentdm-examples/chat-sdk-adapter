# How do I use WhatsApp templates when the window is closed?

Send the approved template with `adapter.postTemplate`, or set `windowFallback` so that a reply that cannot go out as free text goes out as the template.

## The rule

WhatsApp allows free text for 24 hours after the contact's last WhatsApp message. Only a message from the contact opens or renews the window: a template does not. A send pinned to WhatsApp outside the window fails with `WHATSAPP_TEMPLATE_REQUIRED`. SMS follows a different rule of Sent: free text is allowed once the contact has replied at least once, and for contacts who never replied, for 7 days after the last approved template. Details are in Sent's [two way conversations guide](https://docs.sent.dm/start/guides/two-way-conversations).

## How the adapter decides

The adapter keeps the time of the last text of each contact on each channel, from the `message.received` events. A STOP does not count, because Sent does not open a window for it. When the adapter has seen none (a restart, a new state store), it reads Sent's history once and remembers the answer. The result is `open`, `closed` or `unknown`:

| State | What `postMessage` does |
| --- | --- |
| `open` | Sends the free text |
| `closed` | Throws `SentWindowClosedError` without calling Sent, or sends the fallback template |
| `unknown` (the history could not be read) | Sends the free text and lets Sent decide, which ends in a `FAILED` status with the reason |

`await adapter.getThreadStatus(threadId)` returns the state and the time the window closes.

## Sending a template

```ts
await adapter.postTemplate(
  threadId,
  { template: { name: 'support_follow_up' }, parameters: { customer_name: 'Maya', business_name: 'Juniper Home Services' } },
  { idempotencyKey: `follow-up-${ticket.id}` },
);
```

Name the template by `id` or by `name`, one of the two, and give a value for every variable it declares. A missing variable is refused by Sent with its code in the error message. An unknown template is a `SentTemplateNotFoundError` (`RESOURCE_002`). On a sender profile that usually means the template belongs to the organization: see [Why does my template send say Template not found for a sender profile?](why-does-my-template-send-say-template-not-found-for-a-sender-profile.md). A template needs no open window and is not refused on a closed one. On SMS it also opens the conversation with a contact who has not replied.

## Bridging a closed window automatically

```ts
createSentAdapter({
  windowFallback: {
    template: { name: 'support_follow_up' },
    parameters: ({ phone }) => ({ customer_name: 'there', business_name: 'Juniper Home Services' }),
  },
});
```

With that set, `thread.post('Your order shipped')` on a WhatsApp thread with a closed window sends the template. The text you posted is not part of the template, so write a template that says something useful on its own. The result's `raw.template` names the template that went out.

## Try it without WhatsApp

`npm run demo` has a WhatsApp customer and a button that skips 25 hours: the thread state turns to `Closed`, and the next reply is the template. The mock of Sent applies the same rule as Sent.
