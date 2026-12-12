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

  dispose() {
    this.styles.dispose();
    super.dispose();
  }
};
