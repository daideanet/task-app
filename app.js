'use strict';

// 画面。計算は logic.js、保存は store.js

const $ = (selector) => document.querySelector(selector);

const store = createStore({ fetch: window.fetch.bind(window) });
let tasks = [];
let changes = 0; // 画面で変更した回数
let ready = false;
let loggedOut = false;
let shownDay = '';
let tab = 'today';
let range = 7;
let tableOpen = false;
let editing = null; // { id, title, due, important }
let newDue = null; // null はタブごとの初期値
let removed = null;
let toastTimer;
let stopDrag = null;

const defaultDue = () => (tab === 'future' ? addDays(localDate(), 1) : '');
const chosenDue = () => newDue ?? defaultDue();
const dueText = (due) => `期限 ${due ? dayLabel(due, localDate()) : 'なし'}`;

function notify(text) {
  $('#notice').textContent = text;
  $('#notice').hidden = !text;
}

async function settle(saving) {
  const result = await saving;
  if (result === 'saved') notify('');
  if (result === 'error') notify(store.messages.save);
  if (result === 'auth') showLogin();
  if (result === 'merged') await refresh(true);
  if (result === 'conflict') {
    await refresh(true);
    notify('別の画面で変更されていたため、読み込み直しました。直前の操作は反映されていません。');
  }
}

function commit(next) {
  tasks = next;
  changes += 1;
  settle(store.save(tasks));
}

// ファイルの内容を読み直す。force でなければ、未保存の変更があるときは読まない
async function refresh(force = false) {
  if (!force && store.unsaved) return settle(store.flush());
  const before = changes;
  const { raw, version, offline, error } = await store.read().catch((e) => ({ error: e }));
  if (error) return error.auth ? showLogin() : notify(store.messages.load);
  if (offline) notify(store.messages.save);
  else if ($('#notice').textContent === store.messages.save) notify('');
  // 読んでいる間に操作があった、または中身が同じなら何もしない
  if (before !== changes || (!force && version === store.version)) return;
  store.adopt(version);
  tasks = raw === null ? [] : parseTasks(raw);
  if (editing && !tasks.some((t) => t.id === editing.id)) editing = null;
  render();
}

// 初回の読み込み。ファイルがまだなければ、ブラウザに保存していたタスクを引き継ぐ
async function load() {
  if (store.auth && !store.auth.signedIn()) return showLogin();
  let result;
  try {
    result = await store.read();
  } catch (error) {
    if (error.auth) showLogin();
    else notify(store.messages.load);
    return;
  }
  notify(result.offline ? store.messages.save : '');
  store.adopt(result.version);
  ready = true;
  $('#add-form fieldset').disabled = false;
  if (result.raw !== null) {
    tasks = parseTasks(result.raw);
  } else {
    let old = null;
    try {
      old = window.localStorage.getItem(OLD_STORAGE_KEY);
    } catch {
      // localStorage が使えないブラウザには、引き継ぐものがない
    }
    if (old !== null) commit(parseTasks(old));
  }
  render();
}

// ---- ログイン（クラウド版だけ） ----

function showLogin() {
  loggedOut = true;
  tab = 'today';
  ready = false;
  tasks = [];
  editing = null;
  hideToast();
  $('#calendar').close();
  notify('');
  render();
}

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const submit = e.target.querySelector('button');
  submit.disabled = true;
  try {
    await store.auth.signIn($('#email').value.trim(), $('#password').value);
    e.target.reset();
    loggedOut = false;
    await load();
    render();
  } catch (error) {
    notify(error.auth ? 'メールアドレスかパスワードが違います。' : '接続できませんでした。通信状態を確認してください。');
  }
  submit.disabled = false;
});

async function logout() {
  saveEdit();
  await store.flush();
  store.auth.signOut();
  showLogin();
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

function button(label, className, key, onClick, props = {}) {
  const node = el('button', { type: 'button', class: className, 'data-key': key, ...props }, label);
  node.addEventListener('click', onClick);
  return node;
}

function focusKey(key) {
  const node = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
  (node ?? $(`[data-tab="${tab}"]`)).focus();
}

function showToast(text, task = null) {
  removed = task;
  $('#toast-text').textContent = text;
  $('#undo').hidden = !task;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 5000);
}

function hideToast() {
  $('#toast').hidden = true;
  removed = null;
}

// ---- 編集 ----

function saveEdit() {
  if (!editing) return;
  commit(updateTask(tasks, editing.id, editing));
  editing = null;
}

function openEdit(id) {
  saveEdit();
  const task = tasks.find((t) => t.id === id);
  editing = { id, title: task.title, due: task.due, important: task.important };
  render(`${id}:name`);
}

