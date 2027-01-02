<div align="center">
  <h1>@cyanheads/rock-geochemistry-mcp-server</h1>
  <p><b>Search PetDB and Astromat for published chemical analyses of rocks, minerals, meteorites, and lunar samples, with statistics and source papers via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/rock-geochemistry-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/rock-geochemistry-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/rock-geochemistry-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/rock-geochemistry-mcp-server/releases/latest/download/rock-geochemistry-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22rock-geochemistry-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Frock-geochemistry-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://rock-geochemistry.caseyjhand.com/mcp](https://rock-geochemistry.caseyjhand.com/mcp)

</div>

---

## Overview

More than 9 million published measurements of rocks, minerals, meteorites, and lunar samples, read live from [PetDB](https://earthchem.org/petdb) and [Astromat](https://www.astromat.org). Ask for the typical MgO of East Pacific Rise basalt, everything measured on the Allende meteorite, or the papers behind a number. No API key needed.

### Tools

| Tool | Description |
|:---|:---|
| `rockchem_summarize_values` | Get the median, percentiles, mean, and spread of any variable for a place, rock type, or sample, and compare groups |
| `rockchem_build_sample_table` | Put variables side by side, one row per sample or per analysis, staged for SQL |
| `rockchem_search_analyses` | Read individual analyses as published, with units, methods, laboratories, and papers |
| `rockchem_search_samples` | Find samples by part of a name, area, rock type, or paper |
| `rockchem_get_samples` | Get what is on record about named samples and everything measured on each |
| `rockchem_search_publications` | Find source papers by title, author, DOI, or what they measured, with method notes |
| `rockchem_list_terms` | Look up the names the filters accept, or what has been measured for a place, rock type, sample, or paper |
| `rockchem_dataframe_describe` | List staged tables with their columns, units, filters, and citation |
| `rockchem_dataframe_query` | Run one read-only SQL `SELECT` over staged tables |
| `rockchem_dataframe_drop` | Delete a staged table; opt-in via `ROCKCHEM_DATAFRAME_DROP_ENABLED=true` |

Ships the [`rock-geochemistry-guide`](./skills/rock-geochemistry-guide/SKILL.md) agent skill, served as `skill://rock-geochemistry-guide/SKILL.md`.

### Databases

Each call reads one database, chosen with `database`.

| `database` | Holds | Strongest on | Missing |
|:---|:---|:---|:---|
| `petdb` (default) | Earth's rocks, minerals, and inclusions (770,000+ analyses, 3,800+ papers) | Mid-ocean ridges, mantle xenoliths, kimberlites | Much of what is published on volcanic arcs; detection limits |
| `astromat` | Lunar samples, meteorites, and asteroid returns (9,000+ samples, 5,300+ papers) | Apollo samples, chondrites and their chondrules | Coordinates, tectonic settings, detection limits |

Neither holds every paper, so an empty result means the database has no match, not that nobody measured it.

## Capability reference

### Shared filters

The statistics, table, and search tools and `rockchem_list_terms` share these filters:

| Filter | Takes |
|:---|:---|
| `sample_types` | Rock and meteorite types, or an asteroid: `basalt`, `CI chondrite`, `Bennu` |
| `features` | Places: `East Pacific Rise` or `EPR`, `Iceland`, `Kaapvaal craton` |
| `tectonic_settings` | `spreading center`, `ocean island`, `volcanic arc`; `petdb` only |
| `bbox`, `near`, `polygon` | One area in decimal degrees; `petdb` only |
| `material` | What was analyzed: `rock`, `whole_rock`, `glass`, `mineral`, `inclusion`, `melt_inclusion`, `component`, or `any` |
| `minerals` | Mineral grains: `olivine`, `garnet` |
| `components` | Parts of a sample: `chondrule`, `CAI`, `matrix`; `astromat` only |
| `samples` | Up to 50 sample names or IDs |
| `publication` | A citation number or DOI. A shared DOI selects all its papers. Check notices for unmatched path text. |
| `authors`, `laboratories`, `expeditions` | Names, such as `APOLLO 15` |
| `methods` | Analytical method names or codes: `TIMS`, `EMP`, `ELECTRON MICROPROBE`; on `astromat`, combine with another narrowing filter |
| `year_from`, `year_to` | Publication years |

`rockchem_summarize_values`, `rockchem_build_sample_table`, and `rockchem_search_analyses` need at least one filter besides `material` and the years. They read `rock` (whole rock and glass, and on `astromat` soil) unless `material`, `minerals`, or `components` is set.

A measurement must match the selected laboratory and method together. Values measured elsewhere in the same analysis are excluded. Use a sample ID to distinguish namesakes. Include some of the name in a wildcard search, such as `W7029*A27`.

---

### `rockchem_summarize_values` <sub>tool</sub>

- `variables` takes 1 to 20 codes or common names (`MgO`, `87Sr/86Sr`, `REE`), 40 at most once groups expand
- `group_by` splits the rows by `feature`, `sample_type`, `tectonic_setting`, `material`, `sample`, `method`, `laboratory`, `expedition`, `publication`, or `year`
- `per: "sample"` (default) counts a much-studied sample once; `per: "analysis"` uses every value
- Each row has its unit, median, percentiles, mean, `sd`, range, methods, and counts of samples, analyses, and papers; 25 rows by default, 1,000 at most, paged by `offset`

---

### `rockchem_build_sample_table` <sub>tool</sub>

- One row per sample and substance by default, each value a median that can join different papers. `per: "analysis"` keeps values measured together, such as one garnet grain
- `require_all` keeps only complete rows. For a ratio such as `La/Sm`, request both variables and divide them row by row
- Previews 10 rows (200 at most), paged by `offset`, and stages the full table and one row per measurement on a canvas (`canvas_id`) for SQL
- Staged tables include `sample_comment`, `tephra`, `volcano`, and `volcano_number` on `petdb`, plus `bibcode` when a paper has no DOI; joined `features`, `tectonic_settings`, and `methods` are sorted and deduplicated for `GROUP BY`
- The measurements table includes `method_note` where the source identifies the preparation or correction

---

### `rockchem_search_analyses` <sub>tool</sub>

- Shared filters plus optional `variables`; 10 analyses by default, 350 at most, continued with `next_cursor`
- Each value has its reported number and unit, method, and laboratory; each analysis has its sample (including `sample_comment`, `tephra`, `volcano`, and `volcano_number` on `petdb`), paper (with `bibcode` when no DOI is recorded), and any recorded mineral or inclusion metadata (`spot`, `heated`, `temperature`, `grain`, `rim_core`, `inclusion_size`, `mineral_size`)
- An analysis that a later paper reprinted is listed under both papers
- Set `include_method_notes: true` to look up each value’s `method_note_id` in the current page’s `method_notes`

---

### `rockchem_search_samples` <sub>tool</sub>

- `name` (part of a sample name), a filter, or both; 25 samples by default, 6,000 at most, paged by `offset`; `near` sorts by `distance_km`
- `total_is_exact: false` means the listing may be incomplete. Notices distinguish source limits, unresolved namesakes and unreadable entries
- A `petdb` filter search can leave out samples without coordinates. An `astromat` one that matches over 20,000 analyses fails as `too_broad`

---

### `rockchem_get_samples` <sub>tool</sub>

- `samples` takes up to 50 names or IDs; the first 5 are read and the rest come back in `deferred`
- Returns names, classifications, location, identifiers, tephra and source volcano metadata on `petdb`, and one line per measured variable with its count, median, and range; 40 lines per sample by default, 500 at most, paged by `offset`
- A name that several samples share returns up to 10 `candidates` to choose from by ID
- Whole names and recorded aliases take priority. `Dar al Gani 67` finds `DaG 067`. PetDB also checks spaces in place of hyphens and vice versa.

---

### `rockchem_search_publications` <sub>tool</sub>

- Search by `query` (words in a title or short citation), `publication` (DOI or citation number), `journal`, `authors`, years, or what was measured; 10 papers by default, 1,000 at most, paged by `offset`
- `include_methods` adds laboratory and method notes to the first 5 papers of a page
- `resolved.filters` records title, journal and paper criteria even on an empty page
- The first search of a database is slower, because it loads the list of papers, which is then kept for 24 hours

---

### `rockchem_list_terms` <sub>tool</sub>

- `field` is `variables`, `sample_types`, `features`, `tectonic_settings`, `materials`, `minerals`, `components`, `expeditions`, `authors`, `laboratories`, `methods` (`petdb` only), `publication_years`, or `databases`
- `query` narrows by words; 25 names by default, 9,999 at most, paged by `offset`, each with an approximate count of values
- `field: "variables"` with filters shows what has been measured there; `field: "databases"` returns each database's coverage, gaps, totals, and citation
- Check `field` and `resolved.filters` for the vocabulary and query. If method codes are unavailable, name matches carry a warning and an inconclusive miss returns the upstream error.

---

### `rockchem_dataframe_describe` <sub>tool</sub>

- `canvas_id`, and optionally one `table`; returns row counts, columns with units and missing counts, the filters used, whether the scan was complete, and the citation
- A canvas expires 24 hours after its last use, and at most 7 days after it was made; `expires_at` gives the time. A busy server can drop one after 10 minutes without use. Calls then fail as `canvas_not_found`

---

### `rockchem_dataframe_query` <sub>tool</sub>

- `canvas_id` and one read-only DuckDB `SELECT`; 100 rows by default, 2,000 at most, with `truncated` set when more matched
- A query returns up to 500 columns and runs for at most 30 seconds. In the text table, *NULL* marks SQL `NULL` and a blank cell is an empty string.
- `BIGINT`, `HUGEINT`, and `DECIMAL` results, `COUNT(*)` among them, come back as strings

---

### `rockchem_dataframe_drop` <sub>tool</sub>

- `canvas_id` and `table`; returns `dropped: false` when the canvas has no such table
- Listed only with `ROCKCHEM_DATAFRAME_DROP_ENABLED=true` and the SQL workspace on

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

PetDB- and Astromat-specific:

- Units are converted to match across papers: elements (and bare elements or nuclides in isotope groups) to ppm, other mass fractions to wt%. Non-mass-fraction codes in isotope groups (anomalies, deltas, ratios) and units that can't be converted are kept apart, as recorded
- Large sets: statistics and tables read up to `max_analyses` (10,000 by default, 20,000 at most), and one call has time for 6,000 or more from `petdb`
- Past that, `petdb` answers from a sample of the matches, with `scan.status: "sampled"` and a `standard_error`. `astromat` fails as `too_broad`, because its first matches are not a fair sample
- Requests to each database go out one a second, shared by every caller of the server, and a call has 50 seconds. One call with several variables beats several calls
- Statistics, tables, analyses, and samples come with a `citation`: the database, access date, and query, plus up to 25 source papers and their total count where analyses were read. Both databases ask to be cited along with the papers' authors
- Publication search finds candidate papers. For sources of individual records, page through `rockchem_search_analyses`. For counted values, group `rockchem_summarize_values` by `publication` and check scan coverage.

Agent-friendly output:

- Completeness is stated: `scan.status` (`complete`, `sampled`, or `empty`), `total_is_exact`, and `notices` that name what was defaulted, sampled, or left out
- Statistics count a reprinted analysis once. `n_zero` counts zeros that may mean "not detected", and notices flag likely unit errors, calculated values, and recorded averages
- `rockchem_summarize_values` and `rockchem_build_sample_table` report approximate counts for other recorded forms under the same filters: `iron_forms` for iron (`Fe`, `FeTOT`, `FeO`, `FeOT`, `Fe2O3`, `Fe2O3T`) and `other_forms` for oxide/element pairs (`Ni`/`NiO`, `Cr`/`Cr2O3`) and `E_`/`MU_` isotope anomalies. An empty list means none were found; a notice explains when the count was unavailable. All forms stay separate.
- A place, rock type, or variable that matches no name fails with the nearest names on record. An empty result names the filter to remove, or says that only the variables are missing, where that can be counted

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http rock-geochemistry-mcp-server https://rock-geochemistry.caseyjhand.com/mcp
```

Or run it locally. Add it to Claude Code:

```sh
claude mcp add rock-geochemistry-mcp-server -- npx -y @cyanheads/rock-geochemistry-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "rock-geochemistry-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/rock-geochemistry-mcp-server"]
    }
  }
}
```

`npx` needs Node.js 24 or newer. For Docker or a source build, see [Running the server](#running-the-server).

The Claude Desktop bundle has no SQL workspace: page `rockchem_build_sample_table` with `offset`. The `rockchem_dataframe_*` tools are not listed there.

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `CANVAS_PROVIDER_TYPE` | SQL workspace: `duckdb`, or `none` to turn it off. | `duckdb` |
| `ROCKCHEM_DATAFRAME_DROP_ENABLED` | Set `true` to expose `rockchem_dataframe_drop`, the only destructive tool. | `false` |
| `ROCKCHEM_CLAMP_LIMITS` | Serve oversized `limit` and `max_analyses` at their caps with a notice. Set `false` to reject them with `limit_above_cap`. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. With `none`, anyone who holds a `canvas_id` can read its tables. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/rock-geochemistry-mcp-server.git
  cd rock-geochemistry-mcp-server && bun install
  cp .env.example .env   # optional; nothing is required
  ```

