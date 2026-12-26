// A viewport can subscribe as soon as the package activates. Finish the
// fixture edit first so its deferred event cannot race a later assertion.
module.exports = async function setFixtureText(editor, text) {
  const { promise, resolve } = Promise.withResolvers();
  const subscription = editor.onDidStopChanging(resolve);
  try {
    editor.setText(text);
    await promise;
  } finally {
    subscription.dispose();
  }
};
