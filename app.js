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
let newWeekdays = []; // 追加欄で選んだ繰り返しの曜日（空は期限の曜日）
let weekOffset = 0; // PC の未来で、今週から何週先を見ているか
let adding = null; // PC の未来で列の中に開いている入力欄 { date, title }
let openProject = null; // プロジェクトタブで開いているプロジェクト名（'' はプロジェクトなし）
let projectDraft = ''; // 開いているプロジェクトの追加欄に入力中の文字
let undoAction = null; // 「元に戻す」で行うこと
let toastTimer;
const wide = window.matchMedia('(min-width: 900px)'); // PC向けの表示に切り替える幅

// 今日タブは今日、未来タブは明日、Inbox は期限なし
const defaultDue = () => ({ today: localDate(), future: addDays(localDate(), 1) }[tab] ?? '');
const chosenDue = () => newDue ?? defaultDue();
const dueText = (due) => `期限 ${due ? dayLabel(due, localDate()) : 'なし'}`;

// 「来週」は次の月曜日
function quickDate(kind) {
  const today = localDate();
  if (kind === 'today') return today;
  if (kind === 'tomorrow') return addDays(today, 1);
  return addDays(today, ((8 - new Date().getDay()) % 7) || 7);
}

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

// 毎週の繰り返しで曜日を選ぶボタン。何も選んでいないときは期限の曜日が選ばれて見える
function weekdayPicker(prefix, days, due, onChange) {
  const shown = days.length ? days : [weekdayOf(due || localDate())];
  return el('div', { class: 'weekdays', role: 'group', 'aria-label': '繰り返す曜日' },
    ...[...WEEKDAYS].map((name, d) => button(name, 'chip day-of-week', `${prefix}:weekday:${d}`, () => {
      const next = shown.includes(d) ? shown.filter((x) => x !== d) : [...shown, d].sort((a, b) => a - b);
      if (next.length) onChange(next, `${prefix}:weekday:${d}`); // 1つは残す
    }, { 'aria-pressed': shown.includes(d), 'aria-label': `${name}曜日` })));
}

function focusKey(key) {
  const node = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
  (node ?? $(`[data-tab="${tab}"]`)).focus();
}

// undo を渡すと「元に戻す」を出す。undo は戻したあとに focus する場所を返す
function showToast(text, undo = null) {
  undoAction = undo;
  $('#toast-text').textContent = text;
  $('#undo').hidden = !undo;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 5000);
}

function hideToast() {
  $('#toast').hidden = true;
  undoAction = null;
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
  editing = { id, title: task.title, due: task.due, important: task.important, repeat: task.repeat, weekdays: task.repeatWeekdays ?? [], project: task.project };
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
  showToast('削除しました', () => {
    commit(restoreTask(tasks, task));
    return `${task.id}:title`;
  });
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

// ---- 並べ替えと日付の移動 ----

const idsIn = (list) => [...list.children].map((node) => node.dataset.id);
const zoneOf = (node) => node.closest('[data-drop]');

function applyMove(id, due, ids) {
  commit(moveTask(tasks, id, due, ids));
  render(`${id}:handle`);
}

function beginDrag(event, row) {
  const id = row.dataset.id;
  const origin = zoneOf(row);
  const originIds = idsIn(row.parentElement).join();
  dragStart(event, row, ({ tab: target, zone, ids }) => {
    if (target) {
      const due = { inbox: '', today: localDate(), future: addDays(localDate(), 1) }[target];
      applyMove(id, due);
      showToast({ inbox: '「Inbox」に移動しました', today: '「今日」に移動しました', future: '明日に移動しました' }[target]);
    } else if (zone !== origin) {
      applyMove(id, zone.dataset.due, ids);
    } else if (ids.join() !== originIds) {
      applyMove(id, null, ids);
    }
  });
}

// キーボード: 上下で順番、左右で前後の日付へ
function moveByKey(event, row) {
  const id = row.dataset.id;
  const vertical = { ArrowUp: -1, ArrowDown: 1 }[event.key];
  const horizontal = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!vertical && !horizontal) return;
  event.preventDefault();
  if (horizontal) {
    const zones = [...document.querySelectorAll('[data-drop]')];
    const target = zones[zones.indexOf(zoneOf(row)) + horizontal];
    if (target) applyMove(id, target.dataset.due, [...idsIn(target.querySelector('ul')), id]);
    return;
  }
  const ids = idsIn(row.parentElement);
  const from = ids.indexOf(id);
  const to = from + vertical;
  if (to < 0 || to >= ids.length) return;
  [ids[from], ids[to]] = [ids[to], ids[from]];
  applyMove(id, null, ids);
}

