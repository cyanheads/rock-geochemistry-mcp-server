---
name: rock-geochemistry-guide
description: Turn published rock, mineral, and meteorite analyses into numbers that hold up, with the rockchem_* tools over PetDB and Astromat. Covers comparing like with like (glass or whole rock, iron conventions, one mineral grain), when a median isn't ready to quote, what an empty result proves, merging isotopes with oxides, reference values for one rock, and SQL over staged tables. Use before stating, comparing, or ranking a composition from rockchem_* output.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.4"
---

## Scope

Measurements that papers have published, as two databases compiled them. PetDB holds rocks and minerals of Earth, most of all from mid-ocean ridges, then from cratons, rifts, volcanic arcs, and ocean islands. Much that is published on arcs isn't in it. Astromat holds lunar samples, meteorites, and asteroid returns. Keyless and read-only.

Not here: unpublished data, soils of Earth, detection limits, and any interpretation of the authors. A paper's argument is in the paper; this server gives its DOI.

## Identifiers

| Identifier | Comes from | Goes to |
|:-----------|:-----------|:--------|
| Name of a place, rock type, mineral, variable, author, laboratory, or method | rockchem_list_terms. A returned path such as `SPREADING_CENTER > GAKKEL RIDGE` is accepted as written, and settles a name that several kinds of place share. `methods` is listed on `petdb`; on `astromat`, pass method codes or names such as `EMP` or `TIMS` directly | the filter of the same name on every tool |
| Variable (`MgO`, `Nd143_Nd144`, `Nd143_Nd144(I)`) | rockchem_list_terms with field variables, under the filters of the question | `variables` |
| Sample ID | rockchem_search_samples, the candidates of rockchem_get_samples, or `sample_id` in a table | `samples`. Prefer it to a name: nine PetDB samples are called `13-2` |
| Citation number, DOI | rockchem_search_publications, or any citation in a result | `publication`, with the database it came from (citation numbers belong to one database). Many papers have no DOI on record (`bibcode` is returned where available), and the citation number always works |
| `canvas_id` and table names | rockchem_build_sample_table | rockchem_dataframe_describe, rockchem_dataframe_query |

## Gates

### Before comparing two values

- **Same material.** Glass is a quenched melt. A whole rock can hold crystals that settled into it, so it runs higher in MgO and Ni, or in Al2O3 and Sr. Compare glass with glass, or give both with `group_by` material.
- **Same iron.** `FeO`, `FeOT`, `Fe2O3`, and `Fe2O3T` are different quantities, and papers differ in which one they fill. An electron microprobe (`EMP` in `methods`) can't tell the two states of iron apart, so its `FeO` is total iron as FeO. Choose one convention and name it. When a table has a gap for FeO, check `iron_forms` in either the table or summary for other forms measured under the same filters. If the counts were unavailable, leave the question open. To restrict a query to one technique, pass `methods` (on `astromat`, combine it with another narrowing filter).
- **Other recorded forms.** Elements and their oxides (`Ni` and `NiO`, `Cr` and `Cr2O3`, `K` and `K2O`) and `E_`/`MU_` isotope anomalies (`E_Ni60` and `MU_Ni60`) are separate variables. Check `other_forms` in `rockchem_summarize_values` and `rockchem_build_sample_table` for unrequested counterparts under the same filters, and never convert or add them silently.
- **Same grain.** For minerals, `per` sample takes a median over grains that never sat together, and a cross-plot of those medians shows no real crystal. Use `per` analysis for anything that pairs two elements of one mineral.
- **Same evolution.** Lavas with less MgO have more of every element that crystals leave behind. Compare TiO2, Na2O, or trace elements within a narrow band of MgO or SiO2.
- **Same ratio.** Isotope ratios are listed as measured and as corrected to an age (`(I)` or `(T)` at the end of the name). Never put both in one column.

### Before quoting a number

