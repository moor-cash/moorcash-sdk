import { fileStorage } from '../src/node';

/** Takes fake-indexeddb's place in the web app's store tests (vitest.config.ts). */
export const IDBFactory = class {
  constructor() {
    return fileStorage(':memory:').indexedDB;
  }
} as unknown as new () => globalThis.IDBFactory;
