/**
 * @fileoverview The registry of databases the tools can read.
 * @module services/database-sources
 */

import { createEarthchemClient, type EarthchemClient } from './earthchem/earthchem-client.js';
import { createEarthchemSource, createSourceCaches } from './earthchem/earthchem-source.js';
import { DATABASE_IDS, type DatabaseId, type DatabaseSource } from './types.js';

let clients: readonly EarthchemClient[] = [];
let sources: ReadonlyMap<DatabaseId, DatabaseSource> | undefined;

/** Creates one client and one source per database. Called from `setup()`; it sends no request. */
export function initDatabaseSources(): void {
  clients = DATABASE_IDS.map(createEarthchemClient);
  const caches = createSourceCaches();
  sources = new Map(
    clients.map((client) => [client.database, createEarthchemSource(client, caches)]),
  );
}

/** The source behind a `database` input. */
export function getDatabaseSource(id: DatabaseId): DatabaseSource {
  const source = sources?.get(id);
  if (!source) throw new Error('Database sources are not initialized. Call initDatabaseSources().');
  return source;
}

/** Every source, in the order of `DATABASE_IDS`. */
export function listDatabaseSources(): readonly DatabaseSource[] {
  return DATABASE_IDS.map(getDatabaseSource);
}

/** Rejects requests still waiting in a queue. Called from `teardown()`. */
export function disposeDatabaseSources(): void {
  for (const client of clients) client.dispose();
}
