// 在页面代码之前绑定。只消费本窗口标题栏上的真实手势，不向软件提供 Tauri 命令。
(server => {
  if (window !== window.top) return;
  let action = '';
  Object.defineProperty(window, 'traaFrame', { value: Object.freeze({
    server,
    take() {
      const value = action;
      action = '';
      return value;
    },
  }) });

  const notify = window.fetch.bind(window);
  function request(value) {
    action = value;
    void notify('/_window-gesture', { method: 'POST' });
  }
  window.addEventListener('mousedown', event => {
    if (!event.isTrusted || event.button !== 0 || !event.target.matches('header[data-window-bar]')) return;
    request(event.detail === 2 ? 'maximize' : 'drag');
  }, true);
  window.addEventListener('click', event => {
    if (!event.isTrusted || event.button !== 0) return;
    const control = event.target.closest('header[data-window-bar] [data-window-action]');
    if (control) request(control.dataset.windowAction);
  }, true);
})
