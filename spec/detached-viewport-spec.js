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
    const stale = jasmine.createSpy("stale viewport");
    tracker.onDidBecomeStale(stale);
    await moveToExtraWindow();

    expect(element.ownerDocument.defaultView).toBe(target);
    expect(element.isVisible()).toBeTrue();
    expect(stale).not.toHaveBeenCalled();
    const timer = tracker.states.get(editor).timer;
    const catchUp = destinationTimers.calls.all().find((call) => call.returnValue === timer);
    expect(catchUp?.args[1]).toBe(150);
    catchUp?.args[0]();
    expect(stale).toHaveBeenCalledOnceWith({ editor, range: tracker.rangeForEditor(editor) });
  });

  it("cancels source scroll and geometry checks across a round trip", async () => {
    const originalPane = lumine.workspace.paneForItem(editor);
    const sourceTimers = spyOn(window, "setTimeout").and.callThrough();
    const clearSourceTimeout = spyOn(window, "clearTimeout").and.callThrough();
    const component = element.getComponent();
    component.refs.clientContainer.style.height = "600px";
    component.didResize();
    element.setScrollTop(100 * component.getLineHeight());

    const pending = tracker.states.get(editor).timer;
    const scheduled = sourceTimers.calls.all().filter((call) => call.args[1] === 150);
    expect(scheduled.map((call) => call.returnValue)).toContain(pending);
    const stale = jasmine.createSpy("stale viewport");
    tracker.onDidBecomeStale(stale);
    await moveToExtraWindow();
    expect(clearSourceTimeout).toHaveBeenCalledWith(pending);

    await lumine.workspace.movePaneItem(editor, { targetPane: originalPane });
    stale.calls.reset();
    for (const call of scheduled) call.args[0]();
    expect(stale).not.toHaveBeenCalled();
  });
});
