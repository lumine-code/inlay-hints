const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const setFixtureText = require("../helpers/set-fixture-text");
const os = require("node:os");
const path = require("node:path");

describe("ViewportTracker layout changes", () => {
  // Analysis fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    const grammarPackage = await lumine.packages.activatePackage("language-text");
    await grammarPackage.resourceLoadPromise;
  });

  let editor, element, tracker, events, styles;

  beforeEach(async () => {
    const workspaceElement = lumine.workspace.getElement();
    workspaceElement.style.width = "800px";
    workspaceElement.style.height = "400px";
    globalThis.attachToDOM(workspaceElement);
    editor = await lumine.workspace.open(path.join(os.tmpdir(), "inlay-hints-layout.js"));
    element = editor.getElement();
    element.setUpdatedSynchronously(true);
    await setFixtureText(editor, "x\n".repeat(300));
    events = [];
  });

  afterEach(async () => {
    styles?.dispose();
    styles = null;
    await lumine.packages.deactivatePackage("inlay-hints");
    tracker = null;
    for (const open of lumine.workspace.getTextEditors()) open.destroy();
  });

  async function track() {
    const pack = await lumine.packages.activatePackage(path.join(__dirname, "../.."));
    tracker = pack.mainModule.manager.tracker;
    tracker.onDidBecomeStale((event) => events.push(event));
    return pack.mainModule;
  }

  function resizeViewport(height) {
    const component = element.getComponent();
    component.refs.clientContainer.style.height = `${height}px`;
    component.didResize();
  }

  it("uses one editor subscription and releases the viewport on editor destruction", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const discovery = t.mock.method(lumine.workspace, "observeTextEditors");
    const destruction = t.mock.method(editor, "onDidDestroy");
    const { manager } = await track();
    assert.equal(discovery.mock.callCount(), 1);
    assert.equal(destruction.mock.callCount(), 1);

    const viewport = tracker.states.get(editor);
    resizeViewport(600);
    assert.notEqual(viewport.timer, null);
    editor.destroy();
    assert.equal(manager.states.has(editor), false);
    assert.equal(tracker.states.has(editor), false);
    assert.equal(viewport.timer, null);
    t.mock.timers.tick(150);
    assert.deepEqual(events, []);
  });

  it("ignores an editor destroyed by an earlier workspace observer", async () => {
    const retired = lumine.workspace.buildTextEditor();
    const destroyOnArrival = lumine.workspace.observeTextEditors((target) => {
      if (target === retired) target.destroy();
    });
    try {
      const { manager } = await track();
      // The pane also observes that the item disappeared during registration.
      assert.throws(
        () => lumine.workspace.getActivePane().addItem(retired),
        (error) => error.code === "ITEM_UNAVAILABLE",
      );

      assert.equal(retired.isDestroyed(), true);
      assert.equal(manager.states.has(retired), false);
      assert.equal(tracker.states.has(retired), false);
    } finally {
      destroyOnArrival.dispose();
      retired.destroy();
    }
  });

  it("refetches newly exposed rows after folding without scrolling", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await track();
    const before = tracker.rangeForEditor(editor);
    editor.foldBufferRange([
      [0, 1],
      [200, 1],
    ]);
    assert.ok(editor.getElement().getScrollTop() === 0);
    assert.ok(events.length === 0);
    t.mock.timers.tick(150);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].range, tracker.rangeForEditor(editor));
    assert.ok(events[0].range[1] > before[1]);
  });

  it("refetches when unwrapping exposes a different row range", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    editor.setText(`${"x".repeat(400)}\n`.repeat(300));
    editor.setSoftWrapped(true);
    t.mock.timers.tick(editor.getBuffer().stoppedChangingDelay + 1);
    await track();
    const before = tracker.rangeForEditor(editor);
    editor.setSoftWrapped(false);
    assert.ok(editor.getElement().getScrollTop() === 0);
    t.mock.timers.tick(150);
    assert.equal(events.length, 1);
    assert.ok(events[0].range[1] > before[1]);
  });

  it("asks the provider for newly visible rows on a scroll geometry change", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const mainModule = await track();
    lumine.config.set("inlay-hints.enabled", true);
    const request = t.mock.fn(
      ((value) => () => {
        return value;
      })([]),
    );
    const provider = mainModule.consumeInlayHints({ inlayHints: request });
    const before = tracker.rangeForEditor(editor);
    request.mock.resetCalls();
    try {
      resizeViewport(2000);
      assert.ok(element.getScrollTop() === 0);
      assert.equal(request.mock.callCount(), 0);
      t.mock.timers.tick(150);
      assert.equal(events.length, 1);
      assert.ok(events[0].range[1] > before[1]);
      assert.equal(request.mock.callCount(), 1);
      assert.deepEqual(request.mock.calls.at(-1).arguments.slice(0, 2), [editor, events[0].range]);
    } finally {
      provider.dispose();
    }
  });

  it("coalesces simultaneous geometry and scroll notifications into one fetch", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await track();
    resizeViewport(600);
    element.setScrollTop(100 * element.component.getLineHeight());
    t.mock.timers.tick(150);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].range, tracker.rangeForEditor(editor));
  });

  it("waits for the last scroll before requesting its range", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await track();
    const lineHeight = element.component.getLineHeight();
    element.setScrollTop(80 * lineHeight);
    t.mock.timers.tick(100);
    element.setScrollTop(160 * lineHeight);

    t.mock.timers.tick(50);
    assert.deepEqual(events, []);
    t.mock.timers.tick(100);
    assert.deepEqual(
      events.map(({ range }) => range),
      [tracker.rangeForEditor(editor)],
    );
    assert.ok(events[0].range[0] > 50);
  });

  it("refetches when a font stylesheet exposes more unwrapped rows", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await track();
    const before = tracker.rangeForEditor(editor);
    styles = lumine.styles.addStyleSheet("lumine-text-editor { font-size: 8px; line-height: 1; }", {
      priority: 1000,
    });
    editor.getElement().component.updateSync();
    assert.ok(editor.getElement().getScrollTop() === 0);
    t.mock.timers.tick(150);
    assert.equal(events.length, 1);
    assert.ok(events[0].range[1] > before[1]);
  });

  it("defers hidden style and text updates until a reveal with the same range", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    // setText leaves the caret at EOF. Edit the visible prefix so revealing
    // the caret cannot scroll the editor to a different part of the buffer.
    editor.setCursorBufferPosition([0, 0], { autoscroll: false });
    await track();
    const before = tracker.rangeForEditor(editor);
    const component = element.getComponent();
    element.style.display = "none";
    component.didHide();
    const readRange = t.mock.method(editor, "getVisibleBufferRowRange");
    styles = lumine.styles.addStyleSheet("lumine-text-editor { opacity: 1; }", {
      priority: 1000,
    });
    editor.insertText("y");
    assert.equal(editor.lineTextForBufferRow(0), "yx");
    t.mock.timers.tick(editor.getBuffer().stoppedChangingDelay + 1);
    assert.ok(events.length === 0);
    assert.equal(readRange.mock.callCount(), 0);
    element.style.removeProperty("display");
    component.didShow();
    assert.ok(events.length === 0);
    t.mock.timers.tick(150);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].range, before);
  });

  it("fetches the fallback range before attachment and defers viewport checks until reveal", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const workspaceElement = lumine.workspace.getElement();
    workspaceElement.remove();
    assert.equal(element.isVisible(), false);
    const geometry = t.mock.method(element, "onDidChangeScrollGeometry");
    t.mock.method(
      editor,
      "getFirstVisibleScreenRow",
      ((value) => () => {
        return value;
      })(Number.NaN),
    );
    t.mock.method(
      editor,
      "getLastVisibleScreenRow",
      ((value) => () => {
        return value;
      })(Number.NaN),
    );
    const mainModule = await track();
    lumine.config.set("inlay-hints.enabled", true);
    const request = t.mock.fn(
      ((value) => () => {
        return value;
      })([]),
    );
    const provider = mainModule.consumeInlayHints({ inlayHints: request });
    try {
      assert.deepEqual(request.mock.calls.at(-1).arguments.slice(0, 2), [editor, [0, 50]]);
      assert.equal(geometry.mock.callCount(), 0);
      styles = lumine.styles.addStyleSheet("lumine-text-editor { opacity: 1; }", {
        priority: 1000,
      });
      assert.equal(tracker.states.get(editor).timer, null);

      globalThis.attachToDOM(workspaceElement);
      assert.equal(geometry.mock.callCount(), 1);
      editor.getFirstVisibleScreenRow.mock.mockImplementation(() => 150);
      editor.getLastVisibleScreenRow.mock.mockImplementation(() => 170);
      assert.ok(events.length === 0);
      t.mock.timers.tick(150);
      assert.equal(events.length, 1);
      assert.deepEqual(events[0].range, [100, 220]);
      assert.equal(request.mock.callCount(), 2);
      assert.deepEqual(request.mock.calls.at(-1).arguments.slice(0, 2), [editor, [100, 220]]);
    } finally {
      provider.dispose();
    }
  });

  it("keeps the stopped-changing debounce for ordinary edits", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await track();
    editor.setTextInBufferRange(
      [
        [0, 0],
        [0, 0],
      ],
      "y",
    );
    t.mock.timers.tick(150);
    assert.ok(events.length === 0);
    t.mock.timers.tick(editor.getBuffer().stoppedChangingDelay + 1);
    assert.equal(events.length, 1);
  });

  it("requests an explicitly scrolled viewport while an edit is still debouncing", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await track();
    editor.insertText("y");
    element.setScrollTop(100 * element.component.getLineHeight());

    t.mock.timers.tick(150);
    assert.deepEqual(
      events.map(({ range }) => range),
      [tracker.rangeForEditor(editor)],
    );
    assert.ok(events[0].range[0] > 0);
    t.mock.timers.tick(editor.getBuffer().stoppedChangingDelay);
    assert.equal(events.length, 2);
  });

  it("disposes pending layout checks and editor event subscriptions", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const visibility = t.mock.method(element, "onDidChangeVisibility");
    const geometry = t.mock.method(element, "onDidChangeScrollGeometry");
    await track();
    const disposeVisibility = t.mock.method(visibility.mock.calls.at(-1).result, "dispose");
    const disposeGeometry = t.mock.method(geometry.mock.calls.at(-1).result, "dispose");
    resizeViewport(600);
    await lumine.packages.deactivatePackage("inlay-hints");
    t.mock.timers.tick(150);
    assert.ok(events.length === 0);
    assert.ok(disposeVisibility.mock.callCount() > 0);
    assert.ok(disposeGeometry.mock.callCount() > 0);
  });
});
