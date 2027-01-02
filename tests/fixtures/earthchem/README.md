# Recorded EarthChem responses

Response bodies from [EarthChem PetDB](https://earthchem.org/petdb) and [Astromat](https://www.astromat.org), used as test fixtures. The data belongs to those databases and the authors of the papers they compile.

Each kept record, entry, and value is byte for byte as received. Where an array is cut, the rest of the body is unchanged, so `count`, `totalCount`, `docCount`, and `afterKey` still describe the full response. Query values are shown decoded; they were percent-encoded when sent.

| File | Request | Date | Cut |
|:-----|:--------|:-----|:----|
| `astromat-citations-issue7-markup.json` | `GET https://api.astromat.org/v5/citations?analysisTypes=rock&size=9999` | 2026-12-24 | `data` cut to 17 whole entries with HTML/LaTeX markup and angle brackets in titles, authors, journals, or dataset titles |
| `astromat-citations-methods.json` | `GET https://api.astromat.org/v5/citations/lA7qUHUBT57IHjVouzEg/methods` | 2026-12-23 | Nothing |
| `astromat-citations-papers-component.json` | `GET https://api.astromat.org/v5/citations?analysisTypes=component&size=9999` | 2026-12-23 | `data` cut to 1 of 448 whole entries, all rows of the papers named under `rock` |
| `astromat-citations-papers-inclusion.json` | `GET https://api.astromat.org/v5/citations?analysisTypes=inclusion&size=9999` | 2026-12-23 | `data` cut to 1 of 585 whole entries, all rows of the papers named under `rock` |
| `astromat-citations-papers-mineral.json` | `GET https://api.astromat.org/v5/citations?analysisTypes=mineral&size=9999` | 2026-12-23 | `data` cut to 2 of 4820 whole entries, all rows of the papers named under `rock` |
| `astromat-citations-papers-rock.json` | `GET https://api.astromat.org/v5/citations?analysisTypes=rock&size=9999` | 2026-12-23 | `data` cut to 10 of 6600 whole entries, all rows of the papers 852, 2560, 2848, 3809, 3866, 4992, 5127, 5680, 5850, 5871, and 7182 |
| `astromat-citations-rows.json` | `GET https://api.astromat.org/v5/citations?analysisTypes=rock&size=9999` | 2026-12-23 | `data` cut to 8 of 6600 whole entries |
| `astromat-metrics-totals.json` | `GET https://api.astromat.org/v5/metrics` | 2026-12-23 | Nothing |
| `astromat-samples-lookup-24149.json` | `GET https://api.astromat.org/v5/samples/lookup?q=24149&size=200` | 2027-01-01 | Nothing (`24149#&LT;20UM`) |
| `astromat-samples-lookup-65500.json` | `GET https://api.astromat.org/v5/samples/lookup?q=65500,4&size=200` | 2027-01-01 | Nothing (`65500,4#&GT;150UM`) |
| `astromat-samples-lookup-allende.json` | `GET https://api.astromat.org/v5/samples/lookup?q=Allende&size=5000` | 2026-12-24 | Nothing |
| `astromat-samples-lookup-id-shaped-name.json` | `GET https://api.astromat.org/v5/samples/lookup?q=CE6C0200YJFM001EGP01&size=5000` | 2026-12-24 | Nothing |
| `astromat-samples-lookup-match.json` | `GET https://api.astromat.org/v5/samples/lookup?q=15555&size=200` | 2026-12-23 | Nothing |
| `astromat-samples-lookup-none.json` | `GET https://api.astromat.org/v5/samples/lookup?q=zzqxnosuchsample&size=200` | 2026-12-23 | Nothing |
| `astromat-samples-lookup-several.json` | `GET https://api.astromat.org/v5/samples/lookup?q=1555&size=20` | 2026-12-23 | Nothing |
| `astromat-samples-profile-allende.json` | `GET https://api.astromat.org/v5/samples/WwlfCHUBT57IHjVo5rQ6` | 2026-12-23 | Nothing |
| `astromat-samples-profile.json` | `GET https://api.astromat.org/v5/samples/QNKEkXQBpybrwNsBFdy-` | 2026-12-23 | Nothing |
| `astromat-search-allende.json` | `GET https://api.astromat.org/v5/search/results?sample=id::WwlfCHUBT57IHjVo5rQ6&size=2000` | 2026-12-24 | `data` cut to 6 of 2000 whole entries: a forsterite, a silicate, a CAI, a chondrule, and two of whole rock |
| `astromat-search-apollo-15555-whole-rock.json` | `GET https://api.astromat.org/v5/search/results?sample=id::QNKEkXQBpybrwNsBFdy-&analysisTypes=rock::[WHOLE ROCK]&variables=MAJ::[MgO]&size=200` | 2026-12-23 | Nothing |
| `astromat-search-australia-methods.json` | `GET https://api.astromat.org/v5/search/results?geoFeatures=COUNTRY::[Australia]&size=5` | 2026-12-24 | Nothing |
| `astromat-search-citation-2764.json` | `GET https://api.astromat.org/v5/search/results?citation=citationNum::[2764]&size=1` | 2027-01-01 | Nothing (citation 2764 exists in `/search/results`, absent from `/citations`) |
| `astromat-search-citation-575.json` | `GET https://api.astromat.org/v5/search/results?citation=citationNum::[575]&size=1` | 2027-01-01 | Nothing (citation 575 exists in `/search/results`, absent from `/citations`) |
| `astromat-search-citation-7455.json` | `GET https://api.astromat.org/v5/search/results?citation=citationNum::[7455]&size=1` | 2027-01-01 | Nothing (citation 7455, Astromat only) |
| `astromat-search-comma-in-number.json` | `GET https://api.astromat.org/v5/search/results?taxons=LUNAR::[BASALT::[KREEP BASALT]]&size=40` | 2026-12-23 | `data` cut to 1 of 40 whole entries, the one that reports SiO2 as `54,56` |
| `astromat-search-e-mo94.json` | `GET https://api.astromat.org/v5/search/results?variables=IS::[E_Mo94]&size=200` | 2027-01-01 | `data` cut to 3 of 112 whole entries (`E_Mo94` in `ppt` and `Not Applicable`) |
| `astromat-search-empty.json` | `GET https://api.astromat.org/v5/search/results?taxons=METEORITE::[Chondrite (Carbonaceous)::[CI::[]]]&variables=MAJ::[MgO]&publicationYears=1800&size=20` | 2026-12-23 | Nothing |
| `astromat-search-entities-24149-65500.json` | `GET https://api.astromat.org/v5/search/results?sample=id::[UdlLlnQBpybrwNsBrm9k]\|\|id::[1djelHQBpybrwNsBqme0]&size=200` | 2027-01-01 | `data` cut to 3 whole entries carrying HTML entities (`&LT;`, `&GT;`) in `sampleName` |
| `astromat-search-isotope-edge.json` | `GET https://api.astromat.org/v5/search/results?variables=IS::[F(Mg)]\|\|IS::[N15EX]&size=200` | 2027-01-01 | `data` cut to 2 whole entries (`IS:F(Mg)` and `IS:N15EX`) |
| `astromat-search-lunar-1971.json` | `GET https://api.astromat.org/v5/search/results?taxons=LUNAR::[BASALT::[]]&variables=MAJ::[MgO]\|\|TE::[Ni]&publicationYears=1971&size=200` | 2026-12-23 | `data` cut to 6 of 200 whole entries |
| `astromat-search-mineral-olivine.json` | `GET https://api.astromat.org/v5/search/results?taxons=METEORITE::[Chondrite (Carbonaceous)::[CM::[]]]&variables=MAJ::[MgO]\|\|MAJ::[FeO]&analysisTypes=mineral::[OLIVINE]&size=100` | 2026-12-23 | `data` cut to 4 of 100 whole entries |
| `astromat-search-mu-nd142-3612.json` | `GET https://api.astromat.org/v5/search/results?citation=citationNum::[3612]&variables=IS::[MU_Nd142]&size=200` | 2027-01-01 | Nothing (all 31 entries, `MU_Nd142` recorded in `ppm`) |
| `astromat-search-rock-ci.json` | `GET https://api.astromat.org/v5/search/results?taxons=METEORITE::[Chondrite (Carbonaceous)::[CI::[]]]&variables=REE::[La]\|\|MAJ::[MgO]&analysisTypes=rock::[WHOLE ROCK]&size=200` | 2026-12-23 | `data` cut to 7 of 128 whole entries |
| `astromat-vocabularies-analysistypes.json` | `GET https://api.astromat.org/v5/vocabularies/analysisTypes?size=9999` | 2026-12-23 | Nothing |
| `astromat-vocabularies-authors.json` | `GET https://api.astromat.org/v5/vocabularies/authors?size=9999` | 2026-12-23 | `data` cut to 381 of 5638 whole entries, chosen for awkward spellings |
| `astromat-vocabularies-expeditions.json` | `GET https://api.astromat.org/v5/vocabularies/expeditions?size=9999` | 2026-12-23 | Nothing |
| `astromat-vocabularies-geofeatures-whole.json` | `GET https://api.astromat.org/v5/vocabularies/geoFeatures?size=9999` | 2026-12-23 | Nothing |
| `astromat-vocabularies-geofeatures.json` | `GET https://api.astromat.org/v5/vocabularies/geoFeatures?size=9999` | 2026-12-23 | Nested lists cut to 10 of 151 leaf names, with their parents |
| `astromat-vocabularies-laboratories.json` | `GET https://api.astromat.org/v5/vocabularies/laboratories?size=9999` | 2026-12-23 | Nothing |
| `astromat-vocabularies-taxons-whole.json` | `GET https://api.astromat.org/v5/vocabularies/taxons?size=9999` | 2026-12-23 | Nothing |
| `astromat-vocabularies-taxons.json` | `GET https://api.astromat.org/v5/vocabularies/taxons?size=9999` | 2026-12-23 | Nested lists cut to 37 of 398 leaf names, with their parents |
| `astromat-vocabularies-variables-bennu.json` | `GET https://api.astromat.org/v5/vocabularies/variables?taxons=ASTEROID::[BENNU]&ordering=-count` | 2026-12-23 | Nothing |
| `astromat-vocabularies-variables-some.json` | `GET https://api.astromat.org/v5/vocabularies/variables?size=9999` | 2026-12-23 | Nested lists cut to 781 of 1328 leaf names, with their parents |
| `astromat-vocabularies-variables.json` | `GET https://api.astromat.org/v5/vocabularies/variables?size=9999` | 2026-12-23 | Nested lists cut to 43 of 1328 leaf names, with their parents |
| `petdb-citations-issue7-markup.json` | `GET https://api.earthchem.org/v5/citations?analysisTypes=rock&size=9999` and `analysisTypes=mineral&size=9999` | 2026-12-24 | `data` cut to 12 whole entries (7 rock, 5 mineral) with HTML entities, escaped tags, `\N`, and angle brackets |
| `petdb-citations-methods-1591.json` | `GET https://api.earthchem.org/v5/citations/5129a5ddcd0dcd755232baa04c231698/methods` | 2026-12-23 | Nothing |
| `petdb-citations-methods-1592.json` | `GET https://api.earthchem.org/v5/citations/d72fbbccd9fe64c3a14f85d225a046f4/methods` | 2026-12-23 | Nothing |
| `petdb-citations-methods.json` | `GET https://api.earthchem.org/v5/citations/934b535800b1cba8f96a5d72f72f1611/methods` | 2026-12-23 | Nothing |
| `petdb-citations-papers-loihi.json` | `GET https://api.earthchem.org/v5/citations?analysisTypes=rock&size=9999` | 2026-12-23 | `data` cut to 10 of 6196 whole entries, all rows of the papers 1591 and 1592 |
| `petdb-citations-methods-placeholders.json` | `GET https://api.earthchem.org/v5/citations/0a1bf96b7165e962e90cb14648c9462d/methods` | 2026-12-23 | Nothing |
| `petdb-citations-papers-inclusion.json` | `GET https://api.earthchem.org/v5/citations?analysisTypes=inclusion&size=9999` | 2026-12-23 | `data` cut to 2 of 849 whole entries, all rows of the papers named under `rock` |
| `petdb-citations-papers-mineral.json` | `GET https://api.earthchem.org/v5/citations?analysisTypes=mineral&size=9999` | 2026-12-23 | `data` cut to 7 of 5914 whole entries, all rows of the papers named under `rock` |
| `petdb-citations-papers-rock.json` | `GET https://api.earthchem.org/v5/citations?analysisTypes=rock&size=9999` | 2026-12-23 | `data` cut to 15 of 6196 whole entries, all rows of the papers 55, 251, 362, 408, 501, 542, 1757, 3602, 3761, 4005, 4509, 4527, 4811, and 4868 |
| `petdb-citations-rows.json` | `GET https://api.earthchem.org/v5/citations?analysisTypes=rock&size=9999` | 2026-12-23 | `data` cut to 7 of 6196 whole entries |
| `petdb-locations-samples-13-2.json` | `GET https://api.earthchem.org/v5/locations/samples?sampleNames=01-T13-2\|\|02-T113-2\|\|13-2\|\|…&size=9999`, with the 177 names of `petdb-samples-lookup-13-2.json` that hold no comma | 2026-12-23 | Nothing |
| `petdb-locations-samples-50-ids.json` | `GET https://api.earthchem.org/v5/locations/samples?sample=id::[…]\|\|…&size=9999`, with 50 East Pacific Rise sample IDs | 2026-12-24 | Nothing |
| `petdb-locations-samples-alv-5.json` | `GET https://api.earthchem.org/v5/locations/samples?sampleNames=ALV-519-4-1\|\|ALV-521-1\|\|ALV-524-2-1C\|\|ALV-526-6&size=9999` | 2026-12-23 | Nothing |
| `petdb-locations-samples-axial.json` | `GET https://api.earthchem.org/v5/locations/samples?boundingBox=topLeft::[-130.2,46.0]\|\|bottomRight::[-129.9,45.8]&size=200` | 2026-12-23 | Nothing |
| `petdb-metrics-totals.json` | `GET https://api.earthchem.org/v5/metrics` | 2026-12-23 | Nothing |
| `petdb-samples-lookup-13-2.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=13-2&size=200` | 2026-12-23 | Nothing |
| `petdb-samples-lookup-1647.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=1647&size=5000` | 2027-01-01 | Nothing (includes `ALV 1647` / `ALV-1647` separator variants) |
| `petdb-samples-lookup-1839.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=1839&size=5000` | 2027-01-01 | Nothing (includes `ALV 1839-*` names matched from `ALV-1839`) |
| `petdb-samples-lookup-2384.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=2384&size=5000` | 2027-01-01 | Nothing (includes `ALV 2384-*` / `ALV2384-*` names) |
| `petdb-samples-lookup-alv-5.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=ALV-5&size=200` | 2026-12-23 | Nothing |
| `petdb-samples-lookup-alv.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=ALV&size=5000` | 2026-12-23 | `data` cut to 9 of 559 whole entries |
| `petdb-samples-lookup-amp.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=&amp;&size=5000` | 2027-01-01 | `data` cut to 9 whole entries carrying `&` / `&amp;` in sample names |
| `petdb-samples-lookup-comma.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=1256D-23R&size=200` | 2026-12-23 | Nothing |
| `petdb-samples-lookup-endash.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=–&size=100` | 2026-12-23 | `data` cut to 10 of 100 whole entries, some with tabs in their names |
| `petdb-samples-lookup-match.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=D516-PC75L 9.5 A&size=200` | 2026-12-23 | Nothing |
| `petdb-samples-lookup-none.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=zzqxnosuchsample&size=200` | 2026-12-23 | Nothing |
| `petdb-samples-lookup-several.json` | `GET https://api.earthchem.org/v5/samples/lookup?q=D516&size=20` | 2026-12-23 | `data` cut to 5 of 20 whole entries |
| `petdb-samples-profile-aluto.json` | `GET https://api.earthchem.org/v5/samples/df7e3b8f524c2fc18ed20498ab896719` | 2027-01-01 | Nothing (`WH_140214B`, tephra & Aluto volcano metadata) |
| `petdb-samples-profile-alv-519-4-1.json` | `GET https://api.earthchem.org/v5/samples/e50bea89361ff267664d517a596ac387` | 2026-12-24 | Nothing |
| `petdb-samples-profile-mer108c.json` | `GET https://api.earthchem.org/v5/samples/046a6204f43432f0f7869ac1eab012d9` | 2027-01-01 | Nothing (`MER108C`, East African Rift tephra metadata) |
| `petdb-samples-profile-names.json` | `GET https://api.earthchem.org/v5/samples/3ed01b2f00d103d14fc020557a7c6ee2` | 2026-12-23 | Nothing |
| `petdb-samples-profile-suswa.json` | `GET https://api.earthchem.org/v5/samples/6314e826f99be7f90ee94cefef033f16` | 2027-01-01 | Nothing (`KS/94/49`, Suswa volcano metadata & `"NA (#3)"` tephra name) |
| `petdb-samples-profile-unassigned.json` | `GET https://api.earthchem.org/v5/samples/00000000000000000000000000000000` | 2026-12-23 | Nothing |
| `petdb-samples-profile.json` | `GET https://api.earthchem.org/v5/samples/827e245c199e5ca0723cddf1c7ce9982` | 2026-12-23 | Nothing |
| `petdb-search-citation-1307.json` | `GET https://api.earthchem.org/v5/search/results?citation=citationNum::[1307]&size=1` | 2027-01-01 | Nothing (citation 1307, PetDB) |
| `petdb-search-deviations.json` | `GET https://api.earthchem.org/v5/search/results?geoFeatures=SPREADING_CENTER::[MID-ATLANTIC RIDGE]&variables=MAJ::[MgO]&publicationYears=1975&size=200` | 2026-12-23 | `data` cut to 4 of 64 whole entries |
| `petdb-search-ear-tephra.json` | `GET https://api.earthchem.org/v5/search/results?geoFeatures=RIFT::[EAST AFRICAN RIFT]&variables=MAJ::[SiO2]&size=200` | 2027-01-01 | `data` cut to 4 of 26825 whole entries with `sampleComment`, `tephraName`, `tephraVolcanoSource`, `tephraVolcanoNumber` |
| `petdb-search-empty.json` | `GET https://api.earthchem.org/v5/search/results?geoFeatures=OCEAN_ISLAND::[ICELAND]&variables=MAJ::[MgO]&publicationYears=1800&size=20` | 2026-12-23 | Nothing |
| `petdb-search-gakkel-ridge-glass.json` | `GET https://api.earthchem.org/v5/search/results?geoFeatures=SPREADING_CENTER::[GAKKEL RIDGE]&analysisTypes=rock::[GLASS]&size=200` | 2027-01-01 | `data` cut to 4 of 1598 whole entries with varying `sampleGeoFeatures` and `methodCode` orders |
| `petdb-search-harzburgite-oman.json` | `GET https://api.earthchem.org/v5/search/results?taxons=igneous::[plutonic::[ultramafic::[HARZBURGITE]]]&size=200` | 2027-01-01 | `data` cut to 2 of 17808 whole entries (`OMAN` under two feature types and `sampleComment`) |
| `petdb-search-iceland-tims.json` | `GET https://api.earthchem.org/v5/search/results?geoFeatures=COUNTRY::[ICELAND]\|\|OCEAN_ISLAND::[ICELAND]&methods=THERMAL IONIZATION MASS SPECTROMETRY&size=5` | 2026-12-24 | Nothing |
| `petdb-search-inclusion.json` | `GET https://api.earthchem.org/v5/search/results?geoFeatures=OCEAN_ISLAND::[ICELAND]&variables=MAJ::[MgO]\|\|MAJ::[SiO2]&analysisTypes=inclusion&size=100` | 2026-12-23 | `data` cut to 4 of 100 whole entries |
| `petdb-search-isotope-nuclides.json` | `GET https://api.earthchem.org/v5/search/results?variables=IS::[La139]\|\|US::[Ra226]\|\|US::[Ra]\|\|US::[U234_U238_ACTIVITY]\|\|IS::[MU_W182]&size=200` | 2027-01-01 | `data` cut to 5 whole entries covering PetDB bare nuclides, bare element in `US`, activity ratio, and `MU_W182` |
| `petdb-search-mineral-olivine.json` | `GET https://api.earthchem.org/v5/search/results?geoFeatures=OCEAN_ISLAND::[ICELAND]&variables=MAJ::[MgO]\|\|MAJ::[NiO]&analysisTypes=mineral::[OLIVINE]&size=100` | 2026-12-23 | `data` cut to 4 of 100 whole entries |
| `petdb-search-names-13-2.json` | `GET https://api.earthchem.org/v5/search/results?sampleNames=13-2&size=200` | 2026-12-23 | Nothing |
| `petdb-search-names-endash.json` | `GET https://api.earthchem.org/v5/search/results?sampleNames=15R1–80&size=200` | 2026-12-23 | Nothing |
| `petdb-search-names-two.json` | `GET https://api.earthchem.org/v5/search/results?sampleNames=D516-PC75L 9.5 A\|\|ALV-526-6&size=200` | 2026-12-23 | Nothing |
| `petdb-search-no-sample-id.json` | `GET https://api.earthchem.org/v5/search/results?publicationYears=2025&size=100` | 2026-12-23 | `data` cut to 5 of 100 whole entries, those whose `sampleId` is null |
| `petdb-search-ratios-kimberlite.json` | `GET https://api.earthchem.org/v5/search/results?taxons=exotic::[KIMBERLITE]&variables=MAJ::[MgO]\|\|TE::[Ni]&publicationYears=2000&size=200` | 2026-12-23 | `data` cut to 4 of 105 whole entries |
| `petdb-search-rock-no-doi.json` | `GET https://api.earthchem.org/v5/search/results?geoFeatures=OROGENIC_BELT::[CASCADE RANGE]&variables=MAJ::[SiO2]\|\|MAJ::[MgO]&analysisTypes=rock&size=200` | 2026-12-23 | `data` cut to 4 of 77 whole entries |
| `petdb-search-rock-two-variables.json` | `GET https://api.earthchem.org/v5/search/results?geoFeatures=SPREADING_CENTER::[JUAN DE FUCA]&variables=MAJ::[MgO]\|\|TE::[Ni]&analysisTypes=rock&size=200` | 2026-12-23 | `data` cut to 4 of 200 whole entries |
| `petdb-vocabularies-analysistypes.json` | `GET https://api.earthchem.org/v5/vocabularies/analysisTypes?size=9999` | 2026-12-23 | Nothing |
| `petdb-vocabularies-authors.json` | `GET https://api.earthchem.org/v5/vocabularies/authors?size=9999` | 2026-12-23 | `data` cut to 190 of 5878 whole entries, chosen for awkward spellings |
| `petdb-vocabularies-citationtitles-loihi.json` | `GET https://api.earthchem.org/v5/vocabularies/citationTitles?geoFeatures=OCEAN_ISLAND::[LOIHI]\|\|SEAMOUNT::[LOIHI]&variables=MAJ::[MgO]&size=9999` | 2026-12-23 | Nothing |
| `petdb-vocabularies-expeditions.json` | `GET https://api.earthchem.org/v5/vocabularies/expeditions?size=9999` | 2026-12-23 | `data` cut to 13 of 2071 whole entries |
| `petdb-vocabularies-geofeatures-some.json` | `GET https://api.earthchem.org/v5/vocabularies/geoFeatures?size=9999` | 2026-12-23 | Nested lists cut to 207 of 2311 leaf names, with their parents: every name that shares a word with the places the tests ask for |
| `petdb-vocabularies-geofeatures.json` | `GET https://api.earthchem.org/v5/vocabularies/geoFeatures?size=9999` | 2026-12-23 | Nested lists cut to 11 of 2311 leaf names, with their parents |
| `petdb-vocabularies-laboratories.json` | `GET https://api.earthchem.org/v5/vocabularies/laboratories?size=9999` | 2026-12-23 | `data` cut to 174 of 739 whole entries, chosen for awkward spellings |
| `petdb-vocabularies-methods.json` | `GET https://api.earthchem.org/v5/vocabularies/methods?size=9999` | 2026-12-24 | Nothing |
| `petdb-vocabularies-publicationyears.json` | `GET https://api.earthchem.org/v5/vocabularies/publicationYears?size=9999` | 2026-12-23 | Nothing |
| `petdb-vocabularies-taxons-whole.json` | `GET https://api.earthchem.org/v5/vocabularies/taxons?size=9999` | 2026-12-23 | Nothing |
| `petdb-vocabularies-taxons.json` | `GET https://api.earthchem.org/v5/vocabularies/taxons?size=9999` | 2026-12-23 | Nested lists cut to 12 of 220 leaf names, with their parents |
| `petdb-vocabularies-tectonicsettings.json` | `GET https://api.earthchem.org/v5/vocabularies/tectonicSettings?size=9999` | 2026-12-23 | Nothing |
| `petdb-vocabularies-variables-olivine-hawaii.json` | `GET https://api.earthchem.org/v5/vocabularies/variables?geoFeatures=OCEAN_ISLAND::[HAWAII]\|\|OCEAN_ISLAND::[HAWAIIAN]&analysisTypes=mineral::[OLIVINE]&size=9999` | 2027-01-01 | Nothing (scoped olivine variables in Hawaii including `Ni`/`NiO`, `FeO`/`FeOT`) |
| `petdb-vocabularies-variables-whole.json` | `GET https://api.earthchem.org/v5/vocabularies/variables?size=9999` | 2026-12-23 | Nothing |
| `petdb-vocabularies-variables.json` | `GET https://api.earthchem.org/v5/vocabularies/variables?size=9999` | 2026-12-23 | Nested lists cut to 40 of 640 leaf names, with their parents |
