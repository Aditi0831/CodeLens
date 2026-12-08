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

## Upstream results

The previous reviewer detected none of the 22 added historical fixes. The current reviewer detected the Commons Lang mask bug. The other 21 remained undetected in this run. They include a Click finalization race, a {fmt} fallback operator implementation, an Axios interceptor null-handling regression, and a Commons Lang Unicode digit bug. These patches test different behavior from the generated reporting programs. [Click #2991](https://github.com/pallets/click/pull/2991) · [{fmt} #4813](https://github.com/fmtlib/fmt/pull/4813) · [Axios #11118](https://github.com/axios/axios/pull/11118) · [Commons Lang #1729](https://github.com/apache/commons-lang/pull/1729)

The 23 file pairs span 106 to 9,365 lines. Deduplication and exclusions left 43 new historical inputs and 550 intact source files in the counted corpus. The analyzer emitted eight findings on the intact files in the pilot. Those files have no complete annotations, so that count does not establish correctness or a false-positive rate.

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
