const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("Cursor history pending jump lifetime", () => {
  let main, editor, history;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    editor = await lumine.workspace.open();
    editor.setText(Array.from({ length: 30 }, (_, row) => `line ${row}`).join("\n"));
    main = (await lumine.packages.activatePackage("cursor-history")).mainModule;
    history = main.getHistory();
    for (const row of [1, 8]) {
      editor.setCursorBufferPosition([row, 0]);
      history.add({ editor, point: editor.getCursorBufferPosition(), URI: editor.getURI() });
    }
    editor.setCursorBufferPosition([15, 0]);
  });

  function holdRealOpens(t) {
    const open = lumine.workspace.open.bind(lumine.workspace);
    const releases = [];
    t.mock.method(lumine.workspace, "open", async (...args) => {
      const result = await open(...args);
      await new Promise((resolve) => releases.push(resolve));
      return result;
    });
    return releases;
  }

  it("ignores an open that finishes after the target was renamed and renamed back", async (t) => {
    const releases = holdRealOpens(t);
    const landing = t.mock.method(history, "land");
    const jumping = history.jump(editor, "prev");
    await conditionPromise(() => releases.length === 1, "history open completed");
    try {
      editor.getBuffer().setPath(path.join(__dirname, "../fixtures", "sample-1.js"));
      editor.getBuffer().setPath(null);
    } finally {
      releases[0]();
      await jumping;
    }
    assert.equal(landing.mock.callCount(), 0);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [15, 0]);
  });

  it("does not move the cursor in a pane that received the target after a jump began", async (t) => {
    const pane = lumine.workspace.paneForItem(editor);
    const right = pane.splitRight({ activate: false });
    const releases = holdRealOpens(t);
    const landing = t.mock.method(history, "land");
    const jumping = history.jump(editor, "prev");
    await conditionPromise(() => releases.length === 1, "history open completed");
    try {
      pane.moveItemToPane(editor, right, 0);
    } finally {
      releases[0]();
      await jumping;
    }
    assert.equal(lumine.workspace.paneForItem(editor), right);
    assert.equal(landing.mock.callCount(), 0);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [15, 0]);
  });

  it("does not restore a retired entry or flash after package off/on", async (t) => {
    const releases = holdRealOpens(t);
    const landing = t.mock.method(history, "land");
    const jumping = history.jump(editor, "prev");
    await conditionPromise(() => releases.length === 1, "history open completed");
    await lumine.packages.deactivatePackage("cursor-history");
    main = (await lumine.packages.activatePackage("cursor-history")).mainModule;

    releases[0]();
    await assert.doesNotReject(jumping);

    assert.equal(landing.mock.callCount(), 0);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [15, 0]);
    assert.equal(main.history, null);
  });

  it("keeps the newest jump when real opens complete in reverse order", async (t) => {
    const releases = holdRealOpens(t);
    const first = history.jump(editor, "prev");
    await conditionPromise(() => releases.length === 1, "first history open completed");
    const second = history.jump(editor, "prev");
    await conditionPromise(() => releases.length === 2, "second history open completed");
    releases[1]();
    await second;
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [1, 0]);

    releases[0]();
    await first;

    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [1, 0]);
    assert.equal(history.index, 0);
  });

  it("discards an obsolete open failure after deactivation", async (t) => {
    const { promise, reject } = Promise.withResolvers();
    t.mock.method(lumine.workspace, "open", () => promise);
    const jumping = history.jump(editor, "prev");
    await lumine.packages.deactivatePackage("cursor-history");

    reject(new Error("old open failure"));

    await assert.doesNotReject(jumping);
  });

  it("preserves a live open failure", async (t) => {
    const error = new Error("live open failure");
    t.mock.method(lumine.workspace, "open", async () => {
      throw error;
    });
    await assert.rejects(history.jump(editor, "prev"), (actual) => actual === error);
  });

  it("skips cursor restoration when an actual URI opener returns a non-text pane item", async (t) => {
    const uri = path.join(__dirname, "../fixtures", "sample-1.js");
    editor.getBuffer().setPath(uri);
    editor.destroy();
    const currentEditor = await lumine.workspace.open();
    const paneItem = {
      canCopy: () => false,
      getTitle: () => "Alternative view",
      getURI: () => uri,
      getElement: () => element,
    };
    const element = document.createElement("div");
    const landing = t.mock.method(history, "land");
    const opener = lumine.workspace.addPathOpener({
      id: "cursor-history-alternative",
      label: "History Alternative",
      canOpen: (target) => target === uri,
      open: () => paneItem,
      handlesItem: (item) => item === paneItem,
    });
    try {
      await assert.doesNotReject(history.jump(currentEditor, "prev"));
      assert.equal(lumine.workspace.getActivePaneItem(), paneItem);
      assert.equal(landing.mock.callCount(), 0);
    } finally {
      opener.dispose();
      await lumine.workspace.paneForItem(paneItem)?.destroyItem(paneItem);
    }
  });
});
