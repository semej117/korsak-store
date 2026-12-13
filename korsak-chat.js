/*
 * Korsak — онлайн-чат на сайте (мост с Telegram-ботом).
 * Клиенту НЕ нужен Telegram и VPN: сайт общается только с вашей базой через тот же /sb,
 * что и личный кабинет, а бот забирает сообщения оттуда.
 *
 * Подключение: положить файл рядом с index.html и добавить перед </body>:
 *   <script src="korsak-chat.js?v=3"></script>
 */
(function () {
  'use strict';
  if (window.KorsakChat) return;

  // ---------- настройки ----------
  var SB_URL = (window.location.hostname.indexOf('workers.dev') !== -1)
    ? '/sb'
    : ('https:/' + '/' + ['eyrunuiikgphwpwnluqq', 'supabase', 'co'].join('.'));
  try { if (typeof SUPABASE_URL !== 'undefined') SB_URL = SUPABASE_URL; } catch (e) {}
  var SB_KEY = 'sb_publishable_YkkIvEf7j7B8G1S0URLR_A_19g4sJom';
  try { SB_KEY = SUPABASE_KEY; } catch (e) {}
  var TG_SUPPORT = '@KorsakStoreBot';
  var POLL_OPEN = 3500;        // как часто спрашивать новые сообщения, пока чат открыт
  var POLL_IDLE = 45000;       // и пока закрыт (только если уже переписывались)
  var MAX_IMG_CHARS = 1900000; // лимит размера картинки (base64), совпадает с базой
  var LS_TOKEN = 'korsak_chat_token', LS_USED = 'korsak_chat_used', LS_SEEN = 'korsak_chat_seen';

  var box = document.getElementById('korsakChatMessages');
  var input = document.getElementById('korsakChatInput');
  if (!box || !input) return;                                      // на странице нет вкладки чата
  var form = input.closest ? input.closest('form') : null;

  // ---------- хранилище (с запасным вариантом, если браузер его блокирует) ----------
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  var memToken = null;

  function getToken(create) {
    var t = lsGet(LS_TOKEN) || memToken;
    if (t && /^[A-Za-z0-9_-]{24,64}$/.test(t)) return t;
    if (!create) return null;
    var bytes = new Uint8Array(24), s = '', i;
    try { crypto.getRandomValues(bytes); }
    catch (e) { for (i = 0; i < 24; i++) bytes[i] = Math.floor(Math.random() * 256); }
    for (i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    t = btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    memToken = t;
    lsSet(LS_TOKEN, t);
    return t;
  }

  function contact() {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        var val = localStorage.getItem(k) || '';
        if (!val || k === 'korsak_chat_token' || k === 'korsak_chat_mode') continue;
        if (val.charAt(0) === '{') {
          try {
            var u = JSON.parse(val);
            if (u && (u.id || u.tg_username || u.email)) {
              var curTok = getToken(false);
              if (u.id && curTok && window._lastSyncedChatTok !== curTok + ':' + u.id) {
                window._lastSyncedChatTok = curTok + ':' + u.id;
                fetch(SB_URL + '/rest/v1/profiles?id=eq.' + encodeURIComponent(u.id), {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json', 'apikey': SB_KEY, 'Authorization': 'Bearer ' + SB_KEY, 'Prefer': 'return=minimal' },
                  body: JSON.stringify({ chat_token: curTok })
                }).catch(function () {});
              }
              var tag = u.tg_username || u.email || '';
              return String(u.id ? (u.id + (tag ? ' | ' + tag : '')) : tag).slice(0, 85);
            }
          } catch (e2) {}
        } else if (/^(tg_|email_)[^\s]{3,}/.test(val)) {
          return val.slice(0, 85);
        }
      }
      var hdr = document.querySelector('header, nav, .header, #user-btn, .user-pill');
      if (hdr) {
        var m = (hdr.textContent || '').match(/(@[a-zA-Z0-9_]{3,}|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if (m) return m[1].slice(0, 85);
      }
    } catch (e) {}
    return '';
  }

  // ---------- запросы к базе (только 4 безопасные функции) ----------
  function rpc(name, args) {
    return fetch(SB_URL + '/rest/v1/rpc/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SB_KEY, 'Authorization': 'Bearer ' + SB_KEY },
      body: JSON.stringify(args)
    }).then(function (r) {
      return r.text().then(function (t) {
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) {}
        if (!r.ok) {
          var err = new Error((data && (data.message || data.hint)) || ('HTTP ' + r.status));
          err.code = data && data.message;
          throw err;
        }
        return data;
      });
    });
  }

  function errText(err) {
    var c = err && err.code;
    if (c === 'rate_limit') return 'Слишком часто. Подождите минутку и повторите.';
    if (c === 'busy') return 'Сейчас много обращений. Попробуйте через минуту.';
    if (c === 'bad_size' || c === 'too_big') return 'Картинка слишком большая. Пришлите обычный скриншот.';
    if (c === 'too_long') return 'Сообщение слишком длинное (максимум 2000 символов).';
    return 'Не удалось отправить. Проверьте интернет и попробуйте ещё раз — или напишите в Telegram ' + TG_SUPPORT + '.';
  }

  // ---------- оформление ----------
  var BUBBLE_IN = 'align-self:flex-end;max-width:80%;background:#f58220;color:#111;padding:10px 14px;border-radius:14px 14px 4px 14px;font-size:14px;font-weight:600;line-height:1.45;white-space:pre-wrap;word-break:break-word;';
  var BUBBLE_OUT = 'align-self:flex-start;max-width:84%;background:linear-gradient(160deg,#1d2030 0%,#161926 100%);border:1px solid #2b3044;color:#e5e7eb;padding:11px 15px;border-radius:14px 14px 14px 4px;font-size:14px;line-height:1.5;white-space:pre-wrap;word-break:break-word;box-shadow:0 4px 14px rgba(0,0,0,0.25);';
  var NOTE_CSS = 'align-self:center;max-width:90%;color:#9ca3af;font-size:12px;text-align:center;padding:4px 8px;';
  var BTN_CSS = 'display:inline-block;padding:8px 14px;background:#f58220;color:#111;border:none;border-radius:9px;font-weight:700;font-size:13px;cursor:pointer;text-decoration:none;';
  var ATTACH_CSS = 'padding:10px 12px;background:#11131a;border:1px solid #262938;border-radius:10px;color:#fff;font-size:16px;cursor:pointer;flex-shrink:0;box-sizing:border-box;';

  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }
  function formatRichText(raw) {
    var esc = String(raw || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return esc.replace(/\*\*([^*]+)\*\*/g, '<strong style="color:#fff;font-weight:800;">$1</strong>');
  }
  function scrollDown() { box.scrollTop = box.scrollHeight; }

  function note(text, ms) {
    var n = el('div', NOTE_CSS, text);
    box.appendChild(n);
    scrollDown();
    setTimeout(function () { if (n.parentNode) n.parentNode.removeChild(n); }, ms || 9000);
    return n;
  }

  // ---------- картинки ----------
  var imgCache = {};
  function loadImage(fileId, img) {
    if (imgCache[fileId]) { img.src = imgCache[fileId]; return; }
    rpc('chat_file', { p_token: getToken(false), p_file: fileId }).then(function (rows) {
      var r = rows && rows[0];
      if (!r || !/^image\/(jpeg|png|webp)$/.test(r.mime)) return;
      imgCache[fileId] = 'data:' + r.mime + ';base64,' + r.data;
      img.src = imgCache[fileId];
    }, function () { img.alt = 'Не удалось загрузить картинку'; });
  }

  function openLightbox(src) {
    var wrap = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.85);display:flex;align-items:center;justify-content:center;z-index:99999;cursor:zoom-out;padding:16px;');
    var big = el('img', 'max-width:100%;max-height:100%;border-radius:10px;');
    big.src = src;
    wrap.appendChild(big);
    wrap.addEventListener('click', function () { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); });
    document.body.appendChild(wrap);
  }

  function compress(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var tries = [[1600, 0.82], [1280, 0.7], [960, 0.6]], data = '';
        for (var i = 0; i < tries.length; i++) {
          var k = Math.min(1, tries[i][0] / Math.max(img.naturalWidth, img.naturalHeight));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * k));
          c.height = Math.max(1, Math.round(img.naturalHeight * k));
          var ctx = c.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(img, 0, 0, c.width, c.height);
          data = c.toDataURL('image/jpeg', tries[i][1]).split(',')[1] || '';
          if (data.length && data.length <= MAX_IMG_CHARS) return resolve({ mime: 'image/jpeg', data: data });
        }
        var e = new Error('too_big'); e.code = 'too_big'; reject(e);
      };
      img.onerror = function () { URL.revokeObjectURL(url); var e = new Error('bad_image'); e.code = 'bad_image'; reject(e); };
      img.src = url;
    });
  }

  // ---------- сообщения ----------
  var MAX_CHAT_HISTORY = 25;
  var rendered = {}, renderedNodes = {}, renderedOrder = [], lastId = 0, unread = 0;
  var lastSeen = parseInt(lsGet(LS_SEEN) || '0', 10) || 0;

  function trimChatHistory() {
    while (renderedOrder.length > MAX_CHAT_HISTORY) {
      var oldId = renderedOrder.shift();
      delete rendered[oldId];
      var oldEl = renderedNodes[oldId];
      if (oldEl && oldEl.parentNode) oldEl.parentNode.removeChild(oldEl);
      delete renderedNodes[oldId];
    }
  }

  function usedSet() { try { return JSON.parse(lsGet(LS_USED) || '{}') || {}; } catch (e) { return {}; } }
  function markUsed(id) {
    var u = usedSet(); u[id] = 1;
    var keys = Object.keys(u);
    if (keys.length > 200) delete u[keys[0]];
    lsSet(LS_USED, JSON.stringify(u));
  }

  function disableAll(holder) {
    var bs = holder.querySelectorAll('button');
    for (var i = 0; i < bs.length; i++) { bs[i].disabled = true; bs[i].style.opacity = '0.45'; bs[i].style.cursor = 'default'; }
  }

  function pressButton(msgId, b, holder) {
    if (String(b.data || '').indexOf('open_game:') === 0) {
      var parts = String(b.data).split(':');
      var gid = Number(parts[2] || 0);
      if (parts[1] === 'off' && typeof window.openOfflineGameDetailModal === 'function') {
        window.openOfflineGameDetailModal(gid);
      } else if (typeof window.openGameDetailModal === 'function') {
        window.openGameDetailModal(gid);
      }
      return;
    }
    markUsed(msgId);
    disableAll(holder);
    rpc('chat_send', { p_token: getToken(true), p_kind: 'action', p_text: b.text, p_payload: b.data, p_file: null, p_contact: contact() })
      .then(pollSoon, function (err) { note(errText(err)); });
  }

  function renderButtons(wrap, m) {
    var used = usedSet();
    var holder = el('div', 'display:flex;flex-direction:column;gap:6px;margin-top:10px;');
    m.buttons.forEach(function (row) {
      var line = el('div', 'display:flex;flex-wrap:wrap;gap:6px;');
      (row || []).forEach(function (b) {
        if (!b || !b.text) return;
        if (b.url) {
          if (!/^https:\/\//i.test(b.url)) return;
          var a = el('a', BTN_CSS, b.text);
          a.href = b.url; a.target = '_blank'; a.rel = 'noopener';
          line.appendChild(a);
        } else if (b.data) {
          var bt = el('button', BTN_CSS, b.text);
          bt.type = 'button';
          if (used[m.id]) { bt.disabled = true; bt.style.opacity = '0.45'; bt.style.cursor = 'default'; }
          bt.addEventListener('click', function () { pressButton(m.id, b, holder); });
          line.appendChild(bt);
        }
      });
      holder.appendChild(line);
    });
    wrap.appendChild(holder);
  }

  function render(m) {
    if (rendered[m.id]) return false;
    rendered[m.id] = true;
    var mine = m.direction === 'in';
    if (mine && m.kind === 'action' && (m.payload === 'ai_mode:human' || m.payload === 'ai_mode:ai')) {
      return false;
    }
    var wrap = el('div', mine ? BUBBLE_IN : BUBBLE_OUT);
    if (m.kind === 'image' && m.file_id) {
      var img = el('img', 'display:block;max-width:100%;max-height:260px;border-radius:10px;margin-bottom:6px;cursor:zoom-in;background:#0d0f15;min-width:80px;min-height:40px;');
      img.alt = 'Скриншот';
      img.addEventListener('click', function () { if (img.src) openLightbox(img.src); });
      loadImage(m.file_id, img);
      wrap.appendChild(img);
    }
    if (m.body) {
      var faqMatch = !mine && String(m.body).match(/\[FAQ_LINK:(\d+)\]/);
      if (faqMatch) {
        var faqId = faqMatch[1];
        var cleanBody = String(m.body).replace(/\[FAQ_LINK:\d+\]/g, '').trim();
        var faqTextEl = el('div', '');
        faqTextEl.innerHTML = formatRichText(cleanBody);
        wrap.appendChild(faqTextEl);
        var faqHolder = el('div', 'margin-top:10px;');
        var faqBtn = el('button', BTN_CSS, '📖 Открыть ответ в FAQ →');
        faqBtn.type = 'button';
        faqBtn.addEventListener('click', function () {
          if (typeof window.switchHubTab === 'function') window.switchHubTab('faq');
          if (typeof window.initFaqCenter === 'function') window.initFaqCenter(faqId);
        });
        faqHolder.appendChild(faqBtn);
        wrap.appendChild(faqHolder);
      } else {
        var bodyEl = el('div', '');
        if (!mine) bodyEl.innerHTML = formatRichText(m.body);
        else bodyEl.textContent = m.body;
        wrap.appendChild(bodyEl);
      }
    }
    if (!mine && m.buttons && m.buttons.length) renderButtons(wrap, m);
    if (m.body && typeof window.syncKorsakChatModeFromMsg === 'function') {
      window.syncKorsakChatModeFromMsg(m.body);
    }
    box.appendChild(wrap);
    renderedNodes[m.id] = wrap;
    renderedOrder.push(m.id);
    trimChatHistory();
    return true;
  }

  // ---------- опрос новых сообщений ----------
  var timer = null, backoff = 0, sending = false;

  function isOpen() {
    var t = document.getElementById('tab-chat');
    return !!t && t.style.display !== 'none' && !document.hidden;
  }

  function setUnread(n) {
    unread = n;
    var item = document.querySelector('.hub-menu-item[data-tab="chat"]');
    if (!item) return;
    var dot = item.querySelector('.kchat-dot');
    if (!dot) {
      dot = el('span', 'margin-left:auto;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#ef4444;color:#fff;font-size:11px;font-weight:700;display:none;align-items:center;justify-content:center;');
      dot.className = 'kchat-dot';
      item.appendChild(dot);
    }
    dot.textContent = String(n);
    dot.style.display = n > 0 ? 'inline-flex' : 'none';
  }

  function markSeen() {
    lastSeen = lastId;
    lsSet(LS_SEEN, String(lastSeen));
    setUnread(0);
  }

  function poll() {
    var token = getToken(false);
    if (!token) return Promise.resolve();
    var isInitialLoad = (lastId === 0);
    return rpc('chat_poll', { p_token: token, p_after: lastId }).then(function (rows) {
      rows = rows || [];
      if (isInitialLoad && rows.length > MAX_CHAT_HISTORY) {
        rows = rows.slice(-MAX_CHAT_HISTORY);
      }
      var added = 0, fresh = 0;
      rows.forEach(function (m) {
        if (m.id > lastId) lastId = m.id;
        if (render(m)) {
          added++;
          if (m.direction === 'out' && m.id > lastSeen) fresh++;
        }
      });
      if (added) scrollDown();
      if (isOpen()) { if (lastId > lastSeen) markSeen(); }
      else if (fresh) setUnread(unread + fresh);
      return (!isInitialLoad && rows.length >= 100) ? poll() : null;
    });
  }

  function schedule() {
    clearTimeout(timer);
    if (!getToken(false)) return;                  // ещё не переписывались — ничего не опрашиваем
    timer = setTimeout(tick, (isOpen() ? POLL_OPEN : POLL_IDLE) + backoff);
  }
  function tick() {
    poll().then(function () { backoff = 0; }, function () { backoff = Math.min(backoff + 5000, 60000); }).then(schedule);
  }
  function pollSoon() { clearTimeout(timer); timer = setTimeout(tick, 400); }

  // ---------- отправка ----------
  function onSubmit(e) {
    if (e && e.preventDefault) e.preventDefault();
    var text = (input.value || '').trim();
    if (!text || sending) return false;
    sending = true;
    input.value = '';
    rpc('chat_send', { p_token: getToken(true), p_kind: 'text', p_text: text, p_payload: null, p_file: null, p_contact: contact() })
      .then(function () { pollSoon(); }, function (err) { input.value = text; note(errText(err)); })
      .then(function () { sending = false; });
    return false;
  }

  function sendImage(file) {
    if (!file || !/^image\//.test(file.type || '')) { note('Можно прикреплять только картинки (скриншоты).'); return; }
    if (file.size > 25 * 1024 * 1024) { note('Файл слишком большой.'); return; }
    var caption = (input.value || '').trim();
    var wait = note('Отправляем картинку…', 30000);
    compress(file).then(function (img) {
      return rpc('chat_upload', { p_token: getToken(true), p_mime: img.mime, p_data: img.data });
    }).then(function (fileId) {
      return rpc('chat_send', { p_token: getToken(true), p_kind: 'image', p_text: caption || null, p_payload: null, p_file: fileId, p_contact: contact() });
    }).then(function () {
      input.value = '';
      pollSoon();
    }, function (err) {
      note(err && err.code === 'bad_image' ? 'Не удалось прочитать картинку. Пришлите обычный скриншот (PNG или JPG).' : errText(err));
    }).then(function () { if (wait.parentNode) wait.parentNode.removeChild(wait); });
  }

  function setupAttach() {
    if (!form) return;
    var file = document.createElement('input');
    file.type = 'file'; file.accept = 'image/*'; file.style.display = 'none';
    var btn = el('button', ATTACH_CSS, '📎');
    btn.type = 'button'; btn.title = 'Прикрепить скриншот';
    btn.addEventListener('click', function () { file.click(); });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      try { file.value = ''; } catch (e) {}
      if (f) sendImage(f);
    });
    var submit = form.querySelector('button[type="submit"]');
    if (submit) form.insertBefore(btn, submit); else form.appendChild(btn);
    form.appendChild(file);
  }

  // ---------- публичные функции ----------
  function openChat() {
    if (typeof window.switchHubTab === 'function') window.switchHubTab('chat');
    var t = document.getElementById('tab-chat');
    if (t && t.scrollIntoView) { try { t.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {} }
  }

  function send(text) {
    openChat();
    var clean = String(text || '').trim();
    if (!clean) return false;
    rpc('chat_send', { p_token: getToken(true), p_kind: 'text', p_text: clean, p_payload: null, p_file: null, p_contact: contact() })
      .then(function () { pollSoon(); }, function (err) {
        input.value = clean;
        alert('Чат: ' + errText(err) + ' (' + (err && err.message ? err.message : '') + ')');
      });
    return false;
  }

  // «Купить» на карточке игры: открывает чат и сам пишет заказ. Цена и скидка считаются ботом.
  function buy(id) {
    openChat();
    var g = null;
    try { g = GAMES.find(function (x) { return x.id === id; }); } catch (e) {}
    var text = g ? ('🛒 Хочу купить: ' + g.title + ' — ' + g.price + ' ₽') : ('🛒 Хочу купить игру #' + id);
    rpc('chat_send', { p_token: getToken(true), p_kind: 'buy', p_text: text, p_payload: String(id), p_file: null, p_contact: contact() })
      .then(pollSoon, function (err) { note(errText(err)); });
    return false;                                  // не открывать ссылку на Telegram
  }

  // ---------- запуск ----------
  function init() {
    // вместо демо-чата — настоящий
    var badge = null, spans = document.querySelectorAll('#tab-chat span');
    for (var i = 0; i < spans.length; i++) if ((spans[i].textContent || '').indexOf('Этап 2') !== -1) badge = spans[i];
    if (badge) badge.textContent = 'Онлайн-чат';
    var hello = box.firstElementChild;
    if (hello) hello.textContent = 'Привет! Напишите сюда название игры или вопрос — Telegram и VPN не нужны. ' +
      'Скриншоты оплаты можно прикрепить кнопкой 📎. Отвечаем ежедневно 18:00–23:00 (МСК), ответ появится прямо здесь.';

    if (form) {
      form.onsubmit = onSubmit;
      form.style.cssText = 'display:flex;align-items:center;gap:6px;padding:8px 10px;background:#12141d;width:100%;max-width:100%;box-sizing:border-box;overflow:hidden;';
      input.style.cssText = 'flex:1 1 auto;min-width:0;width:100%;padding:10px 12px;background:#11131a;border:1px solid #262938;border-radius:10px;color:#fff;font-size:16px;outline:none;box-sizing:border-box;';
      var subBtn = form.querySelector('button[type="submit"]');
      if (subBtn) {
        subBtn.style.flexShrink = '0';
        subBtn.style.padding = '10px 14px';
        subBtn.style.boxSizing = 'border-box';
      }
      var chatTabEl = document.getElementById('tab-chat');
      if (chatTabEl) {
        chatTabEl.style.maxWidth = '100%';
        chatTabEl.style.overflowX = 'hidden';
        chatTabEl.style.boxSizing = 'border-box';
      }
      box.style.overflowX = 'hidden';
      box.style.boxSizing = 'border-box';

      var chatModeState = lsGet('korsak_chat_mode') || 'ai';

      var modeBar = el('div', 'padding:8px 10px 4px;background:#12141d;border-top:1px solid #222634;width:100%;box-sizing:border-box;');
      var modeSwitchBtn = el('button', 'width:100%;padding:9px 12px;border-radius:10px;font-size:13px;font-weight:800;cursor:pointer;transition:0.15s;display:flex;align-items:center;justify-content:center;gap:8px;box-sizing:border-box;');
      modeSwitchBtn.type = 'button';

      var chipsBar = el('div', 'display:flex;gap:6px;overflow-x:auto;padding:6px 10px 8px;background:#12141d;scrollbar-width:none;width:100%;max-width:100%;box-sizing:border-box;');
      var quickChips = [
        '🎮 Посоветуй игру',
        '📱 Как войти по QR?',
        '🔌 Онлайн vs Офлайн',
        '🎁 Скидки и Корсы'
      ];
      quickChips.forEach(function (label) {
        var chip = el('button', 'background:#1c1f2e;color:#d1d5db;border:1px solid #2e3346;border-radius:999px;padding:5px 11px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;flex-shrink:0;', label);
        chip.type = 'button';
        chip.onclick = function () {
          input.value = label;
          onSubmit();
        };
        chipsBar.appendChild(chip);
      });

      function applyModeBtnVisual(m) {
        chatModeState = m;
        lsSet('korsak_chat_mode', m);
        if (m === 'human') {
          modeSwitchBtn.style.background = 'rgba(56, 189, 248, 0.14)';
          modeSwitchBtn.style.border = '1px solid rgba(56, 189, 248, 0.45)';
          modeSwitchBtn.style.color = '#38bdf8';
          modeSwitchBtn.textContent = '🤖 Вернуть ИИ-помощника';
          chipsBar.style.display = 'none';
        } else {
          modeSwitchBtn.style.background = 'rgba(245, 130, 32, 0.14)';
          modeSwitchBtn.style.border = '1px solid rgba(245, 130, 32, 0.45)';
          modeSwitchBtn.style.color = '#f58220';
          modeSwitchBtn.textContent = '👤 Позвать живого оператора';
          chipsBar.style.display = 'flex';
        }
      }

      window.syncKorsakChatModeFromMsg = function (bodyTxt) {
        var s = String(bodyTxt || '');
        if (s.indexOf('Чат переключён на живого оператора') !== -1) applyModeBtnVisual('human');
        else if (s.indexOf('ИИ-помощник Korsak снова на связи') !== -1) applyModeBtnVisual('ai');
      };

      modeSwitchBtn.onclick = function () {
        var target = (chatModeState === 'human') ? 'ai_mode:ai' : 'ai_mode:human';
        var label = (chatModeState === 'human') ? '🤖 Вернуть ИИ-помощника' : '👤 Позвать живого оператора';
        applyModeBtnVisual(target === 'ai_mode:human' ? 'human' : 'ai');
        rpc('chat_send', { p_token: getToken(true), p_kind: 'action', p_text: label, p_payload: target, p_file: null, p_contact: contact() })
          .then(pollSoon, function (err) { note(errText(err)); });
      };

      applyModeBtnVisual(chatModeState);
      modeBar.appendChild(modeSwitchBtn);
      form.parentNode.insertBefore(modeBar, form);
      form.parentNode.insertBefore(chipsBar, form);
    }
    window.sendDemoChatMessage = onSubmit;
    setupAttach();
 
    if (typeof window.switchHubTab === 'function') {
      var orig = window.switchHubTab;
      window.switchHubTab = function (name) {
        var r = orig.apply(this, arguments);
        if (name === 'chat') { markSeen(); scrollDown(); setTimeout(scrollDown, 50); if (getToken(false)) pollSoon(); }
        return r;
      };
    }
    document.addEventListener('visibilitychange', function () { if (!document.hidden && getToken(false)) pollSoon(); });

    if (getToken(false)) pollSoon();               // подгрузить историю переписки
  }

  window.KorsakChat = { buy: buy, send: send, open: openChat, _poll: poll };
  init();
})();
