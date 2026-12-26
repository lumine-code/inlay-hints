const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const setFixtureText = require("../helpers/set-fixture-text");
const os = require("os");
const path = require("path");
const { CompositeDisposable, Emitter } = require("lumine");

const packageRoot = path.join(__dirname, "../..");

async function microtasks(count = 40) {
  for (let i = 0; i < count; i++) await Promise.resolve();
}

const hintAt = (row, column, label, extra = {}) => ({ position: [row, column], label, ...extra });

// Computed content is a CSS string, including hexadecimal escapes for control
// characters. Decode it to check what the pseudo-element actually displays.
function textForContent(content) {
  return content
    .slice(1, -1)
    .replace(/\\([0-9a-f]{1,6})(?:\r\n|[\t\n\r\f ])?|\\([\s\S])/gi, (_match, hex, character) =>
      hex ? String.fromCodePoint(parseInt(hex, 16)) : character,
    );
}

describe("inlay-hints reconciliation", () => {
  // Analysis fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let editor, mainModule, manager, disposables;

  const stateFor = () => manager.states.get(editor);
  const entries = () => [...stateFor().hints.values()];
  const contentAt = (span, side) => textForContent(getComputedStyle(span, side).content);

  beforeEach(async () => {
    const workspaceElement = lumine.workspace.getElement();
    workspaceElement.style.width = "800px";
    workspaceElement.style.height = "400px";
    globalThis.attachToDOM(workspaceElement);
    disposables = new CompositeDisposable();
    editor = await lumine.workspace.open(path.join(os.tmpdir(), "inlay-hints-reconciliation.js"));
    await setFixtureText(editor, "const sum = add(first, second);\n\nlet x = 5;\n");

    const pack = await lumine.packages.activatePackage(packageRoot);
    mainModule = pack.mainModule;
    manager = mainModule.manager;
    lumine.config.set("inlay-hints.enabled", true);
    lumine.config.set("inlay-hints.maxLabelLength", 48);
    disposables.add(lumine.themes.requireStylesheet(path.join(packageRoot, "styles", "main.css")));
    await microtasks();
  });

  afterEach(async () => {
    disposables.dispose();
    await lumine.packages.deactivatePackage("inlay-hints");
    for (const open of lumine.workspace.getTextEditors()) open.destroy();
  });

  function addProvider(inlayHints) {
    const emitter = new Emitter();
    const provider = {
      get grammarScopes() {
        return [editor.getGrammar().scopeName];
      },
      inlayHints,
      onDidInvalidate: (fn) => emitter.on("invalidate", fn),
      invalidate: () => emitter.emit("invalidate"),
    };
    const subscription = mainModule.consumeInlayHints(provider);
    provider.dispose = () => subscription.dispose();
    disposables.add(emitter, subscription);
    return provider;
  }

  function observeUpdates() {
    const updates = [];
    disposables.add(
      editor.onDidUpdateDecorations(() => {
        updates.push(entries().map((entry) => entry.label));
      }),
    );
    return updates;
  }

  for (const synchronous of [true, false]) {
    it(`publishes complete hint sets with synchronous rendering ${synchronous ? "on" : "off"}`, async () => {
      editor.getElement().setUpdatedSynchronously(synchronous);
      const updates = observeUpdates();
      let hints = [hintAt(0, 1, "one"), hintAt(0, 3, "two")];
      const provider = addProvider(() => hints);
      await microtasks();
      const kept = entries()[0].marker;
      provider.invalidate();
      await microtasks();
      assert.deepEqual(updates, [["one", "two"]]);

      hints = [hints[0], hintAt(0, 5, "three")];
      provider.invalidate();
      await microtasks();
      assert.equal(entries()[0].marker, kept);
      provider.dispose();
      assert.deepEqual(updates, [["one", "two"], ["one", "three"], []]);
      assert.ok(kept.isDestroyed());
    });
  }

  it("discards all unpublished markers when a decoration callback removes the provider", async () => {
    let hints = [hintAt(0, 1, "initial")];
    const provider = addProvider(() => hints);
    await microtasks();
    const layer = stateFor().layer;
    const updates = observeUpdates();
    let added = 0;
    disposables.add(
      editor.onDidAddDecoration(() => {
        if (++added === 2) provider.dispose();
      }),
    );
    hints = [hintAt(0, 2, "second"), hintAt(0, 3, "third")];
    provider.invalidate();
    await microtasks();
    assert.equal(added, 2);
    assert.equal(layer.getMarkerCount(), 0);
    assert.deepEqual(updates, [[]]);
  });

  it("keeps live hints when a removal invalidates an in-progress replacement", async () => {
    const kept = hintAt(0, 3, "kept");
    const latest = Promise.withResolvers();
    let response = [hintAt(0, 1, "old"), kept];
    const provider = addProvider(() => response);
    await microtasks();
    const updates = observeUpdates();
    disposables.add(
      editor.onDidRemoveDecoration(() => {
        if (response === latest.promise) return;
        response = latest.promise;
        provider.invalidate();
      }),
    );
    response = [hintAt(0, 1, "stale"), kept];
    provider.invalidate();
    await microtasks();
    assert.deepEqual(updates, [["kept"]]);
    assert.equal(stateFor().layer.getMarkerCount(), 1);
    latest.resolve([hintAt(0, 1, "new"), kept]);
    await microtasks();
    assert.deepEqual(updates, [["kept"], ["new", "kept"]]);
  });

  it("does not leave an untracked label when a provider disappears during a clear", async () => {
    const first = addProvider(() => [hintAt(0, 1, "first"), hintAt(0, 3, "old")]);
    const latest = Promise.withResolvers();
    let response = [hintAt(0, 3, "other")];
    addProvider(() => response);
    await microtasks();
    const layer = stateFor().layer;
    response = latest.promise;
    disposables.add(editor.onDidRemoveDecoration(() => first.dispose()));
    manager.clear(stateFor());
    assert.equal(entries().length, 0);
    assert.equal(layer.getMarkerCount(), 0);
    latest.resolve([hintAt(0, 3, "current")]);
    await microtasks();
    assert.deepEqual(
      entries().map((entry) => entry.label),
      ["current"],
    );
    assert.equal(stateFor().layer.getMarkerCount(), 1);
  });

  it("replaces a touched marker when the provider returns the same hint", async () => {
    const provider = addProvider(() => [hintAt(0, 11, ": number")]);
    await microtasks();
    const oldMarker = entries()[0].marker;
    editor.setTextInBufferRange(
      [
        [0, 11],
        [0, 12],
      ],
      "x",
    );
    assert.equal(oldMarker.isValid(), false);
    provider.invalidate();
    await microtasks();

    assert.equal(entries()[0].marker.isValid(), true);
    assert.notEqual(entries()[0].marker, oldMarker);
    assert.equal(entries()[0].marker.getBufferRange().toString(), "[(0, 11) - (0, 12)]");
    assert.notEqual(editor.getElement().querySelector(".line .inlay-hints"), null);
  });

  it("does not reuse a moved marker for a hint at its old position", async () => {
    const provider = addProvider(() => [hintAt(0, 11, ": number")]);
    await microtasks();
    editor.setTextInBufferRange(
      [
        [0, 0],
        [0, 0],
      ],
      "x",
    );
    provider.invalidate();
    await microtasks();

    assert.equal(entries()[0].marker.getBufferRange().toString(), "[(0, 11) - (0, 12)]");
  });

  it("reuses a valid moved marker when the returned anchor moved with it", async () => {
    let column = 11;
    const provider = addProvider(() => [hintAt(0, column, ": number")]);
    await microtasks();
    const oldMarker = entries()[0].marker;
    editor.setTextInBufferRange(
      [
        [0, 0],
        [0, 0],
      ],
      "x",
    );
    column = 12;
    provider.invalidate();
    await microtasks();

    assert.equal(entries()[0].marker, oldMarker);
    assert.equal(oldMarker.isValid(), true);
    assert.equal(oldMarker.getBufferRange().toString(), "[(0, 12) - (0, 13)]");
  });

  it("rejects an async response as soon as the buffer changes", async () => {
    let resolve;
    addProvider(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await microtasks();
    editor.setTextInBufferRange(
      [
        [0, 0],
        [0, 0],
      ],
      "x",
    );
    resolve([hintAt(0, 11, ": stale")]);
    // Do not advance the stopped-changing debounce: stale data must already
    // be rejected while the user is still typing.
    await microtasks();

    assert.equal(stateFor().hints.size, 0);
  });

  it("refetches path-dependent hints after a rename with unchanged text and grammar", async () => {
    const oldPath = editor.getPath();
    const newPath = path.join(os.tmpdir(), "inlay-hints-reconciliation-renamed.js");
    const text = editor.getText();
    const grammar = editor.getGrammar();
    const calls = [];
    addProvider((fetchEditor) => {
      calls.push(fetchEditor.getPath());
      return [hintAt(0, 11, fetchEditor.getPath() === oldPath ? "before:" : "after:")];
    });
    await microtasks();
    editor.getBuffer().setPath(newPath);
    await microtasks();

    assert.equal(editor.getText(), text);
    assert.equal(editor.getGrammar(), grammar);
    assert.ok(calls.includes(newPath));
    assert.equal(
      contentAt(editor.getElement().querySelector(".line .inlay-hints"), "::before"),
      "after:",
    );
  });

  it("rejects a response requested for the old path after the renamed file's response arrives", async () => {
    const oldPath = editor.getPath();
    const newPath = path.join(os.tmpdir(), "inlay-hints-reconciliation-pending-renamed.js");
    const requests = [];
    addProvider(
      (fetchEditor) =>
        new Promise((resolve) => {
          requests.push({ path: fetchEditor.getPath(), resolve });
        }),
    );
    await microtasks();
    const previous = requests.find((request) => request.path === oldPath);
    editor.getBuffer().setPath(newPath);
    await microtasks();
    const current = requests.findLast((request) => request.path === newPath);
    assert.notEqual(current, undefined);
    if (!current) return;
    current.resolve([hintAt(0, 11, "current:")]);
    await microtasks();
    previous.resolve([hintAt(0, 11, "stale:")]);
    await microtasks();

    assert.equal(
      contentAt(editor.getElement().querySelector(".line .inlay-hints"), "::before"),
      "current:",
    );
  });

  it("ignores hints outside the requested row range", async () => {
    let hints = [];
    addProvider(() => hints);
    await microtasks();
    hints = [hintAt(0, 11, ": number"), hintAt(2, 4, "x:")];
    await manager.fetch(stateFor(), [0, 0]);
    await microtasks();

    assert.equal(entries().length, 1);
    assert.equal(entries()[0].marker.getStartBufferPosition().row, 0);
  });

  it("renders distinct labels supplied at the same anchor", async () => {
    addProvider(() => [hintAt(0, 11, "type:"), hintAt(0, 11, "parameter:")]);
    await microtasks();
    const spans = [...editor.getElement().querySelectorAll(".line .inlay-hints")];
    const visibleText = spans.map((span) => contentAt(span, "::before")).join("");

    assert.ok(visibleText.includes("type:"));
    assert.ok(visibleText.includes("parameter:"));
  });

  it("retains a failed provider's grouped label while the other provider changes or removes its label", async () => {
    let fail = false;
    const first = addProvider(() => {
      if (fail) return Promise.reject(new Error("reindexing"));
      return [hintAt(0, 11, "type:")];
    });
    let hints = [hintAt(0, 11, "old:")];
    addProvider(() => hints);
    await microtasks();
    fail = true;
    hints = [hintAt(0, 11, "new:")];
    first.invalidate();
    await microtasks();

    let span = editor.getElement().querySelector(".line .inlay-hints");
    assert.equal(contentAt(span, "::before"), "type:new:");
    hints = [];
    first.invalidate();
    await microtasks();
    span = editor.getElement().querySelector(".line .inlay-hints");
    assert.equal(contentAt(span, "::before"), "type:");
  });

  it("removes a disposed provider's grouped label while the remaining provider has a pending request", async () => {
    const first = addProvider(() => [hintAt(0, 11, "removed:")]);
    let pending = false;
    const resolves = [];
    addProvider(() =>
      pending ? new Promise((resolve) => resolves.push(resolve)) : [hintAt(0, 11, "kept:")],
    );
    await microtasks();
    pending = true;
    first.invalidate();
    await microtasks();
    first.dispose();
    await microtasks();

    const span = editor.getElement().querySelector(".line .inlay-hints");
    assert.equal(contentAt(span, "::before"), "kept:");
    for (const resolve of resolves) resolve([hintAt(0, 11, "kept:")]);
    await microtasks();
    assert.equal(
      contentAt(editor.getElement().querySelector(".line .inlay-hints"), "::before"),
      "kept:",
    );
  });

  it("keeps labels before the last character and after the line distinct", async () => {
    const lineLength = editor.getBuffer().lineLengthForRow(0);
    addProvider(() => [hintAt(0, lineLength - 1, "before:"), hintAt(0, lineLength, ":after")]);
    await microtasks();
    const span = editor.getElement().querySelector(".line .inlay-hints.inlay-hints-after");

    assert.notEqual(span, null);
    assert.equal(contentAt(span, "::before"), "before:");
    assert.equal(contentAt(span, "::after"), ":after");
  });

  it("applies padding independently before the last character and after the line", async () => {
    const lineLength = editor.getBuffer().lineLengthForRow(0);
    addProvider(() => [
      hintAt(0, lineLength - 1, "before:", { paddingLeft: true }),
      hintAt(0, lineLength, ":after", { paddingRight: true }),
    ]);
    await microtasks();
    const span = editor.getElement().querySelector(".line .inlay-hints.inlay-hints-after");
    const before = getComputedStyle(span, "::before");
    const after = getComputedStyle(span, "::after");

    assert.ok(parseFloat(before.marginLeft) > 1);
    assert.equal(parseFloat(before.marginRight), 1);
    assert.equal(parseFloat(after.marginLeft), 1);
    assert.ok(parseFloat(after.marginRight) > 1);
  });

  it("truncates labels without splitting an emoji's surrogate pair", async () => {
    lumine.config.set("inlay-hints.maxLabelLength", 2);
    addProvider(() => [hintAt(0, 11, "x😀" + "y".repeat(100000))]);
    await microtasks();
    const span = editor.getElement().querySelector(".line .inlay-hints");

    assert.equal(contentAt(span, "::before"), "x😀…");
  });

  it("coalesces provider invalidations while a tab is hidden and refreshes it on reveal", async () => {
    let calls = 0;
    let label = "initial";
    const pane = lumine.workspace.paneForItem(editor);
    const provider = addProvider((target) => {
      if (target !== editor) return [];
      calls++;
      return [hintAt(0, 4, label)];
    });
    await conditionPromise(() => entries()[0]?.label === "initial", "initial hint");
    await lumine.workspace.open();
    await conditionPromise(() => !editor.getElement().isVisible(), "inactive tab");
    calls = 0;
    for (let i = 0; i < 5; i++) {
      label = "updated " + i;
      provider.invalidate();
    }
    await microtasks();
    assert.equal(calls, 0);
    pane.activateItem(editor);
    await conditionPromise(() => entries()[0]?.label === "updated 4", "latest visible hint");
    assert.equal(calls, 1);
  });

  it("leaves offscreen labels untouched during a viewport refresh and rechecks them after edits", async (t) => {
    const provider = addProvider(() => [hintAt(0, 4, "first"), hintAt(2, 4, "last")]);
    await microtasks();
    const last = entries().find((entry) => entry.label === "last");
    const label = t.mock.method(manager, "labelFor");
    await manager.fetch(stateFor(), [0, 0]);
    assert.equal(label.mock.callCount(), 1);
    assert.ok(entries().includes(last));
    editor.getBuffer().insert([1, 0], "inserted\n");
    await manager.fetch(stateFor(), [0, 0]);
    assert.equal(last.marker.getStartBufferPosition().row, 3);
    assert.ok(entries().includes(last));
    provider.dispose();
    assert.equal(entries().length, 0);
  });

  it("preserves CSS control characters, quotes and backslashes in labels", async () => {
    const label = 'first\nsecond\rthird\fend "quoted" \\path';
    addProvider(() => [hintAt(0, 11, label)]);
    await microtasks();
    const span = editor.getElement().querySelector(".line .inlay-hints");

    assert.equal(contentAt(span, "::before"), label);
  });

  it("does not render a pending response after the package is deactivated", async (testContext) => {
    let resolve;
    addProvider(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await microtasks();
    const state = stateFor();
    const render = testContext.mock.method(manager, "render");
    await lumine.packages.deactivatePackage("inlay-hints");
    resolve([hintAt(0, 11, ": late")]);
    await microtasks();

    assert.equal(render.mock.callCount(), 0);
    assert.equal(state.hints.size, 0);
    assert.equal(manager.states.size, 0);
    assert.equal(editor.getElement().querySelector(".line .inlay-hints"), null);
  });
});