// ---- プロジェクトの選択 ----

const NEW_PROJECT = '__new__';

// select にプロジェクトの選択肢を入れる。「新しいプロジェクト」を選ぶと名前を聞く
function fillProjects(select, value) {
  const names = projectNames(tasks);
  if (value && !names.includes(value)) names.push(value);
  select.replaceChildren(
    el('option', { value: '' }, 'プロジェクトなし'),
    ...names.map((name) => el('option', { value: name }, name)),
    el('option', { value: NEW_PROJECT }, '＋ 新しいプロジェクト'));
  select.value = value;
  select.dataset.value = value;
}

function watchProject(select, onChange) {
  select.addEventListener('change', () => {
    let value = select.value;
    if (value === NEW_PROJECT) {
      value = projectName(window.prompt('新しいプロジェクトの名前') ?? '') || select.dataset.value || '';
    }
    fillProjects(select, value);
    onChange(value);
  });
}

// ---- 一覧 ----

// 昨日チェックし忘れたタスクを、昨日の完了として記録する
function markYesterday(task) {
  const before = tasks;
  commit(completeYesterday(tasks, task.id));
  if (tasks === before) return;
  showToast('昨日の完了にしました', () => {
    // 完了を取り消す。繰り返しの次の回も、手を付けていなければ消える
    if (tasks.find((t) => t.id === task.id)?.done) commit(toggleDone(tasks, task.id));
    return `${task.id}:title`;
  });
  render('undo');
}

// Inbox のタスクに今日の期限を付けて「今日」へ移す
function moveToToday(task) {
  commit(moveTask(tasks, task.id, localDate()));
  showToast('「今日」に移動しました', () => {
    if (tasks.some((t) => t.id === task.id && !t.done)) commit(moveTask(tasks, task.id, ''));
    return `${task.id}:title`;
  });
  render('undo');
}

