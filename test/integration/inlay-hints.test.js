const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const setFixtureText = require("../helpers/set-fixture-text");
const os = require("os");
const path = require("path");
const { CompositeDisposable, Emitter } = require("lumine");

const packageRoot = path.join(__dirname, "../..");

// Flushes pending microtasks so the fetch chains settle without advancing the
// fake clock.
async function microtasks(count = 40) {
  for (let i = 0; i < count; i++) await Promise.resolve();
}

const hintAt = (row, column, label, extra = {}) => ({
  position: [row, column],
  label,
  ...extra,
});

describe("inlay-hints", () => {
  // Analysis fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let mainModule, manager, editor, disposables;

  const stateFor = () => manager.states.get(editor);
  const entries = () => [...stateFor().hints.values()];
  const wholeBuffer = () => [0, editor.getBuffer().getLastRow()];

  beforeEach(async () => {
    const workspaceElement = lumine.workspace.getElement();
    workspaceElement.style.width = "800px";
    workspaceElement.style.height = "400px";
    globalThis.attachToDOM(workspaceElement);
    disposables = new CompositeDisposable();
    lumine.notifications.clear();

    editor = await lumine.workspace.open(path.join(os.tmpdir(), "inlay-hints-example.js"));
    await setFixtureText(editor, "const sum = add(first, second);\n\nlet x = 5;\n");

    const pack = await lumine.packages.activatePackage(packageRoot);
    mainModule = pack.mainModule;
    manager = mainModule.manager;
    lumine.config.set("inlay-hints.enabled", true);
    lumine.config.set("inlay-hints.maxLabelLength", 48);
    await microtasks();
  });

  afterEach(async () => {
    disposables.dispose();
    await lumine.packages.deactivatePackage("inlay-hints");
    for (const open of lumine.workspace.getTextEditors()) open.destroy();
  });

  // A provider following the inlay-hints.provider contract: `grammarScopes` is
  // a getter, and `inlayHints` answers for the row range it is handed.
  function addProvider({ inlayHints, priority } = {}) {
    const emitter = new Emitter();
    const provider = {
      get grammarScopes() {
        return [editor.getGrammar().scopeName];
      },
      priority,
      inlayHints,
      onDidInvalidate: (fn) => emitter.on("invalidate", fn),
      invalidate: (event) => emitter.emit("invalidate", event),
    };
    disposables.add(mainModule.consumeInlayHints(provider));
    return provider;
  }

  it("clears hints and suspends providers for None until a grammar is selected", async (t) => {
    const grammar = editor.getGrammar();
    const inlayHints = t.mock.fn(globalThis.mockResult.value([hintAt(0, 11, ": number")]));
    addProvider({ inlayHints });
    await microtasks();
    assert.equal(entries().length, 1);
    const calls = inlayHints.mock.callCount();
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.equal(lumine.commands.canDispatch(editor.getElement(), "inlay-hints:refresh"), false);
    await manager.fetch(stateFor(), wholeBuffer());
    assert.deepEqual(entries(), []);
    assert.equal(inlayHints.mock.callCount(), calls);
    editor.setGrammar(grammar);
    await microtasks();
    assert.ok(inlayHints.mock.callCount() > calls);
    assert.equal(entries().length, 1);
  });

  it("renders labels through the CSS custom property, skipping empty lines", async () => {
    addProvider({
      inlayHints: () => [hintAt(0, 11, ": number", { paddingLeft: true }), hintAt(1, 0, "skipped")],
    });
    await microtasks();
    const span = editor.getElement().querySelector(".line .inlay-hints");
    assert.notEqual(span, null);
    assert.equal(span.style.getPropertyValue("--inlay-hints-text"), '": number"');
    assert.equal(span.classList.contains("inlay-hints-pad-left"), true);
    assert.equal(span.classList.contains("inlay-hints-pad-right"), false);
    // The hint on the empty line cannot span a character and is dropped.
    assert.equal(stateFor().hints.size, 1);
  });

  it("uses the ::after variant for hints at the end of a line", async () => {
    addProvider({ inlayHints: () => [hintAt(2, 10, " -> int")] });
    await microtasks();
    const span = editor.getElement().querySelector(".line .inlay-hints-after");
    assert.notEqual(span, null);
    assert.equal(span.style.getPropertyValue("--inlay-hints-after-text"), '" -> int"');
    assert.equal(entries()[0].marker.getBufferRange().toString(), "[(2, 9) - (2, 10)]");
  });

  it("keeps inline and end-of-line hints aligned with the line numbers", async () => {
    const element = editor.getElement();
    element.style.fontSize = "14px";
    element.style.lineHeight = "21px";
    element.component.measureDimensions();
    element.component.updateSync();
    addProvider({ inlayHints: () => [hintAt(0, 11, ": number"), hintAt(2, 10, " -> int")] });
    await microtasks();

    for (const selector of [".inlay-hints", ".inlay-hints-after"]) {
      const hint = element.querySelector(`.line ${selector}`);
      assert.ok(hint.getBoundingClientRect().width > editor.getDefaultCharWidth());
    }
    for (const row of [0, 1, 2, 3]) {
      const line = element.querySelector(`.line[data-screen-row="${row}"]`);
      const number = element.querySelector(`.line-number[data-screen-row="${row}"]`);
      const { top, height } = line.getBoundingClientRect();
      assert.equal(height, editor.getLineHeightInPixels());
      assert.equal(top, number.getBoundingClientRect().top);
    }
  });

  it("truncates labels beyond maxLabelLength", async () => {
    lumine.config.set("inlay-hints.maxLabelLength", 5);
    addProvider({ inlayHints: () => [hintAt(0, 6, "abcdefgh")] });
    await microtasks();
    assert.equal(entries()[0].properties.style["--inlay-hints-text"], JSON.stringify("abcde…"));
  });

  it("reuses markers and decoration properties across identical refetches", async () => {
    const calls = [];
    const provider = addProvider({
      inlayHints: (fetchEditor, range) => {
        calls.push(range);
        return [hintAt(0, 11, ": number"), hintAt(2, 4, "x:")];
      },
    });
    await microtasks();
    const state = stateFor();
    const before = new Map(state.hints);
    assert.equal(before.size, 2);
    provider.invalidate();
    await microtasks();
    assert.equal(calls.length, 2);
    assert.equal(state.hints.size, 2);
    for (const [key, entry] of state.hints) {
      assert.equal(entry, before.get(key));
      assert.ok(Object.isFrozen(entry.properties.style));
      assert.equal(entry.marker.isDestroyed(), false);
    }
  });

  it("publishes new immutable styles for changed labels without altering a previous paint", async () => {
    let label = ": first";
    const provider = addProvider({
      inlayHints: () => [hintAt(0, 11, label), hintAt(2, 10, label)],
    });
    await microtasks();
    const original = entries().map(({ properties }) => properties.style);
    label = ": next";
    provider.invalidate();
    await microtasks();
    const current = entries().map(({ properties }) => properties.style);
    assert.equal(current.length, 2);
    for (const key of ["--inlay-hints-text", "--inlay-hints-after-text"]) {
      const before = original.find((style) => key in style);
      const after = current.find((style) => key in style);
      assert.ok(Object.isFrozen(before) && Object.isFrozen(after));
      assert.equal(before[key], '": first"');
      assert.equal(after[key], '": next"');
    }
  });

  it("destroys stale hints inside the fetched range only", async () => {
    let hints = [hintAt(0, 11, ": number"), hintAt(2, 4, "x:")];
    addProvider({ inlayHints: () => hints });
    await microtasks();
    const state = stateFor();
    const keep = entries().find((entry) => entry.marker.getStartBufferPosition().row === 2);
    hints = [];
    // What the viewport tracker calls once only the first rows are on screen.
    manager.fetch(state, [0, 1]);
    await microtasks();
    assert.equal(state.hints.size, 1);
    assert.equal(entries()[0], keep);
  });

  it("drops every hint of a provider that declines, wherever it sits", async () => {
    let hints = [hintAt(0, 11, ": number"), hintAt(2, 4, "x:")];
    addProvider({ inlayHints: () => hints });
    await microtasks();
    assert.equal(stateFor().hints.size, 2);
    hints = null;
    manager.fetch(stateFor(), [0, 1]);
    await microtasks();
    assert.equal(stateFor().hints.size, 0);
  });

  it("keeps the hints on screen when a provider fails transiently", async () => {
    let fail = false;
    const provider = addProvider({
      inlayHints: () => {
        if (fail) return Promise.reject(new Error("reindexing"));
        return [hintAt(0, 11, ": number")];
      },
    });
    await microtasks();
    const before = entries()[0];
    fail = true;
    provider.invalidate();
    await microtasks();
    assert.equal(entries().length, 1);
    assert.equal(entries()[0], before);
    assert.equal(before.marker.isDestroyed(), false);
  });

  it("merges the hints of every provider, rendering a duplicate once", async () => {
    addProvider({ inlayHints: () => [hintAt(0, 11, ": number"), hintAt(0, 16, "first:")] });
    const second = addProvider({
      priority: 2,
      inlayHints: () => [hintAt(0, 11, ": number"), hintAt(2, 4, "x:")],
    });
    await microtasks();
    const state = stateFor();
    assert.equal(state.hints.size, 3);
    // The higher-priority provider is asked first, so it owns the shared hint.
    const shared = [...state.hints].find(([key]) => key.startsWith("0:11:"))[1];
    assert.equal(shared.provider, second);
  });

  it("fetches for a provider registered after the editor was open", async () => {
    assert.equal(stateFor().hints.size, 0);
    addProvider({ inlayHints: () => [hintAt(0, 11, ": number")] });
    await microtasks();
    assert.equal(stateFor().hints.size, 1);
  });

  it("drops the hints of a provider whose subscription is disposed", async () => {
    const subscription = mainModule.consumeInlayHints({
      get grammarScopes() {
        return [editor.getGrammar().scopeName];
      },
      inlayHints: () => [hintAt(0, 11, ": number")],
    });
    await microtasks();
    assert.equal(stateFor().hints.size, 1);
    subscription.dispose();
    await microtasks();
    assert.equal(stateFor().hints.size, 0);
  });

  it("honors a per-language scoped disable without asking the provider", async () => {
    const rootScope = editor.getRootScopeDescriptor().getScopesArray()[0];
    lumine.config.set("inlay-hints.enabled", false, { scopeSelector: `.${rootScope}` });
    const calls = [];
    addProvider({
      inlayHints: (...args) => {
        calls.push(args);
        return [hintAt(0, 11, ": n")];
      },
    });
    await microtasks();
    assert.equal(calls.length, 0);
    assert.equal(stateFor().hints.size, 0);
  });

  it("reacts immediately to a scoped-only setting change", async () => {
    addProvider({ inlayHints: () => [hintAt(0, 11, ": number")] });
    await microtasks();
    assert.equal(stateFor().hints.size, 1);

    const rootScope = editor.getRootScopeDescriptor().getScopesArray()[0];
    lumine.config.set("inlay-hints.enabled", false, { scopeSelector: `.${rootScope}` });
    await microtasks();
    assert.equal(stateFor().hints.size, 0);
  });

  describe("the commands", () => {
    it("toggles the global setting and refetches", async () => {
      addProvider({ inlayHints: () => [hintAt(0, 11, ": number")] });
      await microtasks();
      assert.equal(stateFor().hints.size, 1);
      lumine.commands.dispatch(lumine.workspace.getElement(), "inlay-hints:toggle");
      await microtasks();
      assert.equal(lumine.config.get("inlay-hints.enabled"), false);
      assert.equal(stateFor().hints.size, 0);
    });

    it("warns when the language keeps a setting of its own", async () => {
      const rootScope = editor.getRootScopeDescriptor().getScopesArray()[0];
      lumine.config.set("inlay-hints.enabled", true, { scopeSelector: `.${rootScope}` });
      lumine.commands.dispatch(lumine.workspace.getElement(), "inlay-hints:toggle");
      await microtasks();
      const [notification] = lumine.notifications.getNotifications();
      assert.equal(notification.getType(), "warning");
      assert.ok(notification.getMessage().includes("stay on for this language"));
    });

    it("refreshes the active editor", async () => {
      const calls = [];
      addProvider({
        inlayHints: () => {
          calls.push(true);
          return [];
        },
      });
      await microtasks();
      const before = calls.length;
      lumine.commands.dispatch(editor.getElement(), "inlay-hints:refresh");
      await microtasks();
      assert.equal(calls.length, before + 1);
    });

    it("refreshes the editor that dispatched the command", async () => {
      const calls = [];
      addProvider({
        inlayHints: (target) => {
          calls.push(target);
          return [];
        },
      });
      await lumine.workspace.open(path.join(os.tmpdir(), "inlay-hints-other.js"));
      await microtasks();
      calls.length = 0;
      lumine.commands.dispatch(editor.getElement(), "inlay-hints:refresh");
      await microtasks();
      assert.equal(calls.length, 1);
      assert.ok(calls[0] === editor);
    });

    it("refreshes a deliberately targeted hidden editor without measuring it", async (t) => {
      const calls = [];
      let label = ": first";
      addProvider({
        inlayHints: (target, range) => {
          if (target !== editor) return [];
          calls.push(range);
          return [hintAt(0, 2, label)];
        },
      });
      await microtasks();
      const previous = calls.at(-1);
      const other = await lumine.workspace.open();
      await conditionPromise(() => !editor.getElement().isVisible(), "inactive tab");
      const read = t.mock.method(editor, "getVisibleBufferRowRange");
      calls.length = 0;
      label = ": next";
      lumine.commands.dispatch(editor.getElement(), "inlay-hints:refresh");
      await microtasks();
      assert.deepEqual(calls, [previous]);
      assert.equal(read.mock.callCount(), 0);
      assert.equal(entries()[0].label, label);
      assert.ok(lumine.workspace.getActiveTextEditor() === other);
    });

    it("explains why a disabled editor cannot be refreshed", () => {
      lumine.config.set("inlay-hints.enabled", false);
      lumine.commands.dispatch(editor.getElement(), "inlay-hints:refresh");
      const [notification] = lumine.notifications.getNotifications();
      assert.equal(notification.getType(), "warning");
      assert.ok(notification.getMessage().includes("disabled for this language"));
    });

    it("explains why a file without a provider cannot be refreshed", () => {
      lumine.commands.dispatch(editor.getElement(), "inlay-hints:refresh");
      const [notification] = lumine.notifications.getNotifications();
      assert.equal(notification.getType(), "warning");
      assert.ok(notification.getMessage().includes("No inlay hints provider"));
    });
  });

  // The renderer resolves a point on a label to the column the label decorates
  // all by itself: `screenPositionForPixelPosition` asks `caretRangeFromPoint`,
  // which lands in a real text node on the line. So this package installs no
  // mousedown handling of its own, and pressing on a label starts an ordinary
  // drag-selection like pressing anywhere else does.
  it("leaves a press on a hint label to the renderer, which resolves it to the anchor", async () => {
    // The labels are pseudo-element content and occupy no space until this
    // package's own stylesheet is loaded.
    const styles = lumine.themes.requireStylesheet(
      path.join(__dirname, "../..", "styles", "main.css"),
    );
    try {
      addProvider({ inlayHints: () => [hintAt(0, 11, ": number"), hintAt(2, 10, " -> int")] });
      await microtasks();
      const element = editor.getElement();
      const { component } = element;
      const linesRect = component.refs.lineTiles.getBoundingClientRect();
      const cases = [
        { selector: ".inlay-hints", row: 0, column: 11, atEnd: false },
        { selector: ".inlay-hints-after", row: 2, column: 10, atEnd: true },
      ];
      for (const { selector, row, column, atEnd } of cases) {
        const span = element.querySelector(`.line ${selector}`);
        assert.notEqual(span, null);
        // The label occupies the side of the decorated span the character does
        // not: ::before runs from the span's left edge up to the character,
        // ::after from the character's right edge to the span's.
        const spanRect = span.getBoundingClientRect();
        const anchor = component.pixelPositionForScreenPosition({ row, column });
        const charEdge = linesRect.left + anchor.left;
        const from = atEnd ? charEdge : spanRect.left;
        const to = atEnd ? spanRect.right : charEdge;
        const clientY = linesRect.top + anchor.top + component.getLineHeight() / 2;
        // Pixels the label draws that no character occupies...
        assert.ok(to - from > component.getBaseCharacterWidth());
        // ...every one of which names the column the hint is anchored to.
        for (const clientX of [from + 1, (from + to) / 2, to - 1]) {
          const pixelPosition = component.pixelPositionForMouseEvent({ clientX, clientY });
          assert.deepEqual(component.screenPositionForPixelPosition(pixelPosition).toArray(), [
            row,
            column,
          ]);
        }

        editor.setCursorBufferPosition([1, 0]);
        const event = new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          detail: 1,
          clientX: (from + to) / 2,
          clientY,
        });
        span.dispatchEvent(event);
        window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        assert.deepEqual(editor.getCursorBufferPosition().toArray(), [row, column]);
        // Nothing swallows the press, so it still begins a drag-selection.
        assert.equal(event.defaultPrevented, false);
      }
    } finally {
      styles.dispose();
    }
  });

  it("asks for the rows the viewport tracker reports", async () => {
    const calls = [];
    addProvider({
      inlayHints: (fetchEditor, range) => {
        calls.push(range);
        return [];
      },
    });
    await microtasks();
    assert.deepEqual(calls[calls.length - 1], wholeBuffer());
  });
});

