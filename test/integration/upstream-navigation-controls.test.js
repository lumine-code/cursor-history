const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("Cursor history historical issue controls", () => {
  let tick;
  beforeEach((t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
    tick = (ms) => t.mock.timers.tick(ms);
  });

  let main, editor;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("cursor-history")).mainModule;
    editor = await lumine.workspace.open(path.join(__dirname, "../fixtures", "sample-1.js"));
  });

  it("returns to the recorded editor when two panes share the same file URI", async () => {
    const originalPane = lumine.workspace.getActivePane();
    const secondPane = (
      await lumine.workspace.copyPaneItem(originalPane.getActiveItem(), {
        sourcePane: originalPane,
        splitDirection: "right",
      })
    ).pane;
    const copy = secondPane.getActiveItem();
    assert.notEqual(copy, editor);
    assert.equal(copy.getURI(), editor.getURI());
    copy.setCursorBufferPosition([2, 1]);
    main
      .getHistory()
      .add({ editor: copy, URI: copy.getURI(), point: copy.getCursorBufferPosition() });
    copy.setCursorBufferPosition([10, 0]);
    editor.setCursorBufferPosition([4, 0]);
    secondPane.activate();

    await main.getHistory().jump(copy, "prev");

    assert.equal(lumine.workspace.getActivePane(), secondPane);
    assert.deepEqual(copy.getCursorBufferPosition().toArray(), [2, 1]);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [4, 0]);
  });

  it("tracks the starting cursor through the actual Go To Line prompt", async () => {
    await lumine.packages.activatePackage("go-to-line");
    editor.setCursorBufferPosition([2, 1]);
    editor.element.focus();
    await lumine.commands.dispatch(editor.element, "go-to-line:toggle");
    const dialog = lumine.workspace.getElement().querySelector(".go-to-line lumine-input-dialog");
    assert.notEqual(dialog, null);
    dialog.getModel().getQueryEditor().setText("12");
    tick(100);
    await lumine.commands.dispatch(dialog, "core:confirm");
    assert.equal(editor.getCursorBufferPosition().row, 11);

    await lumine.commands.dispatch(editor.element, "cursor-history:prev");

    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [2, 1]);
  });

  it("accepts a non-element command target and inspects an unsaved history entry", async () => {
    assert.doesNotThrow(() =>
      lumine.commands.dispatch(window, "cursor-history-control:non-element"),
    );
    const untitled = await lumine.workspace.open();
    main
      .getHistory()
      .add({ editor: untitled, URI: untitled.getURI(), point: untitled.getCursorBufferPosition() });
    assert.doesNotThrow(() => main.getHistory().inspect());
  });
});
