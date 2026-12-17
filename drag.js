'use strict';

// ドラッグ＆ドロップ。つかんだタスクは指やマウスに付いて動き、周りのタスクがよける。
// 落とせる場所: [data-drop] の中の ul と、下（PCは左）の「Inbox」「今日」「未来」タブ

let activeDrag = null;

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASING = 'cubic-bezier(0.2, 0, 0, 1)';

function slideFrom(node, box, duration = 180) {
  const now = node.getBoundingClientRect();
  const [dx, dy] = [box.left - now.left, box.top - now.top];
  if ((!dx && !dy) || reduceMotion()) return;
  node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration, easing: EASING });
}

// 並びを変え、位置が変わった行を滑らせる
function flip(lists, change) {
  const nodes = [...new Set(lists)].flatMap((list) => [...list.children]);
  const before = new Map(nodes.map((n) => [n, n.getBoundingClientRect()]));
  change();
  for (const [node, box] of before) slideFrom(node, box);
}

const isDragging = () => activeDrag !== null;
const cancelDrag = () => activeDrag?.cancel();

// onDrop には { tab } か { zone, ids } を渡す
function dragStart(event, row, onDrop) {
  if (event.button !== 0 || activeDrag) return;
  const start = { x: event.clientX, y: event.clientY };
  let point = start;
  let ghost = null; // 指に付いて動く写し
  let gap = null; // 落とす位置を示す空き
  let tabTarget = null;
  let frame = 0;

  function begin() {
    const box = row.getBoundingClientRect();
    ghost = row.cloneNode(true);
    ghost.classList.add('ghost');
    Object.assign(ghost.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    gap = document.createElement('li');
    gap.className = 'gap';
    gap.style.height = `${box.height}px`;
    row.before(gap);
    // 行は画面の中に残したまま隠す（外すと、指の操作が途切れる端末がある）
    row.classList.add('lifted');
    document.body.append(ghost);
    document.body.classList.add('is-dragging');
    frame = requestAnimationFrame(tick);
  }

  function autoScroll() {
    const speed = (distance) => Math.ceil(Math.min(Math.max(distance, 0), 60) / 4);
    window.scrollBy(0, speed(point.y - (window.innerHeight - 110)) - speed(60 - point.y));
    const board = document.querySelector('.board');
    if (!board) return;
    const box = board.getBoundingClientRect();
    board.scrollLeft += speed(point.x - (box.right - 70)) - speed(box.left + 70 - point.x);
  }

  function place() {
    const hit = document.elementFromPoint(point.x, point.y);
    const nextTab = hit?.closest('.tabs [data-tab="inbox"], .tabs [data-tab="today"], .tabs [data-tab="future"]');
    const usable = nextTab && !nextTab.hasAttribute('aria-current') ? nextTab : null;
    if (usable !== tabTarget) {
      tabTarget?.classList.remove('drop-target');
      usable?.classList.add('drop-target');
      tabTarget = usable;
    }
    const zone = hit?.closest('[data-drop]');
    if (tabTarget || !zone) return;
    const list = zone.querySelector('ul');
    const top = list.getBoundingClientRect().top;
    // 滑っている途中の見た目ではなく、本来の位置で比べる
    const next = [...list.children].find((n) => n !== row && n !== gap && point.y < top + n.offsetTop + n.offsetHeight / 2) ?? null;
    let current = gap.nextElementSibling;
    if (current === row) current = row.nextElementSibling;
    if (gap.parentElement === list && current === next) return;
    flip([gap.parentElement, list], () => list.insertBefore(gap, next));
  }

  function tick() {
    ghost.style.transform = `translate(${point.x - start.x}px, ${point.y - start.y}px)`;
    autoScroll();
    place();
    frame = requestAnimationFrame(tick);
  }

  function cleanup() {
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', abort);
    window.removeEventListener('keydown', escape, true);
    tabTarget?.classList.remove('drop-target');
    ghost?.remove();
    gap?.remove();
    row.classList.remove('lifted');
    document.body.classList.remove('is-dragging');
    activeDrag = null;
  }

  function move(e) {
    if (e.pointerId !== event.pointerId) return;
    point = { x: e.clientX, y: e.clientY };
    // 少し動くまではクリックとして扱う
    if (!ghost && Math.hypot(point.x - start.x, point.y - start.y) > 5) begin();
  }

  function up(e) {
    if (e.pointerId !== event.pointerId) return;
    if (!ghost) return cleanup();
    point = { x: e.clientX, y: e.clientY };
    ghost.style.transform = `translate(${point.x - start.x}px, ${point.y - start.y}px)`;
    place();
    const from = ghost.getBoundingClientRect();
    const id = row.dataset.id;
    const result = tabTarget
      ? { tab: tabTarget.dataset.tab }
      : {
        zone: gap.closest('[data-drop]'),
        ids: [...gap.parentElement.children].filter((n) => n !== row).map((n) => (n === gap ? id : n.dataset.id)),
      };
    cleanup();
    // ドラッグの終わりに起きるクリックで、編集が開かないようにする
    const swallow = (click) => { click.stopPropagation(); click.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    onDrop(result);
    const moved = document.querySelector(`li[data-id="${CSS.escape(id)}"]`);
    if (moved) slideFrom(moved, from, 200);
  }

  const abort = (e) => { if (e.pointerId === event.pointerId) cleanup(); };
  const escape = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    cleanup();
  };

  activeDrag = { cancel: cleanup };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', abort);
  window.addEventListener('keydown', escape, true);
}
