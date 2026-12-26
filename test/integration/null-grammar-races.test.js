const { describe, beforeEach, afterEach, it } = require("node:test");
let tick;
beforeEach((t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  tick = (ms) => t.mock.timers.tick(ms);
});
const assert = require("node:assert/strict");
const path = require("node:path");
const { CompositeDisposable } = require("lumine");

describe("inlay hints without a grammar", () => {
  let editor, grammar, mainModule, manager, disposables;
  const settle = async () => {
    for (let index = 0; index < 40; index++) await Promise.resolve();
  };
  const labels = () => [...manager.states.get(editor).hints.values()].map((hint) => hint.label);
  const hint = (label) => [{ position: [0, 1], label }];
  const register = (inlayHints) => {
    disposables.add(mainModule.consumeInlayHints({ inlayHints }));
  };

  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
    editor = await lumine.workspace.open();
    grammar = editor.getGrammar();
    editor.setText("example");
    editor.setGrammar(lumine.grammars.nullGrammar);
    lumine.config.set("inlay-hints.enabled", true);
    const pack = await lumine.packages.activatePackage(path.join(__dirname, "../.."));
    mainModule = pack.mainModule;
    manager = mainModule.manager;
    disposables = new CompositeDisposable();
  });

  afterEach(async () => {
    disposables.dispose();
    await lumine.packages.deactivatePackage("inlay-hints");
    editor.destroy();
  });

  it("does not ask providers for a newly attached None editor or its edits", async (t) => {
    const analyze = t.mock.fn(() => {
      editor.getText();
      return hint("active");
    });
    register(analyze);
    editor.insertText("more");
    tick(editor.getBuffer().stoppedChangingDelay + 200);
    await settle();
    assert.equal(analyze.mock.callCount(), 0);
    assert.deepEqual(labels(), []);

    editor.setGrammar(grammar);
    await settle();
    assert.ok(analyze.mock.callCount() > 0);
    assert.deepEqual(labels(), ["active"]);
  });

  it("resumes before an older request resolves and rejects that request's late hints", async (t) => {
    let resolveOld;
    const oldRequest = new Promise((resolve) => (resolveOld = resolve));
    const analyze = t.mock.fn(
      (
        (values) => () =>
          values.shift()
      )([oldRequest, hint("new")]),
    );
    register(analyze);
    editor.setGrammar(grammar);
    assert.equal(analyze.mock.callCount(), 1);
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.deepEqual(labels(), []);
    editor.setGrammar(grammar);
    await settle();
    assert.equal(analyze.mock.callCount(), 2);
    assert.deepEqual(labels(), ["new"]);
    resolveOld(hint("old"));
    await settle();
    assert.deepEqual(labels(), ["new"]);
  });

  it("stops a provider batch when an earlier provider selects None synchronously", async (t) => {
    let suspend = true;
    const first = t.mock.fn(() => {
      if (suspend) {
        suspend = false;
        editor.setGrammar(lumine.grammars.nullGrammar);
      }
      return hint("first");
    });
    const second = t.mock.fn(
      ((value) => () => {
        return value;
      })([]),
    );
    register(first);
    register(second);
    editor.setGrammar(grammar);
    await settle();
    assert.equal(first.mock.callCount(), 1);
    assert.equal(second.mock.callCount(), 0);
    assert.deepEqual(labels(), []);

    editor.setGrammar(grammar);
    await settle();
    assert.equal(first.mock.callCount(), 2);
    assert.equal(second.mock.callCount(), 1);
    assert.deepEqual(labels(), ["first"]);
  });

  it("retires a hint created while a decoration callback selects None", async (t) => {
    const decorate = editor.decorateMarker.bind(editor);
    let retired;
    let suspend = true;
    t.mock.method(editor, "decorateMarker", (marker, properties) => {
      const decoration = decorate(marker, properties);
      if (suspend && properties.class?.startsWith("inlay-hints")) {
        suspend = false;
        retired = marker;
        editor.setGrammar(lumine.grammars.nullGrammar);
      }
      return decoration;
    });
    register(() => hint("active"));
    editor.setGrammar(grammar);
    await settle();
    assert.notEqual(retired, undefined);
    assert.equal(retired.isDestroyed(), true);
    assert.deepEqual(labels(), []);
    editor.setGrammar(grammar);
    await settle();
    assert.deepEqual(labels(), ["active"]);
  });
});
