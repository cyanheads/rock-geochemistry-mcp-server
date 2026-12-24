/**
 * @fileoverview Fixed facts about each database: its name, coverage, and how it asks to be cited.
 * @module services/database-info
 */

import type { DatabaseId } from './types.js';

/** What a response says about a database without asking it. */
export interface DatabaseInfo {
  /** How to cite the database, from its terms of use. */
  readonly citation: string;
  readonly coverage: string;
  /** What it lacks or holds little of. */
  readonly gaps: string;
  readonly strengths: string;
  readonly title: string;
  /** Page the database asks to be cited by. */
  readonly url: string;
}

/** Fixed facts, by database. */
export const DATABASE_INFO: Readonly<Record<DatabaseId, DatabaseInfo>> = {
  petdb: {
    title: 'PetDB',
    coverage: "Published chemistry of Earth's rocks, minerals, and inclusions.",
    strengths: 'Mid-ocean ridges, mantle xenoliths, and kimberlites.',
    gaps: 'Much that is published on volcanic arcs. No detection limits.',
    url: 'https://earthchem.org/petdb',
    citation:
      'Cite PetDB (https://earthchem.org/petdb) with the access date and the query, and cite the authors of the source papers.',
  },
  astromat: {
    title: 'Astromat',
    coverage: 'Published chemistry of lunar samples, meteorites, and asteroid returns.',
    strengths: 'Apollo samples, and chondrites with their chondrules and other components.',
    gaps: 'No coordinates or tectonic settings. No detection limits.',
    url: 'https://www.astromat.org',
    citation:
      'Cite Astromat (https://www.astromat.org) with the access date and the query, and cite the authors of the source papers.',
  },
};
