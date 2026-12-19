class EventBus {
    constructor() {
        this._events = {};
        this._cleanupThreshold = 20;
    }

    on(event, callback) {
        if (!this._events[event]) {
            this._events[event] = [];
        }
        this._events[event].push(callback);

        return () => this.off(event, callback);
    }

    off(event, callback) {
        const handlers = this._events[event];
        if (!handlers) return;

        const idx = handlers.indexOf(callback);
        if (idx !== -1) {
            handlers[idx] = null;
        }

        if (handlers.length > this._cleanupThreshold) {
            const nullCount = handlers.filter(h => h === null).length;
            if (nullCount > handlers.length / 2) {
                this._events[event] = handlers.filter(h => h !== null);
            }
        }
    }

    once(event, callback) {
        const wrapper = (...args) => {
            callback(...args);
            this.off(event, wrapper);
        };
        this.on(event, wrapper);
    }

    emit(event, data) {
        const handlers = this._events[event];
        if (!handlers) return;

        for (let i = 0, len = handlers.length; i < len; i++) {
            const cb = handlers[i];
            if (cb) {
                try {
                    cb(data);
                } catch (e) {
                    console.error(`Error in event ${event}:`, e);
                }
            }
        }
    }

    removeAllListeners(event) {
        if (event) {
            delete this._events[event];
        } else {
            this._events = {};
        }
    }

    listenerCount(event) {
        const handlers = this._events[event];
        if (!handlers) return 0;
        let count = 0;
        for (let i = 0, len = handlers.length; i < len; i++) {
            if (handlers[i] !== null) count++;
        }
        return count;
    }
}

const eventBus = new EventBus();
