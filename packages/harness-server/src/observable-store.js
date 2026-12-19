/**
 * Wraps a `SessionStore` and tells listeners about every committed entry,
 * with its index in the session log. The index is what the server uses as
 * the server-sent event id, so a reconnecting client can replay what it
 * missed from the store.
 */
class ObservableSessionStore {
  #store;
  #counts = new Map();
  #listeners = new Set();

  constructor(store) {
    this.#store = store;
  }

  get inner() {
    return this.#store;
  }

  /** The wrapped store's file or directory, when it has one. */
  get path() {
    return this.#store.path;
  }

  read(id) {
    return this.#store.read(id);
  }

  list() {
    return this.#store.list();
  }

  write(id, entries) {
    this.#store.write(id, entries);
    const previous = this.#counts.get(id) ?? 0;
    this.#counts.set(id, entries.length);
    entries.forEach((entry, index) => {
      if (index >= previous) {
        this.#emit(id, index, entry);
      }
    });
  }

  append(id, entry) {
    this.#store.append(id, entry);
    const count = this.#counts.get(id) ?? this.#store.read(id)?.length ?? 1;
    // `count` already includes the entry when it was read from the store.
    const index = this.#counts.has(id) ? count : count - 1;
    this.#counts.set(id, index + 1);
    this.#emit(id, index, entry);
  }

  close() {
    this.#store.close?.();
  }

  /** Call `listener(sessionId, index, entry)` for each new entry. */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(id, index, entry) {
    for (const listener of this.#listeners) {
      try {
        listener(id, index, entry);
      } catch {
        // A broken listener must not stop the store from committing.
      }
    }
  }
}

export { ObservableSessionStore };
