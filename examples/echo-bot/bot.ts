import type { Chat } from 'chat';

// The smallest bot: it answers a text with the same words, and keeps answering the thread without being mentioned again.
// Every text to a number of the account is a mention, because a text thread is a direct message.
// With `concurrency: 'queue'` on the Chat instance, texts that arrive while a reply is being sent are not dropped: the handler gets the
// ones in between as `context.skipped`.
export function addEchoHandlers(bot: Chat): void {
  bot.onNewMention(async (thread, message, context) => {
    await thread.subscribe();
    for (const each of [...(context?.skipped ?? []), message]) await thread.post(`You said: ${each.text}`);
  });

  bot.onSubscribedMessage(async (thread, message, context) => {
    for (const each of [...(context?.skipped ?? []), message]) await thread.post(`You said: ${each.text}`);
  });
}
