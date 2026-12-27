import type { Chat } from 'chat';

// The questions a home services company gets by text. Each answer is a sentence or two, so it fits a text, and the long one shows how a long
// reply is split into messages.
export const BUSINESS = 'Juniper Home Services';

interface Answer {
  words: RegExp;
  reply: string;
}

const SERVICE_LINES = [
  'Plumbing: leaks, clogged drains, water heater swaps, new faucets and toilets, sump pumps, and pipe repairs inside walls and under floors.',
  'Electrical: panel upgrades, outlets and switches, ceiling fans, recessed lighting, smoke detectors, EV charger installs and whole house surge protection.',
  'Heating and cooling: furnace and heat pump service, air conditioner tune ups and installs, thermostats, duct sealing and air filter plans.',
  'Appliances: dishwashers, washers, dryers, ranges and garbage disposals, installed or repaired, with haul away of the old unit.',
  'Outside: gutter cleaning, pressure washing, fence and deck repairs, exterior painting touch ups and window screens.',
  'Inside: drywall patches, interior painting, door and lock changes, tile repairs, caulking and weatherstripping.',
  'Seasonal: furnace checks in autumn, pipe insulation before the first freeze, air conditioner checks in spring, and storm damage repairs all year.',
  'Emergencies: a burst pipe, a power outage in one room or a gas smell gets a same day visit. Call the main line at any hour and say it is an emergency.',
  'Every job starts with a free quote by text or phone, and every visit has a flat price you agree to before work begins.',
  'We also run a maintenance plan: two visits a year, a priority line and ten percent off every repair. Many customers pair it with a yearly safety check of smoke detectors, water heater and panel.',
  'Our crews are licensed, insured and background checked, they wear shoe covers inside, and they clean up before they leave. Every repair has a one year warranty on the work.',
  'Ask for a quote and tell us the address and what is wrong, and we will answer within one business hour. Photos by text are welcome.',
];
const LONG_SERVICES = SERVICE_LINES.join('\n\n');

const ANSWERS: Answer[] = [
  { words: /\b(hours?|open|close|closing)\b/i, reply: `${BUSINESS} is open Monday to Saturday, 7am to 6pm. Emergencies are taken any time on the main line.` },
  { words: /\b(price|prices|cost|quote|how much)\b/i, reply: 'A visit is a flat $89, which is credited to the job if you book the repair. Reply BOOK for the next open slot.' },
  { words: /\b(book|appointment|schedule)\b/i, reply: 'The next open slot is tomorrow at 9:30am. Reply YES to take it, or tell us another day that suits you.' },
  { words: /\b(area|where|zip|serve|service area)\b/i, reply: 'We serve the whole county and the three towns next to it. Send your zip code and we will confirm.' },
  { words: /\b(services?|menu|what do you do)\b/i, reply: LONG_SERVICES },
  { words: /\b(thanks|thank you)\b/i, reply: 'You are welcome. Text us any time.' },
  { words: /\b(person|human|agent|call me)\b/i, reply: 'A person from the office will text you back during opening hours.' },
];

export const GREETING = `Hi, this is ${BUSINESS}. Ask about hours, prices, booking or our service area, or text SERVICES for the full list.`;

export function answerFor(text: string): string {
  return ANSWERS.find((answer) => answer.words.test(text))?.reply ?? `I did not catch that. ${GREETING}`;
}

// The first text starts the conversation (onNewMention) and subscribes the thread, so the next texts reach onSubscribedMessage without
// another mention.
//
// A customer often sends two texts in a row. Chat SDK drops a text that arrives while the handler of its thread is still running, unless the Chat
// instance is made with `concurrency: 'queue'`. Then it runs the handler once for the latest text and passes the ones in between as
// `context.skipped`, so each of them is answered here and none is lost.
export function addFaqHandlers(bot: Chat): void {
  bot.onNewMention(async (thread, message, context) => {
    await thread.subscribe();
    const texts = [...(context?.skipped ?? []), message].map((each) => each.text);
    for (const [index, text] of texts.entries()) {
      const known = ANSWERS.some((candidate) => candidate.words.test(text));
      await thread.post(index === 0 && !known ? GREETING : answerFor(text));
    }
  });

  bot.onSubscribedMessage(async (thread, message, context) => {
    for (const each of [...(context?.skipped ?? []), message]) await thread.post(answerFor(each.text));
  });
}