function viewRow(task, { sortable = false, note = '', urgent = false, yesterday = false, toToday = false }) {
  const check = button('', 'check', `${task.id}:check`, () => {
    const before = tasks;
    commit(toggleDone(tasks, task.id));
    const next = tasks.find((t) => !before.some((old) => old.id === t.id));
    if (next) showToast(`次回は${dayLabel(next.due, localDate())}です`);
    render(`${task.id}:check`);
  }, { role: 'checkbox', 'aria-checked': task.done, 'aria-label': `${task.title} を完了にする` });
  const title = button('', 'title', `${task.id}:title`, () => openEdit(task.id));
  title.append(el('span', { class: 'name' }, task.title));
  if (note) title.append(el('span', { class: urgent ? 'due urgent' : 'due' }, note));
  if (task.repeat) title.append(el('span', { class: 'due' }, `↻ ${repeatLabel(task)}`));
  if (task.project && tab !== 'projects') title.append(el('span', { class: 'tag' }, task.project));
  const row = el('li', { class: task.done ? 'task done' : 'task', 'data-id': task.id }, check, title);
  if (yesterday) {
    row.append(button('昨日完了', 'chip yesterday', `${task.id}:yesterday`, () => markYesterday(task), {
      'aria-label': `${task.title} を昨日完了にする`,
    }));
  }
  if (toToday) {
    row.append(button('今日やる', 'chip to-today', `${task.id}:to-today`, () => moveToToday(task), {
      'aria-label': `${task.title} を今日に移す`,
    }));
  }
  if (task.important) row.append(el('span', { class: 'star', role: 'img', 'aria-label': '重要' }, '★'));
  if (sortable) {
    row.classList.add('sortable');
    const handle = el('button', {
      type: 'button',
      class: 'handle',
      'data-key': `${task.id}:handle`,
      'aria-label': `${task.title} を移動（ドラッグ、または矢印キー）`,
    }, '≡');
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      beginDrag(e, row);
    });
    handle.addEventListener('keydown', (e) => moveByKey(e, row));
    row.append(handle);
    // マウスは行のどこをつかんでもよい（指はスクロールできるように、つまみだけ）
    row.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && !e.target.closest('.check, .handle, .yesterday, .to-today')) beginDrag(e, row);
    });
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

  const repeat = el('select', { class: 'chip', 'data-key': `${task.id}:repeat`, 'aria-label': '繰り返し' },
    ...Object.entries(REPEATS).map(([value, label]) => el('option', { value }, label)));
  repeat.value = editing.repeat;
  repeat.addEventListener('change', () => {
    editing.repeat = repeat.value;
    render(`${task.id}:repeat`); // 毎週なら曜日を選ぶ欄を出す
  });

  const project = el('select', { class: 'chip project-select', 'data-key': `${task.id}:project`, 'aria-label': 'プロジェクト' });
  fillProjects(project, editing.project);
  watchProject(project, (value) => { editing.project = value; });

  const form = el('form', { class: 'edit' },
    name,
    el('div', { class: 'options' }, due, repeat,
      ...(editing.repeat === 'weekly' ? [weekdayPicker(task.id, editing.weekdays, editing.due, (days, key) => {
        editing.weekdays = days;
        render(key);
      })] : []),
      project, star),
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

// タスクを落とせる場所。空でも落とせるように、一覧は必ず作る
function zone(due, heading, list, emptyText, options) {
  const ul = taskList(list, options);
  ul.setAttribute('data-empty', emptyText);
  return el('section', { class: 'group', 'data-drop': '', 'data-due': due }, ...(heading ? [heading] : []), ul);
}

function dueNote(task) {
  const { text, urgent } = dueLabel(task.due, localDate());
  return { sortable: true, note: text, urgent, yesterday: carriedOver(task, localDate()) };
}

function todayView() {
  const today = localDate();
  const { open, done } = todayTasks(tasks, today);
  const nodes = [zone(today, null, open, '今日のタスクはありません', dueNote)];
  if (done.length) nodes.push(el('h2', {}, '今日完了'), taskList(done, () => ({})));
  return nodes;
}

function inboxView() {
  const open = inboxTasks(tasks);
  return [zone('', null, open, '期限が決まっていないタスクはありません', () => ({ sortable: true, toToday: true }))];
}

// スマートフォン: 上の追加欄の期限をその日にする
function addAtTop(date) {
  newDue = date;
  render('new-title');
  window.scrollTo({ top: 0 });
}

// PC: 列の中の入力欄を開く。もう一度押すと閉じる
function toggleAdding(date) {
  adding = adding?.date === date ? null : { date, title: '' };
  render(adding ? 'add-input' : `add:${date}`);
}

function addForm(date, label) {
  const input = el('input', {
    type: 'text', 'data-key': 'add-input', placeholder: 'タスク名（Enter で追加）',
    'aria-label': `${label}の新しいタスク`, autocomplete: 'off',
  });
  input.value = adding.title;
  input.addEventListener('input', () => { adding.title = input.value; });
  const form = el('form', { class: 'add-inline' }, input);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const task = createTask(adding.title, { due: date });
    if (!task) return;
    adding.title = ''; // 続けて入力できるように開いたままにする
    commit([...tasks, task]);
    render('add-input');
  });
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) toggleAdding(date);
  });
  return form;
}

function dayHeading(date, label, onAdd = addAtTop) {
  const add = button('＋', 'add-on', `add:${date}`, () => onAdd(date), { 'aria-label': `${label}のタスクを追加` });
  return el('div', { class: 'day-heading' }, el('h2', {}, label), add);
}

function futureView() {
  const today = localDate();
  if (wide.matches) return weekView(today);
  const columns = futureGroups(tasks, today, 7).map((g) => zone(g.date,
    dayHeading(g.date, dayLabel(g.date, today)), g.tasks, '予定なし', () => ({ sortable: true })));
  return [el('div', { class: 'days' }, ...columns)];
}

