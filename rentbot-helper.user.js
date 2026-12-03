// ==UserScript==
// @name           RentBot form helper
// @name:de        RentBot Formular-Helfer
// @namespace      rentmeifyoucan
// @version        1.0.14
// @description    Fills in flat application forms with the answers from the Capture the Flat bot in Telegram. You check them, solve the captcha if there is one, and send.
// @description:de Füllt Bewerbungsformulare mit den Antworten aus dem Bot Capture the Flat in Telegram aus. Du prüfst, löst das Captcha, falls es eins gibt, und sendest ab.
// @match          https://*/*rentbot-helper.html*
// @match          https://app.wohnungshelden.de/*
// @match          https://www.degewo.de/*
// @match          https://www.wbm.de/*
// @match          https://www.howoge.de/*
// @match          https://tenant.immomio.com/*
// @match          https://www.vonovia.de/*
// @match          https://www.deutsche-wohnen.com/*
// @match          https://www.grandcityproperty.de/*
// @match          https://www.covivio.immo/*
// @match          https://adler-ag.everreal.co/*
// @grant          GM.getValue
// @grant          GM.setValue
// @grant          GM.deleteValue
// @grant          GM_getValue
// @grant          GM_setValue
// @grant          GM_deleteValue
// @run-at         document-start
// @noframes
// @updateURL      https://capturetheflat.de/rentbot-helper.user.js
// @downloadURL    https://capturetheflat.de/rentbot-helper.user.js
// ==/UserScript==

// How it works: the bot's "✍️ Fill in form" button opens rentbot-helper.html
// with the answers in the URL fragment (#f=…, never sent to any server).
// On that page this script stores them and goes on to the form; on the form
// page it fills them in and shows what it did. Nothing is ever submitted:
// the user checks the form, solves the captcha and sends it.

'use strict';

