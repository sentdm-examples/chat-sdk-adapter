// The console page. It polls /api/state and draws what the adapter holds. Text from a contact is written with textContent only.
const $ = (id) => document.getElementById(id);
// `follow` keeps the view on the thread with the newest activity until somebody picks a thread by hand.
const present = new URLSearchParams(location.search).get('view') === 'present';
const state = { data: null, selected: null, follow: true, twice: false, sending: false, polling: null, locked: false, pollError: '', actionError: '' };

// A deployed console is locked with a token. It is passed in the part of the address after the #, which no server sees or logs: /#token=<value>.
// The page keeps it for this tab and removes it from the address.
let token = '';
try {
  const given = new URLSearchParams(location.hash.slice(1)).get('token');
  if (given) {
    sessionStorage.setItem('console-token', given);
    history.replaceState(null, '', location.pathname + location.search);
  }
  token = sessionStorage.getItem('console-token') ?? '';
} catch {
  // Storage can be switched off. The token is then needed in the address on each load.
}

// What a developer asks of a thread on screen, from the business and not from the customer.
const FOLLOW_UP = 'Your visit is confirmed for tomorrow at 9:30am.';

const hhmmss = (ms) => new Date(ms).toISOString().slice(11, 19);
const GOOD = new Set(['DELIVERED', 'READ']);
const BAD = new Set(['FAILED', 'FILTERED', 'BLOCKED', 'CANCELLED']);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Every call either gives back the JSON the server sent or throws an Error with a sentence for the page to show.
async function call(path, body) {
  const headers = { ...(body !== undefined && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) };
  let response;
  try {
    response = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
  } catch {
    throw new Error('Cannot reach the server.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? `The server answered ${response.status}.`), { status: response.status });
  return data;
}

// One notice at the top of the page: what the last action did if it failed, else what is wrong with the connection.
function showNotice() {
  const box = $('notice');
  const text = state.actionError || state.pollError;
  if (box.textContent !== text) box.textContent = text;
  box.hidden = text === '';
  document.body.classList.toggle('unavailable', state.data === null && state.pollError !== '');
}

async function act(failure, work) {
  try {
    await work();
    state.actionError = '';
  } catch (error) {
    state.actionError = `${failure} ${error.message}`;
  }
  showNotice();
}

function windowText(window, now) {
  if (window.state === 'not_applicable') return 'Not used on SMS';
  if (window.state === 'unknown') return 'Not known yet';
  if (window.state === 'closed') return window.closesAt ? `Closed at ${hhmmss(Date.parse(window.closesAt))} UTC` : 'Closed, no WhatsApp text from this contact';
  const left = Math.max(0, Date.parse(window.closesAt) - now);
  return `Open for ${Math.floor(left / 3600000)} h ${Math.floor((left % 3600000) / 60000)} min`;
}

function chipFor(message) {
  const status = message.status ?? 'QUEUED';
  const chip = el('span', `status ${GOOD.has(status) ? 'good' : BAD.has(status) ? 'bad' : ''}`, status);
  chip.dataset.testid = 'status';
  chip.dataset.status = status;
  return chip;
}

function renderThreads(data) {
  const box = $('threads');
  box.replaceChildren();
  if (state.follow || !state.selected || !data.threads.some((t) => t.threadId === state.selected)) state.selected = data.threads[0]?.threadId ?? null;
  for (const thread of data.threads) {
    const button = el('button', 'ghost', `${thread.channel === 'whatsapp' ? 'WhatsApp' : 'SMS'} ${thread.phoneLabel}`);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(thread.threadId === state.selected));
    button.dataset.testid = 'thread-tab';
    button.addEventListener('click', () => {
      state.follow = false;
      state.selected = thread.threadId;
      draw();
    });
    box.append(button);
  }
}

function renderMessages(thread) {
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  box.replaceChildren();
  $('empty').hidden = Boolean(thread);
  if (!thread) return;
  for (const message of thread.messages) {
    const wrap = el('div', `msg ${message.direction}`);
    wrap.dataset.testid = message.direction === 'in' ? 'customer-message' : 'bot-message';
    wrap.append(el('span', 'who', message.direction === 'in' ? 'Customer' : message.template ? `Bot, template ${message.template}` : 'Bot'));
    wrap.append(el('div', 'bubble', message.text));
    const meta = el('div', 'meta');
    meta.append(el('span', 'who', hhmmss(message.at)));
    if (message.direction === 'out') meta.append(chipFor(message));
    wrap.append(meta);
    if (message.reasonCode) {
      const reason = el('div', 'reason', `${message.reasonCode}: ${message.reason ?? ''}`);
      reason.dataset.testid = 'reason';
      wrap.append(reason);
    }
    box.append(wrap);
  }
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

function addFact(list, name, value, className, testid) {
  const dt = el('dt', '', name);
  const dd = el('dd', className ?? '', value);
  if (testid) dd.dataset.testid = testid;
  list.append(dt, dd);
}

function renderFacts(thread, data) {
  const list = $('facts');
  list.replaceChildren();
  if (!thread) {
    addFact(list, present ? 'Channel' : 'Thread', 'None yet');
    return;
  }
  if (present) {
    // The presentation view keeps the three facts a business reads at a glance.
    addFact(list, 'Channel', thread.channel === 'whatsapp' ? 'WhatsApp' : 'SMS', '', 'channel');
    addFact(list, 'Opted out', thread.optedOut ? 'Yes' : 'No', '', 'opted-out');
    if (thread.channel === 'whatsapp') addFact(list, 'WhatsApp window', windowText(thread.window, data.now), '', 'window');
    return;
  }
  addFact(list, 'Thread', thread.threadLabel ?? thread.threadId, 'mono', 'thread-id');
  addFact(list, 'Channel', thread.channel === 'whatsapp' ? 'WhatsApp' : 'SMS', '', 'channel');
  addFact(list, 'Account', thread.profileId ? `Sender profile ${thread.profileId.slice(0, 8)}` : 'Organization', '', 'account');
  addFact(list, 'Opted out', thread.optedOut ? `Yes, since ${hhmmss(Date.parse(thread.optedOutAt))} UTC` : 'No', '', 'opted-out');
  addFact(list, 'WhatsApp window', windowText(thread.window, data.now), '', 'window');
  addFact(list, 'Last text from them', thread.lastInboundAt ? `${hhmmss(Date.parse(thread.lastInboundAt))} UTC` : 'None seen', '', 'last-inbound');
}

function renderLog(data) {
  const list = $('log');
  list.replaceChildren();
  for (const entry of data.log.slice().reverse()) {
    const item = el('li', entry.kind === 'refused' ? 'refused' : '');
    item.append(el('time', '', hhmmss(entry.at)), el('span', '', entry.text));
    list.append(item);
  }
}

// The presentation view (?view=present) shows the business, the conversation and the thread. The developer view (the default) keeps the test controls
// and the adapter log. Both read the same state and use the same test ids.
function drawView(data, demo) {
  document.body.classList.toggle('present', present);
  $('view-link').textContent = present ? 'Developer view' : 'Presentation view';
  $('view-link').href = present ? '/' : '/?view=present';
  $('foot-note').hidden = !demo;
  if (!present) return;
  document.title = `${data.business}: texts`;
  $('brand-name').textContent = data.business;
  $('mode').hidden = true;
  $('lede').textContent = `A customer texting ${data.business} and the bot answering, on SMS and WhatsApp.`;
  $('phone-h').textContent = 'Customer';
  $('phone-note').hidden = true;
  $('replies-hint').textContent = 'Or reply with:';
  $('devtools').hidden = true;
  $('state-h').textContent = 'Thread';
  document.querySelector('.log-card').hidden = true;
  document.querySelector('h1').textContent = 'Customers text, the bot answers';
}

function draw() {
  const data = state.data;
  if (!data) return;
  const demo = data.mode === 'demo';
  drawView(data, demo);
  $('mode').textContent = demo ? 'Demo: mock of Sent' : 'Live: real Sent';
  $('mode').className = `mode ${demo ? 'demo' : 'live'}`;
  $('chip-bot').textContent = data.bot === 'faq' ? 'FAQ bot' : 'Echo bot';
  if (!present) $('lede').textContent = demo
    ? `${data.business}, a fictional home services company, answers texts with a Chat SDK bot. The simulated customer texts on SMS or WhatsApp, and the adapter, the bot and the status of each reply are the real code.`
    : 'The bot answers texts to the Sent account through the adapter. Each reply shows the status that Sent reports for it.';
  $('phone-panel').hidden = !demo;
  $('live-panel').hidden = demo;
  renderThreads(data);
  const thread = data.threads.find((t) => t.threadId === state.selected) ?? null;
  $('followup').disabled = !thread;
  renderMessages(thread);
  renderFacts(thread, data);
  renderLog(data);
}

async function load() {
  try {
    state.data = await call('/api/state');
    state.pollError = '';
    draw();
  } catch (error) {
    // A locked console stays locked until the page is opened with the token, so there is no point in asking again.
    state.locked = error.status === 401 || error.status === 403;
    state.pollError = state.data && !state.locked ? `${error.message} What is shown may be out of date, and the page keeps trying.` : error.message;
  }
  showNotice();
}

// A refresh after an action waits for a poll that is already on its way and then reads again, so that it shows what the action did.
async function refresh() {
  if (state.polling) await state.polling;
  state.polling = load();
  try {
    await state.polling;
  } finally {
    state.polling = null;
  }
}

// Returns whether the text was sent. A text that was not sent is given back to the caller, so that it is not lost.
async function sendText(text) {
  if (state.sending || text.trim() === '') return true;
  state.sending = true;
  const channel = document.querySelector('input[name="channel"]:checked').value;
  const times = state.twice ? 2 : 1;
  state.twice = false;
  $('twice').setAttribute('aria-pressed', 'false');
  let sent = true;
  await act('The text was not sent.', async () => {
    try {
      await call('/api/demo/inbound', { text, channel, times });
    } catch (error) {
      sent = false;
      throw error;
    }
  });
  state.sending = false;
  state.follow = true;
  await refresh();
  return sent;
}

function bind() {
  $('phone-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('text');
    const text = input.value;
    input.value = '';
    if (!(await sendText(text)) && input.value === '') input.value = text;
    input.focus();
  });
  for (const button of document.querySelectorAll('#ideas button')) {
    button.addEventListener('click', () => {
      $('text').value = button.dataset.text;
      $('text').focus();
    });
  }
  $('stop').addEventListener('click', () => sendText('STOP'));
  $('start').addEventListener('click', () => sendText('START'));
  $('twice').setAttribute('aria-pressed', 'false');
  $('twice').addEventListener('click', () => {
    state.twice = !state.twice;
    $('twice').setAttribute('aria-pressed', String(state.twice));
  });
  $('skip').addEventListener('click', () =>
    act('The clock was not moved.', async () => {
      await call('/api/demo/clock', { advanceMs: 25 * 3600 * 1000 });
      await refresh();
    }),
  );
  $('followup').addEventListener('click', () =>
    act('The follow up was not sent.', async () => {
      const thread = state.data?.threads.find((t) => t.threadId === state.selected);
      if (!thread) return;
      const result = await call('/api/send', { threadId: thread.threadId, text: FOLLOW_UP });
      await refresh();
      if (!result.ok) throw new Error(`The adapter refused it: ${result.message}`);
    }),
  );
  $('reset').addEventListener('click', () =>
    act('The demo was not reset.', async () => {
      await call('/api/demo/reset', {});
      state.selected = null;
      state.follow = true;
      await refresh();
    }),
  );
}

bind();
// A poll every 600 ms while all is well, every 3 s while the server is away, and none while the console is locked.
async function poll() {
  await refresh();
  if (!state.locked) setTimeout(poll, state.pollError ? 3000 : 600);
}
poll();
