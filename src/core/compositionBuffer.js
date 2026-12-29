/**
 * Pure-JS Unicode composition buffer and input delivery mode metadata for
 * Grab & Replay text editing.
 */

/** @type {readonly ('live'|'grab-and-replay'|'auto-steam')[]} */
export const INPUT_DELIVERY_MODES = Object.freeze([
    'live',
    'grab-and-replay',
    'auto-steam',
]);

/** @type {Readonly<Record<'live'|'grab-and-replay'|'auto-steam', Readonly<{ id: string, label: string, description: string }>>>} */
export const INPUT_DELIVERY_MODE_META = Object.freeze({
    live: Object.freeze({
        id: 'live',
        label: 'Input Live',
        description: 'Send every keystroke immediately to the focused window.',
    }),
    'grab-and-replay': Object.freeze({
        id: 'grab-and-replay',
        label: 'Input Grab and Replay',
        description: 'Take modal focus while open, buffer edits locally, and replay on close.',
    }),
    'auto-steam': Object.freeze({
        id: 'auto-steam',
        label: 'Live + Grab and Replay for Steam',
        description: 'Type live normally, and automatically grab focus and replay while Steam is running.',
    }),
});

/**
 * Default maximum number of visible Unicode code points in the composition
 * preview window (excluding the caret character `'│'`).
 *
 * @type {number}
 */
export const DEFAULT_MAX_COMPOSITION_VISIBLE_CHARS = 42;

/**
 * Normalizes an input delivery mode identifier, defaulting to `'auto-steam'`.
 *
 * @param {string|null|undefined} mode Candidate mode identifier.
 * @returns {'live'|'grab-and-replay'|'auto-steam'} Valid delivery mode identifier.
 */
export function normalizeInputDeliveryMode(mode) {
    if (typeof mode === 'string' && Object.hasOwn(INPUT_DELIVERY_MODE_META, mode))
        return /** @type {'live'|'grab-and-replay'|'auto-steam'} */ (mode);

    return 'auto-steam';
}

/**
 * Windows composition text around the caret so the cursor (`│`) remains visible
 * even when editing near the start or middle of a long buffer.
 *
 * @param {string} before Display text before the caret.
 * @param {string} after Display text after the caret.
 * @param {number} [maxVisibleChars=42] Maximum visible code points excluding the caret.
 * @returns {string} Formatted text containing the caret (`│`).
 */
export function formatCompositionWindow(before, after, maxVisibleChars = DEFAULT_MAX_COMPOSITION_VISIBLE_CHARS) {
    const beforeText = typeof before === 'string' ? before : '';
    const afterText = typeof after === 'string' ? after : '';
    const beforeChars = Array.from(beforeText);
    const afterChars = Array.from(afterText);
    if (beforeChars.length + afterChars.length <= maxVisibleChars)
        return `${beforeText}│${afterText}`;

    let beforeBudget = Math.floor(maxVisibleChars / 2);
    let afterBudget = maxVisibleChars - beforeBudget;
    if (beforeChars.length < beforeBudget) {
        afterBudget += beforeBudget - beforeChars.length;
        beforeBudget = beforeChars.length;
    } else if (afterChars.length < afterBudget) {
        beforeBudget += afterBudget - afterChars.length;
        afterBudget = afterChars.length;
    }

    const trimLeft = beforeChars.length > beforeBudget;
    const trimRight = afterChars.length > afterBudget;
    const visibleBefore = trimLeft
        ? `…${beforeChars.slice(beforeChars.length - Math.max(0, beforeBudget - 1)).join('')}`
        : beforeText;
    const visibleAfter = trimRight
        ? `${afterChars.slice(0, Math.max(0, afterBudget - 1)).join('')}…`
        : afterText;

    return `${visibleBefore}│${visibleAfter}`;
}

/**
 * Editable Unicode code-point buffer with cursor navigation and bounded length
 * for Grab & Replay composition sessions.
 */
export class CompositionBuffer {
    /**
     * @param {{ maxLength?: number }} [options] Buffer configuration.
     */
    constructor(options = {}) {
        const { maxLength = 2000 } = options ?? {};
        this._maxLength = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 2000;
        this._chars = [];
        this._cursor = 0;
    }

