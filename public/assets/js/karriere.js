// Karriere – Filter für die Stellenliste (Standort / Berufsfeld).
(function () {
  'use strict';
  var filter = document.querySelector('[data-kj-filter]');
  var list = document.querySelector('[data-kj-list]');
  if (!filter || !list) return;
  var items = Array.prototype.slice.call(list.querySelectorAll('.kj-item'));
  var count = filter.querySelector('[data-kj-count]');
  var empty = document.querySelector('[data-kj-empty]');
  var state = { ort: '', feld: '' };
  filter.hidden = false;

  function apply() {
    var shown = 0;
    items.forEach(function (item) {
      var orte = (item.getAttribute('data-orte') || item.getAttribute('data-ort') || '').split('|');
      var ok = (!state.ort || orte.indexOf(state.ort) !== -1) &&
               (!state.feld || item.getAttribute('data-feld') === state.feld);
      item.hidden = !ok;
      if (ok) shown++;
    });
    if (count) count.textContent = shown;
    if (count) count.nextSibling.textContent = shown === 1 ? ' Stelle' : ' Stellen';
    if (empty) empty.hidden = shown > 0;
  }

  filter.addEventListener('click', function (e) {
    var chip = e.target.closest('.kj-chip');
    if (!chip) return;
    var key = chip.getAttribute('data-filter');
    state[key] = chip.getAttribute('data-value');
    filter.querySelectorAll('.kj-chip[data-filter="' + key + '"]').forEach(function (c) {
      c.setAttribute('aria-pressed', String(c === chip));
    });
    apply();
  });
  apply();
})();

