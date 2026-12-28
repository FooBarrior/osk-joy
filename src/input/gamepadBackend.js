/**
 * Abstract gamepad backend interface and standard Linux evdev button names.
 */

/** @type {Readonly<Record<number, string>>} */
export const MANETTE_BUTTON_NAMES = Object.freeze({
    0x130: 'a',
    0x131: 'b',
    0x133: 'y',
    0x134: 'x',
    0x136: 'l1',
    0x137: 'r1',
    0x138: 'l2',
    0x139: 'r2',
    0x13a: 'select',
    0x13b: 'start',
    0x13c: 'guide',
    0x13d: 'l3',
    0x13e: 'r3',
    0x220: 'dpup',
    0x221: 'dpdown',
    0x222: 'dpleft',
    0x223: 'dpright',
});

/**
 * Base class for gamepad input backends.
 *
 * Emits:
 * - `'connected'`: `{ id, name }`
 * - `'disconnected'`: `{ id, name }`
 * - `'stick'`: `{ deviceId, stick, x, y }`
 * - `'button'`: `{ deviceId, code, name, pressed }`
 * - `'availability-changed'`: `{ available, reason }`
 */
export class GamepadBackend {
    constructor() {
        this._listeners = new Map();
    }

    /**
     * Subscribes to backend events.
     *
     * @param {string} event Event name.
     * @param {Function} handler Callback function.
     * @returns {() => void} Unsubscribe callback.
     */
    on(event, handler) {
        let handlers = this._listeners.get(event);
        if (!handlers) {
            handlers = new Set();
            this._listeners.set(event, handlers);
        }
        handlers.add(handler);
        return () => {
            handlers.delete(handler);
        };
    }

    /**
     * Dispatches an event payload to subscribed handlers.
     *
     * @param {string} event Event name.
     * @param {unknown} payload Event payload.
     */
    _emit(event, payload) {
        const handlers = this._listeners.get(event);
        if (!handlers)
            return;

        for (const handler of [...handlers])
            handler(payload);
    }

    /**
     * Starts device monitoring and input delivery.
     *
     * @returns {Promise<void>}
     */
    async start() {
        throw new Error('Not implemented');
    }

    /**
     * Stops device monitoring and disconnects all active listeners synchronously.
     */
    stop() {
        throw new Error('Not implemented');
    }

    /**
     * Lists currently connected devices.
     *
     * @returns {Array<{ id: string, name: string, hasSticks: boolean }>} Connected device metadata.
     */
    getDevices() {
        throw new Error('Not implemented');
    }

    /**
     * Returns whether the backend is available on this system.
     *
     * @returns {boolean} Availability status.
     */
    isAvailable() {
        throw new Error('Not implemented');
    }

    /**
     * Returns a human-readable unavailability reason, or null when available.
     *
     * @returns {string|null} Reason string or null.
     */
    getAvailabilityReason() {
        throw new Error('Not implemented');
    }
}
