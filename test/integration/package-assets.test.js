const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));

// This package was extracted from ide, which used to render inlay hints
// itself against its own sessions. The rendering is here now and reaches its
// hints only through the `inlay-hints.provider` service, so the guards below
// are mostly about that boundary: no protocol vocabulary, and no config or
// class name left in the ide namespace.
describe("inlay-hints package assets", () => {
  it("ships plain CommonJS with no build step", () => {
    assert.equal(exists("lib/main.js"), true);
    assert.equal(exists("tsconfig.json"), false);
    assert.equal(exists("dist"), false);
    assert.equal(
      fs.readdirSync(path.join(root, "lib")).every((file) => /\.js$/.test(file)),
      true,
    );
  });

  it("ships a CSS stylesheet built on custom properties, not Less", () => {
    assert.equal(exists("styles/main.css"), true);
    assert.equal(exists("styles/inlay-hints.less"), false);
    const css = read("styles/main.css");
    assert.ok(css.includes(".inlay-hints"));
    assert.ok(css.includes("var(--"));
    assert.doesNotMatch(css, /\bide\b/);
    assert.ok(!css.includes("@import"));
    assert.doesNotMatch(css, /\bfade\(|\bcontrast\(|\blighten\(|\bdarken\(|@[a-z-]+:/);
  });

  it("is named `inlay-hints` and carries the lumine-code metadata", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.name, "inlay-hints");
    assert.equal(pkg.author, "lumine-code");
    assert.equal(pkg.repository, "https://github.com/lumine-code/inlay-hints");
    assert.equal(pkg.bugs.url, "https://github.com/lumine-code/inlay-hints/issues");
    assert.equal(pkg.main, "./lib/main");
    assert.equal(pkg.version, "1.0.0");
    assert.equal(pkg.scripts.test, "lumine --test test/integration");
    assert.equal(pkg.engines.lumine, "^1.0.0");
  });

  it("consumes inlay-hints.provider and provides background tips", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(
      pkg.consumedServices["inlay-hints.provider"].versions["^1.0.0"],
      "consumeInlayHints",
    );
    assert.equal(
      pkg.providedServices["background-tips.provider"].versions["1.0.0"],
      "provideBackgroundTips",
    );
  });

  it("keeps a keyword list that never repeats the package name", () => {
    const { keywords } = JSON.parse(read("package.json"));
    assert.ok(keywords.length > 2);
    assert.ok(keywords.length < 9);
    for (const keyword of keywords) {
      assert.equal(keyword, keyword.toLowerCase());
      assert.ok(!keyword.includes(" "));
      // A query matching the name already wins on the name score, so a keyword
      // that is part of it is a wasted slot.
      assert.equal("inlay-hints".includes(keyword), false);
    }
  });

  it("defines a flat config schema under the inlay-hints namespace without order keys", () => {
    const schema = JSON.parse(read("package.json")).configSchema;
    assert.deepEqual(Object.keys(schema), ["enabled", "maxLabelLength"]);
    for (const entry of Object.values(schema)) {
      assert.equal(entry.order, undefined);
      assert.notEqual(entry.title, undefined);
      assert.notEqual(entry.description, undefined);
      assert.notEqual(entry.type, undefined);
      // `default` must be the last key of every entry.
      const keys = Object.keys(entry);
      assert.equal(keys[keys.length - 1], "default");
    }
  });

  it("places its commands in one Packages submenu named for the package", () => {
    const menu = JSON.parse(read("menus/main.json"));
    assert.equal(menu["context-menu"], undefined);
    const packages = menu.menu.find((item) => item.label === "Packages");
    const submenu = packages.submenu.find((item) => item.label === "Inlay Hints");
    assert.deepEqual(
      submenu.submenu.map((item) => item.command),
      ["inlay-hints:toggle", "inlay-hints:refresh"],
    );
    // Nothing normalizes separators in the application menu, and a submenu this
    // short has no group to separate.
    assert.equal(
      submenu.submenu.every((item) => item.label && !item.type),
      true,
    );
  });

  it("ships the contract document for the service it owns", () => {
    assert.equal(exists("docs/inlay-hints.provider.md"), true);
    const doc = read("docs/inlay-hints.provider.md");
    assert.equal(doc.split(/\r?\n/)[0], "# inlay-hints.provider");
    assert.ok(doc.includes("provideInlayHints"));
    assert.ok(doc.includes("consumeInlayHints"));
  });

  it("keeps the README description in sync with package.json", () => {
    const pkg = JSON.parse(read("package.json"));
    const lines = read("README.md").split(/\r?\n/);
    assert.equal(lines[0], "# inlay-hints");
    const sentence = lines.find((line, index) => index > 0 && line.trim().length > 0);
    assert.equal(sentence, pkg.description);
  });

  it("holds no language-server vocabulary, so the renderer stays source-agnostic", () => {
    for (const file of fs.readdirSync(path.join(root, "lib"))) {
      const src = read(path.join("lib", file));
      assert.ok(!src.toLowerCase().includes("pulsar"));
      assert.ok(!src.includes("textDocument/"));
      assert.doesNotMatch(src, /\bide\b/);
    }
  });
});