describe("ViewportTracker", () => {
  let editor, viewportTracker, ViewportTracker;

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    ViewportTracker = require("../../lib/viewport-tracker");
    const workspaceElement = lumine.workspace.getElement();
    workspaceElement.style.width = "800px";
    workspaceElement.style.height = "400px";
    globalThis.attachToDOM(workspaceElement);
    editor = await lumine.workspace.open(path.join(os.tmpdir(), "viewport-tracker-example.js"));
    await setFixtureText(editor, "x\n".repeat(300));
  });

  afterEach(() => {
    viewportTracker?.dispose();
    for (const open of lumine.workspace.getTextEditors()) open.destroy();
  });

  it("emits a clamped buffer-row range once scrolling settles", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    viewportTracker = new ViewportTracker();
    viewportTracker.watchEditor(editor);
    const events = [];
    viewportTracker.onDidBecomeStale((event) => events.push(event));
    const element = editor.getElement();
    element.setScrollTop(100 * element.component.getLineHeight());
    assert.equal(events.length, 0);
    t.mock.timers.tick(150);
    assert.equal(events.length, 1);
    assert.equal(events[0].editor, editor);
    const [start, end] = events[0].range;
    assert.equal(start, Math.max(0, editor.getFirstVisibleScreenRow() - 50));
    assert.equal(end, Math.min(300, editor.getLastVisibleScreenRow() + 50));
    assert.ok(start > 0);
  });

  it("reports the top of the buffer for an editor that has never been rendered", async () => {
    viewportTracker = new ViewportTracker();
    // An editor opened in a background tab reports no visible rows, and
    // converting that to a screen position throws on an invalid Point.
    const hidden = await lumine.workspace.buildTextEditor();
    hidden.setText("x\n".repeat(300));
    assert.ok(!(hidden.getFirstVisibleScreenRow() > 0));
    const [start, end] = viewportTracker.rangeForEditor(hidden);
    assert.equal(start, 0);
    assert.equal(Number.isFinite(end), true);
    assert.ok(end > 0);
    hidden.destroy();
  });

  it("emits when the buffer stops changing", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    viewportTracker = new ViewportTracker();
    viewportTracker.watchEditor(editor);
    const events = [];
    viewportTracker.onDidBecomeStale((event) => events.push(event));
    editor.setTextInBufferRange(
      [
        [0, 0],
        [0, 0],
      ],
      "y",
    );
    t.mock.timers.tick(editor.getBuffer().stoppedChangingDelay + 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].range[0], 0);
  });
});
