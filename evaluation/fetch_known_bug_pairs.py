"""Fetch before/after source for pinned, non-security bug fixes."""
import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen

from fetch_snippet_sources import CACHE


MANIFEST = Path(__file__).with_name("known-bug-commits.json")


def fetch(url):
    with urlopen(Request(url, headers={"User-Agent": "CodeLens-benchmark"}), timeout=30) as response:
        return response.read().decode("utf-8-sig")


def changed_lines(patch):
    before, after, anchors = [], [], []
    old = new = 0
    for line in patch.splitlines():
        match = re.match(r"@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@", line)
        if match:
            old, new = map(int, match.groups())
            anchors.append((old, new))
        elif line.startswith("-"):
            before.append(old)
            old += 1
        elif line.startswith("+"):
            after.append(new)
            new += 1
        elif line.startswith(" "):
            old += 1
            new += 1
    return before, after, anchors


def patch_sections(text):
    current = None
    sections = {}
    for line in text.splitlines():
        if line.startswith("diff --git "):
            current = None
        elif line.startswith("+++ b/"):
            current = line[6:]
            sections[current] = []
        elif current is not None:
            sections[current].append(line)
    return {path: "\n".join(lines) for path, lines in sections.items()}


def fetch_fix(task):
    language, repo, pull, commit, parent = (task[field] for field in
                                           ("language", "repo", "pull", "commit", "parent"))
    patches = patch_sections(fetch(f"https://github.com/{repo}/commit/{commit}.diff"))
    files = []
    for path in task["paths"]:
        old, new, anchors = changed_lines(patches[path])
        if not anchors:
            raise ValueError(f"No change hunk for {repo}#{pull}: {path}")
        versions = []
        for revision, changed, side in ((parent, old, 0), (commit, new, 1)):
            code = fetch(f"https://raw.githubusercontent.com/{repo}/{revision}/{path}")
            versions.append({"code": code, "changed": changed, "revision": revision,
                             "anchor": anchors[0][side]})
        files.append({"path": path, "before": versions[0], "after": versions[1]})
    print(language, repo, pull, len(files), "changed files", flush=True)
    return {"language": language, "repo": repo, "pull": pull, "commit": commit, "files": files}


def main():
    tasks = json.loads(MANIFEST.read_text(encoding="utf-8"))
    with ThreadPoolExecutor(max_workers=6) as pool:
        cases = list(pool.map(fetch_fix, tasks))
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / "known-bug-pairs.json").write_text(json.dumps(cases), encoding="utf-8")


if __name__ == "__main__":
    main()
