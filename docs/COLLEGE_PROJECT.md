# CodeLens project notes

CodeLens is a code review assistant for five languages. The basic workflow is the same for each language. Choose the language, paste code or select a file, then review any findings. Each finding shows the relevant source line, the rule that matched, and a possible fix.

For a demonstration, select Java and load the example. The method compares a variable to a string literal using `==`. The result explains reference equality and suggests a content comparison. Repeat with C++ to show a loop boundary warning. Use Python in the local app to explain how Ruff and Bandit add checks beyond the public rule set.

The local app can send a review to one installed coding model through Ollama. It can also explain an algorithm, write documentation, suggest tests, and propose corrected code. Model responses require review before use. The public site demonstrates static checks and runs without an Ollama installation.

A report should cover the project goals, requirements, deployment modes, languages, analysis pipeline, storage, tests, observed results, and limitations. Keep model output quality separate from unit-test results. CI and local tests check expected findings and job behavior. A formal study of accuracy would need independently labeled cases and a consistent procedure for deciding whether each warning is correct.

For a viva, be ready to explain why the system stores source snapshots, how it verifies evidence, why the public site can run without an API, and how a pattern match differs from a diagnosis based on a full program.