// PC: 月〜日の2週間。今日の列もあるので、今日と先の日の間を行き来できる
function weekView(today) {
  const weeks = weekDays(tasks, today, weekOffset);
  const column = ({ date, past, tasks: list }) => {
    const label = dayLabel(date, today);
    const options = (task) => {
      if (task.done) return {};
      return date === today ? dueNote(task) : { sortable: true };
    };
    if (past) {
      return el('section', { class: 'group past' },
        el('div', { class: 'day-heading' }, el('h2', {}, label)), taskList(list, options));
    }
    const section = zone(date, dayHeading(date, label, toggleAdding), list, '予定なし', options);
    if (adding?.date === date) section.querySelector('ul').before(addForm(date, label));
    return section;
  };
  const row = (days) => el('div', { class: 'week-row' },
    ...days.slice(0, 5).map(column),
    el('div', { class: 'weekend' }, ...days.slice(5).map(column)));
  const move = (offset, key) => {
    weekOffset = offset;
    adding = null;
    render(key);
  };
  const prev = button('‹', 'week-step', 'week:prev', () => move(weekOffset - 1, weekOffset > 1 ? 'week:prev' : 'week:next'),
    { 'aria-label': '前の週' });
  prev.disabled = weekOffset === 0;
  const next = button('›', 'week-step', 'week:next', () => move(weekOffset + 1, 'week:next'), { 'aria-label': '次の週' });
  const range = `${dayLabel(weeks[0][0].date, today).replace(/^(今日|明日) /, '')}〜 ${dayLabel(weeks[1][6].date, today).replace(/^(今日|明日) /, '')}`;
  const nav = el('div', { class: 'week-nav' },
    prev, el('span', { class: 'week-range', 'aria-live': 'polite' }, range), next,
    button('今週', 'text', 'week:now', () => move(0, 'week:now')));
  return [nav, el('div', { class: 'board' }, ...weeks.map(row))];
}

// ---- プロジェクト ----

// プロジェクトを開く（もう一度押すと閉じる）。focusAdd なら追加欄へ
function toggleProject(name, focusAdd = false) {
  const closing = openProject === name && !focusAdd;
  if (openProject !== name) projectDraft = '';
  openProject = closing ? null : name;
  render(focusAdd ? 'project-add' : `project:${name}`);
}

function newProject() {
  const name = projectName(window.prompt('新しいプロジェクトの名前') ?? '');
  if (name) toggleProject(name, true);
}

// 開いているプロジェクトにタスクを足す欄。期限なしで Inbox に入る
function projectAddForm(name) {
  const input = el('input', {
    type: 'text', 'data-key': 'project-add', placeholder: 'タスクを追加（Enter）',
    'aria-label': `${name || 'プロジェクトなし'}に追加するタスク`, autocomplete: 'off',
  });
  input.value = projectDraft;
  input.addEventListener('input', () => { projectDraft = input.value; });
  const form = el('form', { class: 'project-add' }, input, el('button', { type: 'submit', class: 'primary' }, '追加'));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const task = createTask(projectDraft, { project: name });
    if (!task) return;
    projectDraft = ''; // 続けて入力できるように開いたままにする
    commit([...tasks, task]);
    render('project-add');
  });
  return [form, el('p', { class: 'hint' }, '期限なしで追加され、Inbox にも並びます')];
}

function projectsView() {
  const today = localDate();
  const groups = projectSummary(tasks, today).filter((g) => g.open || g.name);
  // 作ったばかりでタスクがまだないプロジェクトも、開いている間は出す
  if (openProject && !groups.some((g) => g.name === openProject)) {
    groups.unshift({ name: openProject, open: 0, overdue: 0, today: 0, future: 0, inbox: 0, done: 0, tasks: [] });
  }
  const create = button('＋ 新しいプロジェクト', 'chip new-project', 'project:new', newProject);
  if (!groups.some((g) => g.name)) {
    return [create, empty('プロジェクトを作るか、タスクを編集してプロジェクトを選ぶと、ここに件数が出ます')];
  }
  const max = Math.max(1, ...groups.map((g) => g.open));
  return [create, el('div', { class: 'projects' }, ...groups.map((g) => projectCard(g, max, today)))];
}

