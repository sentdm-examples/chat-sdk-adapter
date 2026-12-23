import { waitUntil } from '@vercel/functions';
import { deployedBot, StateRequiredError } from '../../examples/vercel/bot.ts';

// POST /webhooks/sent (vercel.json rewrites it here). Register this address with Sent: `npm run setup:webhook -- https://<project>.vercel.app`.
export async function POST(request: Request): Promise<Response> {
  try {
    const { bot } = await deployedBot();
    return await bot.webhooks.sent(request, { waitUntil });
  } catch (error) {
    if (error instanceof StateRequiredError) return new Response(error.message, { status: 503 });
    throw error;
  }
}
