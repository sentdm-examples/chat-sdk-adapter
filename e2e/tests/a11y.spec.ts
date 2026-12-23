import { audit, auditBoth } from '../support/axe';
import { expect, test } from '../support/test';

test.describe('accessibility scans (axe, no rule switched off)', () => {
  test('the empty page', async ({ demo }) => {
    await auditBoth(demo.page, 'the empty console');
  });

  test('a conversation with replies in every status', async ({ demo }) => {
    await demo.text('SERVICES');
    await demo.delivered(2);
    await auditBoth(demo.page, 'a conversation');
  });

  test('a thread after STOP, with the refusal in the log', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await page.getByRole('button', { name: 'Text STOP' }).click();
    await expect(page.getByTestId('opted-out')).toContainText('Yes');
    const threadId = await page.getByTestId('thread-id').textContent();
    await page.request.post('/api/send', { data: { threadId, text: 'Are you there?' } });
    await expect(page.getByTestId('log')).toContainText('BUSINESS_004');
    await auditBoth(page, 'an opted out thread');
  });

  test('a WhatsApp thread with a closed window and a template', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello', 'WhatsApp');
    await expect(demo.bot).toHaveCount(1);
    await page.getByRole('button', { name: 'Skip 25 hours' }).click();
    const threadId = await page.getByTestId('thread-id').textContent();
    await page.request.post('/api/send', { data: { threadId, text: 'Your order shipped' } });
    await expect(demo.bot).toHaveCount(2);
    await demo.delivered(2);
    await auditBoth(page, 'a closed window with a template');
  });

  test('the dark theme', async ({ demo }) => {
    await demo.page.emulateMedia({ colorScheme: 'dark' });
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await demo.delivered(1);
    await audit(demo.page, 'the dark theme');
  });

  test('a failed message: Sent refuses free text on SMS to a contact who never replied', async ({ demo }) => {
    const { page } = demo;
    // The customer wrote on WhatsApp only, so a free text on SMS has no open conversation and Sent blocks it.
    await demo.text('hello', 'WhatsApp');
    await expect(demo.bot).toHaveCount(1);
    await page.request.post('/api/send', { data: { threadId: 'sent:sms:12125550142', text: 'A text on SMS' } });
    await page.getByTestId('thread-tab').filter({ hasText: 'SMS' }).click();
    await expect(page.getByTestId('status').first()).toHaveAttribute('data-status', 'BLOCKED');
    await expect(page.getByTestId('reason')).toContainText('CONVERSATION_TEMPLATE_REQUIRED');
    await auditBoth(page, 'a blocked message with its reason');
  });
});
