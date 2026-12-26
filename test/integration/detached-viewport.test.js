const { describe, beforeEach, afterEach, it } = require("node:test");
let tick;
beforeEach((t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  tick = (ms) => t.mock.timers.tick(ms);
});
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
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
    globalThis.attachToDOM(workspaceElement);
    editor = await lumine.workspace.open();
    element = editor.getElement();
    element.setUpdatedSynchronously(true);
    editor.setText("x\n".repeat(300));
    tick(editor.getBuffer().stoppedChangingDelay + 1);
    extra = await lumine.workspace.openEditorWindow({ show: false });
    const pack = await lumine.packages.activatePackage(path.join(__dirname, "../.."));
    tracker = pack.mainModule.manager.tracker;
    tick(150);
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

  it("catches up once in the destination when visibility changes before attachment", async (t) => {
    const target = extra.getDOMWindow();
    const destinationTimers = t.mock.method(target, "setTimeout");
    const stale = t.mock.fn();
    tracker.onDidBecomeStale(stale);
    await moveToExtraWindow();

    assert.equal(element.ownerDocument.defaultView, target);
    assert.equal(element.isVisible(), true);
    assert.equal(stale.mock.callCount(), 0);
    const timer = tracker.states.get(editor).timer;
    const catchUp = destinationTimers.mock.calls.find((call) => call.result === timer);
    assert.equal(catchUp?.arguments[1], 150);
    catchUp?.arguments[0]();
    assert.deepEqual(
      stale.mock.calls.map((call) => call.arguments),
      [[{ editor, range: tracker.rangeForEditor(editor) }]],
    );
  });

  it("cancels source scroll and geometry checks across a round trip", async (t) => {
    const originalPane = lumine.workspace.paneForItem(editor);
    const sourceTimers = t.mock.method(window, "setTimeout");
    const clearSourceTimeout = t.mock.method(window, "clearTimeout");
    const component = element.getComponent();
    component.refs.clientContainer.style.height = "600px";
    component.didResize();
    element.setScrollTop(100 * component.getLineHeight());

    const pending = tracker.states.get(editor).timer;
    const scheduled = sourceTimers.mock.calls.filter((call) => call.arguments[1] === 150);
    assert.ok(scheduled.map((call) => call.result).includes(pending));
    const stale = t.mock.fn();
    tracker.onDidBecomeStale(stale);
    await moveToExtraWindow();
    assert.ok(
      clearSourceTimeout.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [pending])),
    );

    await lumine.workspace.movePaneItem(editor, { targetPane: originalPane });
    stale.mock.resetCalls();
    for (const call of scheduled) call.arguments[0]();
    assert.equal(stale.mock.callCount(), 0);
  });
});
