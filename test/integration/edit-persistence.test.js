const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("Cursor history persistence during edits", () => {
  let main, editor, history;

  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("cursor-history")).mainModule;
    editor = await lumine.workspace.open(path.join(__dirname, "../fixtures", "sample-1.js"));
    editor.setText("const value = '🚀';\r\n".repeat(200));
    history = main.getHistory();
    for (let row = 1; row <= 100; row++) history.add({ editor, point: [row, 0] });
    await main.saving;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("cursor-history");
    editor?.destroy();
  });

  it("persists one complete snapshot for all points shifted by a transaction", async (t) => {
    const write = t.mock.method(main.workspaceState, "update");
    const serialize = t.mock.method(history, "serialize");
    const buffer = editor.getBuffer();
    buffer.transact(() => {
      buffer.insert([0, 0], "\n");
      buffer.insert([0, 0], "\n");
    });

    assert.equal(write.mock.callCount(), 1);
    assert.equal(serialize.mock.callCount(), 1);
    const points = write.mock.calls.at(-1).arguments[1].entries.map((entry) => entry.point);
    assert.deepEqual(
      points,
      Array.from({ length: 100 }, (_, i) => [i + 3, 0]),
    );
    await main.saving;
    assert.deepEqual(
      main.workspaceState.get("history").entries.map((entry) => entry.point),
      points,
    );

    write.mock.resetCalls();
    buffer.undo();
    assert.equal(write.mock.callCount(), 1);
    await main.saving;
    assert.deepEqual(main.workspaceState.get("history").entries[0].point, [1, 0]);
    write.mock.resetCalls();
    buffer.redo();
    assert.equal(write.mock.callCount(), 1);
    await main.saving;
    assert.deepEqual(main.workspaceState.get("history").entries[0].point, [3, 0]);
  });

  it("does not write history when an edit leaves every tracked point unchanged", (t) => {
    const write = t.mock.method(main.workspaceState, "update");
    editor.getBuffer().append("\n");
    assert.equal(write.mock.callCount(), 0);
  });

  it("retains tracked entries across a sustained series of committed writes", async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const component = lumine.views.getView(editor).component;
    editor.setCursorBufferPosition([0, 0]);
    for (let row = 0; row < 20; row++) {
      editor.insertNewline();
      component.updateSync();
      await main.saving;
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(main.history, history);
      assert.equal(history.buffers.size, 1);
      assert.deepEqual(main.workspaceState.get("history").entries[99].point, [101 + row, 0]);
    }
  });

  it("does not persist intermediate points from an aborted transaction", async (t) => {
    const write = t.mock.method(main.workspaceState, "update");
    const buffer = editor.getBuffer();
    buffer.transact(() => {
      buffer.insert([0, 0], "\n");
      buffer.abortTransaction();
    });
    assert.equal(write.mock.callCount(), 0);
    await main.saving;
    assert.deepEqual(main.workspaceState.get("history").entries[0].point, [1, 0]);
    buffer.insert([0, 0], "\n");
    assert.equal(write.mock.callCount(), 1);
    await main.saving;
    assert.deepEqual(main.workspaceState.get("history").entries[0].point, [2, 0]);
  });

  it("still persists a directly moved marker immediately", async (t) => {
    const write = t.mock.method(main.workspaceState, "update");
    history.entries[0].marker.setHeadBufferPosition([150, 0]);
    assert.equal(write.mock.callCount(), 1);
    await main.saving;
    assert.deepEqual(main.workspaceState.get("history").entries[0].point, [150, 0]);
  });

  it("owns one buffer subscription and releases it with the final entry", (t) => {
    assert.equal(history.buffers.size, 1);
    const subscription = history.buffers.get(editor.getBuffer()).subscription;
    const dispose = t.mock.method(subscription, "dispose");
    history.clear();
    assert.equal(dispose.mock.callCount(), 1);
    assert.equal(history.buffers.size, 0);
  });

  it("resolves repeated locations once and skips a non-editor sharing the URI", (t) => {
    const state = history.serialize();
    const workspace = lumine.workspace;
    const pane = workspace.paneForItem(editor);
    const uri = editor.getURI();
    const alternate = {
      canCopy: () => false,
      getTitle: () => "Alternative viewer",
      getURI: () => uri,
      element: document.createElement("div"),
    };
    pane.addItem(alternate, { index: 0 });
    pane.activateItem(alternate);
    const lookup = t.mock.method(workspace, "getPaneItemsForURI");
    const scan = t.mock.method(workspace, "paneForURI");
    const restored = history.constructor.deserialize(state);
    try {
      assert.deepEqual(
        lookup.mock.calls.map((call) => call.arguments),
        [[uri]],
      );
      assert.equal(scan.mock.callCount(), 0);
      assert.equal(restored.entries.length, 100);
      assert.equal(
        restored.entries.every((entry) => entry.editor === editor),
        true,
      );
    } finally {
      restored.destroy();
      pane.removeItem(alternate, false);
    }
  });

  it("groups marker moves after history is restored and releases a closed editor", async (t) => {
    const state = history.serialize();
    history.destroy();
    const History = require("../../lib/history");
    const changed = t.mock.fn();
    history = main.history = History.deserialize(state, { onDidChange: changed });
    editor.getBuffer().insert([0, 0], "\n");
    assert.equal(changed.mock.callCount(), 1);
    assert.deepEqual(history.entries[99].point.toArray(), [101, 0]);
    editor.destroy();
    assert.equal(history.buffers.size, 0);
  });
});