function closeEdit(save) {
  const { id } = editing;
  if (save) saveEdit();
  else editing = null;
  render(`${id}:title`);
}

function deleteEditing() {
  const task = tasks.find((t) => t.id === editing.id);
  commit(removeTask(tasks, task.id));
  editing = null;
  showToast('削除しました', task);
  render('undo');
}

// ---- カレンダー ----

const calendar = { month: null, selected: '', onPick: null };

function openCalendar(selected, onPick) {
  Object.assign(calendar, { selected, onPick });
  const focus = selected || localDate();
  drawCalendar(focus);
  $('#calendar').showModal();
  $(`[data-day="${focus}"]`).focus();
}

function drawCalendar(day) {
  const [year, month] = day.split('-').map(Number);
  calendar.month = new Date(year, month - 1, 1);
  $('#month-label').textContent = `${year}年${month}月`;
  $('#days').replaceChildren(...monthGrid(year, month - 1).map((week) =>
    el('div', { class: 'week' }, ...week.map((date) => {
      if (!date) return el('span');
      const node = button(String(Number(date.slice(8))), date === localDate() ? 'day today' : 'day', date,
        () => pick(date), {
          'data-day': date,
          'aria-label': dayLabel(date, localDate()),
          'aria-pressed': date === calendar.selected,
        });
      return node;
    }))));
}

function pick(date) {
  $('#calendar').close();
  calendar.onPick(date);
}

function shiftMonth(step) {
  const next = new Date(calendar.month.getFullYear(), calendar.month.getMonth() + step, 1);
  drawCalendar(localDate(next));
}

$('#prev-month').addEventListener('click', () => shiftMonth(-1));
$('#next-month').addEventListener('click', () => shiftMonth(1));
$('#no-due').addEventListener('click', () => pick(''));
$('#close-calendar').addEventListener('click', () => $('#calendar').close());
$('#calendar').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close(); // 背景を押した
});
$('#days').addEventListener('keydown', (e) => {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
  const day = e.target.dataset.day;
  if (!step || !day) return;
  e.preventDefault();
  const next = addDays(day, step);
  if (next.slice(0, 7) !== day.slice(0, 7)) drawCalendar(next);
  $(`[data-day="${next}"]`).focus();
});

// ---- 並べ替え ----

const idsIn = (list) => [...list.children].map((node) => node.dataset.id);

function applyOrder(ids, focus) {
  commit(reorder(tasks, ids));
  render(focus);
}

function startDrag(event, row) {
  if (event.button !== 0 || stopDrag) return;
  event.preventDefault();
  const list = row.parentElement;
  const middle = (node) => {
    const box = node.getBoundingClientRect();
    return box.top + box.height / 2;
  };
  // つかんでいる行は動かさず、周りの行を入れ替える
  const move = (e) => {
    if (e.pointerId !== event.pointerId) return;
    while (row.previousElementSibling && e.clientY < middle(row.previousElementSibling)) {
      list.insertBefore(row.previousElementSibling, row.nextSibling);
    }
    while (row.nextElementSibling && e.clientY > middle(row.nextElementSibling)) {
      list.insertBefore(row.nextElementSibling, row);
    }
    if (e.clientY < 60) window.scrollBy(0, -12);
    else if (e.clientY > window.innerHeight - 120) window.scrollBy(0, 12);
  };
  const end = (e) => {
    if (e.pointerId !== event.pointerId) return;
    const ids = idsIn(list);
    stopDrag();
    if (e.type === 'pointerup') applyOrder(ids, `${row.dataset.id}:handle`);
    else render();
  };
  stopDrag = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    row.classList.remove('dragging');
    stopDrag = null;
  };
  row.classList.add('dragging');
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

function moveByKey(event, row) {
  const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const ids = idsIn(row.parentElement);
  const from = ids.indexOf(row.dataset.id);
  const to = from + step;
  if (to < 0 || to >= ids.length) return;
  [ids[from], ids[to]] = [ids[to], ids[from]];
  applyOrder(ids, `${row.dataset.id}:handle`);
}

// ---- 一覧 ----

function viewRow(task, { sortable = false, note = '', urgent = false }) {
  const check = button('', 'check', `${task.id}:check`, () => {
    commit(toggleDone(tasks, task.id));
    render(`${task.id}:check`);
  }, { role: 'checkbox', 'aria-checked': task.done, 'aria-label': `${task.title} を完了にする` });
  const title = button('', 'title', `${task.id}:title`, () => openEdit(task.id));
  title.append(el('span', { class: 'name' }, task.title));
  if (note) title.append(el('span', { class: urgent ? 'due urgent' : 'due' }, note));
  const row = el('li', { class: task.done ? 'task done' : 'task', 'data-id': task.id }, check, title);
  if (task.important) row.append(el('span', { class: 'star', role: 'img', 'aria-label': '重要' }, '★'));
  if (sortable) {
    const handle = el('button', {
      type: 'button',
      class: 'handle',
      'data-key': `${task.id}:handle`,
      'aria-label': `${task.title} を並べ替え（ドラッグ、または上下キー）`,
    }, '≡');
    handle.addEventListener('pointerdown', (e) => startDrag(e, row));
    handle.addEventListener('keydown', (e) => moveByKey(e, row));
    row.append(handle);
  }
  return row;
}

