import type { Chat } from 'chat';

// The smallest bot: it answers a text with the same words, and keeps answering the thread without being mentioned again.
// Every text to a number of the account is a mention, because a text thread is a direct message.
export function addEchoHandlers(bot: Chat): void {
  bot.onNewMention(async (thread, message) => {
    await thread.subscribe();
    await thread.post(`You said: ${message.text}`);
  });

  bot.onSubscribedMessage(async (thread, message) => {
    await thread.post(`You said: ${message.text}`);
  });
}
