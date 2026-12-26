/**
 * Twiggy Genie — AI assistant chat page (LLM tool-calling, no MCP).
 */
'use strict';



function bubble(text, who) {
  const div = document.createElement('div');
  div.className = `chat-bubble ${who}`;
  if (who === 'bot') div.innerHTML = text;
  else div.textContent = text;
  return div;
}

function renderCartPreview(data) {
  const gate = $('#genieConfirmGate');
  if (!gate) return;

  if (!data.awaiting_confirmation || !data.cart || !data.cart.length) {
    gate.style.display = 'none';
    gate.innerHTML = '';
    return;
  }

  const total = data.cart.reduce((s, i) => s + i.price * i.qty, 0);
  gate.innerHTML = `
    <strong>Cart preview</strong>
    ${data.cart.map(i => `<div>${i.qty}× ${i.name} — ₹${(i.price * i.qty).toFixed(2)}</div>`).join('')}
    <div><strong>Total: ₹${total.toFixed(2)}</strong></div>
    <div style="margin-top:8px">
      <button type="button" id="genieYes">Yes, place order</button>
      <button type="button" id="genieNo">No, edit</button>
    </div>
  `;
  gate.style.display = 'block';
  $('#genieYes').onclick = () => sendMessage('yes');
  $('#genieNo').onclick = () => sendMessage('no');
}

async function sendMessage(text) {
  const input = $('#chatInput');
  const body = (text ?? input.value).trim();
  if (!body) return;

  const log = $('#chatLog');
  log.appendChild(bubble(body, 'user'));
  input.value = '';
  input.focus();
  log.scrollTop = log.scrollHeight;

  const typing = document.createElement('div');
  typing.className = 'chat-bubble bot typing';
  typing.innerHTML = '<span></span><span></span><span></span>';
  log.appendChild(typing);
  log.scrollTop = log.scrollHeight;

  try {
    const { data } = await api.post('/ai/chat', {
      message: body,
      session_id: _genieSessionId
    });
    typing.remove();
    const b = bubble(data.reply, 'bot');
    log.appendChild(b);
    requestAnimationFrame(() => b.classList.add('show'));
    renderCartPreview(data);
  } catch (e) {
    typing.remove();
    log.appendChild(bubble('Oops — ' + e.message, 'bot'));
  }
  log.scrollTop = log.scrollHeight;
}

async function loadHistory() {
  try {
    const { data } = await api.get(`/ai/history?session_id=${encodeURIComponent(_genieSessionId)}`);
    const log = $('#chatLog');
    // clear welcome bubble if history exists
    if (data.history && data.history.length) {
      log.innerHTML = '';
      data.history.forEach(m => {
        log.appendChild(bubble(m.content, m.role === 'user' ? 'user' : 'bot'));
      });
      log.scrollTop = log.scrollHeight;
    }
  } catch (e) {
    // ignore if endpoint not ready yet
  }
}

function initAssistant() {
  if (typeof requireAuth === 'function' && !requireAuth()) return;
  const log = $('#chatLog');
  if (!log) return;

  log.appendChild(bubble(
    `Hey! I'm <strong>Genie</strong> 🍔 — tell me what you want to eat.`,
    'bot'
  ));

  loadHistory();   // <-- reload chat after refresh

  $('#chatForm').addEventListener('submit', (e) => { e.preventDefault(); sendMessage(); });
  $$('.quick-chip').forEach((c) => c.addEventListener('click', () => sendMessage(c.dataset.q)));
}



// 1. per-user session key
function sessionKey() {
  const uid = (window.FH_USER?.id) || 'anon';
  return `fh_ai_session_${uid}`;
}
let _genieSessionId = localStorage.getItem(sessionKey()) || (() => {
  const id = (crypto?.randomUUID?.() || 'sess-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  localStorage.setItem(sessionKey(), id);
  return id;
})();

// 2. sanitize bot HTML (add DOMPurify script tag in HTML)
function safeHtml(html) {
  return (window.DOMPurify ? DOMPurify.sanitize(html) : html);
}
function bubble(text, who) {
  const div = document.createElement('div');
  div.className = `chat-bubble ${who}`;
  if (who === 'bot') div.innerHTML = safeHtml(text);
  else div.textContent = text;
  return div;
}

// 3. prevent double-send + hide gate immediately
let _sending = false;
async function sendMessage(text) {
  if (_sending) return;
  const input = $('#chatInput');
  const body = (text ?? input.value).trim();
  if (!body) return;
  _sending = true;
  input.disabled = true;
  renderCartPreview({ awaiting_confirmation: false });   // hide gate now

  const log = $('#chatLog');
  log.appendChild(bubble(body, 'user'));
  input.value = '';
  log.scrollTop = log.scrollHeight;

  const typing = document.createElement('div');
  typing.className = 'chat-bubble bot typing';
  typing.setAttribute('aria-hidden', 'true');
  typing.innerHTML = '<span></span><span></span><span></span>';
  log.appendChild(typing);
  log.scrollTop = log.scrollHeight;

  try {
    const { data } = await api.post('/ai/chat', { message: body, session_id: _genieSessionId });
    typing.remove();
    const reply = data?.reply || 'Sorry, no response.';
    const b = bubble(reply, 'bot');
    log.appendChild(b);
    requestAnimationFrame(() => b.classList.add('show'));
    renderCartPreview({ awaiting_confirmation: !!data?.awaiting_confirmation, cart: data?.cart || [] });
  } catch (e) {
    typing.remove();
    const msg = e?.message?.includes('429')
      ? 'Slow down a bit — try again in a minute.'
      : 'Genie is busy right now. Please try again.';
    log.appendChild(bubble(msg, 'bot'));
  } finally {
    _sending = false;
    input.disabled = false;
    input.focus();
    log.scrollTop = log.scrollHeight;
  }
}