'use strict';

// iPhone版の読み書き。保存先はこの端末の中（localStorage）。store.js と同じ使い方

const LOCAL_KEY = 'task-app.tasks';

function createStore({ storage } = {}) {
  let version = 'none';
  let pending = null;
  const target = () => storage ?? window.localStorage;
  const current = () => target().getItem(LOCAL_KEY);

  async function read() {
    const raw = current();
    return { raw, version: raw ?? 'none' };
  }

  function adopt(next) {
    version = next;
    pending = null;
  }

  async function flush() {
    if (pending === null) return 'saved';
    try {
      if ((current() ?? 'none') !== version) {
        pending = null;
        return 'conflict';
      }
      target().setItem(LOCAL_KEY, pending);
    } catch {
      return 'error';
    }
    version = pending;
    pending = null;
    return 'saved';
  }

  function save(tasks) {
    pending = JSON.stringify(tasks);
    return flush();
  }

  return {
    read,
    adopt,
    save,
    flush,
    get version() { return version; },
    get unsaved() { return pending !== null; },
    messages: {
      load: 'タスクを読み込めません。Safariのプライベートブラウズを解除して開き直してください。',
      save: '保存できませんでした。iPhoneの空き容量を確認してください。',
    },
  };
}

if (typeof module !== 'undefined') module.exports = { createStore, LOCAL_KEY };