function editRow(task) {
  const name = el('input', { type: 'text', 'data-key': `${task.id}:name`, 'aria-label': 'タスク名', autocomplete: 'off' });
  name.value = editing.title;
  name.addEventListener('input', () => { editing.title = name.value; });
  const due = button(dueText(editing.due), 'chip', `${task.id}:due`, () => {
    openCalendar(editing.due, (date) => {
      if (!editing) return;
      editing.due = date;
      render(`${task.id}:due`);
    });
  }, { 'aria-haspopup': 'dialog' });
  const star = button('★ 重要', 'chip', `${task.id}:star`, () => {
    editing.important = !editing.important;
    star.setAttribute('aria-pressed', editing.important);
  }, { 'aria-pressed': editing.important });

  const form = el('form', { class: 'edit' },
    name,
    el('div', { class: 'options' }, due, star),
    el('div', { class: 'actions' },
      button('削除', 'text danger', `${task.id}:delete`, deleteEditing),
      button('キャンセル', 'text', `${task.id}:cancel`, () => closeEdit(false)),
      el('button', { type: 'submit', class: 'primary' }, '保存')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    closeEdit(true);
  });
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) closeEdit(false);
  });
  return el('li', { class: 'task editing', 'data-id': task.id }, form);
}

function taskList(list, options) {
  return el('ul', {}, ...list.map((task) =>
    (editing?.id === task.id ? editRow(task) : viewRow(task, options(task)))));
}

const empty = (text) => el('p', { class: 'empty' }, text);

function todayView() {
  const today = localDate();
  const { open, done } = todayTasks(tasks, today);
  const nodes = [open.length
    ? taskList(open, (t) => {
      const { text, urgent } = dueLabel(t.due, today);
      return { sortable: true, note: text, urgent };
    })
    : empty('今日のタスクはありません')];
  if (done.length) nodes.push(el('h2', {}, '今日完了'), taskList(done, () => ({})));
  return nodes;
}

function futureView() {
  const today = localDate();
  const groups = futureGroups(tasks, today);
  if (!groups.length) return [empty('これからの予定はありません')];
  return groups.flatMap((group) => [
    el('h2', {}, dayLabel(group.date, today)),
    taskList(group.tasks, () => ({ sortable: true })),
  ]);
}

// ---- 振り返り ----

function chart(series) {
  const today = localDate();
  const max = Math.max(1, ...series.map((d) => d.count));
  const readout = el('p', { class: 'readout', 'aria-live': 'polite' });
  const show = (d) => { readout.textContent = `${dayLabel(d.date, today)}　${d.count}件`; };
  show(series.at(-1));

  const bars = series.map((d, i) => {
    const fromEnd = series.length - 1 - i;
    // 30日表示では、数値は最大と今日だけにする
    const labelled = d.count > 0 && (series.length <= 7 || d.count === max || fromEnd === 0);
    const bar = el('span', { class: 'bar' });
    bar.style.height = `${(d.count / max) * 100}%`;
    if (labelled) bar.append(el('span', { class: 'value' }, String(d.count)));
    const column = button(el('span', { class: 'plot' }, bar), 'column', `bar:${d.date}`, () => show(d), {
      'aria-label': `${dayLabel(d.date, today)} ${d.count}件`,
    });
    const [, month, day] = d.date.split('-').map(Number);
    const tick = series.length <= 7 || fromEnd % 7 === 0 ? `${month}/${day}` : '';
    column.append(el('span', { class: 'tick' }, tick));
    column.addEventListener('pointerenter', () => show(d));
    column.addEventListener('focus', () => show(d));
    return column;
  });

  const table = el('details', {},
    el('summary', {}, '数値を表で見る'),
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, '日付'), el('th', {}, '完了数'))),
      el('tbody', {}, ...[...series].reverse().map((d) =>
        el('tr', {}, el('td', {}, dayLabel(d.date, today)), el('td', {}, `${d.count}件`))))));
  table.open = tableOpen;
  table.addEventListener('toggle', () => { tableOpen = table.open; });

  return el('section', { class: 'card' },
    el('h2', {}, '日ごとの完了数'),
    readout,
    el('div', { class: series.length > 7 ? 'chart dense' : 'chart' }, ...bars),
    table);
}

