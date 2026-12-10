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
    jasmine.attachToDOM(workspaceElement);
    editor = await lumine.workspace.open(path.join(os.tmpdir(), "inlay-hints-layout.js"));
    element = editor.getElement();
    element.setUpdatedSynchronously(true);
    editor.setText("x\n".repeat(300));
    advanceClock(editor.getBuffer().stoppedChangingDelay + 1);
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
    const pack = await lumine.packages.activatePackage(path.join(__dirname, ".."));
    tracker = pack.mainModule.manager.tracker;
    tracker.onDidBecomeStale((event) => events.push(event));
    return pack.mainModule;
  }

  function resizeViewport(height) {
    const component = element.getComponent();
    component.refs.clientContainer.style.height = `${height}px`;
    component.didResize();
  }

  it("uses one editor subscription and releases the viewport on editor destruction", async () => {
    const discovery = spyOn(lumine.workspace, "observeTextEditors").and.callThrough();
    const destruction = spyOn(editor, "onDidDestroy").and.callThrough();
    const { manager } = await track();
    expect(discovery).toHaveBeenCalledTimes(1);
    expect(destruction).toHaveBeenCalledTimes(1);

    const viewport = tracker.states.get(editor);
    resizeViewport(600);
    expect(viewport.rangeTimer).not.toBeNull();
    editor.destroy();
    expect(manager.states.has(editor)).toBeFalse();
    expect(tracker.states.has(editor)).toBeFalse();
    expect(viewport.rangeTimer).toBeNull();
    advanceClock(150);
    expect(events).toEqual([]);
  });

  it("refetches newly exposed rows after folding without scrolling", async () => {
    await track();
    const before = tracker.rangeForEditor(editor);
    editor.foldBufferRange([
      [0, 1],
      [200, 1],
    ]);
    expect(editor.getElement().getScrollTop()).toBe(0);
    expect(events.length).toBe(0);
    advanceClock(150);
    expect(events.length).toBe(1);
    expect(events[0].range).toEqual(tracker.rangeForEditor(editor));
    expect(events[0].range[1]).toBeGreaterThan(before[1]);
  });

  it("refetches when unwrapping exposes a different row range", async () => {
    editor.setText(`${"x".repeat(400)}\n`.repeat(300));
    editor.setSoftWrapped(true);
    advanceClock(editor.getBuffer().stoppedChangingDelay + 1);
    await track();
    const before = tracker.rangeForEditor(editor);
    editor.setSoftWrapped(false);
    expect(editor.getElement().getScrollTop()).toBe(0);
    advanceClock(150);
    expect(events.length).toBe(1);
    expect(events[0].range[1]).toBeGreaterThan(before[1]);
  });

  it("asks the provider for newly visible rows on a scroll geometry change", async () => {
    const mainModule = await track();
    lumine.config.set("inlay-hints.enabled", true);
    const request = jasmine.createSpy("request hints").and.returnValue([]);
    const provider = mainModule.consumeInlayHints({ inlayHints: request });
    const before = tracker.rangeForEditor(editor);
    request.calls.reset();
    try {
      resizeViewport(2000);
      expect(element.getScrollTop()).toBe(0);
      expect(request).not.toHaveBeenCalled();
      advanceClock(150);
      expect(events.length).toBe(1);
      expect(events[0].range[1]).toBeGreaterThan(before[1]);
      expect(request.calls.count()).toBe(1);
      expect(request.calls.mostRecent().args.slice(0, 2)).toEqual([editor, events[0].range]);
    } finally {
      provider.dispose();
    }
  });

  it("coalesces simultaneous geometry and scroll notifications into one fetch", async () => {
    await track();
    resizeViewport(600);
    element.setScrollTop(100 * element.component.getLineHeight());
    advanceClock(150);
    expect(events.length).toBe(1);
    expect(events[0].range).toEqual(tracker.rangeForEditor(editor));
  });

  it("refetches when a font stylesheet exposes more unwrapped rows", async () => {
    await track();
    const before = tracker.rangeForEditor(editor);
    styles = lumine.styles.addStyleSheet("lumine-text-editor { font-size: 8px; line-height: 1; }", {
      priority: 1000,
    });
    editor.getElement().component.updateSync();
    expect(editor.getElement().getScrollTop()).toBe(0);
    advanceClock(150);
    expect(events.length).toBe(1);
    expect(events[0].range[1]).toBeGreaterThan(before[1]);
  });

  it("refreshes a revealed editor even when its row range stays the same", async () => {
    await track();
    const before = tracker.rangeForEditor(editor);
    const component = element.getComponent();
    element.style.display = "none";
    component.didHide();
    advanceClock(150);
    expect(events.length).toBe(0);
    element.style.removeProperty("display");
    component.didShow();
    expect(events.length).toBe(0);
    advanceClock(150);
    expect(events.length).toBe(1);
    expect(events[0].range).toEqual(before);
  });

  it("fetches the fallback range before attachment and defers viewport checks until reveal", async () => {
    const workspaceElement = lumine.workspace.getElement();
    workspaceElement.remove();
    expect(element.isVisible()).toBeFalse();
    const geometry = spyOn(element, "onDidChangeScrollGeometry").and.callThrough();
    spyOn(editor, "getFirstVisibleScreenRow").and.returnValue(Number.NaN);
    spyOn(editor, "getLastVisibleScreenRow").and.returnValue(Number.NaN);
    const mainModule = await track();
    lumine.config.set("inlay-hints.enabled", true);
    const request = jasmine.createSpy("request hints").and.returnValue([]);
    const provider = mainModule.consumeInlayHints({ inlayHints: request });
    try {
      expect(request.calls.mostRecent().args.slice(0, 2)).toEqual([editor, [0, 50]]);
      expect(geometry).not.toHaveBeenCalled();
      styles = lumine.styles.addStyleSheet("lumine-text-editor { opacity: 1; }", {
        priority: 1000,
      });
      expect(tracker.states.get(editor).rangeTimer).toBeNull();

      jasmine.attachToDOM(workspaceElement);
      expect(geometry.calls.count()).toBe(1);
      editor.getFirstVisibleScreenRow.and.returnValue(150);
      editor.getLastVisibleScreenRow.and.returnValue(170);
      expect(events.length).toBe(0);
      advanceClock(150);
      expect(events.length).toBe(1);
      expect(events[0].range).toEqual([100, 220]);
      expect(request.calls.count()).toBe(2);
      expect(request.calls.mostRecent().args.slice(0, 2)).toEqual([editor, [100, 220]]);
    } finally {
      provider.dispose();
    }
  });

  it("keeps the stopped-changing debounce for ordinary edits", async () => {
    await track();
    editor.setTextInBufferRange(
      [
        [0, 0],
        [0, 0],
      ],
      "y",
    );
    advanceClock(150);
    expect(events.length).toBe(0);
    advanceClock(editor.getBuffer().stoppedChangingDelay + 1);
    expect(events.length).toBe(1);
  });

  it("disposes pending layout checks and editor event subscriptions", async () => {
    const visibility = spyOn(element, "onDidChangeVisibility").and.callThrough();
    const geometry = spyOn(element, "onDidChangeScrollGeometry").and.callThrough();
    await track();
    const disposeVisibility = spyOn(
      visibility.calls.mostRecent().returnValue,
      "dispose",
    ).and.callThrough();
    const disposeGeometry = spyOn(
      geometry.calls.mostRecent().returnValue,
      "dispose",
    ).and.callThrough();
    resizeViewport(600);
    await lumine.packages.deactivatePackage("inlay-hints");
    advanceClock(150);
    expect(events.length).toBe(0);
    expect(disposeVisibility).toHaveBeenCalled();
    expect(disposeGeometry).toHaveBeenCalled();
  });
});
