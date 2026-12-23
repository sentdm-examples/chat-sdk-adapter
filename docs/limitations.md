# Limitations

What the adapter does not do. It is written for someone deciding what to add before using it.

- It sends text only. Files and pictures posted by a bot are refused. Pictures that contacts send are received as attachments with the carrier's link.
- It does not edit or delete a sent message, add a reaction, show a typing indicator, or use buttons, cards or modals. A card is sent as its text.
- It does not schedule a message. Sent can hold a message with `scheduled_at`, and the adapter does not expose it.
- It sends to one recipient per call. Sending to many numbers is a loop of posts.
- RCS is supported only as a thread for texts that arrive on RCS, and its replies are pinned to RCS. The adapter never starts an RCS conversation.
- It does not choose a channel for you. A thread has one channel, and a send never falls back to another. Sent's automatic routing is not used.
- Sent's conversation rule for SMS and RCS (a contact who ever replied, or a template in the last 7 days) is decided by Sent when the message is sent. The adapter does not predict it. A blocked message shows up as a `BLOCKED` status with its code.
- The history is read from `GET /v3/conversations`, which lists the whole account newest first. A read pages through at most `historyMaxPages` pages, so an old message of a busy account may be out of reach, and a forward read serves the newest messages that the page budget covers, oldest first.
- A template is looked up in the account of the send. A sender profile sees only its own templates, so the adapter cannot send an organization template as a profile. With `templateScope: 'organization'` it sends that template as the organization instead.
- Consent and the WhatsApp window are kept per account. A contact who opted out of the organization's number is not marked as opted out of a sender profile's number.
- The adapter reads the keywords you list in `keywords`. It does not read the keywords of the Sent dashboard.
- A read of one record and its write are done under a lock of the state adapter. The lock is as strong as the state adapter's: the memory state locks inside one process only.
- The memory state forgets everything when the process stops. The window is read again from Sent's history, and consent is learned again from the next event.
- The console has no sign in, and it is meant for localhost.
- The offline mock posts each event once and does not retry, and it does not model prices, segments or carriers.
- The package is written for `chat` 4.49 or newer in the 4.x line, as published on npm.
