// Options page: the intake ports and pairing. The page is an extension page, so its requests
// carry the extension's Origin, which is what the intake's pairing endpoint wants.

const TOKEN_HEADER = 'x-diff-review-token';
const $ = (id) => document.getElementById(id);
const say = (text) => {
  $('status').textContent = text;
};

function portsFrom(text) {
  return text
    .split(/[\s,]+/)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0 && n < 65536);
}

async function load() {
  const { token = '', ports = [49190, 49191] } = await chrome.storage.local.get(['token', 'ports']);
  $('ports').value = ports.join(', ');
  say(token ? 'paired (token stored)' : 'not paired');
}

async function savePorts() {
  const ports = portsFrom($('ports').value);
  await chrome.storage.local.set({ ports });
  return ports;
}

async function pair() {
  const ports = await savePorts();
  const code = $('code').value.trim();
  if (code === '') {
    say('enter the pairing code the intake printed');
    return;
  }
  const lines = [];
  for (const port of ports) {
    try {
      // POST: only a POST is sure to carry the extension's Origin, which the intake checks.
      const res = await fetch(`http://127.0.0.1:${port}/v1/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.token === 'string') {
        await chrome.storage.local.set({ token: data.token });
        $('code').value = '';
        say(`paired with the ${data.profile} intake on port ${port}`);
        return;
      }
      lines.push(`${port}: ${data.error || res.status}`);
    } catch {
      lines.push(`${port}: no intake running`);
    }
  }
  say(`not paired:\n${lines.join('\n')}`);
}

async function check() {
  const ports = await savePorts();
  const { token = '' } = await chrome.storage.local.get('token');
  const lines = [];
  for (const port of ports) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/v1/hello`, { headers: { [TOKEN_HEADER]: token } });
      const data = await res.json().catch(() => ({}));
      lines.push(res.ok ? `${port}: ${data.profile} intake, open: ${data.open.join(', ') || 'none'}` : `${port}: ${data.error || res.status}`);
    } catch {
      lines.push(`${port}: no intake running`);
    }
  }
  say(lines.join('\n'));
}

$('pair').addEventListener('click', pair);
$('check').addEventListener('click', check);
$('forget').addEventListener('click', async () => {
  await chrome.storage.local.remove('token');
  say('token forgotten: not paired');
});
load();