function projectCard(g, max, today) {
  const label = g.name || 'プロジェクトなし';
  const key = `project:${g.name}`;
  const isOpen = openProject === g.name;
  const meter = el('span', { class: 'meter' }, el('span', { class: 'fill' }));
  meter.firstChild.style.width = `${(g.open / max) * 100}%`;
  const counts = [['期限切れ', g.overdue, true], ['今日', g.today], ['これから', g.future], ['Inbox', g.inbox], ['完了', g.done]]
    .filter(([, n]) => n)
    .map(([name, n, urgent]) => el('span', { class: urgent ? 'count urgent' : 'count' }, `${name} ${n}`));
  const head = button('', 'project-head', key, () => toggleProject(g.name), { 'aria-expanded': isOpen });
  head.append(
    el('span', { class: 'project-title' }, el('span', { class: 'project-name' }, label),
      el('span', { class: 'project-open' }, `${g.open}`, el('small', {}, '件'))),
    meter,
    el('span', { class: 'counts' }, ...(counts.length ? counts : [el('span', { class: 'count' }, 'タスクなし')])));
  const add = button('＋', 'add-on', `project-plus:${g.name}`, () => toggleProject(g.name, true), {
    'aria-label': `${label}にタスクを追加`,
  });
  const card = el('section', { class: g.name ? 'card project' : 'card project none' },
    el('div', { class: 'project-row' }, head, add));
  if (isOpen) {
    card.append(...projectAddForm(g.name));
    card.append(g.tasks.length
      ? taskList(g.tasks, (t) => {
        const { text, urgent } = dueLabel(t.due, today);
        return { note: text || '期限なし', urgent };
      })
      : empty('未完了のタスクはありません'));
    if (g.name) {
      card.append(button('名前を変える', 'text rename', `rename:${g.name}`, () => {
        const next = projectName(window.prompt('プロジェクトの新しい名前', g.name) ?? '');
        if (!next || next === g.name) return;
        commit(renameProject(tasks, g.name, next));
        openProject = next;
        render(`project:${next}`);
      }));
    }
  }
  return card;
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
  const summary = el('div', {},
    el('div', { class: 'tiles' },
      tile('今日', s.today, '件'),
      tile(`直近${range}日`, s.period, '件'),
      tile('連続', s.streak, '日'),
      tile('累計', s.total, '件')),
    ranges,
    chart(s.series));
  const history = el('div', {},
    el('h2', {}, '完了したタスク'),
    completed.length
      ? taskList(completed, (t) => ({
        note: t.doneAt ? `${dayLabel(localDate(new Date(t.doneAt)), today)} 完了` : '完了日不明',
      }))
      : empty('完了したタスクはまだありません'),
    ...(store.auth ? [button('ログアウト', 'text logout', 'logout', logout)] : []));
  return [el('div', { class: 'review' }, summary, history)];
}

// ---- 描画 ----

