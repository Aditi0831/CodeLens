import { expect, it } from 'vitest';
import { buildMessages, repeatedTailStart, tasks, uniqueReviewLines, type Task } from './llm';
import { checkSource } from './languages';

it('numbers lines for bug reviews only', () => {
  expect(buildMessages('review', 'C', 'int a;\nint b;')[1].content).toContain('2| int b;');
  expect(buildMessages('explain', 'C', 'int a;')[1].content).not.toContain('1| ');
});

it.each(Object.keys(tasks) as Task[])('sends the %s instruction with the code', task => {
  const message = buildMessages(task, 'Java', 'class A {}')[1].content;
  expect(message).toContain(tasks[task].prompt);
  expect(message).toContain('class A {}');
});

it('passes rule findings to the bug review as hints', () => {
  const hints = checkSource('gets(name);', 'main.c', 'c');
  expect(buildMessages('review', 'C', 'gets(name);', hints)[1].content).toContain('Line 1: Unbounded input with gets');
  expect(buildMessages('review', 'C', 'gets(name);', hints)[1].content).toContain('Skip them');
  expect(buildMessages('explain', 'C', 'gets(name);', hints)[1].content).not.toContain('static analyzer');
});

it('stops on a repeated finding and keeps its first occurrence', () => {
  const finding = 'Line 4 reads past the end of the array.';
  const response = `Review:\n1. ${finding}\n2. ${finding}\n3. ${finding}`;
  expect(response.slice(0, repeatedTailStart(response)).trimEnd()).toBe(`Review:\n1. ${finding}`);
  expect(repeatedTailStart(`1. ${finding}\n2. Handle an empty list before reading index zero.`)).toBeUndefined();
});

it('checks C pointer writes and preprocessor-style lines', () => {
  expect(checkSource('*out = malloc(4);', 'main.c', 'c').map(item => item.rule_id)).toEqual(['C004']);
  expect(checkSource(' * gets(x) in a block comment', 'main.c', 'c')).toEqual([]);
});

it('keeps one copy of a repeated finding even when the numbering changes', () => {
  expect(uniqueReviewLines('1. Line 4 is out of bounds.\n2. **Line 4 is out of bounds.**\n3. Line 9 returns early.'))
    .toBe('1. Line 4 is out of bounds.\n3. Line 9 returns early.');
});