    /**
     * Inserts one or more Unicode code points at the cursor without exceeding
     * `maxLength` or discarding existing text at the start of the buffer.
     *
     * @param {string} str Text to insert.
     * @returns {boolean} True if at least one code point was inserted.
     */
    insertText(str) {
        if (typeof str !== 'string' || str.length === 0)
            return false;

        const remaining = this._maxLength - this._chars.length;
        if (remaining <= 0)
            return false;

        const codePoints = Array.from(str);
        const toInsert = codePoints.length > remaining ? codePoints.slice(0, remaining) : codePoints;

        this._chars.splice(this._cursor, 0, ...toInsert);
        this._cursor += toInsert.length;
        return true;
    }

    /**
     * Inserts a single character (or string) at the cursor.
     *
     * @param {string} ch Character to insert.
     * @returns {boolean} True if the buffer changed.
     */
    insertChar(ch) {
        return this.insertText(ch);
    }

    /**
     * Inserts a literal tab character (`'\t'`) at the cursor.
     *
     * @returns {boolean} True if the tab was inserted.
     */
    insertTab() {
        return this.insertChar('\t');
    }

    /**
     * Deletes the code point immediately before the cursor.
     *
     * @returns {boolean} True if a code point was removed.
     */
    backspace() {
        if (this._cursor <= 0)
            return false;

        this._chars.splice(this._cursor - 1, 1);
        this._cursor--;
        return true;
    }

    /**
     * Deletes the code point at the cursor position.
     *
     * @returns {boolean} True if a code point was removed.
     */
    deleteForward() {
        if (this._cursor >= this._chars.length)
            return false;

        this._chars.splice(this._cursor, 1);
        return true;
    }

    /**
     * Deletes contiguous whitespace followed by contiguous non-whitespace
     * immediately preceding the cursor.
     *
     * @returns {boolean} True if at least one code point was removed.
     */
    deleteWordBackward() {
        if (this._cursor <= 0)
            return false;

        let start = this._cursor;
        while (start > 0 && /\s/.test(this._chars[start - 1]))
            start--;
        while (start > 0 && /\S/.test(this._chars[start - 1]))
            start--;

        const count = this._cursor - start;
        this._chars.splice(start, count);
        this._cursor = start;
        return true;
    }

    /**
     * Moves the cursor one code point left.
     *
     * @returns {boolean} True if the cursor moved.
     */
    moveLeft() {
        if (this._cursor <= 0)
            return false;

        this._cursor--;
        return true;
    }

    /**
     * Moves the cursor one code point right.
     *
     * @returns {boolean} True if the cursor moved.
     */
    moveRight() {
        if (this._cursor >= this._chars.length)
            return false;

        this._cursor++;
        return true;
    }

    /**
     * Moves the cursor to the start of the buffer.
     *
     * @returns {boolean} True if the cursor moved.
     */
    moveStart() {
        if (this._cursor === 0)
            return false;

        this._cursor = 0;
        return true;
    }

    /**
     * Moves the cursor to the end of the buffer.
     *
     * @returns {boolean} True if the cursor moved.
     */
    moveEnd() {
        if (this._cursor === this._chars.length)
            return false;

        this._cursor = this._chars.length;
        return true;
    }

    /**
     * Empties the buffer and resets the cursor to `0`.
     */
    clear() {
        this._chars.length = 0;
        this._cursor = 0;
    }

    /**
     * Returns the full buffered text string.
     *
     * @returns {string} Buffered text.
     */
    getText() {
        return this._chars.join('');
    }

    /**
     * Returns the current cursor code-point index.
     *
     * @returns {number} Cursor index in `[0, length]`.
     */
    getCursor() {
        return this._cursor;
    }

    /**
     * Returns the current number of buffered Unicode code points.
     *
     * @returns {number} Buffer length.
     */
    getLength() {
        return this._chars.length;
    }

    /**
     * Returns display strings split at the cursor with tabs rendered as `'⇥'`.
     *
     * @returns {{ before: string, after: string }} Text before and after the cursor.
     */
    getDisplayParts() {
        const mapped = this._chars.map((ch) => (ch === '\t' ? '⇥' : ch));
        return {
            before: mapped.slice(0, this._cursor).join(''),
            after: mapped.slice(this._cursor).join(''),
        };
    }
}
