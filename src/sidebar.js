'use strict';

class Sidebar {
  constructor({ media, render, usage, mcp, handle, trusted, usageError }) {
    this.media = media;
    this.render = render;
    this.usage = usage;
    this.mcp = mcp;
    this.handle = handle;
    this.trusted = trusted;
    this.usageError = usageError;
    this.listeners = [];
    this.resetting = false;
  }

  get visible() {
    return !!this.view?.visible;
  }

  send(message) {
    if (this.visible) this.view.webview.postMessage(message);
  }

  showPanels() {
    if (!this.visible || !this.ready) return;
    if (this.resetting) {
      this.deferred = true;
      return;
    }
    this.mcp.show();
    this.usage.show();
  }

  hidePanels() {
    this.deferred = false;
    this.mcp.hide();
    this.usage.hide();
  }

  finishReset() {
    this.resetting = false;
    if (this.deferred) this.showPanels();
    this.deferred = false;
  }

  receive(message) {
    if (!message) return;
    if (message.action === 'usageReady') {
      this.ready = true;
      return this.showPanels();
    }
    if (this.resetting || !this.visible) return;
    switch (message.action) {
      case 'mcpView':
      case 'mcpRefresh':
      case 'mcpFolder':
        if (this.trusted()) return this.mcp.handle(message);
        return;
      case 'usageRefresh':
      case 'usageView':
        return this.usage.handle(message).catch(this.usageError);
      default:
        return this.handle(message);
    }
  }

  reload() {
    if (!this.view) return;
    this.deferred = false;
    this.ready = false;
    const { webview } = this.view;
    webview.html = this.render(webview);
  }

  resolveWebviewView(view) {
    this.detach();
    this.view = view;
    const { webview } = view;
    webview.options = { enableScripts: true, localResourceRoots: [this.media] };
    this.listeners.push(
      webview.onDidReceiveMessage(message => {
        if (this.view === view) return this.receive(message);
      }),
      view.onDidChangeVisibility(() => {
        if (this.view !== view) return;
        if (!this.visible) return this.hidePanels();
        this.handle({ action: 'focus' });
        this.showPanels();
      }),
      view.onDidDispose(() => {
        if (this.view === view) this.detach();
      })
    );
    this.reload();
  }

  detach() {
    if (!this.view) return;
    this.view = undefined;
    this.ready = false;
    for (const listener of this.listeners.splice(0)) listener.dispose();
    this.hidePanels();
  }

  dispose() {
    this.detach();
  }
}

module.exports = { Sidebar };