function render(focus = document.activeElement?.dataset.key) {
  cancelDrag();
  const now = new Date();
  $('#date').textContent = now.toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' })
    + ' ' + now.toLocaleDateString('ja-JP', { weekday: 'long' });
  const today = localDate(now);
  shownDay = today;
  $('#heading').textContent = { inbox: 'Inbox', today: '今日', future: '未来', projects: 'プロジェクト', review: '振り返り' }[tab];
  $('#remaining').textContent = {
    inbox: () => `${inboxTasks(tasks).length}件`,
    today: () => `残り${todayTasks(tasks, today).open.length}件`,
    future: () => `${futureGroups(tasks, today).reduce((n, g) => n + g.tasks.length, 0)}件`,
    projects: () => `${projectNames(tasks).length}件`,
    review: () => '',
  }[tab]();
  if (!ready) $('#remaining').textContent = '';
  for (const node of document.querySelectorAll('[data-tab]')) {
    if (node.dataset.tab === tab) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }
  // PC の未来は、列の「＋」から追加する
  $('#add-form').hidden = loggedOut || tab === 'review' || tab === 'projects' || (wide.matches && tab === 'future');
  $('#login').hidden = !loggedOut;
  $('.tabs').hidden = loggedOut;
  $('#new-due').textContent = dueText(chosenDue());
  fillProjects($('#new-project'), $('#new-project').dataset.value ?? '');
  for (const node of document.querySelectorAll('[data-quick]')) {
    node.setAttribute('aria-pressed', chosenDue() === quickDate(node.dataset.quick));
  }
  const weekly = $('#new-repeat').value === 'weekly';
  $('#new-weekdays').hidden = !weekly;
  $('#new-weekdays').replaceChildren(...(weekly ? [weekdayPicker('new', newWeekdays, chosenDue(), (days, key) => {
    newWeekdays = days;
    render(key);
  })] : []));
  $('#new-title').placeholder = wide.matches ? '新しいタスク（N キー）' : '新しいタスク';
  const views = { inbox: inboxView, today: todayView, future: futureView, projects: projectsView, review: reviewView };
  // 読み込みが終わるまでは一覧を出さない（空と見間違えないように）
  document.body.dataset.tab = tab;
  document.body.classList.toggle('logged-out', loggedOut);
  const scrolled = $('.board')?.scrollLeft; // 描き直しても横の位置は変えない
  $('#view').replaceChildren(...(ready ? views[tab]() : []));
  if (scrolled) $('.board')?.scrollTo({ left: scrolled });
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

for (const node of document.querySelectorAll('[data-quick]')) {
  node.addEventListener('click', () => {
    const date = quickDate(node.dataset.quick);
    // タスク名があれば、その日ですぐ追加する。なければ日付を選ぶだけ
    if ($('#new-title').value.trim()) return addTask(date);
    newDue = chosenDue() === date ? null : date; // もう一度押すと元に戻る
    render('new-title');
  });
}

// N キーで入力欄へ（日本語入力中でも、キーの位置で判定する）
document.addEventListener('keydown', (e) => {
  if (e.code !== 'KeyN' || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  if (loggedOut || !ready || $('#calendar').open || e.target.closest('input, select, textarea')) return;
  e.preventDefault();
  if (tab === 'review' || tab === 'projects') tab = 'today';
  if (wide.matches && tab === 'future') {
    // 今週は明日、先の週を見ているときは最初の日
    const date = weekOffset ? weekDays(tasks, localDate(), weekOffset)[0][0].date : addDays(localDate(), 1);
    adding = { date, title: '' };
    return render('add-input');
  }
  window.scrollTo({ top: 0 });
  render('new-title');
});

// PC のサイドバーの開け閉じ（次に開いたときも同じ状態にする）
const SIDE_KEY = 'task-app:side-closed';
function setSide(closed) {
  document.body.classList.toggle('side-closed', closed);
  $('#side-toggle').setAttribute('aria-expanded', !closed);
  $('#side-toggle').setAttribute('aria-label', closed ? 'サイドバーを開く' : 'サイドバーを閉じる');
}
$('#side-toggle').addEventListener('click', () => {
  const closed = !document.body.classList.contains('side-closed');
  setSide(closed);
  try { localStorage.setItem(SIDE_KEY, closed ? '1' : ''); } catch {}
});
try { setSide(localStorage.getItem(SIDE_KEY) === '1'); } catch {}

watchProject($('#new-project'), () => {});
$('#new-repeat').addEventListener('change', () => render('new-repeat'));

$('#new-due').addEventListener('click', () => {
  openCalendar(chosenDue(), (date) => {
    newDue = date;
    render('new-due');
  });
});

function addTask(due) {
  const task = createTask($('#new-title').value, {
    due,
    repeat: $('#new-repeat').value,
    weekdays: newWeekdays,
    project: $('#new-project').dataset.value ?? '',
    important: newStar.getAttribute('aria-pressed') === 'true',
  });
  if (!task) return;
  commit([...tasks, task]);
  $('#add-form').reset();
  fillProjects($('#new-project'), '');
  newStar.setAttribute('aria-pressed', 'false');
  newDue = null;
  newWeekdays = [];
  // いま見ているタブに出ないときは、どこに入ったかを知らせる
  const today = localDate();
  const goesTo = !task.due ? 'inbox' : task.due > today ? 'future' : 'today';
  if (goesTo !== tab) {
    showToast({
      inbox: '「Inbox」に追加しました',
      today: '「今日」に追加しました',
      future: `「未来」の${dueLabel(task.due, today).text}に追加しました`,
    }[goesTo]);
  }
  render('new-title');
}

$('#add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  addTask(chosenDue());
});

for (const node of document.querySelectorAll('[data-tab]')) {
  node.addEventListener('click', () => {
    saveEdit();
    tab = node.dataset.tab;
    newDue = null;
    openProject = null;
    projectDraft = '';
    weekOffset = 0;
    adding = null;
    window.scrollTo(0, 0);
    render();
  });
}

$('#undo').addEventListener('click', () => {
  const undo = undoAction;
  clearTimeout(toastTimer);
  hideToast();
  render(undo?.());
});

// 別の画面での変更を取り込む。日付が変わったときの表示もここで更新する
function resume() {
  if (document.hidden || !ready || isDragging()) return;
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

wide.addEventListener('change', () => render());
render();
load();