Quote the median with `n_samples` and `n_publications`. Look further when any of these holds, and say what you found:

- **Few papers behind many samples.** One laboratory's offset is then the result.
- **Mean far from the median, or a maximum over 100 times it.** Entry errors are in the data and stay there. Read the extremes with rockchem_search_analyses before believing either end.
- **A notice about a recorded unit.** Some wt% values are filed as ppm, and the reverse. They pull medians too. Leave that unit out in SQL (`reported_unit`), and say so.
- **A minimum thousands of times below the median**, without such a notice. The same mistake, made on values that share their unit with right ones.
- **One paper far from all others.** Columns get mixed up at entry too: an `FeO` of 0.2 wt% in basalt glass is no iron content. `group_by` publication shows it, and so does the rest of the analysis.
- **An age.** On Astromat `AGE` holds cosmic-ray exposure ages, often under 500 Ma, beside crystallization ages of billions of years. Take the median of one kind only: the paper's title, the method, and the comment tell them apart.
- **Many zeros in a trace element.** Zero often stands for "not detected", so the median is too low and the lowest values mean nothing.
- **One sample behind a row.** A much-studied meteorite can fill a group by itself. `per` analysis shows the scatter, and it says nothing about the group.
- **A scan that is `sampled`.** The figures are estimates. Narrow the filters if the answer depends on the third digit.
- **Averages among the analyses.** They may summarize others that are counted too.

### Before saying something was never measured

Before drawing a conclusion from an empty result, read the notices. If a lookup failed or the server could not read some records, coverage is unknown. For a complete response, check the following in order.

1. The name. rockchem_list_terms with part of it: places are filed under their type, and one place can have several entries: a seamount, its volcano, and its island, or a kimberlite pipe and the district it is in. Samples of a pipe can be under either, so ask for both. `similar_not_included` lists near misses.
2. The material. rockchem_summarize_values, rockchem_build_sample_table, and rockchem_search_analyses read rock unless told otherwise, so minerals, inclusions, and parts of meteorites are left out there.
3. The variable. rockchem_list_terms with field variables, the same filters, and the same material shows what was measured there, and iron or an isotope ratio may be under another form.
4. The database. Rocks from space are only in Astromat.

Once these checks pass, report that the compilation has no match for those filters. Neither database holds every paper.

### Before treating values as independent

- Reprinted analyses are recognized and counted once, but a value or two copied into another paper's table isn't. Several papers with one identical value for one sample are one measurement.
- Samples of one dredge haul or drill hole share a `parent`. A hundred of them can be one lava flow.

## Workflows

**From a place to its evidence.** rockchem_list_terms with field variables and the place, to see what there is → rockchem_summarize_values → rockchem_search_analyses with the same filters for the values behind an odd figure → rockchem_search_publications with the citation number and `include_methods` for how they were measured.

**From a sample name to its data.** rockchem_get_samples. When several samples have the name, choose by `parent`, not by order, and carry the ID from there on. Use the recorded number, including any leading zeroes. A nearby number in a suggestion identifies a different sample.

**A reference value for one rock.** Ask for `material` whole_rock and the one sample, with rockchem_build_sample_table and `per` analysis, so that each row is one determination with its laboratory, method, and paper. Set aside, by name: reprints (already out), averages, calculated values (method `CALC`), and leachates or residues. On Astromat, splits of one rock are analyses of one sample. `comment` on some analyses says how the sample was dissolved, which matters where minerals such as chromite and zircon can survive an acid. For a surprising value, repeat the selection with rockchem_search_analyses and `include_method_notes: true`. Match its `method_note_id` to `method_notes` on that page. Astromat notes belong to the value. PetDB gives the record’s context when method and laboratory agree. Give the median and the range, and list what you left out.

**Isotopes beside oxides.** The two are usually separate analyses, and often of separate samples. Read `samples_with_all` first. A row `per` sample may join two papers, which is sound for a hand sample and not for minerals. Regroup by `parent` only when the parent is a hand sample or a small core, never for a dredge haul.

