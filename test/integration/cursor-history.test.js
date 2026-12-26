const { isDeepStrictEqual } = require("node:util");
const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

describe("cursor-history", () => {
  let commandDisposable;
  let editor;
  let editorElement;
  let main;
  let sampleOne;
  let sampleTwo;
  let tempDir;
  let temporaryEditors;
  const tempRoot = fs.realpathSync(os.tmpdir());

  beforeEach(async () => {
    tempDir = null;
    temporaryEditors = new Set();
    sampleOne = path.join(__dirname, "../fixtures", "sample-1.js");
    sampleTwo = path.join(__dirname, "../fixtures", "sample-2.js");
    globalThis.attachToDOM(lumine.workspace.getElement());

    commandDisposable = lumine.commands.add("lumine-text-editor", {
      "test:move-down-five"() {
        this.getModel().moveDown(5);
      },
    });

    const pack = await lumine.packages.activatePackage("cursor-history");
    main = pack.mainModule;
    editor = await lumine.workspace.open(sampleOne);
    editorElement = editor.element;
  });

  afterEach(() => {
    commandDisposable.dispose();
    for (const temporaryEditor of temporaryEditors) {
      if (!temporaryEditor.isDestroyed()) temporaryEditor.destroy();
    }
    if (tempDir) {
      assert.equal(path.dirname(path.resolve(tempDir)), path.resolve(tempRoot));
      assert.equal(path.basename(tempDir).startsWith("cursor-history-spec-"), true);
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  async function openTemporaryEditor() {
    tempDir ??= fs.mkdtempSync(path.join(tempRoot, "cursor-history-spec-"));
    const filePath = path.join(tempDir, "source.txt");
    fs.writeFileSync(filePath, "zero\none\nsecond\nthird\n");
    const temporaryEditor = await lumine.workspace.open(filePath);
    temporaryEditor.setCursorBufferPosition([1, 2]);
    temporaryEditors.add(temporaryEditor);
    return temporaryEditor;
  }

  it("creates history lazily", () => {
    assert.ok(!main.history);
    assert.deepEqual(main.getHistory().entries, []);
  });

  it("records a cursor position after a command moves far enough", async () => {
    editor.setCursorBufferPosition([1, 3]);
    lumine.commands.dispatch(editorElement, "test:move-down-five");
    await conditionPromise(() => main.pendingTimeouts.size === 0, "cursor tracking to settle");

    assert.equal(main.history.entries.length, 1);
    assert.deepEqual(main.history.entries[0].point.toArray(), [1, 3]);
    assert.equal(main.history.entries[0].URI, sampleOne);
  });

  it("records the first command in a new project while the previous command was throttled", async () => {
    const paths = lumine.project.getPaths();
    editor.setCursorBufferPosition([1, 3]);
    lumine.commands.dispatch(editorElement, "test:move-down-five");
    try {
      lumine.project.setPaths([path.resolve(__dirname, "..")]);
      editor.setCursorBufferPosition([1, 3]);
      lumine.commands.dispatch(editorElement, "test:move-down-five");
      await conditionPromise(() => main.pendingTimeouts.size === 0, "cursor tracking to settle");

      assert.equal(main.history?.entries.length, 1);
      assert.deepEqual(main.history?.entries[0].point.toArray(), [1, 3]);
    } finally {
      lumine.project.setPaths(paths);
    }
  });

  it("does not record movement below the configured threshold", async () => {
    editor.setCursorBufferPosition([1, 0]);
    lumine.commands.dispatch(editorElement, "core:move-down");
    await conditionPromise(() => main.pendingTimeouts.size === 0, "cursor tracking to settle");
    assert.ok(!main.history);
  });

  it("finishes tracking against the actually focused embedded editor", async (t) => {
    const embeddedEditor = {};
    const location = {
      computeNeedToSave: t.mock.fn(() => false),
    };
    t.mock.method(lumine.workspace, "getFocusedTextEditor", () => embeddedEditor);
    t.mock.method(lumine.workspace, "getActiveTextEditor", () => editor);

    main.checkLocationChange(location, 100);
    await conditionPromise(() => main.pendingTimeouts.size === 0, "cursor tracking to settle");

    assert.ok(
      location.computeNeedToSave.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [
          embeddedEditor,
          {
            rowDelta: main.rowDeltaToRemember,
            columnDelta: main.columnDeltaToRemember,
          },
        ]),
      ),
    );
  });

  it("navigates backward and forward within an editor", async () => {
    const history = main.getHistory();
    editor.setCursorBufferPosition([1, 0]);
    history.add({ editor, point: editor.getCursorBufferPosition(), URI: sampleOne });
    editor.setCursorBufferPosition([6, 0]);
    history.add({ editor, point: editor.getCursorBufferPosition(), URI: sampleOne });
    editor.setCursorBufferPosition([11, 0]);

    await history.jump(editor, "prev", editor);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [6, 0]);
    await history.jump(editor, "prev", editor);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [1, 0]);
    await history.jump(editor, "next", editor);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [6, 0]);
  });

  it("uses the active editor when a menu command starts outside an editor", async (t) => {
    const panelButton = document.createElement("button");
    lumine.workspace.getElement().appendChild(panelButton);
    const history = main.getHistory();
    t.mock.method(history, "jump", async () => {});

    await lumine.commands.dispatch(panelButton, "cursor-history:prev");

    assert.ok(
      history.jump.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [editor, "prev", undefined]),
      ),
    );
    panelButton.remove();
  });

  it("keeps editor-only history traversal local without limiting cross-document history", async (t) => {
    const workspace = lumine.workspace.getElement();
    const history = main.getHistory();
    t.mock.method(history, "jump", async () => {});
    assert.equal(lumine.commands.canDispatch(workspace, "cursor-history:prev"), true);
    assert.equal(
      lumine.commands.canDispatch(workspace, "cursor-history:prev-within-editor"),
      false,
    );
    const mini = lumine.workspace.buildTextEditor({ mini: true });
    workspace.appendChild(mini.getElement());
    assert.equal(
      lumine.commands.canDispatch(mini.getElement(), "cursor-history:prev-within-editor"),
      false,
    );
    mini.destroy();
    await lumine.commands.dispatch(workspace, "cursor-history:prev-within-editor");
    assert.equal(history.jump.mock.callCount(), 0);
    await lumine.commands.dispatch(editorElement, "cursor-history:prev-within-editor");
    assert.deepEqual(
      history.jump.mock.calls.map((call) => call.arguments),
      [[editor, "prev", editor]],
    );
  });

  it("activates the existing editor when navigating across files", async (t) => {
    const history = main.getHistory();
    editor.setCursorBufferPosition([4, 2]);
    history.add({ editor, point: editor.getCursorBufferPosition(), URI: sampleOne });

    const secondEditor = await lumine.workspace.open(sampleTwo);
    secondEditor.setCursorBufferPosition([8, 0]);
    const open = t.mock.method(lumine.workspace, "open");
    await history.jump(secondEditor, "prev");

    assert.equal(lumine.workspace.getActiveTextEditor(), editor);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [4, 2]);
    assert.ok(
      open.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [editor, { searchAllPanes: true }]),
      ),
    );
  });

  it("reopens a closed file when its entry is visited", async () => {
    const history = main.getHistory();
    const secondEditor = await lumine.workspace.open(sampleTwo);
    secondEditor.setCursorBufferPosition([6, 1]);
    history.add({
      editor: secondEditor,
      point: secondEditor.getCursorBufferPosition(),
      URI: sampleTwo,
    });
    secondEditor.destroy();
    lumine.workspace.getActivePane().activateItem(editor);

    await history.jump(editor, "prev");
    const reopened = lumine.workspace.getActiveTextEditor();
    assert.equal(reopened.getURI(), sampleTwo);
    assert.deepEqual(reopened.getCursorBufferPosition().toArray(), [6, 1]);
  });

  it("persists valid cursor positions in project storage", async () => {
    const history = main.getHistory();
    editor.setCursorBufferPosition([3, 4]);
    history.add({ editor, point: editor.getCursorBufferPosition(), URI: sampleOne });

    await main.saving;
    const state = { history: main.workspaceState.get("history") };
    assert.deepEqual(state.history.entries, [{ point: [3, 4], URI: sampleOne }]);
    assert.equal(state.history.index, 1);
  });

  it("deserializes an entry whose URI is open as a non-editor pane item", async () => {
    const uri = "cursor-history-spec://preview";
    const opener = lumine.workspace.addOpener((itemURI) => {
      if (itemURI === uri) {
        return {
          element: document.createElement("div"),
          canCopy: () => false,
          getURI: () => uri,
          getTitle: () => "Preview",
        };
      }
    });

    try {
      await lumine.workspace.open(uri);
      await main.workspaceState.update("history", {
        index: 1,
        entries: [{ point: [2, 1], URI: uri }],
      });
      const history = main.getHistory();

      assert.equal(history.entries.length, 1);
      assert.equal(history.entries[0].editor, undefined);
      assert.deepEqual(history.entries[0].point.toArray(), [2, 1]);
    } finally {
      opener.dispose();
    }
  });

  it("clears entries and their markers", () => {
    const history = main.getHistory();
    history.add({ editor, point: editor.getCursorBufferPosition(), URI: sampleOne });
    const entry = history.entries[0];
    history.clear();

    assert.deepEqual(history.entries, []);
    assert.equal(entry.destroyed, true);
  });

  describe("renamed and saved history targets", () => {
    for (const operation of ["rename", "save-as"]) {
      it(`follows ${operation} through serialization and closing/reopening`, async () => {
        const source = await openTemporaryEditor();
        const history = main.getHistory();
        history.add({
          editor: source,
          point: source.getCursorBufferPosition(),
          URI: source.getURI(),
        });
        const entry = history.entries[0];
        const targetPath = path.join(tempDir, "target.txt");

        if (operation === "rename") {
          fs.renameSync(source.getPath(), targetPath);
          source.getBuffer().setPath(targetPath);
        } else {
          await source.saveAs(targetPath);
        }
        const targetURI = source.getURI();
        assert.equal(entry.URI, targetURI);
        assert.deepEqual(history.serialize().entries, [{ point: [1, 2], URI: targetURI }]);
        source.destroy();
        assert.equal(entry.isValid(), true);
        assert.deepEqual(history.serialize().entries, [{ point: [1, 2], URI: targetURI }]);
        lumine.workspace.getActivePane().activateItem(editor);

        await history.jump(editor, "prev");

        const reopened = lumine.workspace.getActiveTextEditor();
        temporaryEditors.add(reopened);
        assert.equal(reopened.getURI(), targetURI);
        assert.deepEqual(reopened.getCursorBufferPosition().toArray(), [1, 2]);
      });
    }

    it("restores the renamed URI after the package generation is unloaded", async () => {
      const source = await openTemporaryEditor();
      const history = main.getHistory();
      history.add({
        editor: source,
        point: source.getCursorBufferPosition(),
        URI: source.getURI(),
      });
      const targetPath = path.join(tempDir, "renamed.txt");
      fs.renameSync(source.getPath(), targetPath);
      source.getBuffer().setPath(targetPath);
      const targetURI = source.getURI();
      source.destroy();
      await main.saving;
      const state = { history: main.workspaceState.get("history") };
      assert.deepEqual(state.history.entries, [{ point: [1, 2], URI: targetURI }]);

      await lumine.packages.deactivatePackage("cursor-history");
      ({ mainModule: main } = await lumine.packages.activatePackage("cursor-history"));
      await main.workspaceState.update("history", state.history);
      const restored = main.getHistory();
      assert.equal(restored.entries.length, 1);
      assert.equal(restored.entries[0].URI, targetURI);
      lumine.workspace.getActivePane().activateItem(editor);

      await restored.jump(editor, "prev");

      const reopened = lumine.workspace.getActiveTextEditor();
      temporaryEditors.add(reopened);
      assert.equal(reopened.getURI(), targetURI);
      assert.deepEqual(reopened.getCursorBufferPosition().toArray(), [1, 2]);
    });

    it("retains an untitled position after its first save and closing", async () => {
      tempDir = fs.mkdtempSync(path.join(tempRoot, "cursor-history-spec-"));
      const source = await lumine.workspace.open();
      temporaryEditors.add(source);
      source.setText("zero\none\nsecond\n");
      source.setCursorBufferPosition([1, 2]);
      const history = main.getHistory();
      history.add({
        editor: source,
        point: source.getCursorBufferPosition(),
        URI: source.getURI(),
      });
      const entry = history.entries[0];

      await source.saveAs(path.join(tempDir, "first-save.txt"));
      const targetURI = source.getURI();
      source.destroy();

      assert.equal(entry.destroyed, false);
      assert.equal(entry.isValid(), true);
      assert.deepEqual(history.serialize().entries, [{ point: [1, 2], URI: targetURI }]);
    });

    it("uses the live URI when a location captured before Save As arrives later", async () => {
      const source = await openTemporaryEditor();
      const location = {
        editor: source,
        point: source.getCursorBufferPosition(),
        URI: source.getURI(),
      };
      await source.saveAs(path.join(tempDir, "saved.txt"));
      const history = main.getHistory();

      history.add(location);

      assert.equal(history.entries[0].URI, source.getURI());
    });

    for (const cleanup of ["clear", "deactivate"]) {
      it(`releases the path subscription after ${cleanup}`, async (t) => {
        const source = await openTemporaryEditor();
        const subscribe = t.mock.method(source, "onDidChangePath");
        const history = main.getHistory();
        history.add({
          editor: source,
          point: source.getCursorBufferPosition(),
          URI: source.getURI(),
        });
        const entry = history.entries[0];
        assert.equal(subscribe.mock.callCount(), 1);
        const registration = subscribe.mock.calls.at(-1).result;
        const dispose = t.mock.method(registration, "dispose");

        if (cleanup === "clear") history.clear();
        else await lumine.packages.deactivatePackage("cursor-history");
        assert.equal(dispose.mock.callCount(), 1);
        source.getBuffer().setPath(path.join(tempDir, "after-cleanup.txt"));
        assert.equal(entry.URI, null);
      });
    }
  });
});
