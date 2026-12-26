const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Point } = require("lumine");

describe("Cursor jumps preserve unnamed buffer identity", () => {
  let main, first, second, sibling, history;
  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      t.mock.method(lumine.shell, method, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("cursor-history")).mainModule;
    lumine.config.set("cursor-history.flashOnLand", false);
    first = await lumine.workspace.open();
    second = await lumine.workspace.open();
    first.setText("first\nline\nline\nline\nlast");
    second.setText("second\nline\nline\nline\nlast");
    first.setCursorBufferPosition([4, 0]);
    second.setCursorBufferPosition([4, 0]);
  });

  afterEach(async () => {
    if (lumine.packages.isPackageLoaded("cursor-history"))
      await lumine.packages.unloadPackage("cursor-history");
    first?.destroy();
    second?.destroy();
    sibling?.destroy();
    await lumine.fileWatchClient.settlePendingTeardown();
    main = first = second = sibling = history = null;
  });

  for (const single of [false, true]) {
    it(`keeps distinct buffers at the same position with single-entry mode ${single}`, async () => {
      lumine.config.set("cursor-history.keepSingleEntryPerBuffer", single);
      history = main.getHistory();
      history.add({ editor: first, point: new Point(0, 0) });
      history.add({ editor: second, point: new Point(0, 0) });
      assert.deepEqual(
        history.getValidEntries().map((entry) => entry.editor),
        [first, second],
      );
      await lumine.commands.dispatch(first.getElement(), "cursor-history:prev-within-editor");
      assert.deepEqual(first.getCursorBufferPosition().toArray(), [0, 0]);
      assert.deepEqual(second.getCursorBufferPosition().toArray(), [4, 0]);
      assert.equal(
        history.getValidEntries().some((entry) => entry.editor === second),
        true,
      );
    });
  }

  it("still keeps the newest duplicate for split editors sharing one buffer", async () => {
    lumine.config.set("cursor-history.keepSingleEntryPerBuffer", false);
    const pane = lumine.workspace.paneForItem(first);
    pane.activateItem(first);
    sibling = (
      await lumine.workspace.copyPaneItem(pane.getActiveItem(), {
        sourcePane: pane,
        splitDirection: "right",
      })
    ).pane.getActiveItem();
    assert.equal(sibling.getBuffer(), first.getBuffer());
    history = main.getHistory();
    history.add({ editor: first, point: new Point(0, 0) });
    const older = history.getValidEntries().at(-1);
    history.add({ editor: sibling, point: new Point(0, 0) });
    const latest = history.getValidEntries().at(-1);
    await lumine.commands.dispatch(first.getElement(), "cursor-history:prev");
    assert.equal(older.destroyed, true);
    assert.equal(latest.isValid(), true);
    assert.equal(lumine.workspace.getActiveTextEditor(), sibling);
    assert.deepEqual(sibling.getCursorBufferPosition().toArray(), [0, 0]);
  });
});
