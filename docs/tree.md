# rock-geochemistry-mcp-server - Directory Structure

Generated on: 2027-01-02 05:55:06

```text
rock-geochemistry-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── check-upstream.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── rock-geochemistry-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── tools/
│   │   │   ├── definitions/
│   │   │   │   ├── build-sample-table.tool.ts
│   │   │   │   ├── dataframe-describe.tool.ts
│   │   │   │   ├── dataframe-drop.tool.ts
│   │   │   │   ├── dataframe-query.tool.ts
│   │   │   │   ├── get-samples.tool.ts
│   │   │   │   ├── list-terms.tool.ts
│   │   │   │   ├── search-analyses.tool.ts
│   │   │   │   ├── search-publications.tool.ts
│   │   │   │   ├── search-samples.tool.ts
│   │   │   │   └── summarize-values.tool.ts
│   │   │   └── shared/
│   │   │       ├── analysis-cursor.ts
│   │   │       ├── citation.ts
│   │   │       ├── coordinate-notices.ts
│   │   │       ├── count-limit.ts
│   │   │       ├── empty-result.ts
│   │   │       ├── filters.ts
│   │   │       ├── iron-forms.ts
│   │   │       ├── notices.ts
│   │   │       ├── render.ts
│   │   │       ├── scan-notices.ts
│   │   │       ├── schemas.ts
│   │   │       └── searchable-input.ts
│   │   └── instructions.ts
│   ├── services/
│   │   ├── canvas/
│   │   │   ├── caller-sql.ts
│   │   │   ├── canvas-bridge.ts
│   │   │   ├── canvas-budget.ts
│   │   │   ├── column-names.ts
│   │   │   ├── sql-check.ts
│   │   │   └── staged-tables.ts
│   │   ├── earthchem/
│   │   │   ├── analysis-reduction.ts
│   │   │   ├── area-geometry.ts
│   │   │   ├── decode-markup.ts
│   │   │   ├── earthchem-client.ts
│   │   │   ├── earthchem-parameters.ts
│   │   │   ├── earthchem-schemas.ts
│   │   │   ├── earthchem-source.ts
│   │   │   ├── query-planner.ts
│   │   │   └── scan-service.ts
│   │   ├── measurements/
│   │   │   ├── averages.ts
│   │   │   ├── counted-values.ts
│   │   │   ├── material.ts
│   │   │   ├── order.ts
│   │   │   ├── reprints.ts
│   │   │   ├── sample-rows.ts
│   │   │   ├── statistics.ts
│   │   │   ├── turns.ts
│   │   │   └── values.ts
│   │   ├── publications/
│   │   │   └── publication-index.ts
│   │   ├── samples/
│   │   │   ├── astromat-names.ts
│   │   │   ├── name-parts.ts
│   │   │   ├── sample-profile.ts
│   │   │   └── sample-service.ts
│   │   ├── vocabulary/
│   │   │   ├── author-matching.ts
│   │   │   ├── element-names.ts
│   │   │   ├── name-folding.ts
│   │   │   ├── place-names.ts
│   │   │   ├── term-aliases.ts
│   │   │   ├── term-matching.ts
│   │   │   ├── variable-aliases.ts
│   │   │   ├── variable-catalog.ts
│   │   │   ├── variable-matching.ts
│   │   │   ├── vocabulary-service.ts
│   │   │   └── word-test.ts
│   │   ├── call.ts
│   │   ├── database-info.ts
│   │   ├── database-sources.ts
│   │   ├── errors.ts
│   │   ├── resolved-query.ts
│   │   ├── shared-cache.ts
│   │   └── types.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   └── earthchem/
│   │       ├── astromat-citations-issue7-markup.json
│   │       ├── astromat-citations-methods.json
│   │       ├── astromat-citations-papers-component.json
│   │       ├── astromat-citations-papers-inclusion.json
│   │       ├── astromat-citations-papers-mineral.json
│   │       ├── astromat-citations-papers-rock.json
│   │       ├── astromat-citations-rows.json
│   │       ├── astromat-metrics-totals.json
│   │       ├── astromat-samples-lookup-24149.json
│   │       ├── astromat-samples-lookup-65500.json
│   │       ├── astromat-samples-lookup-allende.json
│   │       ├── astromat-samples-lookup-id-shaped-name.json
│   │       ├── astromat-samples-lookup-match.json
│   │       ├── astromat-samples-lookup-none.json
│   │       ├── astromat-samples-lookup-several.json
│   │       ├── astromat-samples-profile-allende.json
│   │       ├── astromat-samples-profile.json
│   │       ├── astromat-search-allende.json
│   │       ├── astromat-search-apollo-15555-whole-rock.json
│   │       ├── astromat-search-australia-methods.json
│   │       ├── astromat-search-citation-2764.json
│   │       ├── astromat-search-citation-575.json
│   │       ├── astromat-search-citation-7455.json
│   │       ├── astromat-search-comma-in-number.json
│   │       ├── astromat-search-e-mo94.json
│   │       ├── astromat-search-empty.json
│   │       ├── astromat-search-entities-24149-65500.json
│   │       ├── astromat-search-isotope-edge.json
│   │       ├── astromat-search-lunar-1971.json
│   │       ├── astromat-search-mineral-olivine.json
│   │       ├── astromat-search-mu-nd142-3612.json
│   │       ├── astromat-search-rock-ci.json
│   │       ├── astromat-vocabularies-analysistypes.json
│   │       ├── astromat-vocabularies-authors.json
│   │       ├── astromat-vocabularies-expeditions.json
│   │       ├── astromat-vocabularies-geofeatures-whole.json
│   │       ├── astromat-vocabularies-geofeatures.json
│   │       ├── astromat-vocabularies-laboratories.json
│   │       ├── astromat-vocabularies-taxons-whole.json
│   │       ├── astromat-vocabularies-taxons.json
│   │       ├── astromat-vocabularies-variables-bennu.json
│   │       ├── astromat-vocabularies-variables-some.json
│   │       ├── astromat-vocabularies-variables.json
│   │       ├── petdb-citations-issue7-markup.json
│   │       ├── petdb-citations-methods-1591.json
│   │       ├── petdb-citations-methods-1592.json
│   │       ├── petdb-citations-methods-placeholders.json
│   │       ├── petdb-citations-methods.json
│   │       ├── petdb-citations-papers-inclusion.json
│   │       ├── petdb-citations-papers-loihi.json
│   │       ├── petdb-citations-papers-mineral.json
│   │       ├── petdb-citations-papers-rock.json
│   │       ├── petdb-citations-rows.json
│   │       ├── petdb-locations-samples-13-2.json
│   │       ├── petdb-locations-samples-50-ids.json
│   │       ├── petdb-locations-samples-alv-5.json
│   │       ├── petdb-locations-samples-axial.json
│   │       ├── petdb-metrics-totals.json
│   │       ├── petdb-samples-lookup-13-2.json
│   │       ├── petdb-samples-lookup-1647.json
│   │       ├── petdb-samples-lookup-1839.json
│   │       ├── petdb-samples-lookup-2384.json
│   │       ├── petdb-samples-lookup-alv-5.json
│   │       ├── petdb-samples-lookup-alv.json
│   │       ├── petdb-samples-lookup-amp.json
│   │       ├── petdb-samples-lookup-comma.json
│   │       ├── petdb-samples-lookup-endash.json
│   │       ├── petdb-samples-lookup-match.json
│   │       ├── petdb-samples-lookup-none.json
│   │       ├── petdb-samples-lookup-several.json
│   │       ├── petdb-samples-profile-aluto.json
│   │       ├── petdb-samples-profile-alv-519-4-1.json
│   │       ├── petdb-samples-profile-mer108c.json
│   │       ├── petdb-samples-profile-names.json
│   │       ├── petdb-samples-profile-suswa.json
│   │       ├── petdb-samples-profile-unassigned.json
│   │       ├── petdb-samples-profile.json
│   │       ├── petdb-search-citation-1307.json
│   │       ├── petdb-search-deviations.json
│   │       ├── petdb-search-ear-tephra.json
│   │       ├── petdb-search-empty.json
│   │       ├── petdb-search-gakkel-ridge-glass.json
│   │       ├── petdb-search-harzburgite-oman.json
│   │       ├── petdb-search-iceland-tims.json
│   │       ├── petdb-search-inclusion.json
│   │       ├── petdb-search-isotope-nuclides.json
│   │       ├── petdb-search-mineral-olivine.json
│   │       ├── petdb-search-names-13-2.json
│   │       ├── petdb-search-names-endash.json
│   │       ├── petdb-search-names-two.json
│   │       ├── petdb-search-no-sample-id.json
│   │       ├── petdb-search-ratios-kimberlite.json
│   │       ├── petdb-search-rock-no-doi.json
│   │       ├── petdb-search-rock-two-variables.json
│   │       ├── petdb-vocabularies-analysistypes.json
│   │       ├── petdb-vocabularies-authors.json
│   │       ├── petdb-vocabularies-citationtitles-loihi.json
│   │       ├── petdb-vocabularies-expeditions.json
│   │       ├── petdb-vocabularies-geofeatures-some.json
│   │       ├── petdb-vocabularies-geofeatures.json
│   │       ├── petdb-vocabularies-laboratories.json
│   │       ├── petdb-vocabularies-methods.json
│   │       ├── petdb-vocabularies-publicationyears.json
│   │       ├── petdb-vocabularies-taxons-whole.json
│   │       ├── petdb-vocabularies-taxons.json
│   │       ├── petdb-vocabularies-tectonicsettings.json
│   │       ├── petdb-vocabularies-variables-olivine-hawaii.json
│   │       ├── petdb-vocabularies-variables-whole.json
│   │       ├── petdb-vocabularies-variables.json
│   │       └── README.md
│   ├── fuzz/
│   │   ├── lookup-tools.fuzz.test.ts
│   │   └── value-tools.fuzz.test.ts
│   ├── helpers/
│   │   ├── both-surfaces.ts
│   │   ├── builders.ts
│   │   ├── canvas.ts
│   │   ├── fake-database.ts
│   │   ├── fake-network.ts
│   │   ├── fuzzing.ts
│   │   ├── markdown.ts
│   │   ├── named-samples.ts
│   │   ├── other-work.ts
│   │   ├── recorded.ts
│   │   ├── run-from-source.ts
│   │   ├── server-process.ts
│   │   ├── tool-calls.ts
│   │   └── vocabularies.ts
│   ├── integration/
│   │   └── server.int.test.ts
│   ├── mcp-server/
│   │   ├── tools/
│   │   │   ├── definitions/
│   │   │   │   ├── build-sample-table.test.ts
│   │   │   │   ├── dataframe-describe.test.ts
│   │   │   │   ├── dataframe-drop.test.ts
│   │   │   │   ├── dataframe-query.test.ts
│   │   │   │   ├── get-samples.test.ts
│   │   │   │   ├── list-terms.test.ts
│   │   │   │   ├── long-inputs.test.ts
│   │   │   │   ├── odd-text.test.ts
│   │   │   │   ├── partial-results.test.ts
│   │   │   │   ├── search-analyses.test.ts
│   │   │   │   ├── search-publications.test.ts
│   │   │   │   ├── search-samples.test.ts
│   │   │   │   ├── summarize-values.test.ts
│   │   │   │   ├── taking-turns.test.ts
│   │   │   │   ├── unsearchable-input.test.ts
│   │   │   │   └── variable-input.test.ts
│   │   │   └── shared/
│   │   │       ├── analysis-cursor.test.ts
│   │   │       ├── citation.test.ts
│   │   │       ├── coordinate-notices.test.ts
│   │   │       ├── count-limit.test.ts
│   │   │       ├── empty-result.test.ts
│   │   │       ├── filters.test.ts
│   │   │       ├── iron-forms.test.ts
│   │   │       ├── notices.test.ts
│   │   │       ├── render.test.ts
│   │   │       ├── scan-notices.test.ts
│   │   │       └── schemas.test.ts
│   │   └── instructions.test.ts
│   └── services/
│       ├── canvas/
│       │   ├── caller-sql.test.ts
│       │   ├── canvas-bridge.test.ts
│       │   ├── canvas-budget.test.ts
│       │   ├── column-names.test.ts
│       │   ├── sql-check.test.ts
│       │   └── staged-tables.test.ts
│       ├── earthchem/
│       │   ├── analysis-reduction.test.ts
│       │   ├── area-geometry.test.ts
│       │   ├── earthchem-client.failures.test.ts
│       │   ├── earthchem-client.replies.test.ts
│       │   ├── earthchem-client.test.ts
│       │   ├── earthchem-parameters.test.ts
│       │   ├── earthchem-schemas.test.ts
│       │   ├── earthchem-source.test.ts
│       │   ├── query-planner.test.ts
│       │   ├── scan-service.cache.test.ts
│       │   ├── scan-service.pages.test.ts
│       │   └── scan-service.test.ts
│       ├── measurements/
│       │   ├── averages.test.ts
│       │   ├── material.test.ts
│       │   ├── order.test.ts
│       │   ├── recorded-analyses.test.ts
│       │   ├── reprints.test.ts
│       │   ├── sample-rows.test.ts
│       │   ├── statistics.test.ts
│       │   └── values.test.ts
│       ├── publications/
│       │   └── publication-index.test.ts
│       ├── samples/
│       │   ├── astromat-names.test.ts
│       │   ├── name-parts.test.ts
│       │   ├── sample-profile.test.ts
│       │   ├── sample-service.listings.test.ts
│       │   └── sample-service.test.ts
│       ├── vocabulary/
│       │   ├── author-matching.test.ts
│       │   ├── name-folding.test.ts
│       │   ├── nearest-names.test.ts
│       │   ├── term-aliases.test.ts
│       │   ├── term-matching.test.ts
│       │   ├── variable-aliases.test.ts
│       │   ├── variable-catalog.test.ts
│       │   ├── variable-matching.test.ts
│       │   ├── vocabulary-service.test.ts
│       │   └── word-test.test.ts
│       ├── cache-bounds.test.ts
│       ├── call.test.ts
│       ├── errors.test.ts
│       ├── resolved-query.test.ts
│       └── shared-cache.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