- **Build and run:**

  ```sh
  bun run rebuild
  bun run start:http   # or start:stdio; HTTP listens at http://localhost:3010/mcp
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck         # Lint, format, typecheck, security
  bun run test             # Vitest test suite
  bun run lint:mcp         # Validate MCP definitions against spec
  bun run check:upstream   # Check the live database APIs (about five minutes)
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/rock-geochemistry-mcp-server:latest
```

The image defaults to HTTP transport on port 3010, stateless session mode, and logs to `/var/log/rock-geochemistry-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/rock-geochemistry-mcp-server:latest"]`. To build locally, `docker build -t rock-geochemistry-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: registers the tools and starts the database sources and canvas. |
| `src/config` | Server environment variable parsing and validation with Zod. |
| `src/mcp-server/tools/definitions` | Tool definitions (`*.tool.ts`). |
| `src/mcp-server/tools/shared` | Filters, schemas, notices, citations, and rendering that the tools share. |
| `src/services/earthchem` | Paced client for the PetDB and Astromat APIs, query planning, and scans. |
| `src/services/vocabulary` | Matching of place, rock type, author, and variable names. |
| `src/services/measurements` | Units, reprints, averages, statistics, and sample rows. |
| `src/services/samples`, `src/services/publications` | Sample lookup and listings, and the index of source papers. |
| `src/services/canvas` | Staged tables and SQL over the framework `DataCanvas`. |
| `skills` | The skill published to agents that use the server. |
| `scripts` | Build, devcheck, and lint tooling, plus the live API check. |
| `tests` | Unit and integration tests. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) and [`AGENTS.md`](./AGENTS.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in the `createApp()` arrays in `src/index.ts`
- Wrap external database calls: validate the raw response → normalize to a domain type → return the output schema; never fabricate a missing value

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
