import { scaleGenerators } from './review-scale-cases';

type Pair = ReturnType<typeof scaleGenerators.python>[number];

const additions = {
  python(n: number): Pair[] {
    return [
      ['negative numeric identity', `found = status is -${n}`, `found = status == -${n}`, ['PY015', 1]],
      ['negative float key equality', `items = {-${n}.0: 1, -${n}: 2}`, `items = {-${n}.5: 1, -${n}: 2}`, ['PY014', 1]],
      ['literal bitwise zero divisor', `right = ${n} / (${n} ^ ${n})`, `right = ${n} / (${n} ^ (${n} + 1))`, ['PY011', 1]],
      ['literal shift index', `payload = (${n}, ${n+1})[1 << 2]`, `payload = (${n}, ${n+1})[2 >> 2]`, ['PY012', 1]],
      ['zero from a negative floor remainder', `right = ${n} % (-${2*n} % ${n})`, `right = ${n} % (-${2*n-1} % ${n})`, ['PY011', 1]],
      ['cached default list as keyword-only argument', `def add(token, *, values=[${n}]):\n    values.append(token)`, `def add(token, *, values=None):\n    if values is None:\n        values = [${n}]\n    values.append(token)`, ['PY001', 1]],
    ];
  },
  cpp(n: number): Pair[] {
    return [
      ['temporary array index via named scalar', `int probe(){const int p=2; return std::array<int,2>{${n}, 1}[p];}`, `int probe(){const int p=1; return std::array<int,2>{${n}, 1}[p];}`, ['CPP007', 1]],
      ['mixed-sign unsigned truncation', `int probe(){return ${n} / (1 / 2U);}`, `int probe(){return ${n} / (-1 / 2U);}`, ['CPP003', 1]],
      ['unpaired scalar shared pointer owner', `auto batch(){return std::shared_ptr<long>(new long[${n}]);}`, `auto batch(){return std::shared_ptr<long>(new long[${n}], [](long* p){ delete[] p; });}`, ['CPP006', 1]],
      ['positive unsigned loop direction', `void sample(){for (unsigned i = ${n}; 0 <= i; i--) emit(i);}`, `void sample(){for (unsigned i = ${n}; 0 < i; i--) emit(i);}`, ['CPP004', 1]],
      ['parenthesized std::array at negative index', `int probe(){return (std::array<long,1>{${n}}).at(-1);}`, `int probe(){return (std::array<long,1>{${n}}).at(0);}`, ['CPP007', 1]],
      ['comparison versus assignment with a comment', `bool scan(bool enabled){if(enabled /* default */ = false) return ${n} > 0; return false;}`, `bool scan(bool enabled){if(enabled /* default */ == false) return ${n} > 0; return false;}`, ['CPP005', 1]],
    ];
  },
  java(n: number): Pair[] {
    return [
      ['boxed float NaN constant comparison', `class Limit { boolean accepts(double value){return ${n}>0 && value == Double.NaN;} }`, `class Limit { boolean accepts(double value){return ${n}>0 && Double.isNaN(value);} }`, ['JAVA009', 1]],
      ['float constant inequality reversed', `class Limit { boolean accepts(float value){return Float.NaN != value && ${n}>0;} }`, `class Limit { boolean accepts(float value){return !Float.isNaN(value) && ${n}>0;} }`, ['JAVA009', 1]],
      ['integer abs cannot fix min value', `class Limit { int positive(){return Math.abs(Integer.MIN_VALUE)+${n};} }`, `class Limit { long positive(){return Math.abs((long)Integer.MIN_VALUE)+${n};} }`, ['JAVA010', 1]],
      ['long abs overload boundary', `class Limit { long positive(){return Math.abs(Long.MIN_VALUE)+${n};} }`, `class Limit { double positive(){return Math.abs((double)Long.MIN_VALUE)+${n};} }`, ['JAVA010', 1]],
      ['fresh array identity compare with known non-null', `class Limit { boolean accepts(int[] a){ return a == new int[${n}];} }`, `class Limit { boolean accepts(int[] a){ return a != null && a.length == ${n};} }`, ['JAVA007', 1]],
      ['float multiply and divide retains numeric type', `class Limit { int count(int sample){return sample*${n}/(1/4);} }`, `class Limit { double count(int sample){return sample*${n}/(1.0/4);} }`, ['JAVA005', 1]],
    ];
  },
  javascript(n: number): Pair[] {
    return [
      ['impossible comparison with an invalid typeof tag', `function kind(value){return typeof value === "array" ? ${n} : 0;}`, `function kind(value){return Array.isArray(value) ? ${n} : 0;}`, ['JS012', 1]],
      ['typeof controls nullable input', `function kind(value){return typeof value != "null" ? ${n} : 0;}`, `function kind(value){return value !== null ? ${n} : 0;}`, ['JS012', 1]],
      ['builtin Number.isNaN wrongly passed as a value', `function accepts(input){return ${n}>0 && input === globalThis.NaN;}`, `function accepts(input){return ${n}>0 && Number.isNaN(input);}`, ['JS006', 1]],
      ['escaped duplicate data key', `const config = {"row": ${n}, "r\\u006fw": 1};`, `const config = {"row": ${n}, "n\\u006fw": 1};`, ['JS010', 1]],
      ['duplicate shorthand property key', `const position = ${n};\nconst row = {position, position: 0};`, `const position = ${n};\nconst row = {position, index: 0};`, ['JS010', 2]],
      ['intentional nullish comparison inside template', `const label = \`${n}: \${typeof input === undefined}\`;`, `const label = \`${n}: \${input == undefined}\`;`, ['JS007', 1]],
    ];
  },
};

export function millionPairs(language: keyof typeof scaleGenerators, n: number): Pair[] {
  return [...scaleGenerators[language](n), ...additions[language](n)];
}
