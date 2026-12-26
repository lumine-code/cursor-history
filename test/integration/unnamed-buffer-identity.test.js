const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Point } = require("lumine");

describe("Cursor History unnamed buffer identity", () => {
  let main, first, second, sibling, history;

  beforeEach(async (testContext) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      testContext.mock.method(lumine.shell, method, async () => {});
    testContext.mock.method(lumine.application, "openWindow", async () => {});
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("cursor-history")).mainModule;
    first = await lumine.workspace.open();
    second = await lumine.workspace.open();
    first.setText("first\nline\nline\nline\nlast");
    second.setText("second\nline\nline\nline\nlast");
    assert.equal(first.getURI(), undefined);
    assert.equal(second.getURI(), undefined);
    first.setCursorBufferPosition([4, 0]);
    second.setCursorBufferPosition([4, 0]);
  });

  afterEach(async () => {
    first?.destroy();
    second?.destroy();
    sibling?.destroy();
    if (lumine.packages.isPackageActive("cursor-history"))
      await lumine.packages.deactivatePackage("cursor-history");
    if (lumine.packages.isPackageLoaded("cursor-history"))
      await lumine.packages.unloadPackage("cursor-history");
    await lumine.fileWatchClient.settlePendingTeardown();
    main = first = second = sibling = history = null;
  });

  async function recordAndReturn(t, single, enableAfterRecord = false) {
    lumine.config.set("cursor-history.keepSingleEntryPerBuffer", single);
    lumine.config.set("cursor-history.flashOnLand", false);
    history = main.getHistory();
    history.add({ editor: first, point: new Point(0, 0) });
    history.add({ editor: second, point: new Point(1, 0) });
    if (enableAfterRecord) lumine.config.set("cursor-history.keepSingleEntryPerBuffer", true);
    assert.deepEqual(
      history.getValidEntries().map(({ editor }) => editor),
      [first, second],
    );
    lumine.workspace.getActivePane().activateItem(first);
    t.mock.method(history, "jump");
    lumine.commands.dispatch(first.getElement(), "cursor-history:prev-within-editor");
    assert.equal(history.jump.mock.callCount(), 1);
    await history.jump.mock.calls.at(-1).result;
    assert.equal(lumine.workspace.getActiveTextEditor(), first);
    assert.deepEqual(first.getCursorBufferPosition().toArray(), [0, 0]);
  }

  it("keeps each unnamed editor reachable with the one-entry option enabled", async (t) => {
    await recordAndReturn(t, true);
  });

  it("keeps ordinary unnamed history when the one-entry option is disabled", async (t) => {
    await recordAndReturn(t, false);
  });

  it("preserves distinct unnamed buffers when the option is enabled for existing history", async (t) => {
    await recordAndReturn(t, false, true);
  });

  it("keeps one entry for two actual split editors sharing an unnamed buffer", async () => {
    lumine.workspace.getActivePane().activateItem(first);
    sibling = (
      await lumine.workspace.copyPaneItem(lumine.workspace.getActivePane().getActiveItem(), {
        sourcePane: lumine.workspace.getActivePane(),
        splitDirection: "right",
      })
    ).pane.getActiveItem();
    assert.equal(sibling.getBuffer(), first.getBuffer());
    assert.equal(sibling.getURI(), undefined);
    lumine.config.set("cursor-history.keepSingleEntryPerBuffer", true);
    history = main.getHistory();
    history.add({ editor: first, point: new Point(0, 0) });
    history.add({ editor: sibling, point: new Point(1, 0) });
    assert.deepEqual(
      history.getValidEntries().map(({ editor }) => editor),
      [sibling],
    );
  });
});
