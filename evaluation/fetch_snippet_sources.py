"""Fetch pinned upstream source for the large browser-review benchmark."""
import io
import json
import tarfile
from pathlib import Path
from urllib.request import urlopen


PROJECTS = [
    ("python", "python-attrs/attrs", "9a98e00a7c078360add417c5d62db820d4645ab1", ("src/attr/",)),
    ("python", "pallets/click", "934813e4d421071a1b3db3973c02fe2721359a6e", ("src/click/",)),
    ("cpp", "fmtlib/fmt", "40626af88bd7df9a5fb80be7b25ac85b122d6c21", ("include/fmt/", "src/")),
    ("cpp", "nlohmann/json", "55f93686c01528224f448c19128836e7df245f72", ("include/nlohmann/",)),
    ("java", "apache/commons-lang", "29ccc7665f3bc5d84155a3092ab2209a053324e6", ("src/main/java/",)),
    ("java", "apache/commons-collections", "7f7fb0244abc940a2e9dd28b67508c0483a58c3e", ("src/main/java/",)),
    ("javascript", "lodash/lodash", "f299b52f39486275a9e6483b60a410e06520c538", ("lodash.js",)),
    ("javascript", "axios/axios", "9f6f97bcfb7c510103dfcb05641ae8e8f5c08bcc", ("lib/",)),
]
EXTENSIONS = {"python": (".py",), "cpp": (".h", ".hpp", ".cc", ".cpp"), "java": (".java",), "javascript": (".js",)}
CACHE = Path(__file__).resolve().parent / "data"


def fetch_project(language, repo, commit, prefixes):
    archive_url = f"https://codeload.github.com/{repo}/tar.gz/{commit}"
    with urlopen(archive_url, timeout=90) as response:
        archive = io.BytesIO(response.read(32 * 1024 * 1024 + 1))
    if archive.getbuffer().nbytes > 32 * 1024 * 1024:
        raise ValueError(f"Unexpectedly large archive for {repo}")
    files = []
    with tarfile.open(fileobj=archive, mode="r:gz") as tar:
        for member in tar:
            _, _, path = member.name.partition("/")
            if not member.isfile() or not path.startswith(prefixes) or not path.endswith(EXTENSIONS[language]):
                continue
            with tar.extractfile(member) as source:
                contents = source.read().decode("utf-8-sig")
            files.append({"path": path, "code": contents})
    return {"language": language, "repo": repo, "commit": commit, "files": sorted(files, key=lambda file: file["path"])}


def main():
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=4) as pool:
        projects = list(pool.map(lambda project: fetch_project(*project), PROJECTS))
    CACHE.mkdir(parents=True, exist_ok=True)
    target = CACHE / "upstream-snippets.json"
    target.write_text(json.dumps(projects, ensure_ascii=False), encoding="utf-8")
    for project in projects:
        print(project["language"], project["repo"], len(project["files"]), "source files")


if __name__ == "__main__":
    main()
