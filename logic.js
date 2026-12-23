'use strict';

// 画面に依存しない計算

const OLD_STORAGE_KEY = 'tasks.v1'; // ブラウザ内に保存していた頃のキー
const WEEKDAYS = '日月火水木金土';

function localDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function toDate(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(day, n) {
  const date = toDate(day);
  date.setDate(date.getDate() + n);
  return localDate(date);
}

const REPEATS = { '': '繰り返しなし', daily: '毎日', weekly: '毎週', monthly: '毎月' };

const weekdayOf = (day) => toDate(day).getDay();

// 曜日の指定（0=日〜6=土）を、重複なしの昇順にそろえる
const cleanWeekdays = (days) => (Array.isArray(days)
  ? [...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
  : []);

// 指定の曜日のどれかに当たるまで、day から進める（day 自身も含む）
function onWeekdays(day, weekdays) {
  let next = day;
  while (!weekdays.includes(weekdayOf(next))) next = addDays(next, 1);
  return next;
}

// 一覧に出す繰り返しの説明。毎週は曜日も添える（指定がない古いタスクは期限の曜日）
function repeatLabel(task) {
  if (task.repeat !== 'weekly') return REPEATS[task.repeat] ?? '';
  const days = task.repeatWeekdays?.length ? task.repeatWeekdays : task.due ? [weekdayOf(task.due)] : [];
  return `毎週${days.map((d) => WEEKDAYS[d]).join('・')}`;
}

// 次の回の日付。今日より後になるまで進める。毎月は repeatDay の日（ない月は月末）
// 毎週は repeatWeekdays の曜日の次の日。指定がなければ 7 日後
function nextDue(due, repeat, repeatDay, today, weekdays = []) {
  const step = (day) => {
    if (repeat === 'daily') return addDays(day, 1);
    if (repeat === 'weekly') return weekdays.length ? onWeekdays(addDays(day, 1), weekdays) : addDays(day, 7);
    const date = toDate(day);
    const [year, month] = [date.getFullYear(), date.getMonth() + 1];
    const last = new Date(year, month + 1, 0).getDate();
    return localDate(new Date(year, month, Math.min(repeatDay || date.getDate(), last)));
  };
  let next = step(due);
  while (next <= today) next = step(next);
  return next;
}

// 繰り返しには期限が必要。ないときは今日からにする
// 毎週で曜日を選んだときは、期限をその曜日のうち最も近い日（期限当日を含む）に合わせる。
// 曜日を選ばなければ、期限の曜日にする
function schedule(due, repeat, now = Date.now(), weekdays = []) {
  let day = repeat && !due ? localDate(new Date(now)) : due;
  let days = [];
  if (repeat === 'weekly') {
    days = cleanWeekdays(weekdays);
    if (days.length) day = onWeekdays(day, days);
    else days = [weekdayOf(day)];
  }
  return { due: day, repeat, repeatDay: repeat ? Number(day.slice(8)) : 0, repeatWeekdays: days };
}

// プロジェクト名は前後の空白を除き、長すぎる分は切る
const projectName = (name) => (typeof name === 'string' ? name.trim().slice(0, 40) : '');

function createTask(title, { due = '', important = false, repeat = '', weekdays = [], project = '', now = Date.now(), id } = {}) {
  const name = title.trim();
  if (!name) return null;
  return {
    id: id ?? `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: name,
    done: false,
    important,
    project: projectName(project),
    ...schedule(due, repeat, now, weekdays),
    createdAt: now,
    doneAt: null,
    order: -now, // 小さいほど上。新しいタスクは一番上
  };
}

// 次の回の id は日付から決める。2台で完了しても、付け直しても、1件にまとまる
function following(task, today) {
  const due = nextDue(task.due || today, task.repeat, task.repeatDay, today, task.repeatWeekdays ?? []);
  return { ...task, id: `${task.id.split('@')[0]}@${due}`, due, done: false, doneAt: null };
}

function toggleDone(tasks, id, now = Date.now()) {
  const task = tasks.find((t) => t.id === id);
  if (!task) return tasks;
  const done = !task.done;
  let list = tasks.map((t) => (t.id === id ? { ...t, done, doneAt: done ? now : null } : t));
  if (!task.repeat) return list;
  if (done) {
    const next = following(task, localDate(new Date(now)));
    if (!list.some((t) => t.id === next.id)) list = [...list, next];
  } else if (task.doneAt) {
    // 取り消したら、手を付けていない次の回も消す
    const next = following(task, localDate(new Date(task.doneAt)));
    list = list.filter((t) => !(t.id === next.id && !t.done && t.title === next.title && t.due === next.due));
  }
  return list;
}

// 昨日以前から残っているタスク（期限切れ、または期限なしで昨日までに作ったもの）
function carriedOver(task, today) {
  if (task.done) return false;
  if (task.due) return task.due < today;
  return localDate(new Date(task.createdAt)) < today;
}

// 昨日のうちに終えていたことにする。完了時刻は昨日の 23:59:59 にするので、振り返りでは昨日に数える
function completeYesterday(tasks, id, today = localDate()) {
  const task = tasks.find((t) => t.id === id);
  if (!task || !carriedOver(task, today)) return tasks;
  return toggleDone(tasks, id, toDate(today).getTime() - 1000);
}

function updateTask(tasks, id, { title, due, important, repeat = '', weekdays, project }) {
  return tasks.map((t) => {
    if (t.id !== id) return t;
    // 日付も繰り返しも曜日も変えていなければ、毎月の「元の日」はそのままにする
    const days = weekdays === undefined ? t.repeatWeekdays ?? [] : weekdays;
    const same = due === t.due && repeat === t.repeat
      && String(cleanWeekdays(days)) === String(cleanWeekdays(t.repeatWeekdays));
    const timing = same ? {} : schedule(due, repeat, Date.now(), days);
    const named = project === undefined ? {} : { project: projectName(project) };
    return { ...t, title: title.trim() || t.title, important, ...named, ...timing };
  });
}

function removeTask(tasks, id) {
  return tasks.filter((t) => t.id !== id);
}

function restoreTask(tasks, task) {
  return tasks.some((t) => t.id === task.id) ? tasks : [...tasks, task];
}

// ids を指定の順にする。使う order の値はそのまま入れ替えるので、他のタスクには影響しない
function reorder(tasks, ids) {
  const values = tasks.filter((t) => ids.includes(t.id)).map((t) => t.order).sort((a, b) => a - b);
  const next = new Map(ids.map((id, i) => [id, values[i]]));
  return tasks.map((t) => (next.has(t.id) ? { ...t, order: next.get(t.id) } : t));
}

const byOrder = (a, b) => a.order - b.order;
const byDoneAt = (a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0);
const doneDay = (t) => (t.done && t.doneAt ? localDate(new Date(t.doneAt)) : '');

function todayTasks(tasks, today) {
  return {
    open: tasks.filter((t) => !t.done && t.due && t.due <= today).sort(byOrder),
    done: tasks.filter((t) => doneDay(t) === today).sort(byDoneAt),
  };
}

// 期限がまだ決まっていないタスク（Inbox）
function inboxTasks(tasks) {
  return tasks.filter((t) => !t.done && !t.due).sort(byOrder);
}

// 使われているプロジェクト名（五十音順）
function projectNames(tasks) {
  return [...new Set(tasks.map((t) => t.project).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
}

// プロジェクトごとの件数。未完了の多い順で、プロジェクトなしは最後
function projectSummary(tasks, today) {
  const groups = new Map();
  for (const t of tasks) {
    const name = t.project || '';
    if (!groups.has(name)) {
      groups.set(name, { name, open: 0, overdue: 0, today: 0, future: 0, inbox: 0, done: 0, tasks: [] });
    }
    const g = groups.get(name);
    if (t.done) {
      g.done += 1;
      continue;
    }
    g.open += 1;
    g.tasks.push(t);
    if (!t.due) g.inbox += 1;
    else if (t.due < today) g.overdue += 1;
    else if (t.due === today) g.today += 1;
    else g.future += 1;
  }
  // 期限の近い順、期限なしは最後
  const byDue = (a, b) => (a.due || '9999').localeCompare(b.due || '9999') || a.order - b.order;
  return [...groups.values()]
    .map((g) => ({ ...g, tasks: g.tasks.sort(byDue) }))
    .sort((a, b) => (a.name === '') - (b.name === '') || b.open - a.open || a.name.localeCompare(b.name, 'ja'));
}

// プロジェクトの名前を変える（同じ名前があれば、そこにまとまる）
function renameProject(tasks, from, to) {
  const name = projectName(to);
  if (!from || !name || name === from) return tasks;
  return tasks.map((t) => (t.project === from ? { ...t, project: name } : t));
}

// days を指定すると、明日からその日数分は、タスクがない日も含める
function futureGroups(tasks, today, days = 0) {
  const open = tasks.filter((t) => !t.done && t.due > today);
  const fixed = Array.from({ length: days }, (_, i) => addDays(today, i + 1));
  const dates = [...new Set([...fixed, ...open.map((t) => t.due)])].sort();
  return dates.map((date) => ({ date, tasks: open.filter((t) => t.due === date).sort(byOrder) }));
}

// 月曜始まりの2週間。offset は今週から何週先か。
// 完了したタスクも期限の日に残す（期限切れを今日終えた場合は今日の列）。過ぎた日は完了分だけ
function weekDays(tasks, today, offset) {
  const monday = addDays(today, -((toDate(today).getDay() + 6) % 7) + offset * 7);
  const columnOf = (t) => {
    if (!t.due) return '';
    if (t.due >= today) return t.due;
    return !t.done || doneDay(t) === today ? today : t.due;
  };
  const day = (i) => {
    const date = addDays(monday, i);
    return { date, past: date < today, tasks: tasks.filter((t) => columnOf(t) === date).sort(byOrder) };
  };
  return [0, 7].map((start) => Array.from({ length: 7 }, (_, i) => day(start + i)));
}

// 別の日へ移す（due が null なら日付は変えない）。ids があれば、移動先をその順に並べる
function moveTask(tasks, id, due, ids) {
  const moved = due === null ? tasks : tasks.map((t) => (t.id === id ? { ...t, due } : t));
  return ids ? reorder(moved, ids) : moved;
}

function completedTasks(tasks) {
  return tasks.filter((t) => t.done).sort(byDoneAt);
}

function stats(tasks, today, days) {
  const counts = new Map();
  for (const t of tasks) {
    const day = doneDay(t);
    if (day) counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const series = Array.from({ length: days }, (_, i) => {
    const date = addDays(today, i - days + 1);
    return { date, count: counts.get(date) ?? 0 };
  });
  let streak = 0;
  for (let day = counts.has(today) ? today : addDays(today, -1); counts.has(day); day = addDays(day, -1)) {
    streak += 1;
  }
  return {
    series,
    today: counts.get(today) ?? 0,
    period: series.reduce((sum, d) => sum + d.count, 0),
    total: tasks.filter((t) => t.done).length,
    streak,
  };
}

// month は 0 始まり
function monthGrid(year, month) {
  const lead = new Date(year, month, 1).getDay();
  const length = new Date(year, month + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((lead + length) / 7) * 7 }, (_, i) => {
    const day = i - lead + 1;
    return day >= 1 && day <= length ? localDate(new Date(year, month, day)) : '';
  });
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

function shortDate(day, today) {
  const date = toDate(day);
  const year = day.slice(0, 4) === today.slice(0, 4) ? '' : `${date.getFullYear()}年`;
  return `${year}${date.getMonth() + 1}月${date.getDate()}日`;
}

function dayLabel(day, today) {
  const prefix = day === today ? '今日 ' : day === addDays(today, 1) ? '明日 ' : '';
  return `${prefix}${shortDate(day, today)}（${WEEKDAYS[toDate(day).getDay()]}）`;
}

function dueLabel(due, today) {
  if (!due) return { text: '', urgent: false };
  if (due === today) return { text: '今日', urgent: true };
  const text = shortDate(due, today);
  return due < today ? { text: `期限切れ ${text}`, urgent: true } : { text, urgent: false };
}

function isTask(value) {
  return Boolean(value) && typeof value.id === 'string' && typeof value.title === 'string';
}

function normalize(t) {
  const createdAt = Number(t.createdAt) || 0;
  return {
    id: t.id,
    title: t.title,
    done: t.done === true,
    important: t.important === true,
    project: projectName(t.project),
    due: /^\d{4}-\d{2}-\d{2}$/.test(t.due) ? t.due : '',
    repeat: Object.hasOwn(REPEATS, t.repeat) ? t.repeat : '',
    repeatDay: Number.isInteger(t.repeatDay) ? t.repeatDay : 0,
    repeatWeekdays: t.repeat === 'weekly' ? cleanWeekdays(t.repeatWeekdays) : [],
    createdAt,
    doneAt: t.done === true && Number.isFinite(t.doneAt) ? t.doneAt : null,
    order: Number.isFinite(t.order) ? t.order : -createdAt,
  };
}

// 保存されていた文字列を読む。壊れた項目は除く（壊れたファイルの控えはサーバーが残す）
function parseTasks(raw) {
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data.filter(isTask).map(normalize) : [];
  } catch {
    return [];
  }
}

if (typeof module !== 'undefined') {
  module.exports = {
    localDate, addDays, createTask, toggleDone, carriedOver, completeYesterday, updateTask, removeTask, nextDue, REPEATS, repeatLabel, restoreTask, reorder, moveTask,
    projectNames, projectSummary, renameProject,
    todayTasks, inboxTasks, futureGroups, weekDays, completedTasks, stats, monthGrid, dayLabel, dueLabel,
    parseTasks,
  };
}
