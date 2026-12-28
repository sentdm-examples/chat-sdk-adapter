# How do I handle STOP and START?

To handle STOP and START opt out keywords in an SMS bot you do not have to write anything: Sent's consent engine records the opt out and answers the keyword. The adapter learns about it from the events, marks the thread, and refuses to send to the contact until they send START.

## What Sent does

The default keywords are STOP, CANCEL, UNSUBSCRIBE, QUIT and END to opt out, START, UNSTOP and SUBSCRIBE to opt in, and HELP and INFO for help. A keyword matches when the whole trimmed text equals it, case aside, so "please stop" is a message for your bot. Sent sends the reply to the keyword itself, and fires `message.received` and `contact.opt_out` (or `contact.opt_in`). A signal from the network can also opt a contact out, with no text.

## What the adapter does

1. A `contact.opt_out` or `contact.opt_in` event, or a keyword text, sets the consent of the contact for that account. Two signals that arrive out of order are settled by their time, and the later one wins.
2. Every thread of the number gets `optedOut` and `optedOutAt` in its Chat SDK thread state, so a handler can read it with `await thread.state`.
3. Listeners are called once per change: `adapter.onConsentChange((change) => ...)` receives the thread ids, whether the contact is opted out, and where the signal came from (`event`, `keyword` or `filtered`).
4. The keyword text is not passed to your handlers, because Sent answers it. Set `forwardKeywords: true` to receive it as well. Keywords you set in the dashboard go in `keywords: { optOut: [...], optIn: [...], help: [...] }`.
5. A send to an opted out contact throws `SentOptedOutError` before Sent is called. Its `code` is `BUSINESS_004`, the code Sent uses for it.

```ts
bot.onSubscribedMessage(async (thread, message) => {
  const { optedOut } = (await thread.state) ?? {};
  if (optedOut) return;            // the adapter would refuse the post anyway
  await thread.post('Thanks, we will text you the details.');
});
```

## Why the adapter refuses and does not leave it to Sent

Sent accepts a send to an opted out contact with a 202 and ends the message as `FILTERED` with `BUSINESS_004` (it never returns the error on the request). The adapter refuses first, so no billable request is made and your code gets an error it can catch. If the adapter missed the STOP (a restart with a clean state store, a webhook that was down), the filtered message teaches it: a `message.filtered` event with `BUSINESS_004` marks the contact opted out, with Sent's own sentence as the reason. Set `refuseWhenOptedOut: false` to always let Sent decide.

## Things to know

- Consent belongs to the contact and applies to every channel, so a STOP on SMS marks the WhatsApp thread of the same number in the same account too.
- A STOP does not open the WhatsApp window.
- START counts as a reply, as it does for Sent.
- A free text such as "cancel my order" is not a keyword. Sent does not recognize free text opt outs, and neither does the adapter.
