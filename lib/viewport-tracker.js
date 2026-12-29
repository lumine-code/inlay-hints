const { CompositeDisposable, EditorViewport } = require("lumine");

module.exports = class ViewportTracker extends EditorViewport {
  constructor() {
    super({
      layout: true,
      isEnabled: (editor) => editor.getGrammar?.() !== lumine.grammars.nullGrammar,
    });
    this.styles = new CompositeDisposable(
      // Font and theme updates can change visible rows without scrolling.
      ...["onDidAddStyleElement", "onDidUpdateStyleElement", "onDidRemoveStyleElement"].map(
        (event) =>
          lumine.styles[event](() => {
            for (const state of this.states.values()) this.scheduleEmit(state, { ifChanged: true });
          }),
      ),
    );
  }

  observeEditor(state) {
    const { editor } = state;
    state.range = this.rangeForEditor(editor);
    state.subscriptions.add(
      editor.getBuffer().onDidChangeText(() => {
        state.bufferChanging = true;
      }),
      // Use the buffer's debounce for text changes.
      editor.onDidStopChanging(() => {
        state.bufferChanging = false;
        this.emitStale(state);
      }),
    );
  }

  viewportChanged(state, reason) {
    this.scheduleEmit(state, {
      ifChanged: reason === "layout" || reason === "initial",
      whileChanging: reason === "scroll",
    });
  }

  hiddenCommandRange(editor) {
    const element = editor.getElement();
    if (!element.isConnected || element.isVisible()) return null;
    const last = editor.getBuffer().getLastRow();
    const [start, end] = this.states.get(editor)?.range ?? [0, 0];
    return [Math.min(start, last), Math.min(end, last)];
  }

  deferHiddenRefresh(editor) {
    const element = editor.getElement();
    // Keep the initial fallback for editors that have not been attached.
    // An inactive tab, in contrast, already has a tracker to replay the
    // invalidation after it becomes visible.
    if (!element.isConnected || element.isVisible()) return false;
    const state = this.states.get(editor);
    if (!state) return false;
    this.scheduleEmit(state);
    return true;
  }

  dispose() {
    this.styles.dispose();
    super.dispose();
  }
};
