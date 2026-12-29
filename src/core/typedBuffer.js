/**
 * Pure-JS bounded typed-output preview buffer tracking Unicode code points.
 */

const NAMED_KEY_CHARS = Object.freeze({
    space: ' ',
    Return: '↵',
    Tab: '⇥',
});

/**
 * Maintains a rolling preview string of typed characters and key feedback
 * capped at a configurable Unicode code-point length.
 */
export class TypedOutputBuffer {
    /**
     * @param {{ maxLength?: number }} [options] Buffer configuration.
     */
    constructor(options = {}) {
        const { maxLength = 200 } = options ?? {};
        this._maxLength = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 200;
        this._codePoints = [];
        this._text = '';
    }

    /**
     * Returns the current buffered preview text.
     *
     * @returns {string} Current text.
     */
    getText() {
        return this._text;
    }

    /**
     * Clears the preview buffer.
     *
     * @returns {string} Empty string.
     */
    clear() {
        this._codePoints.length = 0;
        this._text = '';
        return this._text;
    }

    /**
     * Appends one or more characters, truncating oldest code points from the
     * front when the buffer exceeds `maxLength`.
     *
     * @param {string} ch Character(s) to append.
     * @returns {string} Updated preview text.
     */
    appendChar(ch) {
        if (typeof ch !== 'string' || ch.length === 0)
            return this._text;

        this._codePoints.push(...ch);
        if (this._codePoints.length > this._maxLength)
            this._codePoints.splice(0, this._codePoints.length - this._maxLength);

        this._text = this._codePoints.join('');
        return this._text;
    }

    /**
     * Applies a named non-character key event (`BackSpace`, `space`, `Return`,
     * `Tab`) to the preview buffer, ignoring non-printed control/navigation keys.
     *
     * @param {string} keyName Named key identifier.
     * @returns {string} Updated preview text.
     */
    applyNamedKey(keyName) {
        if (typeof keyName !== 'string' || keyName.length === 0)
            return this._text;

        if (keyName === 'BackSpace') {
            if (this._codePoints.length > 0) {
                this._codePoints.pop();
                this._text = this._codePoints.join('');
            }
            return this._text;
        }

        if (Object.hasOwn(NAMED_KEY_CHARS, keyName))
            return this.appendChar(NAMED_KEY_CHARS[keyName]);

        return this._text;
    }
}
