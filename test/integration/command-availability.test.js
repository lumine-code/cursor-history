const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("Cursor History command availability", () => {
  let main, editor;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("cursor-history")).mainModule;
  });
  afterEach(async () => {
    editor?.destroy();
    await lumine.packages.deactivatePackage("cursor-history");
    editor = null;
  });
  it("keeps an empty history unavailable without initializing it to query it", async (t) => {
    t.mock.method(main, "getHistory");
    const target = lumine.workspace.getElement();
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:prev"), false);
    editor = await lumine.workspace.open();
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:prev"), true);
    assert.equal(main.getHistory.mock.callCount(), 0);
  });

  it("reopens the last closed file from an empty pane without a source position", async () => {
    editor = await lumine.workspace.open(path.join(__dirname, "../fixtures", "sample-1.js"));
    editor.setCursorBufferPosition([3, 2]);
    const history = main.getHistory();
    history.add({ editor, point: editor.getCursorBufferPosition() });
    const uri = editor.getURI();
    editor.destroy();
    const target = lumine.workspace.getActivePane().getElement();
    assert.equal(lumine.workspace.getActiveTextEditor(), undefined);
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:prev"), true);
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:prev-within-editor"), false);

    await lumine.commands.dispatch(target, "cursor-history:prev");

    editor = lumine.workspace.getActiveTextEditor();
    assert.equal(editor.getURI(), uri);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [3, 2]);
    assert.equal(history.entries.length, 1);
    assert.equal(history.index, 0);
  });

  it("opens recorded positions while a non-editor pane item is active", async () => {
    editor = await lumine.workspace.open(path.join(__dirname, "../fixtures", "sample-1.js"));
    editor.setCursorBufferPosition([4, 1]);
    const history = main.getHistory();
    history.add({ editor, point: editor.getCursorBufferPosition() });
    editor.destroy();
    const preview = {
      element: document.createElement("div"),
      getTitle: () => "History preview",
      getURI: () => "cursor-history-spec://empty-context-preview",
    };
    await lumine.workspace.open(preview);
    try {
      assert.equal(lumine.workspace.getActiveTextEditor(), undefined);
      assert.equal(lumine.commands.canDispatch(preview.element, "cursor-history:prev"), true);
      await lumine.commands.dispatch(preview.element, "cursor-history:prev");
      editor = lumine.workspace.getActiveTextEditor();
      assert.deepEqual(editor.getCursorBufferPosition().toArray(), [4, 1]);
    } finally {
      await lumine.workspace.paneForItem(preview)?.destroyItem(preview);
    }
  });

  it("uses restored positions before initializing history, including forward navigation", async (t) => {
    const uri = path.join(__dirname, "../fixtures", "sample-2.js");
    await main.workspaceState.update("history", {
      index: 0,
      entries: [
        { point: [1, 0], URI: path.join(__dirname, "../fixtures", "sample-1.js") },
        { point: [6, 1], URI: uri },
      ],
    });
    const getHistory = t.mock.method(main, "getHistory");
    const target = lumine.workspace.getElement();
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:next"), true);
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:prev"), true);
    assert.equal(getHistory.mock.callCount(), 0);
    assert.ok(!main.history);

    await lumine.commands.dispatch(target, "cursor-history:next");

    editor = lumine.workspace.getActiveTextEditor();
    assert.equal(editor.getURI(), uri);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [6, 1]);
  });

  it("can return from an empty pane to an unnamed editor in another pane", async () => {
    editor = await lumine.workspace.open();
    editor.setText("zero\none\ntwo");
    editor.setCursorBufferPosition([1, 2]);
    main.getHistory().add({ editor, point: editor.getCursorBufferPosition() });
    const empty = lumine.workspace.getActivePane().splitRight();
    try {
      assert.equal(lumine.workspace.getActiveTextEditor(), undefined);
      assert.equal(lumine.commands.canDispatch(empty.getElement(), "cursor-history:prev"), true);
      await lumine.commands.dispatch(empty.getElement(), "cursor-history:prev");
      assert.equal(lumine.workspace.getActiveTextEditor(), editor);
      assert.deepEqual(editor.getCursorBufferPosition().toArray(), [1, 2]);
    } finally {
      empty.destroy();
    }
  });

  it("clears restored positions before history initializes", async (t) => {
    await main.workspaceState.update("history", {
      index: 1,
      entries: [{ point: [1, 0], URI: path.join(__dirname, "../fixtures", "sample-1.js") }],
    });
    const getHistory = t.mock.method(main, "getHistory");
    const invalidate = t.mock.method(lumine.commands, "invalidateAvailability");
    const target = lumine.workspace.getElement();
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:prev"), true);

    await lumine.commands.dispatch(target, "cursor-history:clear");

    assert.ok(invalidate.mock.callCount() > 0);
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:prev"), false);
    assert.deepEqual(main.workspaceState.get("history", { index: 0, entries: [] }), {
      index: 0,
      entries: [],
    });
    assert.equal(getHistory.mock.callCount(), 0);
    assert.ok(!main.history);
  });

  it("queries existing entries without validating paths or traversing history", async (t) => {
    editor = await lumine.workspace.open(path.join(__dirname, "../fixtures", "sample-1.js"));
    const history = main.getHistory();
    history.add({ editor, point: editor.getCursorBufferPosition() });
    editor.destroy();
    const validate = t.mock.method(history.entries[0], "isValid");
    t.mock.method(history, "findIndex", () => {
      throw new Error("Availability must not scan entries");
    });
    t.mock.method(main, "getHistory", () => {
      throw new Error("Availability must not initialize history");
    });
    assert.equal(
      lumine.commands.canDispatch(lumine.workspace.getElement(), "cursor-history:prev"),
      true,
    );
    assert.equal(validate.mock.callCount(), 0);
  });

  it("invalidates availability when positions are recorded or cleared", async (t) => {
    const history = main.getHistory();
    const invalidate = t.mock.method(lumine.commands, "invalidateAvailability");
    editor = await lumine.workspace.open(path.join(__dirname, "../fixtures", "sample-1.js"));
    invalidate.mock.resetCalls();
    history.add({ editor, point: editor.getCursorBufferPosition() });
    assert.ok(invalidate.mock.callCount() > 0);
    invalidate.mock.resetCalls();
    history.add({ editor, point: [1, 0] });
    assert.equal(invalidate.mock.callCount(), 0);
    editor.destroy();
    invalidate.mock.resetCalls();
    const target = lumine.workspace.getElement();
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:prev"), true);

    await lumine.commands.dispatch(target, "cursor-history:clear");

    assert.ok(invalidate.mock.callCount() > 0);
    assert.equal(lumine.commands.canDispatch(target, "cursor-history:prev"), false);
    invalidate.mock.resetCalls();
    await lumine.commands.dispatch(target, "cursor-history:clear");
    assert.equal(invalidate.mock.callCount(), 0);
  });
});
