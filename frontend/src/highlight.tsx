import type { ReactNode } from 'react';

const keywords = new Set(('abstract and any as async await auto boolean break case catch char class const continue def default delete do double elif else enum except export extends false final finally float for from function if implements import in include instanceof int interface is lambda let long namespace new nil None not null or package pass private protected public raise return short signed size_t sizeof static string struct super switch template this throw throws True true False try typedef typename typeof undefined unsigned using var virtual void volatile while with yield').split(' '));

/** A small tokenizer for editor colouring: comments, strings, numbers, keywords and calls. */
export function highlight(code: string, language: string): ReactNode[] {
  const comment = language === 'python' ? '#[^\\n]*' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)|^[ \\t]*#\\w+';
  const pattern = new RegExp(`(${comment})|("(?:\\\\.|[^"\\\\\\n])*"?|'(?:\\\\.|[^'\\\\\\n])*'?|\`(?:\\\\.|[^\`\\\\])*\`?)|(\\b\\d[\\w.]*)|([A-Za-z_$][\\w$]*)`, 'gm');
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of code.matchAll(pattern)) {
    const [token, isComment, isString, isNumber, word] = match;
    const kind = isComment ? 'comment' : isString ? 'string' : isNumber ? 'number'
      : keywords.has(word) ? 'keyword' : code[match.index + token.length] === '(' ? 'call' : '';
    if (!kind) continue;
    nodes.push(code.slice(last, match.index), <span key={match.index} className={'tok-' + kind}>{token}</span>);
    last = match.index + token.length;
  }
  nodes.push(code.slice(last), '\n');
  return nodes;
}
