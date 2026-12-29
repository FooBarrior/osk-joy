/**
 * Lightweight pure-JS event emitter base class with snapshot iteration and
 * unsubscribe callbacks.
 */
export class EventEmitter {
    constructor() {
        this._listeners = new Map();
    }

    /**
     * Subscribes a listener to an event and returns an unsubscribe callback.
     *
     * @param {string} eventName Event name.
     * @param {Function} handler Callback invoked when the event is emitted.
     * @returns {() => void} Unsubscribe callback.
     */
    on(eventName, handler) {
        let handlers = this._listeners.get(eventName);
        if (!handlers) {
            handlers = new Set();
            this._listeners.set(eventName, handlers);
        }
        handlers.add(handler);
        return () => {
            handlers.delete(handler);
        };
    }

    /**
     * Dispatches an event payload to a snapshot of currently registered listeners.
     *
     * @param {string} eventName Event name.
     * @param {unknown} payload Event payload.
     */
    _emit(eventName, payload) {
        const handlers = this._listeners.get(eventName);
        if (!handlers)
            return;

        for (const handler of [...handlers])
            handler(payload);
    }

    /**
     * Removes all registered event listeners.
     */
    _clearListeners() {
        this._listeners.clear();
    }
}
