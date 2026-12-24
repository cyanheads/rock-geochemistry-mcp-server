<div align="center">
  <h1>@cyanheads/rock-geochemistry-mcp-server</h1>
  <p><b>Look up the measured chemistry of rocks, minerals, and meteorites from PetDB and Astromat, with statistics, sample tables, and source papers via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![npm](https://img.shields.io/npm/v/@cyanheads/rock-geochemistry-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/rock-geochemistry-mcp-server) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/rock-geochemistry-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/rock-geochemistry-mcp-server/releases/latest/download/rock-geochemistry-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22rock-geochemistry-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Frock-geochemistry-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

Published chemistry of rocks, minerals, and meteorites: the measured values that scientific papers reported, as compiled by [PetDB](https://earthchem.org/petdb) for Earth and by [Astromat](https://www.astromat.org) for lunar samples, meteorites, and asteroid returns. Ask for the typical MgO of East Pacific Rise basalt, everything measured on the Allende meteorite, or the papers behind a number. This is a Model Context Protocol (MCP) server, which means an AI assistant or any other MCP client can call its tools. It reads both databases live over STDIO or Streamable HTTP and needs no API key.

| `database` | Holds | Covers best | Lacks or holds little of |
|:---|:---|:---|:---|
| `petdb` (default) | Published chemistry of Earth's rocks, minerals, and inclusions | Mid-ocean ridges, mantle xenoliths, and kimberlites | Much that is published on volcanic arcs; detection limits |
| `astromat` | Published chemistry of lunar samples, meteorites, and asteroid returns | Apollo samples, and chondrites with their chondrules and other components | Coordinates, tectonic settings, detection limits |

One call reads one database. Neither holds every paper, so an empty result means the compilation has no match, not that nobody measured it. Unpublished data, Earth soils, and the authors' interpretations are not here.

### Tools

| Tool | Description |
|:---|:---|
| `rockchem_summarize_values` | Median, percentiles, mean, and spread of variables over a filtered set of analyses, whole or by group |
| `rockchem_build_sample_table` | Variables side by side, one row per sample or per analysis, staged for SQL |
| `rockchem_search_analyses` | Individual analyses as published, with units, methods, laboratories, and papers |
| `rockchem_search_samples` | Samples by part of a name, area, rock type, paper, or other filter |
| `rockchem_get_samples` | What is recorded about named samples, and what has been measured on each |
| `rockchem_search_publications` | Source papers by their reference or by what they measured, with method notes |
| `rockchem_list_terms` | The names the filters accept, what has been measured under filters, and what each database covers |
| `rockchem_dataframe_describe` | Tables staged on a canvas: columns, units, filters, and citation |
| `rockchem_dataframe_query` | One read-only SQL `SELECT` over staged tables |
| `rockchem_dataframe_drop` | Delete a staged table; opt-in via `ROCKCHEM_DATAFRAME_DROP_ENABLED=true` |

### Skills

| Skill | Description |
|:---|:---|
| `rock-geochemistry-guide` | How to compare like with like, when a median is not ready to quote, what an empty result proves, and SQL over staged tables |

The skill ships in [`skills/rock-geochemistry-guide/SKILL.md`](./skills/rock-geochemistry-guide/SKILL.md). Plugin hosts load it from the package, and MCP clients that support the Skills extension read it from the server as `skill://rock-geochemistry-guide/SKILL.md`.

## Capability reference

### `rockchem_summarize_values` <sub>tool</sub>

- `variables` (1 to 20 codes or common names: `MgO`, `87Sr/86Sr`, `REE`) plus at least one narrowing filter: `sample_types`, `features`, `tectonic_settings`, `samples`, `minerals`, `components`, an area, `expeditions`, `authors`, `laboratories`, or `publication`. `group_by` splits the rows, and `per` picks one value per sample (default) or per analysis
- A broad `petdb` question is answered from a sample of the matching analyses: `scan.status` is `sampled` and rows carry `standard_error`. `max_analyses` defaults to 10,000 (20,000 at most), and one call has time to read about 6,000 to 10,000 from `petdb`. More matches than `max_analyses` fail as `too_broad` on `astromat`, or in a call that names several `samples`
- Each row has its unit, median, percentiles, mean, `sd`, range, counts of samples, analyses, and papers, and the methods behind it; 25 rows by default, up to 1,000, paged by `offset`

---

### `rockchem_build_sample_table` <sub>tool</sub>

- `variables` and filters as above. One row per sample and substance by default, where each value is a median that can join different papers; `per: "analysis"` keeps values measured together; `require_all` keeps only complete rows
- The response previews 10 rows (200 at most). With the SQL workspace on, the full table and one row per measurement are staged on a canvas (`canvas_id`), which expires 24 hours after its last use and at most 7 days after it was made. A busy server can drop one sooner, after 10 minutes without use. Without the SQL workspace, page with `offset`
- Sampling and `too_broad` behave as in `rockchem_summarize_values`

---

### `rockchem_search_analyses` <sub>tool</sub>

- The shared filters, at least one of them narrowing, plus optional `variables`; 10 analyses by default, 100 at most, continued with `next_cursor`
- Each value comes with its reported number and unit, method, and laboratory, and each analysis with its sample and paper. An analysis that a later paper reprinted is listed again here

---

### `rockchem_search_samples` <sub>tool</sub>

- `name` (part of a sample name), a narrowing filter, or both; 25 samples by default, 2,000 at most, paged by `offset`; `near` sorts by `distance_km`
- `total_is_exact: false` means more samples match than were found. A `petdb` filter search can leave out samples without coordinates, and an `astromat` one that matches over 20,000 analyses fails as `too_broad`

---

### `rockchem_get_samples` <sub>tool</sub>

- `samples` takes up to 50 names or IDs; the first 5 are read and the rest come back in `deferred`. An ID belongs to one database
- Returns each sample's names, classifications, location, and identifiers, and one line per measured variable with its count, median, and range: 40 lines per sample by default, 500 at most, paged by `offset`
- A name that several samples share returns up to 10 `candidates` to choose from by ID

---

### `rockchem_search_publications` <sub>tool</sub>

- Search by `query` (words in a title or short citation), `publication` (DOI or citation number), `journal`, `authors`, years, or what was measured; 10 papers by default, 500 at most
- `include_methods` adds laboratory and method notes to the first 5 papers of a page
- The first search of a database in 24 hours loads its list of papers, which takes about 15 seconds

---

### `rockchem_list_terms` <sub>tool</sub>

- `field` is `variables`, `sample_types`, `features`, `tectonic_settings`, `materials`, `minerals`, `components`, `expeditions`, `authors`, `laboratories`, `publication_years`, or `databases`; `query` narrows by words; 25 names by default, 2,000 at most
- With filters, `field: "variables"` shows what has been measured for a place, rock type, sample, or paper. Counts are of values and approximate
- `field: "databases"` returns each database's coverage, gaps, totals, and citation

---

### `rockchem_dataframe_describe` <sub>tool</sub>

- `canvas_id`, and optionally one `table`; returns columns with units and missing counts, row counts, the filters used, whether the scan was complete, and the citation

---

### `rockchem_dataframe_query` <sub>tool</sub>

- `canvas_id` and one read-only DuckDB `SELECT`; 100 rows by default, 2,000 at most, with `truncated` set when more matched
- A result holds at most 4 MB and 500 columns, and a query runs for at most 30 seconds. Past a limit, the error says what to change
- `BIGINT`, `HUGEINT`, and `DECIMAL` results, `COUNT(*)` among them, come back as strings

---

### `rockchem_dataframe_drop` <sub>tool</sub>

- `canvas_id` and `table`; returns `dropped: false` when the canvas has no such table
- Listed only with `ROCKCHEM_DATAFRAME_DROP_ENABLED=true` and the SQL workspace on

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

PetDB- and Astromat-specific:

- Filters take names such as `East Pacific Rise` or `CI chondrite`; `rockchem_list_terms` lists them. Areas (`bbox`, `near`, `polygon`) and `tectonic_settings` work on `petdb` only, `components` on `astromat` only
- `rockchem_summarize_values`, `rockchem_build_sample_table`, and `rockchem_search_analyses` read `material: "rock"` (whole rock and glass, and on `astromat` soil) unless told otherwise; the other tools cover every material
- Requests to each database are paced at one a second and shared by every caller of a server process, and a call that reads them has 50 seconds in all, so one call with several variables beats several calls
- Tools that read analyses or samples from a database return a `citation`: database, URL, access date, and the query, plus, where analyses were read, up to 25 source papers and the total count. Cite the database and the papers' authors

Agent-friendly output:

- Completeness is stated: `scan.status` (`complete`, `sampled`, or `empty`), `total_is_exact`, `filtered_here`, and `notices` that name what was defaulted, sampled, or left out
- Statistics count a reprinted analysis once and keep what is doubtful visible: `n_zero` for zeros that may mean "not detected", and notices for likely unit errors, calculated values, and recorded averages
- Iron forms (`FeO`, `FeOT`, `Fe2O3`, `Fe2O3T`) are never converted or added together; `rockchem_summarize_values` lists the other forms on record in `iron_forms`
- An empty result names the filter to remove or says that only the variables are missing, where that can be counted

## Getting started

Requires Node.js 24 or newer. Add it to Claude Code:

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

No account or key is needed. The Claude Desktop bundle has no SQL workspace: `rockchem_build_sample_table` returns its tables inline, paged by `offset`, and the `rockchem_dataframe_*` tools are not listed. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `CANVAS_PROVIDER_TYPE` | SQL workspace: `duckdb`, or `none` to turn it off. | `duckdb` |
| `ROCKCHEM_DATAFRAME_DROP_ENABLED` | Set `true` to expose `rockchem_dataframe_drop`, the only destructive tool. | `false` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. With `none`, anyone who holds a `canvas_id` can read its tables. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP base URL for traces and metrics. | — |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | OTLP log export endpoint (e.g. `http://localhost:4318/v1/logs`). | — |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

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