async function main() {
  if (window.top !== window) return;

  const VERSION = '1.0.14';
  // The browser extension is built from this file (extension/build.mjs),
  // which sets KIND to 'extension'. The extension marks pages with its own
  // attribute and never offers script updates: its store updates it.
  const KIND = 'userscript';
  const MARK = KIND === 'extension' ? 'data-rentbot-ext' : 'data-rentbot-helper';
  const KEY = 'fill';
  const MAX_AGE = 2 * 3600e3; // stored answers are used for this long

  const gm = typeof GM !== 'undefined' && GM && GM.getValue;
  const store = {
    get: (k) => (gm ? GM.getValue(k) : Promise.resolve(GM_getValue(k))),
    set: (k, v) => (gm ? GM.setValue(k, v) : Promise.resolve(GM_setValue(k, v))),
    del: (k) => (gm ? GM.deleteValue(k) : Promise.resolve(GM_deleteValue(k))),
  };

  // ---------- the helper page: take the answers, open the form ----------

  if (/rentbot-helper\.html$/i.test(location.pathname)) {
    mark(MARK, VERSION);
    const m = /[#&]f=([\w-]+)/.exec(location.hash);
    if (!m) return;
    try {
      const p = await decode(m[1]);
      if (!p || !/^https:\/\//.test(p.u) || !Array.isArray(p.a)) throw new Error('bad payload');
      // The page names the newest script version; the form page offers the
      // update if this one is older.
      const latest = await latestVersion();
      const update = KIND === 'userscript' && newer(latest, VERSION) ? { v: latest, url: new URL('rentbot-helper.user.js', location.href).href } : null;
      await store.set(KEY, JSON.stringify({ p, at: Date.now(), update }));
      location.replace(p.u);
    } catch (e) {
      mark('data-rentbot-error', String((e && e.message) || e));
    }
    return;
  }

  // ---------- a form page: fill it in if answers are waiting for it ----------

  let rec;
  try {
    rec = JSON.parse((await store.get(KEY)) || 'null');
  } catch (e) {
    rec = null;
  }
  const fresh = rec && rec.p && Date.now() - rec.at <= MAX_AGE;
  if (rec && !fresh) await store.del(KEY);
  if (fresh && formKey(rec.p.u) === formKey(location.href)) {
    if (!(await claim())) return;
    await domReady();
    const filler = new Filler(rec.p);
    filler.update = rec.update;
    await filler.run();
    return;
  }
  // An application form without answers for it: say why nothing happens
  // (opened with 🌐 instead of ✍️, or the answers are for another page).
  await domReady();
  await sleep(1500);
  const formPage =
    /^\/public\/listings\/.+\/application/.test(location.pathname) ||
    document.querySelector('form[id^="form_apartment_inquiry"], form.powermail_form, form#show-visit-form');
  if (!formPage || !(await claim())) return;
  const lang = fresh ? rec.p.l : (navigator.language || '').slice(0, 2);
  const f = new Filler({ l: lang, a: [] });
  if (rec) f.update = rec.update;
  if (fresh) f.badge(f.t.other, [f.t.otherHint, f.t.forPage + ' ' + formKey(rec.p.u), f.t.thisPage + ' ' + formKey(location.href)]);
  else f.badge(f.t.noAnswers, [f.t.noAnswersHint]);

  // ---------- helpers ----------

  // claim makes sure only one helper works on a page when both the
  // extension and the userscript are installed: the first to get here
  // marks the page, the other leaves it alone. At document-start the page
  // may have no <html> element yet: wait for it. Checking and marking happen
  // in one go, so the two can't both get through.
  async function claim() {
    while (!document.documentElement) await sleep(0);
    const el = document.documentElement;
    if (el.hasAttribute('data-rentbot-filler')) return false;
    el.setAttribute('data-rentbot-filler', KIND);
    return true;
  }

  // mark tells the helper page that the script runs (at document-start the
  // page's <html> element may not exist yet).
  function mark(name, value) {
    if (document.documentElement) document.documentElement.setAttribute(name, value);
    else setTimeout(() => mark(name, value), 0);
  }

  async function decode(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return JSON.parse(await new Response(stream).text());
  }

  // formKey identifies a form page: host and path (the query and the
  // fragment can differ, e.g. an anchor to the form). HOWOGE has one page
  // for all offers: there the offer id counts too. Immomio adds the
  // language to the path (/apply/… → /de/apply/…). EverReal (Adler) sends
  // the application link on to its sign-in: one form for both.
  function formKey(u) {
    try {
      const x = new URL(u);
      let path = x.pathname;
      try {
        path = decodeURIComponent(path);
      } catch (e) {}
      if (x.host === 'tenant.immomio.com') path = path.replace(/^\/[a-z]{2}(?=\/)/, '');
      if (/\.everreal\.co$/.test(x.host) && /^\/(candidates\/public\/apply\/|candidates\/home|accounts\/login)/.test(path)) return x.host + '/apply';
      const obid = x.searchParams.get('tx_howrealestate_visitform[obid]');
      return x.host + path.replace(/\/+$/, '') + (obid ? '?obid=' + obid : '');
    } catch (e) {
      return '';
    }
  }

  // latestVersion reads the newest script version from the helper page's
  // <meta name="rentbot-helper-version"> ('' if the page has none).
  async function latestVersion() {
    const read = () => {
      const m = document.querySelector('meta[name="rentbot-helper-version"]');
      return m ? m.content.trim() : '';
    };
    if (read()) return read();
    await domReady();
    return read();
  }

  function domReady() {
    if (document.readyState !== 'loading') return Promise.resolve();
    return new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }
}

// norm makes texts comparable: no tags, marks or extra spaces, lower case.
// newer reports whether version a (like 1.0.10) is above version b.
function newer(a, b) {
  const x = String(a || '').split('.').map(Number);
  const y = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

function norm(s) {
  return String(s == null ? '' : s)
    .normalize('NFKC')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*:?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function shown(el) {
  if (!el || !el.isConnected) return false;
  if (el.type === 'hidden' || el.getAttribute('aria-hidden') === 'true') return false;
  for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
    if (e.hidden) return false;
    const cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  }
  return true;
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v || Date.now() > end) return v;
    await wait(50);
  }
}

const TEXT = {
  de: {
    filling: '✍️ Der Helfer füllt das Formular aus…',
    filled: (n, m) => `✍️ Der Helfer hat ${n} von ${m} Feldern ausgefüllt.`,
    yourself: 'Bitte selbst ausfüllen:',
    missed: 'Nicht gefunden, bitte von Hand:',
    then: 'Prüfe die Angaben, löse das Captcha und sende ab.',
    thenNoCaptcha: 'Prüfe die Angaben und sende ab.',
    captcha: 'Zum Captcha',
    close: 'Schließen',
    chip: '✍️ Helfer',
    update: (v) => `🆕 Es gibt eine neue Helfer-Version (${v}). Tippe auf „Aktualisieren“ und bestätige, deine Eingaben hier bleiben.`,
    updateBtn: 'Aktualisieren',
    updateAndroid: (v) =>
      `🆕 Es gibt eine neue Helfer-Version (${v}). Zum Aktualisieren erst oben rechts ⋮ → „In Firefox öffnen“ (im Browser von Telegram geht es nicht), dann dort auf „Aktualisieren“. Der Helfer füllt das Formular in Firefox dann neu aus.`,
    none: 'Der Helfer hat hier kein Formular gefunden. Ist das Angebot noch offen?',
    noAnswers: '✍️ Keine Antworten für dieses Formular',
    noAnswersHint: 'Öffne Formulare im Bot über ✍️ Formular ausfüllen, dann füllt der Helfer sie aus.',
    other: '✍️ Diese Antworten gehören zu einem anderen Formular',
    otherHint: 'Tippe im Bot unter diesem Angebot noch einmal auf ✍️ Formular ausfüllen.',
    forPage: 'Antworten für:',
    thisPage: 'Diese Seite:',
    immomio: '✍️ Bewerbung über Immomio',
    immomioHint:
      'Tippe unten auf „Jetzt bewerben“. Mit Immomio-Konto startest du damit die Bewerbung. Ohne Konto öffnet sich die Registrierung: Der Helfer trägt Name und E-Mail ein, du wählst nur ein Passwort.',
    toApply: 'Zu „Jetzt bewerben“',
    immomioDone: 'Wähle ein Passwort und registriere dich, danach geht es mit der Bewerbung weiter. Schon ein Konto? Melde dich dort stattdessen an.',
    everreal: 'Tippe auf „Weiter mit E-Mail“. EverReal schickt dir einen Link per E-Mail: Öffne ihn, dann sendest du dort deine Anfrage.',
  },
  en: {
    filling: '✍️ The helper is filling in the form…',
    filled: (n, m) => `✍️ The helper filled in ${n} of ${m} fields.`,
    yourself: 'Please fill in yourself:',
    missed: 'Not found, please fill in by hand:',
    then: 'Check the answers, solve the captcha and send the form.',
    thenNoCaptcha: 'Check the answers and send the form.',
    captcha: 'Go to captcha',
    close: 'Close',
    chip: '✍️ Helper',
    update: (v) => `🆕 There is a new helper version (${v}). Tap “Update” and confirm; what you entered here stays.`,
    updateBtn: 'Update',
    updateAndroid: (v) =>
      `🆕 There is a new helper version (${v}). To update, first tap ⋮ at the top right → “Open in Firefox” (it doesn’t work in Telegram’s browser), then “Update” there. The helper then fills in the form again in Firefox.`,
    none: "The helper didn't find a form here. Is the offer still open?",
    noAnswers: '✍️ No answers for this form',
    noAnswersHint: 'Open forms with ✍️ Fill in form in the bot; the helper then fills them in.',
    other: '✍️ These answers are for another form',
    otherHint: 'In the bot, tap ✍️ Fill in form under this offer again.',
    forPage: 'Answers for:',
    thisPage: 'This page:',
    immomio: '✍️ Applying via Immomio',
    immomioHint:
      "Tap “Jetzt bewerben” below. With an Immomio account, that starts your application. Without one, the sign-up opens: the helper fills in your name and email, you only choose a password.",
    toApply: 'Go to “Jetzt bewerben”',
    immomioDone: 'Choose a password and sign up, then you continue with the application. Already have an account? Log in there instead.',
    everreal: 'Tap “Continue with email”. EverReal sends you a link by email: open it, then you send your inquiry there.',
  },
};

// Filler fills a form with the bot's answers: [label, value, key, raw].
// key names the field (its id, name, Angular formControlName or formly
// key); without it the label finds the field. raw is the form's own value
// when it differs from the shown value (option values, 1/0).
class Filler {
  constructor(p) {
    this.t = TEXT[p.l === 'de' ? 'de' : 'en'];
    this.answers = p.a.map(([label, value, key, raw]) => ({
      label: label || '',
      value: value || '',
      key: key || '',
      raw: raw || '',
      done: false,
    }));
  }

  async run() {
    // Immomio (GESOBAU): the form is its sign-up, which opens only when a
    // user without a session taps "Jetzt bewerben" (with a session that
    // applies, and the app moves on). So wait for the user, up to 20 min.
    const immomio = location.host === 'tenant.immomio.com';
    const limit = immomio ? 20 * 60e3 : 30000;
    if (immomio) this.badge(this.t.immomio, [this.t.immomioHint], [[this.t.toApply, () => this.toApply()]]);
    else this.badge(this.t.filling, []);
    const start = Date.now();
    let idle = 0;
    let seen = false;
    while (Date.now() - start < limit) {
      if (immomio && !/\/apply\//.test(location.pathname)) {
        if (this.host) this.host.remove(); // applied with a session
        return;
      }
      let progress = false;
      if (!seen && this.openForm()) await wait(500);
      for (const a of this.answers) {
        if (a.done) continue;
        const els = this.locate(a);
        if (!els.length) continue;
        seen = true;
        openDetails(els[0]);
        if (!a.value) {
          this.mark(els[0], 'check');
          continue;
        }
        let ok = false;
        try {
          ok = await this.set(a, els);
        } catch (e) {
          ok = false;
        }
        if (ok) {
          a.done = progress = true;
          this.mark(els[0], 'ok');
        }
      }
      if (this.answers.every((a) => a.done || !a.value)) break;
      if (await this.next()) progress = true;
      idle = progress ? 0 : idle + 300;
      // Fields can appear after others are answered (or the app loads late).
      if (idle > (seen ? 3000 : immomio ? limit : 15000)) break;
      await wait(300);
    }
    if (immomio && !seen) return; // never signed up here: leave the hint
    // Fields to fill in yourself may have appeared last.
    for (const a of this.answers) {
      if (!a.value) {
        const els = this.locate(a);
        if (els.length) this.mark(els[0], 'check');
      }
    }
    await this.finish(seen);
  }

  // locate returns the visible form controls of an answer (for a radio
  // question: all its options).
  locate(a) {
    let els = a.key ? this.byKey(a.key) : [];
    if (!els.length) els = this.byLabel(a.label);
    els = els.filter((e) => shown(e.type === 'radio' || e.type === 'checkbox' ? labelOf(e) : standIn(e) || e));
    if (els.length && els[0].type === 'radio' && els[0].name) {
      const group = [...document.getElementsByName(els[0].name)].filter((e) => e.type === 'radio');
      if (group.length) return group;
    }
    return els;
  }

  byKey(key) {
    const out = [];
    const add = (e) => {
      if (e && !out.includes(e) && e.matches('input, select, textarea') && e.type !== 'hidden') out.push(e);
    };
    add(document.getElementById(key));
    const k = key.replace(/["\\]/g, '\\$&');
    try {
      document
        .querySelectorAll(`[name="${k}"], [formcontrolname="${k}"], [name$="[${k}]"], [name$="[${k}][]"]`)
        .forEach(add);
    } catch (e) {}
    // Angular formly: id formly_<n>_<type>_<key>_<i>, radio options get -<option>.
    document.querySelectorAll('[id^="formly_"]').forEach((e) => {
      const m = /^formly_\d+_[a-z]+_(.+)_\d+(?:-.*)?$/i.exec(e.id);
      if (m && m[1] === key) add(e);
    });
    return out;
  }

  byLabel(label) {
    const want = norm(label);
    if (want.length < 2) return [];
    const head = want.slice(0, 50);
    const fits = (t) => {
      t = norm(t);
      return t && (t === want || (t.length >= 4 && (t.startsWith(head) || want.startsWith(t))));
    };
    for (const el of document.querySelectorAll('input, select, textarea')) {
      if (el.type === 'hidden' || el.type === 'submit' || el.type === 'button' || el.tabIndex < 0) continue;
      const texts = [
        el.labels && el.labels[0] && el.labels[0].textContent,
        el.getAttribute('aria-label'),
        el.getAttribute('title'),
        el.getAttribute('placeholder'),
      ];
      const wrap = el.closest('formly-field, nz-form-item, .ant-form-item, .form-group, fieldset');
      const lab = wrap && wrap.querySelector('label, legend');
      if (lab && !lab.contains(el)) texts.push(lab.textContent);
      if (texts.some(fits)) return [el];
    }
    return [];
  }

  async set(a, els) {
    const el = els[0];
    if (el.type === 'radio') return this.setRadio(a, els);
    if (el.type === 'checkbox') return this.setCheckbox(a, el);
    if (el.tagName === 'SELECT' && dynamicOf(el)) return this.setDynamic(a, el, dynamicOf(el));
    if (el.tagName === 'SELECT') return this.setSelect(a, el);
    const dd = el.closest('ng-select, .ng-select, nz-select, .ant-select');
    if (dd) return this.setDropdown(a, dd);
    return this.setText(el, a.raw || a.value);
  }

  setText(el, v) {
    if (el.type === 'date') {
      const m = /^(\d\d)\.(\d\d)\.(\d{4})$/.exec(v);
      if (m) v = `${m[3]}-${m[2]}-${m[1]}`;
    }
    if (el.type === 'number') v = v.replace(/[^\d,.-]/g, '').replace(',', '.');
    if (el.value === v) return true;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    return el.value === v;
  }

  async setRadio(a, radios) {
    const raw = norm(a.raw);
    const want = norm(a.value);
    const text = (r) => norm((r.labels && r.labels[0] && r.labels[0].textContent) || (r.closest('label') || {}).textContent || '');
    const opt =
      (raw && radios.find((r) => norm(r.value) === raw)) ||
      radios.find((r) => text(r) === want) ||
      radios.find((r) => norm(r.id).endsWith('-' + want)) ||
      radios.find((r) => text(r).startsWith(want));
    if (!opt) return false;
    return this.tick(opt, true);
  }

  async setCheckbox(a, el) {
    const on = /^(✓|ja|yes|true|1|x)$/i.test((a.raw || a.value).trim());
    return this.tick(el, on);
  }

  // tick clicks a radio button or checkbox until it is in state on. UI
  // libraries (ng-zorro) handle the click on the surrounding label.
  async tick(el, on) {
    if (el.checked === on) return true;
    labelOf(el).click();
    await waitFor(() => el.checked === on, 400);
    if (el.checked !== on) {
      el.click();
      await waitFor(() => el.checked === on, 400);
    }
    return el.checked === on;
  }

  // setDynamic picks an option of Covivio's dropdown over a hidden select
  // (it doesn't follow the select's value): open it, click the option.
  async setDynamic(a, el, box) {
    const want = norm(a.value);
    const opts = [...box.querySelectorAll('.dynamic-select__options button[data-value]')];
    const o = (a.raw && opts.find((o) => o.dataset.value === a.raw)) || opts.find((o) => norm(o.textContent) === want);
    if (!o) return false;
    if (el.value === o.dataset.value) return true;
    const current = box.querySelector('.dynamic-select__current');
    if (current) current.click();
    await wait(150);
    o.click();
    await waitFor(() => el.value === o.dataset.value, 600);
    return el.value === o.dataset.value;
  }

  setSelect(a, el) {
    const raw = a.raw;
    const want = norm(a.value);
    const opts = [...el.options];
    const o =
      (raw && opts.find((o) => o.value === raw)) ||
      opts.find((o) => norm(o.textContent) === want) ||
      (want && opts.find((o) => norm(o.textContent).startsWith(want)));
    if (!o) return false;
    if (el.value !== o.value) {
      el.value = o.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return el.value === o.value;
  }

  // setDropdown picks an option of a JavaScript dropdown (ng-select on
  // Wohnungshelden, also ng-zorro / Ant Design): open it, click the option.
  async setDropdown(a, host) {
    const want = norm(a.value);
    const label = (o) => norm(o.getAttribute('title') || (o.querySelector('.ng-option-label') || o).textContent);
    const current = () => {
      const v = host.querySelector('.ng-value-label, .ant-select-selection-item');
      return v ? label(v) : '';
    };
    if (current() === want) return true;
    const trigger = host.querySelector('.ng-select-container, .ant-select-selector') || host;
    const find = () => {
      const opts = [...document.querySelectorAll('.ng-dropdown-panel .ng-option, .ant-select-item-option')].filter(
        (o) => shown(o) && !o.classList.contains('ng-option-disabled')
      );
      return opts.find((o) => label(o) === want) || (want && opts.find((o) => label(o).startsWith(want)));
    };
    trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    if (!host.classList.contains('ng-select')) trigger.click();
    const opt = await waitFor(find, 1500);
    if (opt) opt.click();
    await waitFor(() => current() === want || (opt && current() !== ''), 600);
    if (!opt || !current()) {
      const input = host.querySelector('input');
      if (input) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
      return false;
    }
    return true;
  }

  // next goes on to the next step of a form in steps (HOWOGE: three notes
  // to confirm, then the contact form) once the helper has filled in
  // everything in the current step. Steps that ask anything else are left
  // to the user.
  async next() {
    const step = document.querySelector('.tour-registration-process .step-content.show');
    const button = step && step.querySelector('[data-process-next]');
    if (!button || !shown(button)) return false;
    const filled = new Set();
    for (const a of this.answers) if (a.done) this.locate(a).forEach((e) => filled.add(e));
    const controls = [...step.querySelectorAll('input, select, textarea')].filter((e) => e.type !== 'hidden');
    if (!controls.length || !controls.every((e) => filled.has(e))) return false;
    button.click();
    return !!(await waitFor(() => !step.classList.contains('show'), 1500));
  }

  // openForm shows a form that waits behind a button, once: the contact
  // overlay of Vonovia and Deutsche Wohnen (their script adds it after
  // loading the questions), GCP's contact dialog and Covivio's form. A
  // click before the page's script is ready does nothing, so it clicks
  // again while the form stays hidden (every 1.5 s, at most 5 times).
  openForm() {
    for (const [button, sel] of OPENERS) {
      const form = document.querySelector(sel);
      if (!form) continue;
      if (shown(form)) return false;
      const b = [...document.querySelectorAll(button)].find(shown);
      if (!b) continue;
      const now = Date.now();
      if ((this.clicks || 0) >= 5 || now - (this.clicked || 0) < 1500) return false;
      this.clicks = (this.clicks || 0) + 1;
      this.clicked = now;
      b.click();
      return true;
    }
    return false;
  }

  mark(el, how) {
    const box =
      standIn(el) ||
      el.closest('ng-select, .ng-select, nz-select, .ant-select, nz-radio-group, .ant-radio-group, [role=radiogroup], .ant-checkbox-wrapper') ||
      (el.type === 'radio' || el.type === 'checkbox' ? labelOf(el) : el);
    box.style.outline = `2px solid ${how === 'ok' ? '#2e9d5b' : '#e08a00'}`;
    box.style.outlineOffset = '2px';
    box.style.borderRadius = box.style.borderRadius || '4px';
  }

  // toApply scrolls to Immomio's "Jetzt bewerben" button.
  toApply() {
    const b = [...document.querySelectorAll('button')].find((e) => norm(e.textContent) === 'jetzt bewerben' && shown(e));
    if (!b) return;
    this.minimize();
    b.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  captcha() {
    return document.querySelector(
      '.frc-captcha, iframe[title*="reCAPTCHA"], .g-recaptcha, iframe[src*="challenges.cloudflare.com"], .cf-turnstile, [data-sitekey]'
    );
  }

  async finish(seen) {
    const t = this.t;
    const want = this.answers.filter((a) => a.value);
    const done = want.filter((a) => a.done);
    const lines = [];
    const yourself = this.answers.filter((a) => !a.value).map((a) => a.label);
    const missed = want.filter((a) => !a.done).map((a) => `${a.label}: ${a.value}`);
    if (!seen) {
      this.badge(t.none, []);
      return;
    }
    if (yourself.length) lines.push(t.yourself, ...yourself.map((s) => '• ' + clip(s)));
    if (missed.length) lines.push(t.missed, ...missed.map((s) => '• ' + clip(s)));
    if (/\.everreal\.co$/.test(location.host) && location.pathname.startsWith('/accounts/')) {
      // EverReal's sign-in (Adler): only the email; the link it sends
      // leads on to the inquiry.
      this.badge(t.filled(done.length, want.length), [...lines, t.everreal]);
      return;
    }
    if (location.host === 'tenant.immomio.com') {
      // The sign-up: the captcha was on "Jetzt bewerben". The box is
      // shrunk after a moment, out of the way of the password field.
      this.badge(t.filled(done.length, want.length), [...lines, t.immomioDone]);
      setTimeout(() => this.minimize(), 6000);
      return;
    }
    // reCAPTCHA loads after the form.
    const cap = await waitFor(() => this.captcha(), 3000);
    lines.push(cap ? t.then : t.thenNoCaptcha);
    const buttons = [];
    const toCaptcha = () => {
      const c = this.captcha();
      if (!c) return;
      openDetails(c);
      this.minimize(); // out of the captcha's way
      c.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    if (cap) buttons.push([t.captcha, toCaptcha]);
    this.badge(t.filled(done.length, want.length), lines, buttons);

    // Friendly Captcha (degewo) starts its in-browser check when the form
    // gets focus; start it now so it is ready when the user wants to send.
    const frc = document.querySelector('.frc-captcha');
    if (frc && frc.closest('form')) frc.closest('form').dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

    const first = document.querySelector('[style*="outline: 2px solid rgb(224, 138, 0)"]');
    (first || cap || (done[0] && this.locate(done[0])[0]) || document.body).scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // badge shows the helper's box at the top of the page (the captcha and
  // the send button are at the bottom of the forms).
  badge(title, lines, buttons = []) {
    if (!this.host) {
      this.host = document.createElement('div');
      this.host.setAttribute('data-rentbot-badge', '');
      this.root = this.host.attachShadow({ mode: 'open' });
      document.body.appendChild(this.host);
    }
    this.host.style.cssText = 'position:fixed;left:8px;right:8px;top:8px;z-index:2147483647;';
    this.last = [title, lines, buttons];
    // A newer script is out: say so in every box, with a button that opens
    // the install link in a new tab (this one keeps the filled form).
    const up = this.update;
    // On Android it first says how to get out of Telegram's browser (a
    // Firefox custom tab): there the manager can't show its window and the
    // new tab stays blank.
    if (up && up.v && /^https:\/\//.test(up.url)) {
      const android = /Android/i.test(navigator.userAgent);
      lines = [...lines, android ? this.t.updateAndroid(up.v) : this.t.update(up.v)];
      buttons = [...buttons, [this.t.updateBtn, () => window.open(up.url, '_blank')]];
    }
    const box = document.createElement('div');
    box.className = 'b';
    const h = document.createElement('div');
    h.className = 'h';
    h.textContent = title;
    box.appendChild(h);
    for (const l of lines) {
      const d = document.createElement('div');
      d.textContent = l;
      box.appendChild(d);
    }
    const row = document.createElement('div');
    row.className = 'r';
    for (const [label, fn] of [...buttons, [this.t.close, () => this.host.remove()]]) {
      const b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('click', fn);
      row.appendChild(b);
    }
    box.appendChild(row);
    this.root.innerHTML = `<style>
      .b{max-width:560px;margin:0 auto;padding:12px 14px;border-radius:12px;background:#1f2a24;color:#f3f6f4;
         font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);
         max-height:35vh;overflow:auto}
      .h{font-weight:600;font-size:15px;margin-bottom:4px}
      .r{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:10px}
      button{font:inherit;padding:8px 14px;border-radius:8px;border:0;background:#2e9d5b;color:#fff;min-height:40px}
      button:last-child{background:#44524a}
    </style>`;
    this.root.appendChild(box);
  }

  // minimize shrinks the box to a chip in the top right corner; a tap
  // opens it again.
  minimize() {
    if (!this.host || !this.last) return;
    this.host.style.cssText = 'position:fixed;right:8px;top:8px;z-index:2147483647;';
    this.root.innerHTML = `<style>
      button{font:600 14px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:10px 14px;border-radius:999px;
             border:0;background:#1f2a24;color:#f3f6f4;box-shadow:0 4px 14px rgba(0,0,0,.35);min-height:40px}
    </style>`;
    const b = document.createElement('button');
    b.textContent = this.t.chip;
    b.addEventListener('click', () => this.badge(...this.last));
    this.root.appendChild(b);
  }
}

// OPENERS: [the button that shows a form, the form it shows].
const OPENERS = [
  ['.open-contact-overlay', '.overlay-contact-form form'], // Vonovia, Deutsche Wohnen
  ['#callContactFlatForm', '#contactFlatForm'], // Grand City Property
  ['button.button--primary[data-red-contact-form]', '#gform_7'], // Covivio
];

// standIn is what shows a hidden select instead (null if nothing does).
function standIn(el) {
  return slimOf(el) || dynamicOf(el);
}

// dynamicOf is Covivio's dropdown over a hidden select (Gravity Forms),
// or null.
function dynamicOf(el) {
  if (!el || el.tagName !== 'SELECT' || !el.id) return null;
  const b = document.getElementById(el.id + 'DynamicSelect');
  return (b && b.closest('.dynamic-select')) || null;
}

// slimOf is the SlimSelect box that shows a hidden select (Vonovia's
// income questions); it follows the select's value. Deutsche Wohnen sets
// SlimSelect up twice, leaving a hidden box next to the shown one (and
// data-id naming the hidden one): the shown box beside the select counts.
// null if none.
function slimOf(el) {
  if (!el || el.tagName !== 'SELECT' || !el.parentElement) return null;
  const boxes = [...el.parentElement.querySelectorAll(':scope > .ss-main')];
  return boxes.find(shown) || boxes[0] || null;
}

// labelOf is what shows a radio button or checkbox: its label (around it
// or linked with for=), else the control itself.
function labelOf(el) {
  return el.closest('label') || (el.labels && el.labels[0]) || el;
}

// openDetails unfolds the collapsed sections (<details>) around el, e.g.
// degewo's form under "Anfrage senden".
function openDetails(el) {
  for (let d = el && el.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) {
    if (!d.open) d.open = true;
  }
}

function clip(s) {
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > 90 ? s.slice(0, 89) + '…' : s;
}

main();
