# One million CodeLens review inputs

The benchmark ran the browser reviewer's `checkSource` entry point on 250,000 inputs per language. It used 998,338 generated inputs, 1,600 unmodified excerpts, and 62 before/after inputs from 23 upstream bug-fix commits. Exact source hashes were checked against duplicates and earlier benchmark inputs. The baseline reviewer was commit `fc12ed0`. Both runs produced the same corpus fingerprint `b1eb3f85b5764e4211010d978a4ba65dee8ce4aed163f09a85734cd493c4cc99`.

| Language | Generated cases | Baseline matches | Updated matches | Open-source excerpts | Bug-fix inputs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Python | 249,588 | 218,392 | 249,588 | 400 | 12 |
| C++ | 249,576 | 241,777 | 249,576 | 400 | 24 |
| Java | 249,586 | 218,390 | 249,586 | 400 | 14 |
| JavaScript | 249,588 | 218,392 | 249,588 | 400 | 12 |
| **Total** | **998,338** | **896,951** | **998,338** | **1,600** | **62** |

The generated inputs vary 64 defect and control templates. Forty reuse behavior patterns from the previous benchmark with new input values. Twenty-four add cases such as signed literal comparisons, Java integer boundaries, and impossible JavaScript `typeof` results. The generated score measures agreement on the cases used to develop the fixes, including exact diagnostic IDs, line numbers, and quoted evidence.

## Historical fixes

The runner compares the parent revision with the pinned fix and logs findings within one line of changed code. This is a locator for manual review. A warning near a patch only counts as a hit if it explains the defect and clears after the fix. Whole files under 90,000 characters preserve context. Larger files use an enclosing syntax node where possible. The runner analyzes source without executing it or running upstream project tests.

| Language | Historical fixes | Baseline hits | Updated hits |
| --- | ---: | ---: | ---: |
| Python | 6 | 0 | 1 |
| C++ | 6 | 0 | 0 |
| Java | 6 | 0 | 2 |
| JavaScript | 5 | 0 | 0 |
| **Total** | **23** | **0** | **3** |

- Click's iterator translated normal iteration exhaustion into EOFError. The new warning points to the raise in the old iterator and clears on the fixed source. [Click #2940](https://github.com/pallets/click/pull/2940)
- Commons Lang compared an already-computed int sum with the string length. The new warning points to the original range checks in StringUtils and StrBuilder and clears after the subtraction-based checks. [Commons Lang #1699](https://github.com/apache/commons-lang/pull/1699)
- A Commons Lang inclusive BitSet range passed an int increment to an exclusive-bound API. The new warning points to the original increment and clears when the maximum value is handled. [Commons Lang #1751](https://github.com/apache/commons-lang/pull/1751)

The remaining historical fixes include template overload resolution, formatting behavior, collection algorithms, and library-specific contracts. The browser review missed these 20 defects. No findings appeared on or immediately next to the changed lines in the fixed versions. That observation concerns those lines only.

The 1,600 unmodified excerpts had 102 notices in both runs. They were 77 JavaScript `var` style notices and 25 loose-equality notices. The excerpts have no complete answer key, so these counts do not measure accuracy. The new tests separately cover false-warning cases involving shadowed bindings, `typeof` aliases, and guarded bounds.

## Reproduce

From the repository root, fetch the pinned sources and run the browser analyzer:

```text
python evaluation/fetch_snippet_sources.py
python evaluation/fetch_known_bug_pairs.py
cd frontend
npm ci
node evaluation/run-scale-review.mjs ../evaluation/results-million-after.json --million
```

The runner checks for repeat inputs and writes generated results, upstream provenance, and findings for each before/after revision. The downloaded sources and raw output stay in ignored local paths. Commit IDs and file paths are in [the historical bug manifest](known-bug-commits.json). [The earlier sources and benchmark](SCALE_REVIEW.md) identify the eight repositories used for unmodified excerpts.