function reviewView() {
  const today = localDate();
  const s = stats(tasks, today, range);
  const tile = (label, value, unit) => el('div', { class: 'tile' },
    el('span', { class: 'label' }, label),
    el('span', { class: 'number' }, String(value), el('small', {}, unit)));
  const ranges = el('div', { class: 'segmented', role: 'group', 'aria-label': '期間' },
    ...[7, 30].map((days) => button(`${days}日`, '', `range:${days}`, () => {
      range = days;
      render(`range:${days}`);
    }, { 'aria-pressed': range === days })));
  const completed = completedTasks(tasks);
  return [
    el('div', { class: 'tiles' },
      tile('今日', s.today, '件'),
      tile(`直近${range}日`, s.period, '件'),
      tile('連続', s.streak, '日'),
      tile('累計', s.total, '件')),
    ranges,
    chart(s.series),
    el('h2', {}, '完了したタスク'),
    completed.length
      ? taskList(completed, (t) => ({
        note: t.doneAt ? `${dayLabel(localDate(new Date(t.doneAt)), today)} 完了` : '完了日不明',
      }))
      : empty('完了したタスクはまだありません'),
    ...(store.auth ? [button('ログアウト', 'text logout', 'logout', logout)] : []),
  ];
}

// ---- 描画 ----

function render(focus = document.activeElement?.dataset.key) {
  stopDrag?.();
  const now = new Date();
  $('#date').textContent = now.toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' })
    + ' ' + now.toLocaleDateString('ja-JP', { weekday: 'long' });
  const today = localDate(now);
  shownDay = today;
  $('#heading').textContent = { today: '今日', future: '未来', review: '振り返り' }[tab];
  $('#remaining').textContent = {
    today: () => `残り${todayTasks(tasks, today).open.length}件`,
    future: () => `${futureGroups(tasks, today).reduce((n, g) => n + g.tasks.length, 0)}件`,
    review: () => '',
  }[tab]();
  if (!ready) $('#remaining').textContent = '';
  for (const node of document.querySelectorAll('[data-tab]')) {
    if (node.dataset.tab === tab) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }
  $('#add-form').hidden = loggedOut || tab === 'review';
  $('#login').hidden = !loggedOut;
  $('.tabs').hidden = loggedOut;
  $('#new-due').textContent = dueText(chosenDue());
  const views = { today: todayView, future: futureView, review: reviewView };
  // 読み込みが終わるまでは一覧を出さない（空と見間違えないように）
  $('#view').replaceChildren(...(ready ? views[tab]() : []));
  if (focus) focusKey(focus);
}

// 日本語変換を確定する Enter でフォームが送信されないようにする
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) e.preventDefault();
}, true);

const newStar = $('#new-important');
newStar.addEventListener('click', () => {
  newStar.setAttribute('aria-pressed', newStar.getAttribute('aria-pressed') !== 'true');
});

$('#new-due').addEventListener('click', () => {
  openCalendar(chosenDue(), (date) => {
    newDue = date;
    render('new-due');
  });
});

$('#add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const task = createTask($('#new-title').value, {
    due: chosenDue(),
    important: newStar.getAttribute('aria-pressed') === 'true',
  });
  if (!task) return;
  commit([...tasks, task]);
  e.target.reset();
  newStar.setAttribute('aria-pressed', 'false');
  newDue = null;
  // いま見ているタブに出ないときは、どこに入ったかを知らせる
  const today = localDate();
  const goesTo = task.due > today ? 'future' : 'today';
  if (goesTo !== tab) {
    showToast(goesTo === 'today' ? '「今日」に追加しました' : `「未来」の${dueLabel(task.due, today).text}に追加しました`);
  }
  render('new-title');
});

for (const node of document.querySelectorAll('[data-tab]')) {
  node.addEventListener('click', () => {
    saveEdit();
    tab = node.dataset.tab;
    newDue = null;
    window.scrollTo(0, 0);
    render();
  });
}

$('#undo').addEventListener('click', () => {
  const { id } = removed;
  commit(restoreTask(tasks, removed));
  clearTimeout(toastTimer);
  hideToast();
  render(`${id}:title`);
});

// 別の画面での変更を取り込む。日付が変わったときの表示もここで更新する
function resume() {
  if (document.hidden || !ready) return;
  if (shownDay !== localDate()) render();
  refresh();
}
document.addEventListener('visibilitychange', resume);
window.addEventListener('focus', resume);
window.addEventListener('online', resume);
if (store.auth) setInterval(resume, 30000); // 開いたままでも、他の端末の変更が出るように

window.addEventListener('beforeunload', (e) => {
  if (store.unsaved) e.preventDefault();
});

render();
load();