// Karriere – Werdegänge: Personenauswahl als Tabs.
// Maus: kurzes Verweilen über einer Person wechselt die Bühne (kein Flackern beim Drüberfahren).
// Klick/Tipp und Tastatur (Pfeiltasten, Pos1/Ende) funktionieren ebenfalls.
(function () {
  'use strict';
  var root = document.querySelector('[data-kp]');
  if (!root) return;
  var tabs = Array.prototype.slice.call(root.querySelectorAll('.kp-tab'));
  var panels = Array.prototype.slice.call(root.querySelectorAll('.kp-panel'));
  var hoverTimer = null;
  var canHover = window.matchMedia && window.matchMedia('(hover: hover)').matches;

  function select(i, focus) {
    if (i < 0 || i >= tabs.length) return;
    tabs.forEach(function (t, k) {
      var on = k === i;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (panels[k]) panels[k].classList.toggle('is-active', on);
    });
    if (focus) tabs[i].focus();
    if (!canHover && tabs[i].scrollIntoView) {
      tabs[i].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }

  tabs.forEach(function (tab, i) {
    tab.addEventListener('click', function () { select(i); });
    if (canHover) {
      tab.addEventListener('mouseenter', function () {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(function () { select(i); }, 140);
      });
      tab.addEventListener('mouseleave', function () { clearTimeout(hoverTimer); });
    }
    tab.addEventListener('keydown', function (e) {
      var k = e.key, n = tabs.length, next = null;
      if (k === 'ArrowRight' || k === 'ArrowDown') next = (i + 1) % n;
      else if (k === 'ArrowLeft' || k === 'ArrowUp') next = (i - 1 + n) % n;
      else if (k === 'Home') next = 0;
      else if (k === 'End') next = n - 1;
      if (next !== null) { e.preventDefault(); select(next, true); }
    });
  });
})();

// Karriere – Links aus dem Einstieg-Abschnitt (data-kp-goto="<person>") springen zu den
// Werdegängen und öffnen dort direkt die passende Person.
(function () {
  'use strict';
  document.addEventListener('click', function (e) {
    var link = e.target.closest('[data-kp-goto]');
    if (!link) return;
    var tab = document.querySelector('.kp-tab[data-person="' + link.getAttribute('data-kp-goto') + '"]');
    if (!tab) return;
    e.preventDefault();
    tab.click();
    var target = document.querySelector('.kp-tabs') || tab;
    var y = target.getBoundingClientRect().top + window.pageYOffset - 120;
    window.scrollTo({ top: y, behavior: 'smooth' });
  });
})();

// Karriere – Einstieg: Detailfenster („Mehr erfahren“) für Praktikum, Ausbildung, Werkstudent/in, Duales Studium.
// Natives <dialog>: Escape schließt, Fokus bleibt im Fenster und springt beim Schließen zurück.
// Zusätzlich: Klick auf den Hintergrund schließt, „Zurück/Weiter“ blättert zwischen den Fenstern,
// Links zu den Werdegängen bzw. Stellen schließen das Fenster vor dem Sprung.
(function () {
  'use strict';
  var modals = Array.prototype.slice.call(document.querySelectorAll('.ke-modal'));
  if (!modals.length) return;
  var root = document.documentElement;
  var supported = typeof modals[0].showModal === 'function';
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var lastTrigger = null;

  function open(modal, trigger) {
    if (!modal) return;
    if (trigger) lastTrigger = trigger;
    if (supported) { if (!modal.open) modal.showModal(); }
    else { modal.setAttribute('open', ''); }
    root.classList.add('ke-lock');
    var body = modal.querySelector('.ke-modal-body');
    if (body) body.scrollTop = 0;
    var close = modal.querySelector('[data-ke-close]');
    if (close) close.focus({ preventScroll: true });
  }

  function finish(modal) {
    modal.classList.remove('is-closing');
    if (supported) { if (modal.open) modal.close(); }
    else { modal.removeAttribute('open'); }
  }

  function close(modal, done) {
    if (!modal || !modal.hasAttribute('open') || modal.classList.contains('is-closing')) return;
    if (reduce) { finish(modal); if (done) done(); return; }
    modal.classList.add('is-closing');
    var called = false;
    var end = function () {
      if (called) return; called = true;
      modal.removeEventListener('animationend', onEnd);
      finish(modal);
      if (done) done();
    };
    var onEnd = function (e) { if (e.target === modal) end(); };
    modal.addEventListener('animationend', onEnd);
    window.setTimeout(end, 340);
  }

  function anyOpen() { return modals.some(function (m) { return m.hasAttribute('open'); }); }

  modals.forEach(function (modal, i) {
    modal.addEventListener('close', function () {
      modal.classList.remove('is-closing');
      if (!anyOpen()) {
        root.classList.remove('ke-lock');
        if (lastTrigger && document.contains(lastTrigger)) lastTrigger.focus({ preventScroll: true });
      }
    });
    // Escape: mit Ausblend-Animation schließen
    modal.addEventListener('cancel', function (e) { e.preventDefault(); close(modal); });
    // Klick auf den abgedunkelten Hintergrund
    modal.addEventListener('click', function (e) {
      if (e.target === modal) close(modal);
    });
    modal.addEventListener('click', function (e) {
      if (e.target.closest('[data-ke-close]')) { close(modal); return; }
      var step = e.target.closest('[data-ke-step]');
      if (step) {
        var next = modals[(i + parseInt(step.getAttribute('data-ke-step'), 10) + modals.length) % modals.length];
        finish(modal);
        open(next);
        return;
      }
      var jobs = e.target.closest('[data-ke-jobs]');
      if (jobs) {
        e.preventDefault();
        close(modal, function () {
          root.classList.remove('ke-lock');
          var target = document.getElementById('stellen');
          if (target) window.scrollTo({ top: target.getBoundingClientRect().top + window.pageYOffset - 90, behavior: reduce ? 'auto' : 'smooth' });
        });
        return;
      }
      // Werdegang-Link (data-kp-goto): erst schließen, dann übernimmt der vorhandene Sprung-Handler
      var story = e.target.closest('[data-kp-goto]');
      if (story) { lastTrigger = null; finish(modal); root.classList.remove('ke-lock'); }
    }, true);
  });

  document.addEventListener('click', function (e) {
    var trigger = e.target.closest('[data-ke-open]');
    if (trigger) { open(document.getElementById(trigger.getAttribute('data-ke-open')), trigger); return; }
    // Klick irgendwo auf die Karte öffnet ebenfalls
    var card = e.target.closest('.ke-paths li');
    if (card && !e.target.closest('a')) {
      var btn = card.querySelector('[data-ke-open]');
      if (btn) open(document.getElementById(btn.getAttribute('data-ke-open')), btn);
    }
  });
})();

// Karriere – Hero „Offene Stellen“: Zahl immer aus der tatsächlich veröffentlichten Stellenliste lesen.
// Der Concludis-Sync schreibt die Zahl bereits ins HTML; dies ist die Absicherung, falls die Seite
// einmal ohne neuen Sync ausgeliefert wird.
(function () {
  'use strict';
  var target = document.querySelector('[data-kj-hero-count]');
  var list = document.querySelector('[data-kj-list]');
  if (!target || !list) return;
  var amount = list.querySelectorAll('.kj-item').length;
  if (amount > 0) target.textContent = String(amount);
})();
