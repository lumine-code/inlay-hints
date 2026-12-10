const path = require("node:path");

describe("Viewport tracking across editor windows", () => {
  // Analysis fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    const grammarPackage = await lumine.packages.activatePackage("language-text");
    await grammarPackage.resourceLoadPromise;
  });

  let editor, element, tracker, extra;

  beforeEach(async () => {
    const workspaceElement = lumine.workspace.getElement();
    workspaceElement.style.width = "800px";
    workspaceElement.style.height = "400px";
    jasmine.attachToDOM(workspaceElement);
    editor = await lumine.workspace.open();
    element = editor.getElement();
    element.setUpdatedSynchronously(true);
    editor.setText("x\n".repeat(300));
    advanceClock(editor.getBuffer().stoppedChangingDelay + 1);
    extra = await lumine.workspace.openEditorWindow({ show: false });
    const pack = await lumine.packages.activatePackage(path.join(__dirname, ".."));
    tracker = pack.mainModule.manager.tracker;
    advanceClock(150);
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("inlay-hints");
    await lumine.workspace.discardEditorWindows();
  });

  function moveToExtraWindow() {
    return lumine.workspace.movePaneItem(editor, {
      targetPane: extra.getEditorContainer().getActivePane(),
    });
  }

  it("catches up once in the destination when visibility changes before attachment", async () => {
    const target = extra.getDOMWindow();
    const destinationTimers = spyOn(target, "setTimeout").and.callThrough();
    const scheduleRangeCheck = spyOn(tracker, "scheduleRangeCheck").and.callThrough();
    await moveToExtraWindow();

    const state = tracker.states.get(editor);
    expect(element.ownerDocument.defaultView).toBe(target);
    expect(element.isVisible()).toBeTrue();
    expect(scheduleRangeCheck).toHaveBeenCalledOnceWith(state, true);
    expect(state.rangeTimer).not.toBeNull();
    expect(destinationTimers.calls.all().map((call) => call.returnValue)).toContain(
      state.rangeTimer,
    );
  });

  it("cancels source scroll and geometry checks across a round trip", async () => {
    const originalPane = lumine.workspace.paneForItem(editor);
    const sourceTimers = spyOn(window, "setTimeout").and.callThrough();
    const clearSourceTimeout = spyOn(window, "clearTimeout").and.callThrough();
    const component = element.getComponent();
    component.refs.clientContainer.style.height = "600px";
    component.didResize();
    element.setScrollTop(100 * component.getLineHeight());

    const state = tracker.states.get(editor);
    const sourceTimerIds = [state.timer, state.rangeTimer];
    expect(sourceTimerIds.every((id) => id != null)).toBeTrue();
    const callbacks = sourceTimerIds.map(
      (id) => sourceTimers.calls.all().find((call) => call.returnValue === id).args[0],
    );
    const stale = jasmine.createSpy("stale viewport");
    tracker.onDidBecomeStale(stale);
    await moveToExtraWindow();
    for (const id of sourceTimerIds) expect(clearSourceTimeout).toHaveBeenCalledWith(id);

    await lumine.workspace.movePaneItem(editor, { targetPane: originalPane });
    stale.calls.reset();
    for (const callback of callbacks) callback();
    expect(stale).not.toHaveBeenCalled();
  });
});
