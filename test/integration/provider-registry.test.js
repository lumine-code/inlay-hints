const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Emitter } = require("lumine");
const ProviderRegistry = require("../../lib/provider-registry");

describe("ProviderRegistry", () => {
  let registry, emitter;

  beforeEach(() => {
    registry = new ProviderRegistry();
    emitter = new Emitter();
  });

  afterEach(() => {
    registry.dispose();
    emitter.dispose();
  });

  const editorFor = (scopeName) => ({ getGrammar: () => ({ scopeName }) });

  it("keeps duplicate registrations independent while exposing and subscribing once", (t) => {
    const provider = {
      inlayHints: () => [],
      onDidInvalidate: t.mock.fn((fn) => emitter.on("invalidate", fn)),
    };
    const changed = t.mock.fn();
    const invalidated = t.mock.fn();
    registry.onDidChange(changed);
    registry.onDidInvalidate(invalidated);

    const first = registry.addProvider(provider);
    const second = registry.addProvider(provider);
    assert.deepEqual(registry.getAllProvidersForEditor(editorFor("source.js")), [provider]);
    assert.equal(provider.onDidInvalidate.mock.callCount(), 1);
    assert.equal(changed.mock.callCount(), 1);

    const editor = editorFor("source.js");
    emitter.emit("invalidate", { editor });
    assert.equal(invalidated.mock.callCount(), 1);
    assert.deepEqual(invalidated.mock.calls.at(-1).arguments[0], { provider, editor });

    first.dispose();
    first.dispose();
    assert.deepEqual(registry.getAllProvidersForEditor(editor), [provider]);
    assert.equal(changed.mock.callCount(), 1);
    emitter.emit("invalidate", {});
    assert.equal(invalidated.mock.callCount(), 2);

    second.dispose();
    assert.deepEqual(registry.getAllProvidersForEditor(editor), []);
    assert.equal(changed.mock.callCount(), 2);
    emitter.emit("invalidate", {});
    assert.equal(invalidated.mock.callCount(), 2);
  });

  it("releases a duplicate provider's subscription when the registry is disposed", (t) => {
    const subscription = emitter.on("invalidate", () => {});
    t.mock.method(subscription, "dispose");
    const provider = { inlayHints: () => [], onDidInvalidate: () => subscription };
    const first = registry.addProvider(provider);
    const second = registry.addProvider(provider);

    registry.dispose();
    assert.equal(subscription.dispose.mock.callCount(), 1);
    first.dispose();
    second.dispose();
    assert.equal(subscription.dispose.mock.callCount(), 1);
  });

  it("reads changing grammar scopes and keeps equal priorities in registration order", () => {
    let scopes = ["source.js"];
    const first = {
      inlayHints: () => [],
      priority: 2,
      get grammarScopes() {
        return scopes;
      },
    };
    const second = { inlayHints: () => [], priority: 2, grammarScopes: new Set(["source.js"]) };
    const fallback = { inlayHints: () => [] };
    registry.addProvider(fallback);
    registry.addProvider(first);
    registry.addProvider(second);

    assert.deepEqual(registry.getAllProvidersForEditor(editorFor("source.js")), [
      first,
      second,
      fallback,
    ]);
    scopes = ["source.python"];
    assert.deepEqual(registry.getAllProvidersForEditor(editorFor("source.js")), [second, fallback]);
    assert.deepEqual(registry.getAllProvidersForEditor(editorFor("source.python")), [
      first,
      fallback,
    ]);
  });
});
