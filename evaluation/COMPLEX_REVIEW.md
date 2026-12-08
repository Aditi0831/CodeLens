# Whole-program CodeLens benchmark

The runner sends source through the same static review entry point as the Render app. It compares rule IDs, line numbers, and quoted source against the annotations for generated programs. It analyzes upstream source without executing it.

## Corpus

Each language receives 250,000 distinct inputs. The generated inputs are complete reporting programs with multiple functions, record data, control flow, aggregation, and a report output. Eight domain vocabularies, three scoring policies, boundary changes, and different record sets produce variations on one program architecture per language. Each faulty program has one to three annotated defects. Its paired control fixes them. The generated match rate measures the tested patterns.

The historical set uses unmodified before-and-after files from 22 additional published fixes. The manifest pins the original and patched revisions and records the pull request and source paths. Whole-file inputs present in the earlier million-input corpus and duplicate file revisions do not count toward the million. Historical comparisons can refer to a shared revision. The runner also checks intact source files of 70 or more lines from the earlier pinned repositories, excluding exact repeats. The intact files have no complete answer key.

## Analyzer changes

- In C++, the analyzer follows a local `auto` initializer when it can establish an integer type. It recognizes integer `constexpr` indexes and accepts an unsigned countdown with an explicit exit at zero.
- In Java, the analyzer identifies an `int` mask stored as `long` when the class uses that field in bitwise operations on `long` inputs. In [Commons Lang #1711](https://github.com/apache/commons-lang/pull/1711), the warning points to the original assignment and clears after the fix uses `Integer.toUnsignedLong`.
- In JavaScript, the analyzer follows a `typeof` alias past comments. It drops the alias when a visible assignment changes it before comparison.

The C++ pilot compared the same 4,945 generated programs before and after the changes. Exact matches rose from 1,593 to 4,945. The baseline produced warnings on 1,232 clean controls. Those warnings cleared after the countdown fix.

## Full run

| Language | Generated matches | Generated lines per file | Intact upstream files | New historical files | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Python | 249,968 of 249,968 | 94 to 106 | 24 | 8 | 250,000 |
| C++ | 249,945 of 249,945 | 98 to 111 | 45 | 10 | 250,000 |
| Java | 249,523 of 249,523 | 99 to 111 | 461 | 16 | 250,000 |
| JavaScript | 249,971 of 249,971 | 85 to 97 | 20 | 9 | 250,000 |
| **Total** | **999,407 of 999,407** | **85 to 111** | **550** | **43** | **1,000,000** |

The generated set contains 100,027,526 source lines and 856,633 expected findings. A total of 285,543 programs contain multiple annotated defects. The four Python shards covered contiguous, disjoint index ranges. A combined source hash check confirmed all 999,407 generated files were distinct. The frontend test suite passed 1,228 tests.

## Upstream results

The previous reviewer detected none of the 22 added historical fixes. The current reviewer detected the Commons Lang mask bug. The other 21 remained undetected in this run. They include a Click finalization race, a {fmt} fallback operator implementation, an Axios interceptor null-handling regression, and a Commons Lang Unicode digit bug. These patches test different behavior from the generated reporting programs. [Click #2991](https://github.com/pallets/click/pull/2991) · [{fmt} #4813](https://github.com/fmtlib/fmt/pull/4813) · [Axios #11118](https://github.com/axios/axios/pull/11118) · [Commons Lang #1729](https://github.com/apache/commons-lang/pull/1729)

The 23 file pairs span 106 to 9,365 lines. Deduplication and exclusions left 43 new historical inputs and 550 intact source files in the counted corpus. The analyzer emitted eight findings on the intact files. Those files have no complete annotations, so that count does not establish correctness or a false-positive rate.

## Reproduce

From the repository root, fetch the pinned upstream data and run the review.

```text
python evaluation/fetch_snippet_sources.py
python evaluation/fetch_known_bug_pairs.py
python evaluation/fetch_known_bug_pairs.py evaluation/complex-bug-commits.json complex-bug-pairs.json
cd frontend
npm ci
node evaluation/run-complex-review.mjs ../evaluation/results-complex.json 250000
```

An optional final argument selects a language. Use `python`, `cpp`, `java`, or `javascript`. The JSON includes a per-language corpus fingerprint, generated results, source provenance, and findings near changed lines. A warning near a change counts as a historical hit only if it describes the defect and clears on the fixed revision.

For parallel execution within one language, pass a zero-based shard index and total shard count after the language. For example, run with `python 0 4` through `python 3 4`, using a separate output file each time. Shard zero counts the upstream inputs. The generated index intervals across all shards are contiguous and disjoint.
