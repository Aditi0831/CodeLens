import json
import re
from pathlib import Path, PurePosixPath

LANGUAGES = json.loads(Path(__file__).with_name('language_rules.json').read_text(encoding='utf-8'))
EXTENSIONS = {
    extension: language
    for language, config in LANGUAGES.items()
    for extension in config['extensions']
}


def language_for(path):
    return EXTENSIONS.get(PurePosixPath(path).suffix.lower())


def basic_findings(path, content):
    language = language_for(path)
    if not language:
        return
    for number, line in enumerate(content.splitlines(), 1):
        if not line.strip() or re.match(r'\s*(?://|/\*|\*(?:\s|/|$))', line) or language == 'python' and line.lstrip().startswith('#'):
            continue
        for rule, pattern, category, severity, title, explanation, fix in LANGUAGES[language]['rules']:
            if re.search(pattern, line):
                yield {
                    'path': path, 'start_line': number, 'end_line': number,
                    'category': category, 'severity': severity, 'title': title,
                    'explanation': explanation, 'evidence': line.strip(),
                    'suggested_fix': fix, 'rule_id': rule,
                    'assumptions': 'Pattern-based finding. Check its context before making changes.',
                    'verification_test': '',
                }
