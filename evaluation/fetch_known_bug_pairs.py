"""Fetch before/after source for pinned, non-security bug fixes."""
import json
import re
import sys
from difflib import SequenceMatcher
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen

from fetch_snippet_sources import CACHE


MANIFEST = Path(__file__).with_name("known-bug-commits.json")


def fetch(url):
    for attempt in range(3):
        try:
            with urlopen(Request(url, headers={"User-Agent": "CodeLens-benchmark"}), timeout=12) as response:
                return response.read().decode("utf-8-sig")
        except OSError:
            if attempt == 2:
                raise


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
    files = []
    use_patch = len(sys.argv) == 1
    patches = patch_sections(fetch(f"https://github.com/{repo}/commit/{commit}.diff")) if use_patch else {}
    for path in task["paths"]:
        old, new = [fetch(f"https://raw.githubusercontent.com/{repo}/{revision}/{path}")
                    for revision in (parent, commit)]
        before, after = [], []
        first = None
        if use_patch:
            before, after, anchors = changed_lines(patches[path])
            first = anchors[0] if anchors else None
        else:
            matcher = SequenceMatcher(None, old.splitlines(), new.splitlines(), autojunk=False)
            for op, i, j, k, l in matcher.get_opcodes():
                if op == "equal":
                    continue
                if first is None:
                    first = (i + 1, k + 1)
                before.extend(range(i + 1, j + 1))
                after.extend(range(k + 1, l + 1))
        if first is None:
            continue
        files.append({"path": path,
                      "before": {"code": old, "changed": before, "revision": parent, "anchor": first[0]},
                      "after": {"code": new, "changed": after, "revision": commit, "anchor": first[1]}})
    print(language, repo, pull, len(files), "changed files", flush=True)
    return {"language": language, "repo": repo, "pull": pull, "commit": commit, "files": files}


def main():
    manifest = Path(sys.argv[1]) if len(sys.argv) > 1 else MANIFEST
    target = sys.argv[2] if len(sys.argv) > 2 else "known-bug-pairs.json"
    tasks = json.loads(manifest.read_text(encoding="utf-8"))
    with ThreadPoolExecutor(max_workers=6) as pool:
        cases = list(pool.map(fetch_fix, tasks))
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / target).write_text(json.dumps(cases), encoding="utf-8")


if __name__ == "__main__":
    main()
