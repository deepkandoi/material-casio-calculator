/* Offline UPI — app logic (vanilla JS, no build step) */
(function () {
  'use strict';

  /* ---------- build stamp ---------- */
  var VERSION = '1.0.2';
  var BUILT_AT = '02 Dec 2026, 12:05 IST';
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
    settings: { haptics: true, autoCopy: false, torch: false }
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
          settings: Object.assign({}, DEFAULTS.settings, parsed.settings || {})
        };
      } catch (e) {
        this.data = { saved: [], recent: [], settings: Object.assign({}, DEFAULTS.settings) };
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

  /* ---------- USSD ---------- */
  // NUUP spec: *99*1*1*MOBILE*AMOUNT*REMARKS#  /  *99*1*3*VPA*AMOUNT*REMARKS#  /  *99*3#  /  *99*1*5#
  function ussd(parts) { return '*' + parts.join('*') + '#'; }

  function cleanRemark(v) {
    var r = String(v || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
    return r || '1';
  }
  function vpaCode(vpa, amount, remark) { return ussd(['99', '1', '3', vpa, amount, cleanRemark(remark)]); }
  function mobileCode(mob, amount, remark) { return ussd(['99', '1', '1', mob, amount, cleanRemark(remark)]); }

  function dial(code) {
    haptic(18);
    if (!IS_MOBILE) {
      copyWithToast(code, 'Open this on your phone to dial — code copied');
      return;
    }
    try {
      window.location.href = 'tel:' + encodeURIComponent(code);
    } catch (e) {
      copyWithToast(code, 'Could not open dialer — code copied');
    }
  }

  /* ---------- validation ---------- */
  var VPA_RE = /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z]{2,32}$/;
  var MOB_RE = /^[6-9]\d{9}$/;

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
    if (!v || isNaN(n) || n <= 0) return setError(input, 'Enter an amount above ₹0'), false;
    if (n > 5000) return setError(input, '*99# allows ₹5,000 per transaction. Use your bank app above this.'), false;
    return clearError(input), true;
  }

  /* ---------- router ---------- */
  var SCREENS = ['home', 'scan', 'vpa', 'mobile', 'account', 'balance', 'saved', 'settings'];
  var TABS = ['home', 'saved', 'settings'];
  var current = 'home';

  function show(name) {
    if (SCREENS.indexOf(name) === -1) name = 'home';
    current = name;
    $$('.screen').forEach(function (s) { s.hidden = s.dataset.screen !== name; });
    var tabbar = $('#tabbar');
    tabbar.hidden = !TABS.includes(name);
    $$('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.go === name); });
    if (name !== 'scan') stopCamera();
    window.scrollTo(0, 0);
  }

  function urlFor(name) {
    // home keeps the bare path so the address bar stays short
    return name === 'home' ? location.pathname + location.search : '#' + name;
  }

  function go(name, opts) {
    opts = opts || {};
    if (opts.replace) {
      history.replaceState({ screen: name }, '', urlFor(name));
    } else {
      history.pushState({ screen: name }, '', urlFor(name));
    }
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

  /* ---------- saved payees ---------- */
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  function savePayee(p) {
    var d = store.get('saved');
    var dup = d.find(function (x) {
      return p.type === 'vpa' ? x.type === 'vpa' && x.vpa === p.vpa
        : x.type === 'mobile' && x.mobile === p.mobile;
    });
    if (dup) { dup.label = p.label || dup.label; }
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
      '<p class="field-hint" style="margin-top:12px">Your dialer opens with the code filled in — press the call button. Enter your UPI PIN inside the USSD menu. Never share it.</p>' +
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
        if (p && p.type === 'vpa') { go('vpa', { after: function () { $('#vpaInput').value = p.vpa; } }); }
        else if (p && p.type === 'mobile') { go('mobile', { after: function () { $('#mobInput').value = p.mobile; } }); }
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
    var vpa = vpaInput.value.trim().replace(/\s/g, '');
    var ok = true;
    if (!VPA_RE.test(vpa)) { ok = setError(vpaInput, 'Enter a valid UPI ID, like name@okhdfcbank') && ok; }
    else clearError(vpaInput);
    ok = validateAmount(amtInput) && ok;
    if (!ok) { haptic([12, 60, 12]); return; }

    var amount = parseFloat(amtInput.value).toFixed(parseFloat(amtInput.value) % 1 === 0 ? 0 : 2);
    var remark = $('#vpaRemark').value;
    var code = vpaCode(vpa, amount, remark);

    $('#vpaResult').innerHTML = codeCard({
      head: 'Ready to dial',
      code: code,
      meta: 'Paying <b>₹' + esc(amount) + '</b> to <b>' + esc(vpa) + '</b>'
    });
    addRecent({ label: vpa, code: code, screen: 'vpa' });
    if ($('#vpaSave').checked) { savePayee({ type: 'vpa', vpa: vpa, label: vpa }); toast('Saved to payees'); }
    if (store.get('settings').autoCopy) copyText(code).catch(function () {});
    $('#vpaResult').scrollIntoView({ behavior: 'smooth', block: 'center' });
    haptic(14);
  });

  $('#formMobile').addEventListener('submit', function (e) {
    e.preventDefault();
    var mobInput = $('#mobInput');
    var amtInput = $('#mobAmount');
    var mob = mobInput.value.replace(/\D/g, '').slice(-10);
    var ok = true;
    if (!MOB_RE.test(mob)) { ok = setError(mobInput, 'Enter a 10-digit mobile number starting 6–9') && ok; }
    else clearError(mobInput);
    ok = validateAmount(amtInput) && ok;
    if (!ok) { haptic([12, 60, 12]); return; }

    var amount = parseFloat(amtInput.value).toFixed(parseFloat(amtInput.value) % 1 === 0 ? 0 : 2);
    var code = mobileCode(mob, amount, $('#mobRemark').value);

    $('#mobResult').innerHTML = codeCard({
      head: 'Ready to dial',
      code: code,
      meta: 'Paying <b>₹' + esc(amount) + '</b> to <b>+91 ' + esc(mob) + '</b>'
    });
    addRecent({ label: '+91 ' + mob, code: code, screen: 'mobile' });
    if ($('#mobSave').checked) { savePayee({ type: 'mobile', mobile: mob, label: '+91 ' + mob }); toast('Saved to payees'); }
    if (store.get('settings').autoCopy) copyText(code).catch(function () {});
    $('#mobResult').scrollIntoView({ behavior: 'smooth', block: 'center' });
    haptic(14);
  });

  // live input hygiene
  $('#vpaAmount').addEventListener('input', function () { parseAmount(this); clearError(this); });
  $('#mobAmount').addEventListener('input', function () { parseAmount(this); clearError(this); });
  $('#mobInput').addEventListener('input', function () {
    this.value = this.value.replace(/\D/g, '').slice(0, 10);
    clearError(this);
  });
  $('#vpaInput').addEventListener('input', function () { clearError(this); });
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
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc.value)) { ok = setError(ifsc, 'IFSC is 11 characters, like HDFC0001234') && ok; }
    else clearError(ifsc);
    if (!/^\d{6,18}$/.test(acct.value)) { ok = setError(acct, 'Enter a 6–18 digit account number') && ok; }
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
    var val = valInput.value.trim().replace(/\s/g, '');
    var label = $('#addLabel').value.trim();
    if (addType === 'vpa') {
      if (!VPA_RE.test(val)) { setError(valInput, 'Enter a valid UPI ID, like name@okhdfcbank'); return; }
      clearError(valInput);
      savePayee({ type: 'vpa', vpa: val, label: label || val });
    } else {
      if (!MOB_RE.test(val)) { setError(valInput, 'Enter a 10-digit mobile number starting 6–9'); return; }
      clearError(valInput);
      savePayee({ type: 'mobile', mobile: val, label: label || '+91 ' + val });
    }
    $('#addCard').hidden = true;
    valInput.value = '';
    $('#addLabel').value = '';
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
    el.checked = !!store.get('settings')[key];
    el.addEventListener('change', function () {
      var s = store.get('settings');
      s[key] = el.checked;
      store.set('settings', s);
      haptic(8);
    });
  }
  bindToggle('setHaptics', 'haptics');
  bindToggle('setAutoCopy', 'autoCopy');
  bindToggle('setTorch', 'torch');

  $('#clearAll').addEventListener('click', function () {
    if (!confirm('Delete all saved payees, recents and settings on this device?')) return;
    try { localStorage.removeItem(KEY); } catch (e) {}
    store.load();
    renderSaved(); renderRecent();
    bindToggle('setHaptics', 'haptics');
    bindToggle('setAutoCopy', 'autoCopy');
    bindToggle('setTorch', 'torch');
    toast('All data cleared');
  });

  /* ---------- share / install ---------- */
  $('#shareApp').addEventListener('click', function () {
    var data = {
      title: 'Offline UPI',
      text: 'Pay by *99# with no internet. Scan a UPI QR and dial the code.',
      url: location.href.split('#')[0]
    };
    if (navigator.share) {
      navigator.share(data).catch(function () {});
    } else {
      copyWithToast(data.url, 'Link copied');
    }
  });

  var deferredPrompt = null;
  var IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  var IS_STANDALONE = window.matchMedia('(display-mode: standalone)').matches ||
    navigator.standalone === true;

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
    if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
      toast('Tap Share, then “Add to Home Screen”');
    } else {
      toast('Use your browser menu → “Add to Home screen”');
    }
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

  function parseUpi(text) {
    var t = String(text || '').trim();
    var m = t.match(/^upi:\/\/pay\?/i) || t.match(/^upi:\/\/[^?]*\?/i);
    if (m) {
      var q = new URLSearchParams(t.slice(t.indexOf('?') + 1));
      var pa = (q.get('pa') || q.get('vpa') || '').trim();
      if (pa) {
        return {
          vpa: pa,
          name: (q.get('pn') || '').trim(),
          amount: (q.get('am') || '').trim(),
          note: (q.get('tn') || '').trim()
        };
      }
      return null;
    }
    // a bare UPI ID printed as text inside a QR
    var bare = t.split(/\s+/)[0];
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
        if (pay.amount) {
          var n = parseFloat(pay.amount);
          if (!isNaN(n) && n > 0) $('#vpaAmount').value = String(n);
        }
        if (pay.note) {
          var r = pay.note.replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
          if (r) $('#vpaRemark').value = r;
        }
        if (pay.name) toast(pay.name + ' · UPI ID copied');
        else toast('UPI ID copied');
      }
    });
  }

  function tick(ts) {
    if (!scanning) return;
    rafId = requestAnimationFrame(tick);
    if (ts - lastScan < 90) return;
    lastScan = ts;
    if (!video.videoWidth) return;

    if (detector) {
      detector.detect(video).then(function (codes) {
        if (codes && codes.length) handleScan(codes[0].rawValue);
      }).catch(function () {});
      return;
    }
    // jsQR fallback
    var w = Math.min(video.videoWidth, 720);
    var h = Math.round(video.videoHeight * (w / video.videoWidth));
    canvas.width = w; canvas.height = h;
    ctx.drawImage(video, 0, 0, w, h);
    var img;
    try { img = ctx.getImageData(0, 0, w, h); } catch (e) { return; }
    var res = window.jsQR ? window.jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' }) : null;
    if (res && res.data) handleScan(res.data);
  }

  function setScanMsg(label, hint) {
    if (label) $('#scanLabel').textContent = label;
    if (hint) $('#scanHint').textContent = hint;
  }

  function startCamera() {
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
      return video.play();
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
          beginLoop();
        }).catch(beginLoop);
      } else {
        beginLoop();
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

  // start camera when the scan screen is entered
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
    cleanRemark: cleanRemark,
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
