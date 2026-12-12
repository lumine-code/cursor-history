const Entry = require("./entry");

function getConfig(param) {
  return lumine.config.get(`cursor-history.${param}`);
}

function bufferIdentity(entry) {
  return entry.URI || entry.editor?.getBuffer();
}

function functionForDuplicateBy(fn) {
  const seen = new Set();
  return function (entry) {
    const key = fn(entry);
    const isDuplicate = seen.has(key);
    if (!isDuplicate) {
      seen.add(key);
    }
    return isDuplicate;
  };
}

module.exports = class History {
  serialize() {
    let index = 0;
    const entries = [];
    for (const [originalIndex, entry] of this.entries.entries()) {
      if (!entry.isValid() || !entry.URI) continue;
      if (originalIndex < this.index) index++;
      entries.push(entry.serialize());
    }
    return {
      index,
      entries,
    };
  }

  static deserialize(state, options) {
    const history = new History(options);
    history.index = state.index;
    // One file can account for the entire history. Resolve it once per
    // restore, skipping other viewers that advertise the same URI.
    const workspace = lumine.workspace;
    const editors = new Map();
    const active = workspace.getActiveTextEditor();
    history.entries = state.entries.map(({ URI, point }) => {
      if (URI && !editors.has(URI)) {
        const items = workspace.getPaneItemsForURI(URI);
        const editor = items.includes(active)
          ? active
          : items.find((item) => workspace.isTextEditor(item));
        editors.set(URI, editor);
      }
      return history.createEntry({ URI, point, editor: editors.get(URI) });
    });
    return history;
  }

  constructor({ onDidChange = () => {} } = {}) {
    this.destroyed = false;
    this.jumpRequest = null;
    this.onDidChange = onDidChange;
    this.buffers = new Map();
    this.init();
    this.destroyFlash = this.destroyFlash.bind(this);
    this.configObserver = lumine.config.observe(
      "cursor-history.keepSingleEntryPerBuffer",
      (value) => {
        if (value) this.uniqueByBuffer();
      },
    );
  }

  init() {
    this.index = 0;
    this.entries = [];
  }

  createEntry(location) {
    let buffer;
    const options = {
      onDidChange: this.onDidChange,
      onDidTextChange: () => (this.buffers.get(buffer).dirty = true),
      onDidDetach: () => this.releaseBuffer(buffer, entry),
    };
    const entry = new Entry({ ...location, ...options });
    if (entry.editor) {
      buffer = entry.editor.getBuffer();
      this.retainBuffer(buffer, entry);
    }
    return entry;
  }

  retainBuffer(buffer, entry) {
    let record = this.buffers.get(buffer);
    if (!record) {
      record = { entries: new Set(), dirty: false };
      this.buffers.set(buffer, record);
      // Native marker positions already reflect the committed transaction here;
      // individual display-marker notifications may arrive later. Read every
      // final point before persisting one snapshot, without per-marker writes.
      record.subscription = buffer.onDidApplyChanges(() => {
        let changed = record.dirty;
        record.dirty = false;
        for (const entry of record.entries) changed = entry.updatePoint() || changed;
        if (changed) this.onDidChange();
      });
    }
    record.entries.add(entry);
  }

  releaseBuffer(buffer, entry) {
    const record = this.buffers.get(buffer);
    if (record && record.entries.delete(entry) && record.entries.size === 0) {
      record.subscription.dispose();
      this.buffers.delete(buffer);
    }
  }

  clear() {
    if (this.destroyed) return;
    this.jumpRequest = null;
    this.destroyEntries(this.entries);
    this.init();
    return this.onDidChange();
  }

  getValidEntries() {
    return this.entries.filter((entry) => entry.isValid());
  }

  destroyEntries(entries, fn) {
    for (const entry of entries) {
      if (!fn || fn(entry)) {
        entry.destroy();
      }
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.jumpRequest = null;
    this.destroyFlash();
    this.configObserver.dispose();
    this.destroyEntries(this.entries);
    this.index = this.entries = this.configObserver = null;
  }

  findIndex(direction, editor) {
    if (direction === "next") {
      for (let i = this.index + 1; i < this.entries.length; i++) {
        if (this.isJumpableEntry(this.entries[i], editor)) {
          return i;
        }
      }
    } else if (direction === "prev") {
      for (let i = this.index - 1; i >= 0; i--) {
        if (this.isJumpableEntry(this.entries[i], editor)) {
          return i;
        }
      }
    }
    return -1;
  }

  isJumpableEntry(entry, editor) {
    if (!entry.isValid()) return false;

    if (editor) {
      const jumpable = entry.URI ? entry.URI === editor.getURI() : entry.editor === editor;
      if (!jumpable) return false;
    }

    // When entry have URI we can open on any pane.
    // If not, it's editor must be already exist in current pane.
    if (getConfig("searchAllPanes")) {
      return true;
    } else {
      return entry.URI || lumine.workspace.getActivePane().hasItem(entry.editor);
    }
  }

  indexIsAtHead() {
    return this.index === this.entries.length;
  }

  setIndexToHead() {
    // We will set index to entries.length, which means index will not point to valid entry.
    // Thus, we can splice dirty entries this time!!
    // Scrub invalid
    this.destroyEntries(this.entries, (entry) => !entry.isValid());
    this.entries = this.getValidEntries();

    // Enforce max history limit
    const removeCount = this.entries.length - getConfig("max");
    if (removeCount > 0) {
      this.destroyEntries(this.entries.splice(0, removeCount));
    }

    this.index = this.entries.length;
  }

  // History concatenation mimicking Vim's way.
  // newEntry(=old position from where you jump to land here) is
  // *always* added to end of @entries.
  // Whenever newEntry is added old Marker wich have same row with
  // newEntry is removed.
  // This allows you to get back to old position(row) only once.
  //
  //  http://vimhelp.appspot.com/motion.txt.html#jump-motions
  //
  // e.g
  //  1st column: index of @entries
  //  2nd column: row of each Marker indicate.
  //  >: indicate @index
  //
  // Case-1:
  //   Jump from row=7 to row=9 then back with `cursor-history:prev`.
  //
  //     [1]   [2]    [3]
  //     0 1   0 1    0 1
  //     1 3   1 3    1 3
  //     2 5   2 5    2 5
  //   > 3 7   3 8    3 8
  //     4 8   4 7  > 4 7
  //         >   _    5 9
  //
  // 1. Initial State, @index=3(row=7)
  // 2. Jump from row=7 to row=9, newEntry(row=7) is appended to end
  //    of @entries then old row=7(@index=3) was deleted.
  //    @index adjusted to head of @entries(@index = @entries.length).
  // 3. Back from row=9 to row=7 with `cursor-history:prev`.
  //    newEntry(row=9) is appended to end of @entries.
  //    No special @index adjustment.
  //
  // Case-2:
  //  Jump from row=3 to row=7 then back with `cursor-history.prev`.
  //
  //     [1]   [2]    [3]
  //     0 1   0 1    0 1
  //   > 1 3   1 5    1 5
  //     2 5   2 7    2 8
  //     3 7   3 8  > 3 3
  //     4 8   4 3    4 7
  //         >   _
  //
  // 1. Initial State, @index=1(row=3)
  // 2. Jump from row=3 to row=7, newEntry(row=3) is appended to end
  //    of @entries then old row=3(@index=1) was deleted.
  //    @index adjusted to head of @entries(@index = @entries.length).
  // 3. Back from row=7 to row=3 with `cursor-history:prev`.
  //    newEntry(row=7) is appended to end of @entries.
  //    No special @index adjustment.
  //
  add(location, { setIndexToHead = true } = {}) {
    const newEntry = this.createEntry(location);
    if (setIndexToHead) {
      if (getConfig("keepSingleEntryPerBuffer")) {
        this.destroyEntries(
          this.entries,
          (entry) => bufferIdentity(newEntry) === bufferIdentity(entry),
        );
      } else {
        this.destroyEntries(this.entries, (entry) => newEntry.isAtSameRow(entry));
      }
    }

    this.entries.push(newEntry);

    if (setIndexToHead) {
      this.setIndexToHead();
    }

    if (location.reason) {
      this.debug(`${location.reason} [${location.command}]`);
    }
    return this.onDidChange();
  }

  uniqueByBuffer() {
    const isDuplicate = functionForDuplicateBy(bufferIdentity);
    this.destroyEntries(this.entries.slice().reverse(), isDuplicate);
    this.setIndexToHead();
    return this.onDidChange();
  }

  // Replacing an editor's whole buffer can move several markers to the same position.
  // See #36 for detail.
  destroyDuplicateEntries() {
    const entries = this.getValidEntries();
    const positionsByBuffer = new Map();
    this.destroyEntries(entries.slice().reverse(), (entry) => {
      const identity = bufferIdentity(entry);
      const position = entry.point.toString();
      let positions = positionsByBuffer.get(identity);
      if (!positions) positionsByBuffer.set(identity, (positions = new Set()));
      if (positions.has(position)) return true;
      positions.add(position);
      return false;
    });
  }

  async jump(editor, direction, editorToFind) {
    if (this.destroyed) return;
    this.destroyDuplicateEntries();
    const index = this.findIndex(direction, editorToFind);
    if (index === -1) {
      return;
    }

    const fromURI = editor?.getURI();

    // NOTE
    // indexIsAtHead() check must be done BEFORE updating index on next line
    // Why also need postpoine excution by pendingAddHistory() is
    // this.add() invalidate invalid entry.
    if (editor && direction === "prev" && this.indexIsAtHead()) {
      const location = {
        editor: editor,
        point: editor.getCursorBufferPosition(),
        URI: fromURI,
      };
      this.add(location, { setIndexToHead: false });
    }

    const entry = this.entries[index];
    const target = entry.editor;
    const uri = entry.URI;
    const pane = target && lumine.workspace.paneForItem(target);
    const container = pane?.getContainer();
    const pathRevision = target?.getBuffer().getPathRevision();
    const request = {};
    this.jumpRequest = request;
    const owns = () =>
      !this.destroyed &&
      this.jumpRequest === request &&
      entry.editor === target &&
      entry.URI === uri &&
      entry.isValid() &&
      (!target || target.getBuffer().getPathRevision() === pathRevision) &&
      (!pane ||
        (pane.getContainer() === container && lumine.workspace.paneForItem(target) === pane));

    try {
      this.index = index;
      this.onDidChange();
      if (!owns()) return;
      let landingEditor;
      if (target?.isAlive()) {
        landingEditor = await lumine.workspace.open(target, {
          searchAllPanes: true,
        });
        if (!owns()) return;
      }

      if (!landingEditor) {
        landingEditor = await lumine.workspace.open(uri, {
          pending: getConfig("openInPendingState"),
          searchAllPanes: getConfig("searchAllPanes"),
        });
      }

      if (
        !owns() ||
        !lumine.workspace.isTextEditor(landingEditor) ||
        !landingEditor.isAlive() ||
        (target ? landingEditor !== target : landingEditor.getURI() !== uri)
      )
        return;
      this.land(landingEditor, entry, entry.URI ? entry.URI === fromURI : entry.editor === editor);
      this.debug(direction);
    } catch (error) {
      if (owns()) throw error;
    } finally {
      if (this.jumpRequest === request) this.jumpRequest = null;
    }
  }

  land(editor, entry, isSameURI) {
    const oldRow = editor.getCursorBufferPosition().row;
    const point = entry.point;
    editor.setCursorBufferPosition(point, { autoscroll: false });
    editor.scrollToZone();

    if (getConfig("flashOnLand") && (!isSameURI || oldRow !== point.row)) {
      this.flash(editor);
    }
  }

  flash(editor) {
    this.destroyFlash();

    this.flashMarker = editor.markBufferPosition(editor.getCursorBufferPosition());
    editor.decorateMarker(this.flashMarker, { type: "line", class: "cursor-history-flash-line" });

    this.onCursorChangeDisposable = editor.onDidChangeCursorBufferPosition(this.destroyFlash);
    this.flashTimeout = setTimeout(this.destroyFlash, 800); // 800ms sync with animation-duration in CSS.
  }

  destroyFlash() {
    if (this.flashTimeout) {
      clearTimeout(this.flashTimeout);
      this.flashTimeout = null;
    }
    if (this.flashMarker) {
      this.flashMarker.destroy();
      this.flashMarker = null;
    }
    if (this.onCursorChangeDisposable) {
      this.onCursorChangeDisposable.dispose();
      this.onCursorChangeDisposable = null;
    }
  }

  inspect() {
    const entries = this.entries.slice();
    if (this.index === this.entries.length) {
      entries.push({ inspect: () => "" });
    }
    const linePrefix = (i) => (i === this.index ? "> " : "  ");

    return entries.map((e, i) => `${linePrefix(i)}${i}: ${e.inspect()}`).join("\n");
  }

  debug(msg) {
    if (getConfig("debug")) {
      this.log(msg);
    }
  }

  log(msg) {
    console.log(`# cursor-history: ${msg}\n${this.inspect()}\n\n`);
  }
};
