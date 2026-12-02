/* Offline UPI — app logic (vanilla JS, no build step) */
(function () {
  'use strict';

  /* ---------- build stamp ---------- */
  var VERSION = '1.3.0';
  var BUILT_AT = '02 Dec 2026, 13:35 IST';
  var STAMP = 'v' + VERSION + ' · built ' + BUILT_AT;

  /* ---------- tiny helpers ---------- */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var toastEl = $('#toast');
  var toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2200);
  }

  var IS_TOUCH = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
  var IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile|Opera Mini/i.test(navigator.userAgent);

  function haptic(ms) {
    if (store.get('settings').haptics && navigator.vibrate) {
      try { navigator.vibrate(ms || 12); } catch (e) {}
    }
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      ok ? resolve() : reject(new Error('copy-failed'));
    });
  }

  function copyWithToast(text, msg) {
    copyText(text).then(function () {
      haptic(10);
      toast(msg || 'Copied');
    }).catch(function () {
      toast('Could not copy — long-press to select');
    });
  }

  /* ---------- storage ---------- */
  var DEFAULTS = {
    saved: [],
    recent: [],
    last: { vpa: '', mobile: '', amount: '' },
    settings: { haptics: true, autoCopy: true, autofill: true, torch: false }
  };
  var KEY = 'offlineUpi.v1';

  var store = {
    data: null,
    load: function () {
      try {
        var raw = localStorage.getItem(KEY);
        var parsed = raw ? JSON.parse(raw) : {};
        this.data = {
          saved: Array.isArray(parsed.saved) ? parsed.saved : [],
          recent: Array.isArray(parsed.recent) ? parsed.recent : [],
          last: Object.assign({}, DEFAULTS.last, parsed.last || {}),
          settings: Object.assign({}, DEFAULTS.settings, parsed.settings || {})
        };
      } catch (e) {
        this.data = {
          saved: [], recent: [],
          last: Object.assign({}, DEFAULTS.last),
          settings: Object.assign({}, DEFAULTS.settings)
        };
      }
      return this.data;
    },
    save: function () {
      try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch (e) {}
    },
    get: function (k) {
      if (!this.data) this.load();
      return this.data[k];
    },
    set: function (k, v) {
      if (!this.data) this.load();
      this.data[k] = v;
      this.save();
    }
  };
  store.load();

  /* ---------- normalising (the "not valid" fixes) ---------- */
  // UPI IDs arrive with spaces, capitals, or pasted as a upi:// link.
  function normalizeVpa(v) {
    var s = String(v == null ? '' : v);
    var m = s.match(/[?&]pa=([^&]+)/i);
    if (/upi:\/\//i.test(s) && m) s = decodeURIComponent(m[1]);
    return s
      .replace(/[\s\u200b-\u200d\ufeff]/g, '')
      .replace(/^upi:\/\//i, '')
      .replace(/[\u2018\u2019\u201c\u201d'"]/g, '')   // smart quotes from copy-paste
      .replace(/[#,;:]+$/, '')                 // trailing # , ; : from links or notes
      .toLowerCase();
  }
  // Numbers arrive as +91 98765 43210, 098765 43210, or with dashes.
  function normalizeMobile(v) {
    var d = String(v == null ? '' : v).replace(/\D/g, '');
    if (d.length > 10) d = d.slice(-10);
    return d;
  }
  function normalizeName(v) {
    return String(v == null ? '' : v)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 32);
  }

  var VPA_RE = /^[a-z0-9][a-z0-9._\-]{0,63}@[a-z][a-z0-9.\-_]{1,63}$/;
  var MOB_RE = /^[6-9]\d{9}$/;
  var IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

  /* ---------- USSD ---------- */
  function ussd(parts) { return '*' + parts.join('*') + '#'; }

  // Trailing segment is the NUUP remark field, always sent as "1" = remarks disabled.
  function vpaCode(vpa, amount) { return ussd(['99', '1', '3', vpa, amount, '1']); }
  function mobileCode(mob, amount) { return ussd(['99', '1', '1', mob, amount, '1']); }

  // Only "#" may be escaped in a tel: URI. encodeURIComponent would also escape "@"
  // (kirana.store%40okaxis), which the operator menu rejects as an invalid UPI ID.
  function telHref(code) { return 'tel:' + String(code).replace(/#/g, '%23'); }

  function dial(code) {
    haptic(18);
    var href = telHref(code);
    if (!IS_MOBILE) {
      copyWithToast(code, 'Open this on your phone to dial — code copied');
      return;
    }
    try {
      window.location.href = href;
    } catch (e) {
      copyWithToast(code, 'Could not open dialer — code copied');
    }
  }

  /* ---------- validation ---------- */
  function setError(input, msg) {
    var field = input.closest('.field');
    var err = field && $('[data-error-for="' + input.id + '"]', field);
    if (field) field.classList.toggle('invalid', !!msg);
    if (err) { err.textContent = msg || ''; err.classList.toggle('show', !!msg); }
    return !msg;
  }
  function clearError(input) { setError(input, ''); }

  function parseAmount(input) {
    var v = String(input.value || '').replace(/[^\d.]/g, '');
    var parts = v.split('.');
    if (parts.length > 2) v = parts[0] + '.' + parts.slice(1).join('');
    if (v.indexOf('.') > -1) v = v.slice(0, v.indexOf('.') + 3);
    input.value = v;
    return v;
  }

  function validateAmount(input) {
    var v = parseAmount(input);
    var n = parseFloat(v);
    if (!v || isNaN(n) || n <= 0) { setError(input, 'Enter an amount above ₹0'); return false; }
    if (n > 5000) { setError(input, '*99# allows ₹5,000 per transaction. Use your bank app above this.'); return false; }
    clearError(input);
    return true;
  }

  function amountText(input) {
    var n = parseFloat(input.value);
    return n.toFixed(n % 1 === 0 ? 0 : 2);
  }

  /* ---------- router ---------- */
  var SCREENS = ['home', 'scan', 'vpa', 'mobile', 'account', 'balance', 'saved', 'settings', 'help'];
  var TABS = ['home', 'saved', 'settings'];
  var current = 'home';

  function urlFor(name) {
    return name === 'home' ? location.pathname + location.search : '#' + name;
  }

  function show(name) {
    if (SCREENS.indexOf(name) === -1) name = 'home';
    current = name;
    $$('.screen').forEach(function (s) { s.hidden = s.dataset.screen !== name; });
    var tabbar = $('#tabbar');
    tabbar.hidden = !TABS.includes(name);
    $$('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.go === name); });
    if (name !== 'scan') stopCamera();
    window.scrollTo(0, 0);
    if (name === 'vpa') autofillVpa();
    if (name === 'mobile') autofillMobile();
  }

  function go(name, opts) {
    opts = opts || {};
    if (opts.replace) history.replaceState({ screen: name }, '', urlFor(name));
    else history.pushState({ screen: name }, '', urlFor(name));
    show(name);
    if (typeof opts.after === 'function') opts.after();
  }

  function back() {
    if (history.state && history.state.screen && history.length > 1) history.back();
    else go('home', { replace: true });
  }

  window.addEventListener('popstate', function (e) {
    show((e.state && e.state.screen) || (location.hash || '#home').slice(1));
  });

  /* ---------- auto-fill ---------- */
  function autofillVpa() {
    if (!store.get('settings').autofill) return;
    var last = store.get('last');
    var vpaInput = $('#vpaInput');
    var amtInput = $('#vpaAmount');
    if (!vpaInput.value && last.vpa) {
      vpaInput.value = last.vpa;
      if (!amtInput.value && last.amount) amtInput.value = last.amount;
      refreshVpaHead();
    }
  }
  function autofillMobile() {
    if (!store.get('settings').autofill) return;
    var last = store.get('last');
    var mobInput = $('#mobInput');
    var amtInput = $('#mobAmount');
    if (!mobInput.value && last.mobile) {
      mobInput.value = last.mobile;
      if (!amtInput.value && last.amount) amtInput.value = last.amount;
      refreshMobHead();
    }
  }
  function remember(part) {
    var last = store.get('last');
    store.set('last', Object.assign({}, last, part));
  }

  /* ---------- payee headers (big name + UPI ID) ---------- */
  function findSavedVpa(vpa) {
    return store.get('saved').find(function (x) { return x.type === 'vpa' && x.vpa === vpa; });
  }
  function findSavedMobile(mob) {
    return store.get('saved').find(function (x) { return x.type === 'mobile' && x.mobile === mob; });
  }
  function labelOf(p) {
    if (!p || !p.label) return '';
    var handle = p.type === 'vpa' ? p.vpa : '+91 ' + p.mobile;
    return p.label === handle ? '' : p.label;
  }

  function refreshVpaHead(name) {
    var head = $('#vpaPayee');
    var vpa = normalizeVpa($('#vpaInput').value);
    if (!vpa) { head.hidden = true; return; }
    var saved = findSavedVpa(vpa);
    var shownName = normalizeName(name || labelOf(saved) || (saved && saved.label !== vpa ? saved.label : ''));
    head.hidden = false;
    var nameEl = $('#vpaPayeeName');
    if (shownName && shownName !== vpa) { nameEl.hidden = false; nameEl.textContent = shownName; }
    else nameEl.hidden = true;
    $('#vpaPayeeVpa').textContent = vpa;
  }

  function refreshMobHead(name) {
    var head = $('#mobPayee');
    var mob = normalizeMobile($('#mobInput').value);
    if (mob.length < 10) { head.hidden = true; return; }
    var saved = findSavedMobile(mob);
    var shownName = normalizeName(name || labelOf(saved));
    head.hidden = false;
    var nameEl = $('#mobPayeeName');
    if (shownName) { nameEl.hidden = false; nameEl.textContent = shownName; }
    else nameEl.hidden = true;
    $('#mobPayeeNum').textContent = '+91 ' + mob;
  }

  /* ---------- saved payees ---------- */
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  function savePayee(p) {
    var d = store.get('saved');
    var dup = d.find(function (x) {
      return p.type === 'vpa' ? x.type === 'vpa' && x.vpa === p.vpa
        : x.type === 'mobile' && x.mobile === p.mobile;
    });
    if (dup) { if (p.label) dup.label = p.label; }
    else d.unshift(Object.assign({ id: uid(), ts: Date.now() }, p));
    store.set('saved', d.slice(0, 60));
    renderSaved();
  }

  function removePayee(id) {
    store.set('saved', store.get('saved').filter(function (x) { return x.id !== id; }));
    renderSaved();
  }

  function addRecent(entry) {
    var d = store.get('recent').filter(function (x) { return x.code !== entry.code; });
    d.unshift(Object.assign({ id: uid(), ts: Date.now() }, entry));
    store.set('recent', d.slice(0, 8));
    renderRecent();
  }

  function renderSaved() {
    var list = $('#savedList');
    var items = store.get('saved');
    if (!items.length) {
      list.innerHTML =
        '<div class="empty"><svg class="ic"><use href="#i-bookmark"/></svg>' +
        '<p>No saved payees yet.<br>Save a UPI ID or mobile number once and pay in two taps.</p></div>';
      return;
    }
    list.innerHTML = items.map(function (p) {
      var isVpa = p.type === 'vpa';
      var handle = isVpa ? p.vpa : '+91 ' + p.mobile;
      var label = p.label || handle;
      var initial = (label.trim()[0] || (isVpa ? 'U' : 'M')).toUpperCase();
      var sub = label === handle ? (isVpa ? 'UPI ID · tap to pay' : 'Mobile · tap to pay') : handle;
      return '<div class="saved-row" data-id="' + p.id + '">' +
        '<span class="saved-avatar">' + esc(initial) + '</span>' +
        '<button class="saved-main" data-act="open" data-id="' + p.id + '">' +
          '<b>' + esc(label) + '</b><small>' + esc(sub) + '</small></button>' +
        '<button class="icon-btn" data-act="del" data-id="' + p.id + '" aria-label="Delete">' +
          '<svg class="ic"><use href="#i-trash"/></svg></button>' +
      '</div>';
    }).join('');
  }

  function renderRecent() {
    var block = $('#recentBlock');
    var items = store.get('recent');
    block.hidden = !items.length;
    if (!items.length) return;
    $('#recentList').innerHTML = items.map(function (r) {
      return '<div class="recent-row">' +
        '<button class="recent-main" data-act="copyrecent" data-id="' + r.id + '">' +
          '<b>' + esc(r.label) + '</b><small>' + esc(r.code) + '</small></button>' +
        '<button class="icon-btn" data-act="dialrecent" data-id="' + r.id + '" aria-label="Dial" ' +
          'style="background:var(--accent-soft);color:var(--accent)">' +
          '<svg class="ic"><use href="#i-call"/></svg></button>' +
      '</div>';
    }).join('');
  }

  /* ---------- result card ---------- */
  function codeCard(opts) {
    return '<div class="card code-card">' +
      '<div class="code-head"><svg class="ic"><use href="#i-check"/></svg><span>' + esc(opts.head) + '</span></div>' +
      '<div class="code-value">' + esc(opts.code) + '</div>' +
      (opts.meta ? '<p class="code-meta">' + opts.meta + '</p>' : '') +
      '<div class="code-actions">' +
        '<button class="btn-ghost" data-copy="' + esc(opts.code) + '"><svg class="ic"><use href="#i-copy"/></svg><span>Copy</span></button>' +
        '<button class="btn-primary" data-dial="' + esc(opts.code) + '"><svg class="ic"><use href="#i-call"/></svg><span>Dial now</span></button>' +
      '</div>' +
      '<p class="field-hint" style="margin-top:12px">Your dialer opens with the code filled in — press the call button. Enter your UPI PIN inside the USSD menu. Never share it. If the dialer rejects the code, tap Copy and paste it into the Phone app.</p>' +
    '</div>';
  }

  document.addEventListener('click', function (e) {
    var copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) { copyWithToast(copyBtn.dataset.copy); return; }
    var dialBtn = e.target.closest('[data-dial]');
    if (dialBtn) { dial(dialBtn.dataset.dial); return; }
    var goBtn = e.target.closest('[data-go]');
    if (goBtn) { go(goBtn.dataset.go); return; }
    var backBtn = e.target.closest('[data-back]');
    if (backBtn) { back(); return; }

    var act = e.target.closest('[data-act]');
    if (act) {
      var id = act.dataset.id;
      var action = act.dataset.act;
      if (action === 'open') {
        var p = store.get('saved').find(function (x) { return x.id === id; });
        if (p && p.type === 'vpa') {
          go('vpa', { after: function () { $('#vpaInput').value = p.vpa; refreshVpaHead(labelOf(p)); } });
        } else if (p && p.type === 'mobile') {
          go('mobile', { after: function () { $('#mobInput').value = p.mobile; refreshMobHead(labelOf(p)); } });
        }
      } else if (action === 'del') {
        if (confirm('Remove this payee?')) { removePayee(id); toast('Removed'); }
      } else if (action === 'copyrecent') {
        var r1 = store.get('recent').find(function (x) { return x.id === id; });
        if (r1) copyWithToast(r1.code);
      } else if (action === 'dialrecent') {
        var r2 = store.get('recent').find(function (x) { return x.id === id; });
        if (r2) dial(r2.code);
      }
    }
  });

  /* ---------- forms ---------- */
  function wireAmountChips(wrapId, inputId) {
    $$('.chip', $('#' + wrapId)).forEach(function (c) {
      c.addEventListener('click', function () {
        var input = $('#' + inputId);
        input.value = c.dataset.amt;
        clearError(input);
        haptic(8);
      });
    });
  }

  $('#formVpa').addEventListener('submit', function (e) {
    e.preventDefault();
    var vpaInput = $('#vpaInput');
    var amtInput = $('#vpaAmount');
    var vpa = normalizeVpa(vpaInput.value);
    vpaInput.value = vpa;
    var ok = true;

    if (!vpa) { ok = setError(vpaInput, 'Enter the payee UPI ID, like name@okhdfcbank') && false; }
    else if (vpa.indexOf('@') === -1) { ok = setError(vpaInput, 'A UPI ID needs an @ — for example name@okhdfcbank') && false; }
    else if (!VPA_RE.test(vpa)) { ok = setError(vpaInput, 'That UPI ID looks incomplete. Check the part after @, e.g. @okhdfcbank, @ybl, @paytm') && false; }
    else clearError(vpaInput);

    ok = validateAmount(amtInput) && ok;
    if (!ok) { haptic([12, 60, 12]); return; }

    var amount = amountText(amtInput);
    var code = vpaCode(vpa, amount);
    var saved = findSavedVpa(vpa);
    var payeeName = normalizeName(labelOf(saved));

    $('#vpaResult').innerHTML = codeCard({
      head: 'Ready to dial',
      code: code,
      meta: (payeeName ? '<b>' + esc(payeeName) + '</b><br>' : '') +
            'Paying <b>₹' + esc(amount) + '</b> to <b>' + esc(vpa) + '</b>'
    });
    addRecent({ label: payeeName || vpa, code: code, screen: 'vpa' });
    remember({ vpa: vpa, amount: amount });
    if ($('#vpaSave').checked) { savePayee({ type: 'vpa', vpa: vpa, label: payeeName || vpa }); toast('Saved to payees'); }
    if (store.get('settings').autoCopy) copyText(code).then(function () { toast('Code copied — dial to pay'); }).catch(function () {});
    $('#vpaResult').scrollIntoView({ behavior: 'smooth', block: 'center' });
    haptic(14);
  });

  $('#formMobile').addEventListener('submit', function (e) {
    e.preventDefault();
    var mobInput = $('#mobInput');
    var amtInput = $('#mobAmount');
    var mob = normalizeMobile(mobInput.value);
    mobInput.value = mob;
    var ok = true;

    if (!mob) { ok = setError(mobInput, 'Enter the beneficiary mobile number') && false; }
    else if (mob.length !== 10) { ok = setError(mobInput, 'That is ' + mob.length + ' digits — a mobile number has 10. +91 is already handled.') && false; }
    else if (!MOB_RE.test(mob)) { ok = setError(mobInput, 'Indian mobile numbers start with 6, 7, 8 or 9') && false; }
    else clearError(mobInput);

    ok = validateAmount(amtInput) && ok;
    if (!ok) { haptic([12, 60, 12]); return; }

    var amount = amountText(amtInput);
    var code = mobileCode(mob, amount);
    var saved = findSavedMobile(mob);
    var payeeName = normalizeName(labelOf(saved));

    $('#mobResult').innerHTML = codeCard({
      head: 'Ready to dial',
      code: code,
      meta: (payeeName ? '<b>' + esc(payeeName) + '</b><br>' : '') +
            'Paying <b>₹' + esc(amount) + '</b> to <b>+91 ' + esc(mob) + '</b>'
    });
    addRecent({ label: payeeName || '+91 ' + mob, code: code, screen: 'mobile' });
    remember({ mobile: mob, amount: amount });
    if ($('#mobSave').checked) { savePayee({ type: 'mobile', mobile: mob, label: payeeName || '+91 ' + mob }); toast('Saved to payees'); }
    if (store.get('settings').autoCopy) copyText(code).then(function () { toast('Code copied — dial to pay'); }).catch(function () {});
    $('#mobResult').scrollIntoView({ behavior: 'smooth', block: 'center' });
    haptic(14);
  });

  // live input hygiene + payee head
  $('#vpaInput').addEventListener('input', function () {
    clearError(this);
    refreshVpaHead();
  });
  $('#vpaInput').addEventListener('blur', function () {
    this.value = normalizeVpa(this.value);
    refreshVpaHead();
  });
  // pasting a upi:// link or a messy ID fills the form instead of failing
  $('#vpaInput').addEventListener('paste', function (ev) {
    var text = (ev.clipboardData || window.clipboardData);
    if (!text) return;
    var raw = text.getData('text');
    if (!/upi:\/\//i.test(raw)) return;
    ev.preventDefault();
    var pay = parseUpi(raw);
    if (pay) {
      $('#vpaInput').value = pay.vpa;
      if (pay.amount) $('#vpaAmount').value = pay.amount;
      refreshVpaHead(pay.name);
      toast('UPI details filled');
    }
  });

  $('#mobInput').addEventListener('input', function () {
    this.value = normalizeMobile(this.value);
    clearError(this);
    refreshMobHead();
  });
  $('#mobAmount').addEventListener('input', function () { parseAmount(this); clearError(this); });
  $('#vpaAmount').addEventListener('input', function () { parseAmount(this); clearError(this); });
  $('#ifscInput').addEventListener('input', function () {
    this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
    clearError(this);
  });
  $('#acctInput').addEventListener('input', function () {
    this.value = this.value.replace(/\D/g, '').slice(0, 18);
    clearError(this);
  });
  wireAmountChips('vpaChips', 'vpaAmount');
  wireAmountChips('mobChips', 'mobAmount');

  /* ---------- account / balance ---------- */
  $('#dialAccount').addEventListener('click', function () {
    var ifsc = $('#ifscInput');
    var acct = $('#acctInput');
    var ok = true;
    if (!IFSC_RE.test(ifsc.value)) { ok = setError(ifsc, 'IFSC is 11 characters, like HDFC0001234') && false; }
    else clearError(ifsc);
    if (!/^\d{6,18}$/.test(acct.value)) { ok = setError(acct, 'Enter a 6–18 digit account number') && false; }
    else clearError(acct);
    if (!ok) { haptic([12, 60, 12]); return; }
    copyText(ifsc.value + ' ' + acct.value).catch(function () {});
    dial('*99*1*5#');
  });

  $('#copyAcctDetails').addEventListener('click', function () {
    var ifsc = $('#ifscInput').value.trim();
    var acct = $('#acctInput').value.trim();
    if (!ifsc && !acct) { toast('Add IFSC and account number first'); return; }
    copyWithToast([ifsc, acct].filter(Boolean).join(' '), 'Details copied');
  });

  $('#dialBalance').addEventListener('click', function () { dial('*99*3#'); });
  $('#copyBalance').addEventListener('click', function () { copyWithToast('*99*3#'); });

  /* ---------- saved screen ---------- */
  $('#addSaved').addEventListener('click', function () {
    var card = $('#addCard');
    card.hidden = !card.hidden;
    if (!card.hidden) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('#addCancel').addEventListener('click', function () {
    $('#addCard').hidden = true;
    $('#addValue').value = '';
    $('#addLabel').value = '';
    clearError($('#addValue'));
    clearError($('#addLabel'));
  });
  var addType = 'vpa';
  $$('#addType .seg-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      addType = b.dataset.type;
      $$('#addType .seg-btn').forEach(function (x) { x.classList.toggle('active', x === b); });
      $('#addValueLabel').textContent = addType === 'vpa' ? 'UPI ID' : 'Mobile number';
      $('#addValue').placeholder = addType === 'vpa' ? 'name@bank' : '9876543210';
      $('#addValue').value = '';
      clearError($('#addValue'));
    });
  });
  $('#addSave').addEventListener('click', function () {
    var valInput = $('#addValue');
    var label = normalizeName($('#addLabel').value);
    var ok = true;

    if (addType === 'vpa') {
      var vpa = normalizeVpa(valInput.value);
      valInput.value = vpa;
      if (!vpa) { ok = setError(valInput, 'Enter the payee UPI ID') && false; }
      else if (!VPA_RE.test(vpa)) { ok = setError(valInput, 'That UPI ID looks incomplete. Check the part after @, e.g. @okhdfcbank, @ybl, @paytm') && false; }
      else clearError(valInput);
      if (!ok) return;
      savePayee({ type: 'vpa', vpa: vpa, label: label || vpa });
    } else {
      var mob = normalizeMobile(valInput.value);
      valInput.value = mob;
      if (!mob) { ok = setError(valInput, 'Enter the payee mobile number') && false; }
      else if (mob.length !== 10) { ok = setError(valInput, 'That is ' + mob.length + ' digits — a mobile number has 10') && false; }
      else if (!MOB_RE.test(mob)) { ok = setError(valInput, 'Indian mobile numbers start with 6, 7, 8 or 9') && false; }
      else clearError(valInput);
      if (!ok) return;
      savePayee({ type: 'mobile', mobile: mob, label: label || '+91 ' + mob });
    }
    $('#addCard').hidden = true;
    valInput.value = '';
    $('#addLabel').value = '';
    haptic(14);
    toast('Payee saved');
  });

  $('#clearRecent').addEventListener('click', function () {
    store.set('recent', []);
    renderRecent();
    toast('Recents cleared');
  });

  /* ---------- settings ---------- */
  function bindToggle(id, key) {
    var el = $('#' + id);
    if (!el) return;
    el.checked = !!store.get('settings')[key];
    el.addEventListener('change', function () {
      var s = store.get('settings');
      s[key] = el.checked;
      store.set('settings', s);
      haptic(8);
      if (key === 'autofill' && el.checked) {
        if (current === 'vpa') autofillVpa();
        if (current === 'mobile') autofillMobile();
      }
    });
  }
  function bindAllToggles() {
    bindToggle('setHaptics', 'haptics');
    bindToggle('setAutoCopy', 'autoCopy');
    bindToggle('setAutofill', 'autofill');
    bindToggle('setTorch', 'torch');
  }
  bindAllToggles();

  $('#helpRow').addEventListener('click', function () { go('help'); });

  $('#clearAll').addEventListener('click', function () {
    if (!confirm('Delete all saved payees, recents and settings on this device?')) return;
    try { localStorage.removeItem(KEY); } catch (e) {}
    store.load();
    renderSaved(); renderRecent();
    bindAllToggles();
    $('#vpaPayee').hidden = true;
    $('#mobPayee').hidden = true;
    toast('All data cleared');
  });

  /* ---------- share / install ---------- */
  $('#shareApp').addEventListener('click', function () {
    var data = {
      title: 'Offline UPI',
      text: 'Pay by *99# with no internet. Scan a UPI QR and dial the code.',
      url: location.href.split('#')[0]
    };
    if (navigator.share) navigator.share(data).catch(function () {});
    else copyWithToast(data.url, 'Link copied');
  });

  var deferredPrompt = null;
  var IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  var IS_STANDALONE = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  function showInstallUI() {
    if (IS_STANDALONE) return;
    $('#installTop').hidden = false;
    $('#installRow').hidden = false;
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    showInstallUI();
  });
  window.addEventListener('appinstalled', function () {
    $('#installTop').hidden = true;
    $('#installRow').hidden = true;
  });

  function doInstall() {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(function () { deferredPrompt = null; }).catch(function () {});
      return;
    }
    if (IS_IOS) toast('Tap Share, then “Add to Home Screen”');
    else toast('Use your browser menu → “Add to Home screen”');
  }
  $('#installTop').addEventListener('click', doInstall);
  $('#installRow').addEventListener('click', doInstall);

  /* ---------- QR scanner ---------- */
  var video = $('#scanVideo');
  var stream = null;
  var rafId = null;
  var scanning = false;
  var lastScan = 0;
  var detector = null;
  var canvas = document.createElement('canvas');
  var ctx = canvas.getContext('2d', { willReadFrequently: true });
  var torchOn = false;
  var DECODE_MAX = 440;          // px fed to the decoder: smaller = faster, still plenty for a QR
  var FRAME_GAP = 120;           // ~8 decodes per second, not 60
  var jsqrPromise = null;
  var frameNo = 0;

  // The decoder is a 256 KB script. Modern Android Chrome has a native
  // BarcodeDetector, so most users never download it at all.
  function ensureJsQR() {
    if (window.jsQR) return Promise.resolve(true);
    if (jsqrPromise) return jsqrPromise;
    jsqrPromise = new Promise(function (resolve) {
      var s = document.createElement('script');
      s.src = 'vendor/jsqr.js?v=1';
      s.async = true;
      s.onload = function () { resolve(!!window.jsQR); };
      s.onerror = function () { jsqrPromise = null; resolve(false); };
      document.head.appendChild(s);
    });
    return jsqrPromise;
  }

  // Decode the centre square (the area the frame covers) — cheaper and sharper.
  // Every third frame reads the whole sensor, so a QR held large or off-centre still lands.
  function grabFrame(full) {
    var vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    var w, h, sx, sy, sw, sh;
    if (full) {
      w = Math.min(vw, DECODE_MAX);
      h = Math.round(vh * (w / vw));
      sx = 0; sy = 0; sw = vw; sh = vh;
    } else {
      var crop = Math.round(Math.min(vw, vh) * 0.8);
      sx = Math.round((vw - crop) / 2);
      sy = Math.round((vh - crop) / 2);
      sw = crop; sh = crop;
      w = Math.min(crop, DECODE_MAX);
      h = w;
    }
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
    try { return ctx.getImageData(0, 0, w, h); } catch (e) { return null; }
  }

  function parseUpi(text) {
    var t = String(text || '').trim();
    var m = t.match(/^upi:\/\/pay\?/i) || t.match(/^upi:\/\/[^?]*\?/i);
    if (m) {
      var q = new URLSearchParams(t.slice(t.indexOf('?') + 1));
      var pa = (q.get('pa') || q.get('vpa') || '').trim();
      if (pa) {
        return {
          vpa: normalizeVpa(pa),
          name: normalizeName(q.get('pn') || ''),
          amount: (q.get('am') || '').trim(),
          note: (q.get('tn') || '').trim()
        };
      }
      return null;
    }
    var bare = normalizeVpa(t.split(/\s+/)[0]);
    if (VPA_RE.test(bare)) return { vpa: bare, name: '', amount: '', note: '' };
    return null;
  }

  function handleScan(raw) {
    var pay = parseUpi(raw);
    if (!pay) {
      $('#scanLabel').textContent = 'Not a UPI QR — try again';
      haptic([10, 50, 10]);
      return;
    }
    scanning = false;
    haptic(30);
    copyText(pay.vpa).catch(function () {});
    stopCamera();
    go('vpa', {
      after: function () {
        $('#vpaInput').value = pay.vpa;
        $('#vpaResult').innerHTML = '';
        // never carry a previous amount into a fresh scan
        $('#vpaAmount').value = '';
        clearError($('#vpaAmount'));
        if (pay.amount) {
          var n = parseFloat(pay.amount);
          if (!isNaN(n) && n > 0) $('#vpaAmount').value = String(n);
        }
        refreshVpaHead(pay.name);
        if (pay.name) toast(pay.name + ' · UPI ID copied');
        else toast('UPI ID copied');
      }
    });
  }

  function tick(ts) {
    if (!scanning) return;
    rafId = requestAnimationFrame(tick);
    if (ts - lastScan < FRAME_GAP) return;
    lastScan = ts;
    if (!video.videoWidth) return;

    if (detector) {
      detector.detect(video).then(function (codes) {
        if (codes && codes.length && scanning) handleScan(codes[0].rawValue);
      }).catch(function () {});
      return;
    }
    if (!window.jsQR) return;
    frameNo++;
    var img = grabFrame(frameNo % 3 === 0);
    if (!img) return;
    var res = null;
    try {
      res = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    } catch (e) { return; }
    if (res && res.data && scanning) handleScan(res.data);
  }

  function setScanMsg(label, hint) {
    if (label) $('#scanLabel').textContent = label;
    if (hint) $('#scanHint').textContent = hint;
  }

  function startCamera() {
    if (stream) return;                       // already live — never open a second stream
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScanMsg('Camera not available', 'This browser cannot open the camera. Enter the UPI ID instead.');
      return;
    }
    setScanMsg('Starting camera…', 'Works fully offline. Nothing leaves your phone.');
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    }).then(function (s) {
      stream = s;
      video.srcObject = s;
      video.setAttribute('playsinline', '');
      video.muted = true;
      return video.play().catch(function () {});
    }).then(function () {
      setScanMsg('Point at a UPI QR code', 'Works fully offline. Nothing leaves your phone.');
      var track = stream.getVideoTracks()[0];
      var caps = track.getCapabilities ? track.getCapabilities() : {};
      if (caps && caps.torch) {
        $('#torchBtn').hidden = false;
        if (store.get('settings').torch) toggleTorch(true);
      }
      if ('BarcodeDetector' in window && window.BarcodeDetector.getSupportedFormats) {
        window.BarcodeDetector.getSupportedFormats().then(function (fmts) {
          if (fmts.indexOf('qr_code') > -1) detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          if (detector) beginLoop();
          else ensureJsQR().then(beginLoop);
        }).catch(function () { ensureJsQR().then(beginLoop); });
      } else {
        ensureJsQR().then(function (ok) {
          if (!ok) { setScanMsg('Scanner unavailable', 'Could not load the QR decoder. Enter the UPI ID instead.'); return; }
          beginLoop();
        });
      }
    }).catch(function (err) {
      var name = (err && err.name) || '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setScanMsg('Camera blocked', 'Allow camera access in your browser settings, or enter the UPI ID manually.');
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        setScanMsg('No camera found', 'This device has no usable camera. Enter the UPI ID instead.');
      } else if (!window.isSecureContext) {
        setScanMsg('Camera needs HTTPS', 'Open the app over https:// (or localhost) to use the camera.');
      } else {
        setScanMsg('Camera error', 'Could not start the camera. Enter the UPI ID instead.');
      }
    });
  }

  function beginLoop() {
    if (scanning) return;
    scanning = true;
    lastScan = 0;
    rafId = requestAnimationFrame(tick);
  }

  function toggleTorch(force) {
    if (!stream) return;
    var track = stream.getVideoTracks()[0];
    torchOn = typeof force === 'boolean' ? force : !torchOn;
    try {
      track.applyConstraints({ advanced: [{ torch: torchOn }] });
      $('#torchBtn').style.background = torchOn ? 'rgba(107,140,249,.9)' : '';
    } catch (e) { toast('Torch not supported here'); }
  }
  $('#torchBtn').addEventListener('click', function () { toggleTorch(); });

  function stopCamera() {
    scanning = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    if (stream) {
      stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
      stream = null;
    }
    if (video) { try { video.pause(); } catch (e) {} video.srcObject = null; }
    $('#torchBtn').hidden = true;
    torchOn = false;
    $('#torchBtn').style.background = '';
  }

  $('#manualBtn').addEventListener('click', function () {
    stopCamera();
    go('vpa', { after: function () { $('#vpaInput').focus(); } });
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopCamera();
    else if (current === 'scan' && !stream) startCamera();
  });

  var origShow = show;
  show = function (name) {
    origShow(name);
    if (name === 'scan') startCamera();
  };

  /* ---------- boot ---------- */
  function paintStamps() {
    $$('[data-stamp]').forEach(function (el) { el.textContent = STAMP; });
    $$('[data-version]').forEach(function (el) { el.textContent = VERSION; });
  }

  function boot() {
    paintStamps();
    renderSaved();
    renderRecent();
    var initial = (location.hash || '#home').slice(1);
    if (SCREENS.indexOf(initial) === -1) initial = 'home';
    history.replaceState({ screen: initial }, '', urlFor(initial));
    show(initial);
    if (IS_IOS) showInstallUI();
  }

  boot();

  /* dev hook: lets tests and the console reuse the same code builders */
  window.OfflineUPI = {
    version: VERSION,
    parseUpi: parseUpi,
    vpaCode: vpaCode,
    mobileCode: mobileCode,
    telHref: telHref,
    normalizeVpa: normalizeVpa,
    normalizeMobile: normalizeMobile,
    handleScan: handleScan,
    dial: dial
  };

  /* ---------- service worker ---------- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }
})();
