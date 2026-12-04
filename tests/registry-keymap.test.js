import { describe, it, expect, vi, afterEach, afterAll } from 'vitest';
import { attachEditor, setActiveEditorPanel } from '../src/ext/registry';
import { EditorCore } from '../src/editor/EditorCore';
import { activate as activateRoles } from '../extensions/dev.roles/main.js';
import { createConversationSearchController } from '../extensions/dev.search-replace/main.js';

const originalPlatform = vi.hoisted(() => {
  const platform = window.navigator.platform;
  Object.defineProperty(window.navigator, 'platform', { value: 'MacIntel', configurable: true });
  return platform;
});

function press(core, key, modifiers = {}) {
  core.focus();
  const event = new KeyboardEvent('keydown', {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    keyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : {
      Tab: 9, ArrowDown: 40
    }[key],
    metaKey: true, ...modifiers, bubbles: true, cancelable: true
  });
  core.view.contentDOM.dispatchEvent(event);
  return event;
}

describe('Registry Keymap', () => {
  const cores = [];
  const subscriptions = [];

  function createEditors(commentText = 'hello\nassistant hi') {
    const create = (text, panelId) => {
      const parent = document.createElement('div');
      parent.className = panelId.startsWith('comments:') ? 'zion-comments-editor' : 'zion-editor-host';
      document.body.appendChild(parent);
      const core = new EditorCore(parent, text);
      cores.push({ core, parent });
      return { core, proxy: attachEditor(core, panelId) };
    };
    const main = create('user main session', 'main-panel');
    const comment = create(commentText, 'comments:thread-1');
    setActiveEditorPanel('main-panel');
    return { main, comment };
  }

  afterEach(() => {
    subscriptions.splice(0).reverse().forEach(d => d.dispose());
    cores.splice(0).reverse().forEach(({ core, parent }) => {
      core.dispose();
      parent.remove();
    });
    vi.restoreAllMocks();
  });

  afterAll(() => {
    Object.defineProperty(window.navigator, 'platform', { value: originalPlatform, configurable: true });
  });

  it('Cmd-U toggles user on the comment current line without changing the main session', async () => {
    const { main, comment } = createEditors('hello\nassistant hi\nsystem untouched');
    await activateRoles({ subscriptions });
    comment.proxy.setCursor({ line: 1, ch: 10 });

    expect(press(comment.core, 'u').defaultPrevented).toBe(true);
    expect(comment.proxy.getValue()).toBe('hello\nuser hi\nsystem untouched');
    expect(press(comment.core, 'u').defaultPrevented).toBe(true);
    expect(comment.proxy.getValue()).toBe('hello\nhi\nsystem untouched');
    expect(main.proxy.getValue()).toBe('user main session');
    expect(window.zion.window.activeEditor).toBe(main.proxy);
    expect(window.zion.state.get('editors.activePanelId')).toBe('main-panel');

    press(main.core, 'u');
    expect(main.proxy.getValue()).toBe('main session');
    expect(comment.proxy.getValue()).toBe('hello\nhi\nsystem untouched');
  });

  it('Cmd-Alt-U/A/S target the comment editor and replace the current role', async () => {
    const { main, comment } = createEditors('hello\nplain text');
    await activateRoles({ subscriptions });
    comment.proxy.setCursor({ line: 1, ch: 4 });
    for (const [key, role] of [['u', 'user'], ['a', 'assistant'], ['s', 'system']]) {
      expect(press(comment.core, key, { altKey: true }).defaultPrevented).toBe(true);
      expect(comment.proxy.getValue()).toBe(`hello\n${role} plain text`);
      expect(main.proxy.getValue()).toBe('user main session');
      expect(window.zion.window.activeEditor).toBe(main.proxy);
    }
  });

  it('checks hasSelection on the editor that received the key', () => {
    const { main, comment } = createEditors();
    const selections = [];
    subscriptions.push(window.zion.commands.registerCommand('test.selection', () => {
      selections.push(window.zion.window.activeEditor.getSelection());
    }));
    subscriptions.push(window.zion.keybindings.register({
      command: 'test.selection', key: 'Mod-Shift-t', when: 'hasSelection'
    }));

    main.core.view.dispatch({ selection: { anchor: 0, head: 4 } });
    expect(press(comment.core, 'T', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(selections).toEqual([]);

    main.core.view.dispatch({ selection: { anchor: 0 } });
    comment.core.view.dispatch({ selection: { anchor: 0, head: 5 } });
    expect(press(comment.core, 'T', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(selections).toEqual(['hello']);
    expect(window.zion.window.activeEditor).toBe(main.proxy);
  });

  it('keeps the originating editor through nested commands and restores it after an error', () => {
    const { main, comment } = createEditors();
    const seen = [];
    subscriptions.push(window.zion.commands.registerCommand('test.inner', () => {
      seen.push(window.zion.window.activeEditor);
    }));
    subscriptions.push(window.zion.commands.registerCommand('test.outer', () => {
      seen.push(window.zion.window.activeEditor);
      window.zion.commands.executeCommand('test.inner');
      seen.push(window.zion.window.activeEditor);
      throw new Error('command failure');
    }));
    subscriptions.push(window.zion.keybindings.register({
      command: 'test.outer', key: 'Mod-Shift-t', when: 'editorFocus'
    }));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(press(comment.core, 'T', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(seen).toEqual([comment.proxy, comment.proxy, comment.proxy]);
    expect(error).toHaveBeenCalled();
    expect(window.zion.window.activeEditor).toBe(main.proxy);
    window.zion.commands.executeCommand('test.inner');
    expect(seen.at(-1)).toBe(main.proxy);
  });

  it('undoes and redoes a comment role change with Cmd-Z and Cmd-Shift-Z', async () => {
    const { main, comment } = createEditors('hello');
    await activateRoles({ subscriptions });
    press(comment.core, 'u');
    expect(comment.proxy.getValue()).toBe('user hello');
    expect(press(comment.core, 'z').defaultPrevented).toBe(true);
    expect(comment.proxy.getValue()).toBe('hello');
    expect(press(comment.core, 'Z', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(comment.proxy.getValue()).toBe('user hello');
    expect(main.proxy.getValue()).toBe('user main session');
  });

  it('uses the same select-all, indentation, and copy-line bindings in both editors', () => {
    const { main, comment } = createEditors('first\nsecond');
    main.proxy.setValue('first\nsecond');
    for (const { core, proxy } of [main, comment]) {
      expect(press(core, 'a').defaultPrevented).toBe(true);
      expect(proxy.getSelection()).toBe('first\nsecond');
      expect(press(core, 'Tab', { metaKey: false }).defaultPrevented).toBe(true);
      expect(proxy.getValue()).toBe('  first\n  second');
      expect(press(core, 'Tab', { metaKey: false, shiftKey: true }).defaultPrevented).toBe(true);
      expect(proxy.getValue()).toBe('first\nsecond');
      proxy.setCursor({ line: 0, ch: 2 });
      expect(press(core, 'ArrowDown', {
        metaKey: false, altKey: true, shiftKey: true
      }).defaultPrevented).toBe(true);
      expect(proxy.getValue()).toBe('first\nfirst\nsecond');
    }
  });

  it('Cmd-F searches the originating comment after focus moves into the search field', () => {
    const { main, comment } = createEditors('hello first\nhello second');
    const controller = createConversationSearchController({ subscriptions: [] }, window.zion);
    subscriptions.push(controller);
    comment.core.view.dispatch({ selection: { anchor: 0, head: 5 } });

    expect(press(comment.core, 'f').defaultPrevented).toBe(true);
    const input = controller.panel.querySelector('[data-search-control="search-input"]');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('hello');
    expect(controller.panel.parentElement).toBe(comment.core.view.dom.parentElement);
    input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true
    }));
    expect(comment.core.view.state.selection.main.from).toBe(12);
    expect(main.core.view.state.selection.main.empty).toBe(true);
    input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', shiftKey: true, bubbles: true, cancelable: true
    }));
    expect(comment.core.view.state.selection.main.from).toBe(0);
    input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', metaKey: true, bubbles: true, cancelable: true
    }));
    expect(comment.core.view.state.selection.ranges).toHaveLength(2);
    expect(main.core.view.state.selection.main.empty).toBe(true);
    input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true
    }));
    expect(comment.core.view.hasFocus).toBe(true);
    expect(window.zion.window.activeEditor).toBe(main.proxy);
    main.core.view.dispatch({ selection: { anchor: 0, head: 4 } });
    press(main.core, 'f');
    expect(input.value).toBe('user');
    expect(controller.panel.parentElement).toBe(main.core.view.dom.parentElement);
    expect(comment.core.view.dom.querySelector('.cm-searchMatch')).toBeNull();
  });

  it('Cmd-H replaces only the originating comment from the search panel', () => {
    const { main, comment } = createEditors('hello first\nhello second');
    main.proxy.setValue('hello main session');
    const controller = createConversationSearchController({ subscriptions: [] }, window.zion);
    subscriptions.push(controller);
    comment.core.view.dispatch({ selection: { anchor: 0, head: 5 } });

    expect(press(comment.core, 'h').defaultPrevented).toBe(true);
    const replacement = controller.panel.querySelector('[data-search-control="replace-input"]');
    replacement.value = 'updated';
    replacement.dispatchEvent(new Event('input', { bubbles: true }));
    replacement.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true
    }));
    expect(comment.proxy.getValue()).toBe('updated first\nhello second');
    expect(main.proxy.getValue()).toBe('hello main session');
    replacement.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', metaKey: true, bubbles: true, cancelable: true
    }));
    expect(comment.proxy.getValue()).toBe('updated first\nupdated second');
    expect(main.proxy.getValue()).toBe('hello main session');
    expect(window.zion.window.activeEditor).toBe(main.proxy);
  });
});
