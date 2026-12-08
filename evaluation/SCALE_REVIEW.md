# CodeLens browser review benchmark

The benchmark calls the browser reviewer's `checkSource` entry point. It checks diagnostic IDs, line numbers, and quoted evidence for 99,000 generated snippets. Another 1,000 snippets come from pinned open-source commits, with 125 excerpts per repository. The runner checks snippet hashes for exact repeats and compares them with the earlier fixture sets.

| Language | Generated cases | Baseline matches | Updated matches | Upstream excerpts |
| --- | ---: | ---: | ---: | ---: |
| Python | 24,750 | 14,849 | 24,750 | 250 |
| C++ | 24,750 | 19,799 | 24,750 | 250 |
| Java | 24,750 | 16,086 | 24,750 | 250 |
| JavaScript | 24,750 | 18,560 | 24,750 | 250 |
| Total | 99,000 | 69,294 | 99,000 | 1,000 |

The generated inputs come from 40 hand-designed defect and control pairs across the four languages. Each pair is varied through values and, for some pairs, operators or types. The baseline and updated runs use the same inputs and expectations. This is a regression score for cases used to guide the changes.

The upstream sample comprises [attrs](https://github.com/python-attrs/attrs/tree/9a98e00a7c078360add417c5d62db820d4645ab1), [Click](https://github.com/pallets/click/tree/934813e4d421071a1b3db3973c02fe2721359a6e), [{fmt}](https://github.com/fmtlib/fmt/tree/40626af88bd7df9a5fb80be7b25ac85b122d6c21), [JSON for Modern C++](https://github.com/nlohmann/json/tree/55f93686c01528224f448c19128836e7df245f72), [Commons Lang](https://github.com/apache/commons-lang/tree/29ccc7665f3bc5d84155a3092ab2209a053324e6), [Commons Collections](https://github.com/apache/commons-collections/tree/7f7fb0244abc940a2e9dd28b67508c0483a58c3e), [Lodash](https://github.com/lodash/lodash/tree/f299b52f39486275a9e6483b60a410e06520c538), and [Axios](https://github.com/axios/axios/tree/9f6f97bcfb7c510103dfcb05641ae8e8f5c08bcc).

Five JavaScript warnings on `typeof` comparisons with string literals disappeared. Because `typeof` returns a string, changing equality strictness cannot change those results. The remaining 67 upstream findings are 52 `var` style notices and 15 loose-equality notices that require context. Real-world excerpts have no complete answer key. They can overlap and can omit imports or declarations outside the excerpt. Their finding counts do not measure defect recall.

Run from the repository root:

```text
python evaluation/fetch_snippet_sources.py
cd frontend
npm ci
node evaluation/run-scale-review.mjs ../evaluation/results-scale.json
```

The fetcher stores source locally under the ignored `evaluation/data/` directory. The runner writes counts, representative generated mismatches, and upstream findings with their source paths and line numbers.
