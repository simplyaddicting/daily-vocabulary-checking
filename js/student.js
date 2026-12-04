(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const DRAFT_KEY = 'vocab_draft_v1';
  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ====== TRẠNG THÁI ======
  let cfg = null;            // { topic_name, duration_minutes, updated_at }
  let items = [];            // câu hỏi từ server (không có đáp án)
  let itemsById = {};
  let dailyData = null;      // cache đề hôm nay { config, items }
  let practiceList = [];     // danh sách bài cũ được giáo viên mở ôn tập
  let practiceCache = {};    // cache câu hỏi theo tên bài cũ
  let currentMode = 'daily'; // 'daily' | 'practice'
  let currentPreset = '';    // tên bài cũ đang chọn (khi currentMode === 'practice')
  let practiceReqId = 0;
  let order = [];            // thứ tự id đang hiển thị (đã xáo trộn)
  let studentName = '';
  let totalSeconds = 0;
  let endTime = 0;
  let timerId = null;
  let quizActive = false;    // true trong lúc đang làm bài
  let allLang = 'en';
  let tabSwitches = 0;
  let saveTimer = null;
  let leaving = false;       // đang F5/đóng trang, không tính là chuyển tab
  let lastPayload = null;

  // ====== TIỆN ÍCH ======
  function showScreen(id) {
    document.querySelectorAll('.screen').forEach(function (s) {
      s.classList.toggle('hidden', s.id !== id);
    });
    window.scrollTo(0, 0);
  }

  function fmt(sec) {
    sec = Math.max(0, Math.round(sec));
    return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
  }

  function h(tag, attrs, children) {
    const el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') el.textContent = attrs[k];
      else el.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) {
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return el;
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // ====== LƯU NHÁP (localStorage) ======
  function collectAnswers() {
    const out = [];
    $('quiz-body').querySelectorAll('tr[data-id]').forEach(function (tr) {
      const get = function (f) { return tr.querySelector('[data-field="' + f + '"]').value; };
      out.push({ id: Number(tr.dataset.id), word: get('word'), syn: get('syn'), ant: get('ant') });
    });
    return out;
  }

  function getDraftVersion() {
    if (currentMode === 'practice') return 'practice:' + currentPreset;
    return 'daily:' + String(cfg ? cfg.updated_at : '');
  }

  function saveDraft() {
    if (!quizActive) return;
    clearTimeout(saveTimer);
    const answers = {};
    collectAnswers().forEach(function (a) {
      answers[a.id] = { word: a.word, syn: a.syn, ant: a.ant };
    });
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        v: getDraftVersion(),
        mode: currentMode,
        preset: currentPreset,
        topic: cfg.topic_name,
        name: studentName,
        endTime: endTime,
        order: order,
        answers: answers,
        tabSwitches: tabSwitches
      }));
    } catch (e) {}
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraft, 300);
  }

  function clearDraft() {
    clearTimeout(saveTimer);
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}
  }

  // Đọc bản nháp, chỉ nhận nếu đúng bài đang chọn (không xóa nháp của bài khác)
  function readDraft() {
    if (!cfg || !items.length) return null;
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (!d) return null;
      const version = getDraftVersion();
      const sameVersion = d.v === version || (currentMode === 'daily' && d.v === String(cfg.updated_at));
      if (!sameVersion) return null;
      const valid =
        Array.isArray(d.order) && d.order.length === items.length &&
        d.order.every(function (id) { return itemsById[id]; }) &&
        typeof d.endTime === 'number';
      if (!valid) { clearDraft(); return null; }
      return d;
    } catch (e) { return null; }
  }

  function renderResumeBox(d) {
    const box = $('resume-box');
    if (!d) { box.classList.add('hidden'); return; }
    const remaining = Math.ceil((d.endTime - Date.now()) / 1000);
    let filled = 0;
    Object.keys(d.answers || {}).forEach(function (id) {
      const a = d.answers[id] || {};
      ['word', 'syn', 'ant'].forEach(function (f) {
        if (String(a[f] || '').trim()) filled++;
      });
    });
    $('resume-info').textContent = d.name + ' · đã điền ' + filled + ' ô · ' +
      (remaining > 0 ? 'còn ' + fmt(remaining) : 'đã hết giờ, bài sẽ được nộp ngay');
    $('btn-resume').textContent = remaining > 0 ? 'Tiếp tục làm bài' : 'Nộp bài đã làm';
    box.classList.remove('hidden');
  }

  // ====== KHỞI TẠO & CHỌN BÀI ======
  function applyQuizData(config, list) {
    cfg = config;
    items = list || [];
    itemsById = {};
    items.forEach(function (it) { itemsById[it.id] = it; });

    const prefix = currentMode === 'practice' ? 'Ôn tập · Chủ đề: ' : 'Chủ đề: ';
    $('topic-info').textContent =
      prefix + (cfg.topic_name || 'Từ vựng hôm nay') + ' · ' + items.length +
      ' từ · Thời gian: ' + (cfg.duration_minutes || 15) + ' phút';
    $('btn-start').disabled = !items.length;
    $('practice-error').classList.add('hidden');
    renderResumeBox(readDraft());
  }

  async function loadPracticeQuiz(name) {
    // Invalidate earlier requests even when this selection is blank or cached.
    // Otherwise a slower previous request can overwrite the newly selected quiz.
    const reqId = ++practiceReqId;
    currentPreset = name;
    $('practice-error').classList.add('hidden');
    $('login-msg').classList.add('hidden');

    if (!name) {
      cfg = null;
      items = [];
      itemsById = {};
      $('topic-info').textContent = 'Hãy chọn một bài cũ để ôn tập.';
      $('btn-start').disabled = true;
      renderResumeBox(null);
      return;
    }

    if (practiceCache[name]) {
      applyQuizData(practiceCache[name].config, practiceCache[name].items);
      return;
    }

    $('btn-start').disabled = true;
    $('topic-info').textContent = 'Đang tải đề ôn tập "' + name + '"...';
    renderResumeBox(null);

    try {
      const data = await apiGetQuiz(name);
      if (reqId !== practiceReqId || currentMode !== 'practice') return;
      practiceCache[name] = { config: data.config, items: data.items };
      applyQuizData(data.config, data.items);
    } catch (err) {
      if (reqId !== practiceReqId || currentMode !== 'practice') return;
      cfg = null;
      items = [];
      itemsById = {};
      $('topic-info').textContent = '';
      $('practice-error').textContent = 'Không tải được đề "' + name + '": ' + (err.message || err);
      $('practice-error').classList.remove('hidden');
      $('btn-start').disabled = true;
    }
  }

  function setMode(mode) {
    currentMode = mode === 'practice' && practiceList.length ? 'practice' : 'daily';
    const isPractice = currentMode === 'practice';

    $('mode-daily').classList.toggle('active', !isPractice);
    $('mode-daily').setAttribute('aria-selected', String(!isPractice));
    $('mode-practice').classList.toggle('active', isPractice);
    $('mode-practice').setAttribute('aria-selected', String(isPractice));
    $('practice-select-wrap').classList.toggle('hidden', !isPractice);
    $('login-msg').classList.add('hidden');
    $('practice-error').classList.add('hidden');

    if (!isPractice) {
      currentPreset = '';
      practiceReqId++;
      if (dailyData) applyQuizData(dailyData.config, dailyData.items);
    } else {
      loadPracticeQuiz($('practice-select').value);
    }
  }

  function renderPracticePicker() {
    const picker = $('mode-picker');
    const sel = $('practice-select');
    if (!practiceList.length) {
      picker.classList.add('hidden');
      return;
    }
    sel.innerHTML = '';
    practiceList.forEach(function (p) {
      const label = p.duration_minutes ? p.name + ' (' + p.duration_minutes + ' phút)' : p.name;
      sel.appendChild(h('option', { value: p.name, text: label }));
    });
    picker.classList.remove('hidden');
  }

  async function init() {
    showScreen('screen-loading');
    $('loading-text').classList.remove('hidden');
    $('loading-error').classList.add('hidden');
    $('btn-retry').classList.add('hidden');

    try {
      const data = await apiGetQuiz();
      dailyData = { config: data.config, items: data.items };
      practiceCache = {};
      practiceList = (data.practiceList || []).filter(function (p) {
        return p && p.name && p.name !== data.config.topic_name;
      });

      renderPracticePicker();
      setMode('daily');

      try { $('student-name').value = localStorage.getItem('vocab_student_name') || ''; } catch (e) {}
      showScreen('screen-login');
    } catch (err) {
      $('loading-text').classList.add('hidden');
      $('loading-error').textContent = err.message || String(err);
      $('loading-error').classList.remove('hidden');
      $('btn-retry').classList.remove('hidden');
    }
  }

  // ====== BẮT ĐẦU / TIẾP TỤC LÀM BÀI ======
  function startQuiz() {
    if (!cfg || !items.length) return;
    const name = $('student-name').value.trim();
    if (!name) {
      $('login-msg').textContent = 'Vui lòng nhập họ và tên.';
      $('login-msg').classList.remove('hidden');
      return;
    }
    studentName = name;
    try { localStorage.setItem('vocab_student_name', name); } catch (e) {}

    const ids = items.map(function (it) { return it.id; });
    order = APP_CONFIG.SHUFFLE_QUESTIONS ? shuffle(ids) : ids;
    totalSeconds = (Number(cfg.duration_minutes) || 15) * 60;
    endTime = Date.now() + totalSeconds * 1000;
    tabSwitches = 0;
    beginQuiz(null);
  }

  function resumeQuiz() {
    const d = readDraft();
    if (!d) { renderResumeBox(null); return; }
    studentName = d.name;
    order = d.order;
    endTime = d.endTime;
    tabSwitches = d.tabSwitches || 0;
    totalSeconds = (Number(cfg.duration_minutes) || 15) * 60;
    beginQuiz(d);
  }

  function beginQuiz(draft) {
    $('quiz-topic').textContent = cfg.topic_name || 'Từ vựng hôm nay';
    $('quiz-mode-badge').classList.toggle('hidden', currentMode !== 'practice');
    $('quiz-student').textContent = ' · ' + studentName;
    $('quiz-count').textContent = order.length + ' từ';

    buildQuizTable();
    if (draft) fillAnswers(draft.answers || {});

    showScreen('screen-quiz');
    $('topbar-right').classList.remove('hidden');
    updateTabBadge();

    quizActive = true;
    saveDraft();
    timerId = setInterval(tick, 250);
    tick();
    window.addEventListener('beforeunload', warnLeave);

    if (!draft) {
      const first = document.querySelector('#quiz-body input');
      if (first) first.focus();
    }
  }

  function warnLeave(e) {
    leaving = true;
    setTimeout(function () { leaving = false; }, 1000);
    e.preventDefault();
    e.returnValue = '';
  }

  // ====== DỰNG BẢNG LÀM BÀI ======
  function makeInput(field, placeholder, disabled) {
    const inp = h('input', {
      type: 'text',
      class: 'ans-input' + (disabled ? ' na' : ''),
      'data-field': field,
      placeholder: placeholder,
      autocomplete: 'off',
      autocapitalize: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
      enterkeyhint: 'next'
    });
    if (disabled) inp.disabled = true;
    return inp;
  }

  function isPronunciationEnabled() {
    return !!cfg && (cfg.pronunciation_enabled === true ||
      String(cfg.pronunciation_enabled).toLowerCase() === 'true');
  }

  function setMeaning(tr, animate) {
    const it = itemsById[tr.dataset.id];
    const lang = tr.dataset.lang;
    const text = (lang === 'en' ? it.definition : (it.meaning || 'Chưa có nghĩa tiếng Việt')) || '—';
    const el = tr.querySelector('.lang-text');
    const tog = tr.querySelector('.lang-toggle');
    if (tog) tog.dataset.lang = lang;            // làm viên thuốc trượt sang EN hoặc VI

    clearTimeout(el._t);
    if (!animate || reduceMotion) {
      el.textContent = text;
      el.classList.remove('fade-out');
      return;
    }
    el.classList.add('fade-out');                // mờ đi trong 100ms
    el._t = setTimeout(function () {
      el.textContent = text;
      el.classList.remove('fade-out');           // rồi hiện lại trong 150ms
    }, 100);
  }

  function buildQuizTable() {
    const body = $('quiz-body');
    body.innerHTML = '';

    order.forEach(function (id, i) {
      const it = itemsById[id];
      const tr = h('tr', { 'data-id': String(id), 'data-lang': 'en' });

      tr.appendChild(h('td', { class: 'col-idx', text: String(i + 1) }));

      const tdWord = h('td', { 'data-label': 'Từ vựng' });
      if (APP_CONFIG.SHOW_HINT) {
        tdWord.appendChild(h('div', { class: 'hint', text: it.hint }));
      }
      const wordInput = makeInput('word', 'Gõ từ vựng...', false);
      if (isPronunciationEnabled() && 'speechSynthesis' in window) {
        const speaker = h('button', {
          type: 'button',
          class: 'speak-btn',
          'aria-label': 'Nghe phát âm từ gợi ý',
          title: 'Nghe phát âm từ gợi ý'
        }, ['🔊']);
        speaker.addEventListener('click', function () { requestPronunciation(id, speaker); });
        tdWord.appendChild(speaker);
      }
      tdWord.appendChild(wordInput);
      tr.appendChild(tdWord);

      // tabindex=-1: phím Tab bỏ qua nút này, đi thẳng từ ô từ vựng sang ô Synonym
      const toggle = h('button', {
        type: 'button',
        class: 'lang-toggle',
        'data-lang': 'en',
        tabindex: '-1',
        'aria-label': 'Chuyển định nghĩa giữa tiếng Anh và tiếng Việt'
      }, [
        h('span', { class: 'lt-opt', text: 'EN' }),
        h('span', { class: 'lt-opt', text: 'VI' }),
        h('span', { class: 'lt-pill' })
      ]);
      toggle.addEventListener('click', function () {
        tr.dataset.lang = tr.dataset.lang === 'en' ? 'vi' : 'en';
        setMeaning(tr, true);
      });
      tr.appendChild(h('td', { 'data-label': 'Nghĩa' }, [
        h('div', { class: 'lang-cell' }, [
          h('span', { class: 'lang-text' }),
          toggle
        ])
      ]));

      const tdSA = h('td', { 'data-label': 'Synonym / Antonym' });
      tdSA.appendChild(makeInput('syn', it.hasSyn ? 'Synonym...' : 'Synonym: không yêu cầu', !it.hasSyn));
      tdSA.appendChild(h('div', { style: 'height:6px' }));
      tdSA.appendChild(makeInput('ant', it.hasAnt ? 'Antonym...' : 'Antonym: không yêu cầu', !it.hasAnt));
      tr.appendChild(tdSA);

      body.appendChild(tr);
      setMeaning(tr);
    });
  }

  function fillAnswers(answers) {
    $('quiz-body').querySelectorAll('tr[data-id]').forEach(function (tr) {
      const a = answers[tr.dataset.id] || {};
      ['word', 'syn', 'ant'].forEach(function (f) {
        const inp = tr.querySelector('[data-field="' + f + '"]');
        if (inp && !inp.disabled && a[f]) inp.value = a[f];
      });
    });
  }

  function toggleAllLang() {
    allLang = allLang === 'en' ? 'vi' : 'en';
    $('quiz-body').querySelectorAll('tr[data-id]').forEach(function (tr) {
      tr.dataset.lang = allLang;
      setMeaning(tr, true);
    });
  }

  // ====== ĐIỀU HƯỚNG BẰNG BÀN PHÍM ======
  function focusRelative(input, dir) {
    const list = Array.from($('quiz-body').querySelectorAll('input:not(:disabled)'));
    const next = list[list.indexOf(input) + dir];
    if (next) { next.focus(); next.select(); return; }
    if (dir > 0) $('btn-submit-bottom').focus();   // hết ô cuối thì dừng ở nút Nộp bài
  }

  function focusSameColumn(input, dir) {
    const field = input.dataset.field;
    let tr = input.closest('tr');
    while ((tr = dir > 0 ? tr.nextElementSibling : tr.previousElementSibling)) {
      const target = tr.querySelector('[data-field="' + field + '"]');
      if (target && !target.disabled) { target.focus(); target.select(); return; }
    }
  }

  function onQuizKey(e) {
    const t = e.target;
    if (!t.classList || !t.classList.contains('ans-input') || e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      focusRelative(t, e.shiftKey ? -1 : 1);       // Enter: ô kế tiếp, Shift+Enter: ô trước
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusSameColumn(t, 1);                       // ↓: cùng cột, dòng dưới
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusSameColumn(t, -1);                      // ↑: cùng cột, dòng trên
    }
  }

  // ====== CẢNH BÁO CHUYỂN TAB ======
  function updateTabBadge() {
    const el = $('tab-warn');
    if (!el) return;
    if (tabSwitches > 0) {
      el.textContent = '⚠ Rời tab: ' + tabSwitches + ' lần';
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) return;
    if (quizActive && !leaving) {
      tabSwitches++;
      updateTabBadge();
    }
    saveDraft();
  });
  window.addEventListener('pagehide', saveDraft);

  // ====== ĐỒNG HỒ ĐẾM NGƯỢC ======
  function tick() {
    if (!quizActive) return;
    const remaining = Math.ceil((endTime - Date.now()) / 1000);
    const t = $('timer');
    t.textContent = fmt(remaining);
    t.classList.toggle('danger', remaining <= Math.min(60, totalSeconds / 2));
    if (remaining <= 0) submitQuiz(true);
  }

  // ====== NỘP BÀI (server chấm điểm) ======
  function submitQuiz(auto) {
    if (!quizActive) return;
    if (!auto && !window.confirm('Bạn chắc chắn muốn nộp bài?')) return;

    saveDraft();            // lưu lần cuối, giữ lại cho tới khi server nhận thành công
    quizActive = false;
    clearInterval(timerId);
    window.removeEventListener('beforeunload', warnLeave);

    const remaining = Math.max(0, Math.ceil((endTime - Date.now()) / 1000));
    const seconds = Math.min(totalSeconds, Math.max(0, totalSeconds - remaining));

    document.querySelectorAll('#quiz-body input').forEach(function (i) { i.disabled = true; });

    lastPayload = {
      action: 'submit',
      name: studentName,
      updated_at: cfg.updated_at,
      mode: currentMode,
      preset: currentMode === 'practice' ? currentPreset : '',
      answers: collectAnswers(),
      seconds: seconds,
      tabSwitches: tabSwitches
    };

    sendSubmit();
  }

    function setSubmitting(on) {
    ['btn-submit', 'btn-submit-bottom'].forEach(function (id) {
      const b = $(id);
      b.classList.toggle('is-loading', on);   // hiện vòng xoay
      b.disabled = on;                         // chặn bấm nhiều lần
    });
  }

  async function sendSubmit() {
    const errBox = $('submit-error');
    errBox.classList.add('hidden');
    setSubmitting(true);

    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await apiPost(lastPayload);
        clearDraft();
        setSubmitting(false);

        const box = $('res-send-status');
        box.className = 'msg msg-ok';
        box.textContent = currentMode === 'practice'
          ? 'Đã nộp bài ôn tập và gửi kết quả cho giáo viên (gắn nhãn Ôn tập).'
          : 'Đã nộp bài và gửi kết quả cho giáo viên.';
        $('topbar-right').classList.add('hidden');
        showScreen('screen-result');
        renderResult(res, lastPayload.seconds);
        return;
      } catch (err) {
        lastErr = err;
        if (attempt < 3) await sleep(1500 * attempt);
      }
    }

    setSubmitting(false);
    errBox.className = 'msg msg-error';
    errBox.textContent = 'Chưa nộp được: ' + (lastErr && lastErr.message ? lastErr.message : 'lỗi mạng') +
      '. Bài làm của bạn vẫn được lưu trên máy. ';
    const retry = h('button', { type: 'button', class: 'btn btn-secondary', text: 'Nộp lại' });
    retry.addEventListener('click', sendSubmit);
    errBox.appendChild(retry);
  }

  // ====== HIỂN THỊ KẾT QUẢ ======
  function resultCell(label, part) {
    const td = h('td', { 'data-label': label });
    if (!part.req) {
      td.className = 'cell-skip';
      td.textContent = '—';
      return td;
    }
    if (part.ok) {
      td.className = 'cell-ok';
      td.appendChild(h('span', { class: 'mine', text: String(part.mine).trim() }));
    } else {
      td.className = 'cell-bad';
      td.appendChild(h('span', { class: 'mine', text: String(part.mine).trim() || '(bỏ trống)' }));
      td.appendChild(h('span', { class: 'correct-answer', text: 'Đáp án: ' + part.correct }));
    }
    return td;
  }

  function preferredEnglishVoice() {
    const voices = window.speechSynthesis.getVoices().filter(function (voice) {
      return /^en([_-]|$)/i.test(voice.lang || '');
    });
    if (!voices.length) return null;

    function score(voice) {
      const name = String(voice.name || '');
      const lang = String(voice.lang || '').toLowerCase().replace('_', '-');
      let value = 0;
      if (lang === 'en-us') value += 30;
      else if (lang === 'en-gb') value += 20;
      else value += 10;
      if (/natural|neural|premium|enhanced|online/i.test(name)) value += 100;
      if (/google|microsoft/i.test(name)) value += 25;
      if (voice.localService === false) value += 15;
      if (/compact/i.test(name)) value -= 30;
      return value;
    }

    return voices.sort(function (a, b) { return score(b) - score(a); })[0];
  }

  function speakWord(word, button) {
    if (!('speechSynthesis' in window) || !word) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(String(word));
    const voice = preferredEnglishVoice();
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang || 'en-US';
    } else {
      utterance.lang = 'en-US';
    }
    utterance.rate = 0.84;
    utterance.pitch = 1;
    utterance.volume = 1;
    button.disabled = true;
    utterance.onend = utterance.onerror = function () { button.disabled = false; };
    window.speechSynthesis.speak(utterance);
  }

  async function requestPronunciation(id, button) {
    button.disabled = true;
    try {
      const result = await apiGetPronunciation(id, currentMode, currentPreset, cfg && cfg.updated_at);
      speakWord(result.word, button);
    } catch (err) {
      button.disabled = false;
      $('submit-error').textContent = 'Không phát âm được: ' + (err.message || err);
      $('submit-error').className = 'msg msg-error';
    }
  }

  // Số chạy tăng dần từ "from" tới "to" trong "ms" mili giây
  function countUp(el, from, to, ms, format) {
    if (reduceMotion || to === from) { el.textContent = format(to); return; }
    const start = performance.now();
    function step(now) {
      const p = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = format(Math.round(from + (to - from) * eased));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  // Bắn pháo giấy một lần khi đạt từ 90% trở lên (thư viện canvas-confetti)
  function fireConfetti() {
    if (reduceMotion || typeof confetti !== 'function') return;
    setTimeout(function () {
      confetti({ particleCount: 90, spread: 70, origin: { y: 0.3 } });
    }, 700);   // chờ số điểm chạy xong rồi mới bắn
  }

  function renderResult(res, seconds) {
    const pct = res.total ? Math.round(res.score / res.total * 100) : 0;
    $('res-name').textContent = studentName;
    $('res-mode-badge').classList.toggle('hidden', currentMode !== 'practice');
    $('res-topic').textContent = 'Chủ đề: ' + (cfg && cfg.topic_name ? cfg.topic_name : '');
    countUp($('res-score'), 0, res.score, 700, function (n) { return n + '/' + res.total; });
    countUp($('res-percent'), 0, pct, 700, function (n) { return n + '%'; });
    $('res-time').textContent = fmt(seconds);
    if (pct >= 90) fireConfetti();

    const byId = {};
    (res.details || []).forEach(function (d) { byId[d.id] = d; });

    const body = $('result-body');
    body.innerHTML = '';
    order.forEach(function (id, i) {
      const g = byId[id];
      const it = itemsById[id];
      if (!g) return;
      const tr = h('tr');
      tr.appendChild(h('td', { class: 'col-idx', text: String(i + 1) }));
      const wordCell = resultCell('Từ vựng', g.word);
      const pronunciationEnabled = isPronunciationEnabled();
      const wordToSpeak = g.word.correct || g.word.mine;
      if (pronunciationEnabled && wordToSpeak && 'speechSynthesis' in window) {
        const speaker = h('button', {
          type: 'button',
          class: 'speak-btn',
          'aria-label': 'Nghe phát âm từ ' + String(wordToSpeak).trim(),
          title: 'Nghe phát âm tiếng Anh'
        }, ['🔊']);
        speaker.addEventListener('click', function () { speakWord(wordToSpeak, speaker); });
        wordCell.appendChild(speaker);
      }
      tr.appendChild(wordCell);
      tr.appendChild(h('td', { 'data-label': 'Nghĩa' }, [
        h('div', { text: it.definition }),
        h('div', { class: 'muted', text: it.meaning })
      ]));
      tr.appendChild(resultCell('Synonym', g.syn));
      tr.appendChild(resultCell('Antonym', g.ant));
      body.appendChild(tr);
    });
  }

  // ====== GẮN SỰ KIỆN ======
  $('btn-retry').addEventListener('click', init);
  $('mode-daily').addEventListener('click', function () { setMode('daily'); });
  $('mode-practice').addEventListener('click', function () { setMode('practice'); });
  $('practice-select').addEventListener('change', function () {
    if (currentMode === 'practice') loadPracticeQuiz(this.value);
  });
  $('btn-back-home').addEventListener('click', function () {
    renderResumeBox(readDraft());
    showScreen('screen-login');
  });
  $('btn-start').addEventListener('click', startQuiz);
  $('student-name').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') startQuiz();
  });
  $('btn-resume').addEventListener('click', resumeQuiz);
  $('btn-discard').addEventListener('click', function () {
    clearDraft();
    renderResumeBox(null);
  });
  $('btn-lang-all').addEventListener('click', toggleAllLang);
  $('btn-submit').addEventListener('click', function () { submitQuiz(false); });
  $('btn-submit-bottom').addEventListener('click', function () { submitQuiz(false); });
  $('quiz-body').addEventListener('keydown', onQuizKey);
  $('quiz-body').addEventListener('input', scheduleSave);

  init();
})();
