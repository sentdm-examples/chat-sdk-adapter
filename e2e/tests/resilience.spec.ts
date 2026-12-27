import { expect, test } from '../support/test';

test.describe('when something goes wrong', () => {
  test('the server cannot be reached: the page says so, the text is not lost, and it recovers', async ({ demo, context }) => {
    const { page } = demo;
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(String(error)));
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await context.setOffline(true);
    await page.getByLabel('Text to send').fill('What are your hours?');
    await page.getByRole('button', { name: 'Send text' }).click();
    const notice = page.getByTestId('notice');
    await expect(notice).toContainText('The text was not sent. Cannot reach the server.');
    await expect(page.getByLabel('Text to send')).toHaveValue('What are your hours?');
    await expect(page.getByRole('alert')).toBeVisible();
    await context.setOffline(false);
    await page.getByRole('button', { name: 'Send text' }).click();
    await expect(demo.bot).toHaveCount(2);
    await expect(notice).toBeHidden();
    expect(problems).toEqual([]);
  });

  test('while the server is away the page keeps what it has, says it may be out of date, and clears the notice when it is back', async ({ demo, context }) => {
    const { page } = demo;
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await context.setOffline(true);
    await expect(page.getByTestId('notice')).toContainText('What is shown may be out of date');
    await expect(demo.bot).toHaveCount(1);
    await context.setOffline(false);
    await expect(page.getByTestId('notice')).toBeHidden();
  });

  test('a customer who sends three texts at once is answered for all three', async ({ demo }) => {
    const { page } = demo;
    await Promise.all(['What are your hours?', 'How much is a visit?', 'Can I talk to a person?'].map((text) => page.request.post('/api/demo/inbound', { data: { text, channel: 'sms' } })));
    await expect(demo.customer).toHaveCount(3);
    await expect(demo.bot).toHaveCount(3);
    const answers = (await demo.bot.locator('.bubble').allTextContents()).join('\n');
    expect(answers).toContain('open Monday to Saturday');
    expect(answers).toContain('flat $89');
    expect(answers).toContain('A person from the office');
  });
});

test.describe('another site cannot drive the console', () => {
  test('a forged POST with a foreign Origin, a form content type or a foreign host is refused', async ({ demo }) => {
    const { page } = demo;
    const forged = JSON.stringify({ text: 'forged', channel: 'sms' });
    const foreign = await page.request.post('/api/demo/inbound', { data: forged, headers: { origin: 'http://evil.example', 'content-type': 'application/json' } });
    expect(foreign.status()).toBe(403);
    const form = await page.request.post('/api/demo/inbound', { data: forged, headers: { 'content-type': 'text/plain' } });
    expect(form.status()).toBe(415);
    const rebound = await page.request.get('/api/state', { headers: { host: 'rebound.example' } });
    expect(rebound.status()).toBe(403);
    await expect(demo.page.getByTestId('empty')).toBeVisible();
    expect((await (await page.request.get('/api/state')).json()).threads).toHaveLength(0);
  });

  test('the page is served with a policy that allows nothing but its own files', async ({ demo }) => {
    const response = await demo.page.request.get('/');
    expect(response.headers()['x-content-type-options']).toBe('nosniff');
    expect(response.headers()['content-security-policy']).toContain("default-src 'none'");
    expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  });
});
