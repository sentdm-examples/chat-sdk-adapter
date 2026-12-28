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
- The package is written for `chat` 4.49 or newer in the 4.x line, as published on npm.

## Texts that arrive together

With `concurrency: 'queue'`, Chat SDK parks a text that arrives while the handler of its thread runs, in the queue of the state adapter, and the handler takes parked texts after it answers. Facts that hold on every host:

- A text parked after the handler's last look at the queue and before it lets go of the thread has no handler to take it. In a test run of 3 texts 50 ms apart, with a 50 ms reply, it happened once in 30 bursts. The adapter closes this: after each text it hands to Chat SDK, the webhook looks at the queue of the thread, waits while another handler holds the thread, and handles what is parked when none does, oldest first (`queueRecoveryMs`, default 20000, `0` switches it off). The webhook stays alive for as long as that takes, through `waitUntil`.
- The queue holds 10 texts by default and drops the oldest beyond that. The example bots raise it to 50 with `concurrency: { strategy: 'queue', maxQueueSize: 50 }`. A parked text that nobody takes is dropped after 90 seconds (`queueEntryTtlMs`).
- A function that is stopped in the middle of its handler (Vercel stops it at `maxDuration`) has already acknowledged the webhook, so Sent does not deliver that text again, and its reply is not sent. The thread stays held until its lock lapses, 30 seconds after the last renewal, and texts parked meanwhile are handled by the next webhook that finds the thread free. Keep a handler well inside `maxDuration`.