**A map or a profile.** rockchem_build_sample_table carries coordinates, so bands of latitude and the gaps between them come from SQL. An empty band is a place nobody sampled, or one that isn't compiled. Leave out a latitude beyond 90 degrees, which is a pair swapped on record.

### SQL on a staged table

rockchem_build_sample_table stages two tables and returns their names with a `canvas_id`. Call rockchem_dataframe_describe with it for the columns, then rockchem_dataframe_query with one read-only SELECT. Pass the same `canvas_id` to the next build to stage it beside the first. A canvas expires after 24 hours of inactivity or seven days in total by default. It may be reclaimed sooner. After `canvas_not_found`, build the table again. Query up to 500 columns. When `truncated` is true, page with a stable `ORDER BY`, `LIMIT`, and `OFFSET`. Where a deployment has no canvas, page the rows instead.

One row per sample (or per analysis) is in `samples_…` (or `analyses_…`), with a column for each variable. One row per value is in `measurements_…`, with the unit, method, laboratory, and paper of each (`bibcode` is populated on `analyses_…` and `measurements_…` when `doi` is absent). On `petdb`, all three staged tables also carry `sample_comment`, `tephra`, `volcano`, and `volcano_number` where recorded. Check `method_note` for preparation details. Equal repeats can contribute several notes to one row. Both `analyses_…` and `measurements_…` also carry `spot`, `heated`, `temperature`, `grain`, `rim_core`, `inclusion_size`, and `mineral_size` where recorded, for separating rehomogenized inclusions, rims from cores, or phenocrysts from groundmass. In `measurements_…`, `value IS NOT NULL AND repeats_analysis IS NULL` gives the values that the statistics use.

| To get | Write |
|:-------|:------|
| A ratio, one per sample | `median(Sr / nullif(Y, 0))`, only over rows that have both |
| Rocks of comparable silica | `WHERE SiO2 BETWEEN 55 AND 70` |
| PetDB tephra from one volcano | `WHERE volcano = 'ALUTO'` |
| Values without zeros | `median(Ni) FILTER (WHERE Ni > 0)`, with the count of zeros beside it |
| Each paper counted once | on `measurements_…`: `SELECT median(m) FROM (SELECT median(value) AS m FROM measurements_… WHERE variable = 'MgO' AND value IS NOT NULL AND repeats_analysis IS NULL GROUP BY citation_number)` |
| One variable without a suspect unit | `SELECT median(m) FROM (SELECT median(value) AS m FROM measurements_… WHERE variable = 'K2O' AND reported_unit IS DISTINCT FROM 'ppm' AND value IS NOT NULL AND repeats_analysis IS NULL GROUP BY sample_key)` |
| A correlation | `corr(MgO, Ni)` with `count(*) FILTER (WHERE MgO IS NOT NULL AND Ni IS NOT NULL)` |
| Two places side by side | build one table for each on one canvas, then `UNION ALL` with a label |

The names of some columns differ from their variables: `As` becomes `As__TE`, because AS is a word of SQL. Take them from rockchem_dataframe_describe.

## Citing

Cite the database, access date, filters and source papers. `citation` lists up to 25 papers. Use the database and citation number to look up a specific reference.

Publication search finds candidates under the filters it supports. To identify the papers behind analysis records, follow `next_cursor` in rockchem_search_analyses and collect each analysis’s publication, including reprints. For counted values, use rockchem_summarize_values with `group_by: "publication"` and follow `next_offset`. On a canvas, select distinct `citation_number`, `publication`, `doi`, and `bibcode` from the measurements table where `value IS NOT NULL AND repeats_analysis IS NULL`. Both routes cover only the selected variables and scanned records. A table with `require_all` may narrow them further. For a name or location listing without analysis records, pass the sample IDs as `samples` and keep the database, material and other filters.
